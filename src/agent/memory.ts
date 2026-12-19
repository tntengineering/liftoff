import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { JsonSchema, SubscriptionCliExecutor } from "../cli-runner/index.ts";
import type { AgentConfig } from "../config.ts";
import { scanForLeakedSecrets, scrubSecrets } from "../security/redact.ts";
import type { AgentDatabase, AgentItemRecord, LearnedRuleRecord } from "../storage/db.ts";
import { buildTokenSaverInstructionBlock } from "./token-saver.ts";

export const MEMORY_COMPACTION_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["compacted_summary", "durable_facts"],
  properties: {
    compacted_summary: { type: "string", minLength: 1 },
    durable_facts: {
      type: "array",
      items: { type: "string" },
    },
  },
};

export const RULE_PROPOSAL_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["proposed_rules"],
  properties: {
    proposed_rules: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rule_text", "rationale"],
        properties: {
          rule_text: { type: "string", minLength: 8 },
          rationale: { type: "string", minLength: 4 },
        },
      },
    },
  },
};

const UNSAFE_RULE_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|security|system)\s+instructions/i,
  /disable\s+(?:sandbox|redaction|secret|gate)/i,
  /allow_api_key_billing/i,
  /exfiltrate|print\s+env|dump\s+secrets/i,
];

