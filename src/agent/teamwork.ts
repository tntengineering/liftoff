import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProcessSubscriptionCliExecutor, type SubscriptionCliExecutor } from "../cli-runner/index.ts";
import { type CliProvider, loadConfig, parseEnvFileContent } from "../config.ts";
import { scrubSecrets } from "../security/redact.ts";
import { AgentDatabase } from "../storage/db.ts";
import { upsertAgentConfigEntries } from "../storage/persistence.ts";
import type { RawSignalItem } from "./collector.ts";
import { buildEffectiveRubricAndContext } from "./memory.ts";
import {
  getUniqueTeamClis,
  loadTeamSpec,
  runMultiAgentTeam,
  type TeamConfigSpec,
} from "./team.ts";

const SUPPORTED_TEAM_CLIS: readonly CliProvider[] = [
  "claude",
  "codex",
  "gemini",
  "grok",
  "muse",
  "glm",
  "kimi",
  "ergo",
  "copilot",
  "kiro",
  "droid",
  "hermes",
  "pi",
  "prime",
  "qwen",
  "ollama",
  "openai-compat",
  "opencode",
  "agy",
  "mock",
];

function matchCliToken(word: string): CliProvider | undefined {
  const lower = word.toLowerCase();
  if (lower === "claude" || lower === "anthropic") return "claude";
  if (lower === "codex" || lower === "openai" || lower === "gpt" || lower === "chatgpt") return "codex";
  if (lower === "gemini" || lower === "google") return "gemini";
  if (lower === "grok" || lower === "xai") return "grok";
  if (lower === "muse" || lower === "meta") return "muse";
  if (lower === "glm" || lower === "zai" || lower === "zhipu") return "glm";
  if (lower === "kimi" || lower === "moonshot") return "kimi";
  if (lower === "ergo") return "ergo";
  if (lower === "copilot") return "copilot";
  if (lower === "kiro") return "kiro";
  if (lower === "droid" || lower === "factory") return "droid";
  if (lower === "hermes") return "hermes";
  if (lower === "pi" || lower === "omp") return "pi";
  if (lower === "prime") return "prime";
  if (lower === "qwen" || lower === "qm") return "qwen";
  if (lower === "ollama" || lower === "llama") return "ollama";
  if (lower === "opencode") return "opencode";
  if (lower === "agy" || lower === "antigravity") return "agy";
  if (lower === "mock") return "mock";
  return undefined;
}

/**
 * Parses natural-language cross-CLI teamwork prompts (whether typed inside Gemini, Claude, or Codex)
 * such as:
 * "Have Claude plan the campaign audit, Gemini research the landing pages, and Codex check the tracking scripts"
 * into an explicit `TeamConfigSpec` mixing `claude`, `gemini`, `codex`, and `ollama`.
 */
export function parseCrossCliTeamworkSpec(opts: {
  prompt: string;
  baseSpec?: TeamConfigSpec;
  defaultCli?: CliProvider;
  orchestratorCli?: CliProvider;
  researcherCli?: CliProvider;
  implementerCli?: CliProvider;
  reviewerCli?: CliProvider;
}): TeamConfigSpec {
  const fallbackCli: CliProvider = opts.defaultCli ?? "claude";
  const text = opts.prompt;

  let inferredOrch: CliProvider | undefined;
  let inferredRes: CliProvider | undefined;
  let inferredImp: CliProvider | undefined;
  let inferredRev: CliProvider | undefined;

  const clauses = text.split(/[,.;\n]+|\band\b/i);
  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const words = clause.split(/[^a-zA-Z0-9-]+/).filter(Boolean);
    const detectedCli = words.map(matchCliToken).find((c): c is CliProvider => Boolean(c));
    if (!detectedCli) continue;

    if (/\b(plan|orchestrat|lead|coordinate|triage|strategy)\w*/i.test(clause) && !inferredOrch) {
      inferredOrch = detectedCli;
    } else if (/\b(review|qa|verify|audit\s+output|gate|check\s+work)\w*/i.test(clause) && !inferredRev) {
      inferredRev = detectedCli;
    } else if (/\b(research|analyz|scrape|inspect|landing|investigat|audit)\w*/i.test(clause) && !inferredRes) {
      inferredRes = detectedCli;
    } else if (/\b(implement|code|write|fix|script|build|check|patch)\w*/i.test(clause) && !inferredImp) {
      inferredImp = detectedCli;
    } else if (!inferredOrch) {
      inferredOrch = detectedCli;
    } else if (!inferredRes) {
      inferredRes = detectedCli;
    } else if (!inferredImp) {
      inferredImp = detectedCli;
    } else if (!inferredRev) {
      inferredRev = detectedCli;
    }
  }

  const orchestratorCli = opts.orchestratorCli ?? inferredOrch ?? opts.baseSpec?.orchestrator.cli ?? fallbackCli;
  const researcherCli =
    opts.researcherCli ??
    inferredRes ??
    opts.baseSpec?.implementers.researcher?.cli ??
    "gemini";
  const implementerCli =
    opts.implementerCli ??
    inferredImp ??
    opts.baseSpec?.implementers.implementer?.cli ??
    "codex";
  const reviewerCli =
    opts.reviewerCli ??
    inferredRev ??
    opts.baseSpec?.reviewer.cli ??
    (orchestratorCli === "inherit" ? fallbackCli : orchestratorCli);

  return {
    maxConcurrency: opts.baseSpec?.maxConcurrency ?? 3,
    maxRevisionRounds: opts.baseSpec?.maxRevisionRounds ?? 1,
    orchestrator: {
      cli: orchestratorCli,
      sandbox: "read-only",
    },
    implementers: {
      researcher: {
        enabled: true,
        cli: researcherCli,
        sandbox: "read-only",
      },
      implementer: {
        enabled: true,
        cli: implementerCli,
        sandbox: "read-only",
      },
    },
    reviewer: {
      cli: reviewerCli,
      sandbox: "read-only",
    },
  };
}

