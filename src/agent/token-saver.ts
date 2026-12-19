import fs from "node:fs";
import path from "node:path";
import type { TokenSaverMode } from "../config.ts";
import { upsertAgentConfigEntries } from "../storage/persistence.ts";

export interface TokenSaverDescriptor {
  mode: TokenSaverMode;
  label: string;
  estimatedOutputReductionPct: number;
  summary: string;
}

export const TOKEN_SAVER_MODES: readonly TokenSaverDescriptor[] = [
  {
    mode: "off",
    label: "Off (Standard prose)",
    estimatedOutputReductionPct: 0,
    summary: "Standard full-sentence reasoning and summaries.",
  },
  {
    mode: "lite",
    label: "Lite (~30% fewer output tokens)",
    estimatedOutputReductionPct: 30,
    summary: "Drops pleasantries, intros, and filler clauses while keeping crisp sentence fragments.",
  },
  {
    mode: "caveman",
    label: "Caveman (~65% fewer output tokens)",
    estimatedOutputReductionPct: 65,
    summary:
      "Telegraphic caveman compression on internal reasoning and multi-agent handoffs (drops articles, pleasantries, and restatements; keeps JSON keys, citations, and code intact).",
  },
  {
    mode: "ultra",
    label: "Ultra (~75% fewer output tokens)",
    estimatedOutputReductionPct: 75,
    summary:
      "Maximum compression (<= 12 words per field, compact symbols/abbreviations) to stretch rolling Claude, Codex, and Gemini subscription windows 3-4x further.",
  },
];

export function normalizeTokenSaverMode(raw: string): TokenSaverMode {
  const key = raw.trim().toLowerCase();
  if (key === "off" || key === "normal" || key === "none") return "off";
  if (key === "lite" || key === "compact") return "lite";
  if (key === "caveman" || key === "full" || key === "on") return "caveman";
  if (key === "ultra" || key === "max") return "ultra";
  throw new Error(
    `Invalid token-saver mode "${raw}". Expected one of: off, lite, caveman, ultra.`,
  );
}

export function buildTokenSaverInstructionBlock(opts: {
  mode: TokenSaverMode;
  terseAlerts?: boolean;
}): string {
  const { mode, terseAlerts = false } = opts;
  if (mode === "off") return "";

  const alertClause = terseAlerts
    ? "Apply telegraphic compression to summary and next_step fields as well."
    : "Keep final human-facing next_step actionable and clear while stripping filler words.";

  if (mode === "lite") {
    return [
      "## Token-Saver Policy (Lite Mode)",
      "- Omit pleasantries, preamble, hedging, and problem restatements.",
      "- Keep internal reasoning, summaries, and specialist handoffs concise (< 25 words per field).",
      "- Preserve exact JSON schema keys, evidence citation IDs, numbers, and code.",
      `- ${alertClause}`,
    ].join("\n");
  }

  if (mode === "caveman") {
    return [
      "## Token-Saver Policy (Caveman Mode — ~65% Output Token Reduction)",
      "- Speak telegraphic caveman in internal reasoning, scratchpads, and multi-agent handoffs: drop articles (a, an, the), pleasantries, filler, and restatements.",
      "- Example: Instead of 'The campaign CPA increased by 42% because mobile landing page latency spiked', write 'CPA +42%; mobile LP latency spike.'",
      "- NEVER alter JSON schema keys, enum values, citation IDs, URLs, SQL/code syntax, or security gates.",
      `- ${alertClause}`,
    ].join("\n");
  }

  return [
    "## Token-Saver Policy (Ultra Caveman Mode — ~75% Output Token Reduction)",
    "- Enforce <= 12 words per text field; use compact operators (->, +, -, vs, @) and zero prose padding.",
    "- Zero pleasantries, zero articles, zero recap sentences across Orchestrator, Specialist, and Reviewer turns.",
    "- NEVER alter JSON schema keys, enum values, citation IDs, URLs, SQL/code syntax, or security gates.",
    `- ${alertClause}`,
  ].join("\n");
}

export const PORTABLE_CAVEMAN_SKILL_MARKDOWN = `---
name: caveman
description: Telegraphic token-saving output mode (lite, caveman, ultra) that cuts verbose filler by 60-75% to stretch Claude, Codex, and Gemini subscription quotas while keeping code, diffs, and JSON schemas 100% intact.
---

# Caveman Token-Saver Skill

When active (or when the user says \`/caveman\`, \`caveman mode\`, or \`save tokens\`):
1. Drop all pleasantries, intros, restatements, hedging, and unnecessary articles (\`a\`, \`an\`, \`the\`).
2. Reply in high-signal telegraphic fragments (\`New object ref each render. Wrap in useMemo.\`).
3. Keep all code blocks, diffs, commands, URLs, numbers, citations, and JSON schemas 100% exact and unmodified.
4. For cloud LiftOff agents, toggle persistent token-saving with \`liftoff token-saver caveman\` (or \`lite\` / \`ultra\` / \`off\`).
`;

export function setAgentTokenSaverMode(opts: {
  repoDir: string;
  mode: string;
  terseAlerts?: boolean;
  installSkill?: boolean;
}): {
  mode: TokenSaverMode;
  descriptor: TokenSaverDescriptor;
  terseAlerts: boolean;
  installedSkillPaths: string[];
} {
  const mode = normalizeTokenSaverMode(opts.mode);
  const descriptor = TOKEN_SAVER_MODES.find((d) => d.mode === mode)!;
  const terseAlerts = Boolean(opts.terseAlerts);

  upsertAgentConfigEntries(opts.repoDir, {
    AGENT_TOKEN_SAVER: mode,
    AGENT_TERSE_ALERTS: terseAlerts ? "true" : "false",
  });

  const installedSkillPaths: string[] = [];
  if (opts.installSkill) {
    for (const relDir of [
      path.join(".claude", "skills", "caveman"),
      path.join(".agents", "skills", "caveman"),
      path.join("agent", "workspace", ".claude", "skills", "caveman"),
      path.join("agent", "workspace", ".agents", "skills", "caveman"),
    ]) {
      const targetDir = path.join(opts.repoDir, relDir);
      fs.mkdirSync(targetDir, { recursive: true });
      const skillFile = path.join(targetDir, "SKILL.md");
      fs.writeFileSync(skillFile, PORTABLE_CAVEMAN_SKILL_MARKDOWN, "utf8");
      installedSkillPaths.push(skillFile);
    }
  }

  return {
    mode,
    descriptor,
    terseAlerts,
    installedSkillPaths,
  };
}