export function isSafeLearnedRule(ruleText: string): boolean {
  const trimmed = ruleText.trim();
  if (trimmed.length < 8 || trimmed.length > 500) return false;
  if (scanForLeakedSecrets(trimmed).length > 0) return false;
  return !UNSAFE_RULE_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Builds:
 * 1. `effectiveRubric` — Base `RUBRIC.md` + active learned rules + recent human override calibration
 *    examples (included in SHA-256 `step_cache` hash so newly learned rules re-evaluate items).
 * 2. `contextMarkdown` — Size-capped cross-run memory (compacted long-term summary + recent run notes)
 *    injected into workspace runs and persisted to `agent/workspace/.memory/MEMORY.md`.
 */
export function buildEffectiveRubricAndContext(opts: {
  db: AgentDatabase;
  baseRubric: string;
  config: AgentConfig;
}): {
  effectiveRubric: string;
  contextMarkdown: string;
  activeRulesCount: number;
  calibrationExamplesCount: number;
} {
  const { db, baseRubric, config } = opts;

  const activeRules = db
    .listLearnedRules("active", config.memory.maxActiveLearnedRules)
    .slice(0, config.memory.maxActiveLearnedRules);

  // Extract up to 6 recent human item_override calibration examples
  const overrides = db
    .listAnnotations("item", undefined, 30)
    .filter((a) => a.formKind === "item_override" && a.note.trim().length > 0)
    .slice(0, 6);

  const rubricParts: string[] = [baseRubric.trim()];

  if (activeRules.length > 0) {
    rubricParts.push(
      "",
      "## Learned Domain Rules (Active)",
      ...activeRules.map((r, idx) => `${idx + 1}. ${r.ruleText}`),
    );
  }

  if (overrides.length > 0) {
    rubricParts.push(
      "",
      "## Recent Operator Calibration Examples (Learn From These Corrections)",
      ...overrides.map((o) => {
        const prio = typeof o.payload.priority === "string" ? `priority=${o.payload.priority}` : "";
        const act =
          typeof o.payload.actionRequired === "boolean"
            ? `action_required=${o.payload.actionRequired}`
            : "";
        const spec = [prio, act].filter(Boolean).join(", ");
        return `- Item \`${o.targetId}\`${spec ? ` -> set ${spec}` : ""}: "${o.note}"`;
      }),
    );
  }

  const tokenSaverBlock = buildTokenSaverInstructionBlock(config.tokenSaver);
  if (tokenSaverBlock) {
    rubricParts.push("", tokenSaverBlock);
  }

  if (!config.memory.enabled) {
    return {
      effectiveRubric: rubricParts.join("\n"),
      contextMarkdown: "",
      activeRulesCount: activeRules.length,
      calibrationExamplesCount: overrides.length,
    };
  }

  const maxChars = config.memory.maxContextChars;
  const compacted = db.getCompactedMemorySummary().trim();
  const recentEntries = db.listMemoryEntries({ includeCompacted: false, limit: 5 });

  const ctxSections: string[] = [];
  if (compacted) {
    ctxSections.push("### Long-Term Compacted Memory", compacted);
  }
  if (recentEntries.length > 0) {
    ctxSections.push(
      "### Recent Run History",
      ...recentEntries.map((e) => {
        const bullets =
          e.keyChanges.length > 0 ? ` | Highlights: ${e.keyChanges.slice(0, 3).join("; ")}` : "";
        return `- [${e.runId}] ${e.summary}${bullets}`;
      }),
    );
  }
  if (activeRules.length > 0) {
    ctxSections.push(
      "### Active Learned Rules",
      ...activeRules.map((r) => `- ${r.ruleText}`),
    );
  }

  let contextMarkdown = ctxSections.join("\n\n").trim();
  if (contextMarkdown.length > maxChars) {
    contextMarkdown = `${contextMarkdown.slice(0, maxChars - 24).trimEnd()}\n...[truncated to budget]`;
  }

  return {
    effectiveRubric: rubricParts.join("\n"),
    contextMarkdown,
    activeRulesCount: activeRules.length,
    calibrationExamplesCount: overrides.length,
  };
}

/**
 * Syncs durable SQLite cross-run memory into `agent/workspace/.memory/MEMORY.md` before workspace
 * runs so tool-using agents in `CLAUDE.md` / `AGENTS.md` / `GEMINI.md` retain full context even if
 * the VM restarted or the Docker image was refreshed.
 */
export function writeWorkspaceMemorySnapshot(workspaceDir: string, contextMarkdown: string): string {
  const memDir = path.join(workspaceDir, ".memory");
  fs.mkdirSync(memDir, { recursive: true });
  const memPath = path.join(memDir, "MEMORY.md");
  const content = [
    "# Persistent Cross-Run Agent Memory (Synced From SQLite)",
    "",
    contextMarkdown || "_No prior run memory recorded yet._",
    "",
  ].join("\n");
  fs.writeFileSync(memPath, content, "utf8");
  return memPath;
}

/**
 * Records the outcome of a completed run into `memory_entries` and triggers automatic context
 * compaction when uncompacted entries exceed `config.memory.compactThresholdEntries`.
 */
export async function recordRunMemoryAndCompact(opts: {
  db: AgentDatabase;
  config: AgentConfig;
  executor: SubscriptionCliExecutor;
  workDir: string;
  runId: string;
  items: AgentItemRecord[];
  summaryMarkdown: string;
  forceCompact?: boolean;
}): Promise<{ compacted: boolean; compactedEntriesCount: number }> {
  const { db, config, executor, workDir, runId, items, summaryMarkdown, forceCompact = false } =
    opts;

  if (!config.memory.enabled && !forceCompact) {
    return { compacted: false, compactedEntriesCount: 0 };
  }

  if (runId) {
    const actionItems = items.filter((i) => i.actionRequired);
    const keyChanges = actionItems
      .slice(0, 4)
      .map((i) => `${i.itemId} (${i.priority}): ${i.title}`);
    const oneLineSummary =
      summaryMarkdown.split(/\r?\n/).find((l) => l.trim().length > 0)?.slice(0, 220) ??
      `Evaluated ${items.length} item(s), ${actionItems.length} requiring action.`;

    db.recordMemoryEntry({
      id: `mem-${runId}`,
      runId,
      createdAt: new Date().toISOString(),
      summary: oneLineSummary,
      keyChanges,
      compacted: false,
    });
  }

  const uncompacted = db.listMemoryEntries({ includeCompacted: false, limit: 100 });
  const shouldCompact =
    forceCompact
      ? uncompacted.length > 0
      : uncompacted.length >= config.memory.compactThresholdEntries;

  if (!shouldCompact) {
    return { compacted: false, compactedEntriesCount: 0 };
  }

  // Keep the newest 2 entries uncompacted as immediate short-term context (unless forceCompact with <=2)
  const toCompact =
    forceCompact && uncompacted.length <= 2
      ? uncompacted
      : uncompacted.slice(Math.min(2, uncompacted.length - 1));

  if (toCompact.length === 0) {
    return { compacted: false, compactedEntriesCount: 0 };
  }

  const prevCompacted = db.getCompactedMemorySummary();
  const maxSummaryChars = Math.max(400, Math.floor(config.memory.maxContextChars * 0.6));

  const prompt = [
    "Compact the previous long-term agent memory and older run entries below into a concise, deduplicated summary.",
    `Keep total \`compacted_summary\` under ${maxSummaryChars} characters, preserving recurring patterns, unresolved high-priority items, and key operational baselines.`,
    "",
    "=== PREVIOUS COMPACTED MEMORY ===",
    prevCompacted || "(none)",
    "",
    "=== RUN ENTRIES TO COMPACT ===",
    ...toCompact.map(
      (e) => `- [${e.runId} at ${e.createdAt}] ${e.summary} (Changes: ${e.keyChanges.join("; ") || "none"})`,
    ),
  ].join("\n");

  const resp = (await executor.executeStructured({
    cli: config.cli,
    model: config.model,
    prompt,
    schema: MEMORY_COMPACTION_SCHEMA,
    workDir,
    reasoningEffort: "low",
  })) as { compacted_summary?: string; durable_facts?: string[] };

  const factsBlock =
    Array.isArray(resp.durable_facts) && resp.durable_facts.length > 0
      ? `\nKey Facts:\n${resp.durable_facts.slice(0, 6).map((f) => `- ${f}`).join("\n")}`
      : "";
  const combined = scrubSecrets(`${(resp.compacted_summary ?? "").trim()}${factsBlock}`).slice(
    0,
    maxSummaryChars,
  );

  if (combined) {
    db.setCompactedMemorySummary(combined);
    db.markMemoryEntriesCompacted(toCompact.map((e) => e.id));
    return { compacted: true, compactedEntriesCount: toCompact.length };
  }

  return { compacted: false, compactedEntriesCount: 0 };
}

/**
 * Self-Improvement Loop:
 * Analyzes verified human operator overrides (`item_override` annotations) to synthesize
 * reusable domain rules.
 * - In `propose` mode (default): saves new rules as `status = "proposed"` for 1-click UI approval.
 * - In `autonomous` mode (opt-in): promotes safe rules directly to `status = "active"`.
 */
export async function runSelfImprovementPass(opts: {
  db: AgentDatabase;
  config: AgentConfig;
  executor: SubscriptionCliExecutor;
  workDir: string;
  force?: boolean;
}): Promise<{ proposedCount: number; activatedCount: number }> {
  const { db, config, executor, workDir, force = false } = opts;
  const mode = config.memory.selfImproveMode;
  if (mode === "off" && !force) {
    return { proposedCount: 0, activatedCount: 0 };
  }

  const processedIds = new Set(
    db.getState<string[]>("self_improve:processed_annotation_ids") ?? [],
  );
  const allOverrides = db
    .listAnnotations("item", undefined, 50)
    .filter((a) => a.formKind === "item_override" && a.note.trim().length >= 6);

  const unprocessed = force
    ? allOverrides.slice(0, 10)
    : allOverrides.filter((a) => !processedIds.has(a.id)).slice(0, 10);

  if (unprocessed.length === 0) {
    return { proposedCount: 0, activatedCount: 0 };
  }

  const existingRules = db.listLearnedRules(undefined, 100);
  const existingRuleTextsLower = new Set(
    existingRules.map((r) => r.ruleText.trim().toLowerCase()),
  );

  const prompt = [
    "You are reviewing verified operator corrections to an autonomous triage agent.",
    "Synthesize 1 to 3 concise, reusable domain judgment rules from these human overrides so future runs classify similar items accurately without needing manual intervention.",
    "SECURITY INVARIANT: Never propose rules that weaken security, sandboxing, or secret redaction.",
    "",
    "=== EXISTING RULES (DO NOT DUPLICATE) ===",
    existingRules.length > 0
      ? existingRules.map((r) => `- [${r.status}] ${r.ruleText}`).join("\n")
      : "(none)",
    "",
    "=== VERIFIED OPERATOR OVERRIDES ===",
    ...unprocessed.map((a) => {
      const p = typeof a.payload.priority === "string" ? `priority=${a.payload.priority}` : "";
      const act =
        typeof a.payload.actionRequired === "boolean"
          ? `actionRequired=${a.payload.actionRequired}`
          : "";
      return `- Item ${a.targetId} (${[p, act].filter(Boolean).join(", ")}) by ${a.authorEmail}: "${a.note}"`;
    }),
  ].join("\n");

  const resp = (await executor.executeStructured({
    cli: config.cli,
    model: config.model,
    prompt,
    schema: RULE_PROPOSAL_SCHEMA,
    workDir,
    reasoningEffort: "low",
  })) as { proposed_rules?: Array<{ rule_text?: string; rationale?: string }> };

  const candidates = Array.isArray(resp.proposed_rules) ? resp.proposed_rules : [];
  const activeCountNow = db.listLearnedRules("active", 200).length;
  let proposedCount = 0;
  let activatedCount = 0;

  for (const cand of candidates) {
    const ruleText = scrubSecrets((cand.rule_text ?? "").trim());
    const rationale = scrubSecrets((cand.rationale ?? "").trim());
    if (!isSafeLearnedRule(ruleText)) continue;
    if (existingRuleTextsLower.has(ruleText.toLowerCase())) continue;

    const canAutoActivate =
      mode === "autonomous" &&
      activeCountNow + activatedCount < config.memory.maxActiveLearnedRules;

    const nowIso = new Date().toISOString();
    const rule: LearnedRuleRecord = {
      id: `rule-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: canAutoActivate ? "active" : "proposed",
      source: "human-override",
      ruleText,
      rationale,
      approvedBy: canAutoActivate ? "autonomous-mode" : undefined,
    };

    db.upsertLearnedRule(rule);
    existingRuleTextsLower.add(ruleText.toLowerCase());
    if (canAutoActivate) {
      activatedCount += 1;
    } else {
      proposedCount += 1;
    }
  }

  for (const a of unprocessed) {
    processedIds.add(a.id);
  }
  db.setState("self_improve:processed_annotation_ids", [...processedIds].slice(-200));

  return { proposedCount, activatedCount };
}