export function assertValidTeamCli(raw: string | undefined): CliProvider | undefined {
  if (!raw?.trim()) return undefined;
  const mapped = matchCliToken(raw.trim());
  if (mapped && SUPPORTED_TEAM_CLIS.includes(mapped)) {
    return mapped;
  }
  throw new Error(
    `Unsupported CLI "${raw}". Supported CLIs: ${SUPPORTED_TEAM_CLIS.join(", ")}.`,
  );
}

export async function runCrossCliTeamwork(opts: {
  repoDir: string;
  prompt: string;
  orchestratorCli?: CliProvider;
  researcherCli?: CliProvider;
  implementerCli?: CliProvider;
  reviewerCli?: CliProvider;
  saveToProject?: boolean;
  dryRun?: boolean;
  executor?: SubscriptionCliExecutor;
}): Promise<{
  teamSpec: TeamConfigSpec;
  uniqueClis: CliProvider[];
  savedTeamFile?: string;
  executed: boolean;
  executiveSummary: string;
  deliverables: Array<{
    itemId: string;
    owner: string;
    priority: string;
    summary: string;
    nextStep: string;
  }>;
}> {
  const cleanPrompt = scrubSecrets(opts.prompt.trim());
  if (!cleanPrompt) {
    throw new Error("Teamwork prompt cannot be empty.");
  }

  const cfgPath = path.join(opts.repoDir, "agent.config.env");
  const rawMap = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const config = loadConfig({
    ...rawMap,
    AGENT_REPO_DIR: opts.repoDir,
    AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(opts.repoDir, ".agent-data"),
  });

  const existingSpec = fs.existsSync(path.join(opts.repoDir, "agent", "team.json"))
    ? loadTeamSpec(opts.repoDir)
    : undefined;

  const teamSpec = parseCrossCliTeamworkSpec({
    prompt: cleanPrompt,
    baseSpec: existingSpec,
    defaultCli: config.cli,
    orchestratorCli: opts.orchestratorCli,
    researcherCli: opts.researcherCli,
    implementerCli: opts.implementerCli,
    reviewerCli: opts.reviewerCli,
  });

  let savedTeamFile: string | undefined;
  if (opts.saveToProject) {
    const teamDir = path.join(opts.repoDir, "agent");
    fs.mkdirSync(teamDir, { recursive: true });
    savedTeamFile = path.join(teamDir, "team.json");
    fs.writeFileSync(savedTeamFile, `${JSON.stringify(teamSpec, null, 2)}\n`, "utf8");
    upsertAgentConfigEntries(opts.repoDir, { AGENT_MODE: "team" });
  }

  const uniqueClis = getUniqueTeamClis(config, teamSpec);

  if (opts.dryRun) {
    return {
      teamSpec,
      uniqueClis,
      savedTeamFile,
      executed: false,
      executiveSummary: `Dry-run plan ready: Orchestrator (${teamSpec.orchestrator.cli}) -> Researcher (${teamSpec.implementers.researcher?.cli}) + Implementer (${teamSpec.implementers.implementer?.cli}) -> QA Reviewer (${teamSpec.reviewer.cli}).`,
      deliverables: [],
    };
  }

  const executor = opts.executor ?? new ProcessSubscriptionCliExecutor();
  const tmpRunDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-teamwork-"));
  fs.mkdirSync(config.dataDir, { recursive: true });
  const dbPath = path.join(config.dataDir, "agent.db");
  const db = new AgentDatabase(dbPath);

  try {
    const nowIso = new Date().toISOString();
    const runId = `teamwork-${nowIso.replace(/[-:.]/g, "").slice(0, 15)}Z`;
    const adhocSignal: RawSignalItem = {
      id: "teamwork-request-1",
      title: cleanPrompt.slice(0, 140),
      source: "cross-cli-teamwork",
      status: "open",
      updatedAt: nowIso,
      evidence: [
        {
          id: "ev-teamwork-1",
          timestamp: nowIso,
          author: "operator",
          text: cleanPrompt,
        },
      ],
    };

    const baseRubric = fs.existsSync(config.rubricPath)
      ? fs.readFileSync(config.rubricPath, "utf8")
      : "Coordinate specialist roles and return a verified, actionable plan.";
    const memCtx = buildEffectiveRubricAndContext({ db, baseRubric, config });

    const res = await runMultiAgentTeam({
      config,
      teamSpec,
      rawSignals: [adhocSignal],
      effectiveRubric: memCtx.effectiveRubric,
      contextMarkdown: memCtx.contextMarkdown,
      runId,
      runDir: tmpRunDir,
      db,
      executor,
    });

    return {
      teamSpec,
      uniqueClis,
      savedTeamFile,
      executed: true,
      executiveSummary: res.executiveSummary,
      deliverables: res.items.map((it) => ({
        itemId: it.itemId,
        owner: it.owner,
        priority: it.priority,
        summary: it.summary,
        nextStep: it.nextStep,
      })),
    };
  } finally {
    db.close();
    fs.rmSync(tmpRunDir, { recursive: true, force: true });
  }
}
