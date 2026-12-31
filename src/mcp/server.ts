import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { decideAndExecuteStagedAction } from "../agent/action-queue.ts";
import {
  checkLiftoffUpdate,
  getInstalledLiftoffVersion,
  readCachedUpdateAdvisory,
} from "../onboarding/update-checker.ts";
import {
  listActionUndoRecords,
  runPostActionVerificationPass,
  undoExecutedAction,
} from "../agent/action-undo-verify.ts";
import {
  configureBotBridge,
  normalizeBotBridgeProvider,
} from "../agent/bot-bridges.ts";
import {
  configureComputerUse,
  inspectComputerUseEnvironment,
  normalizeComputerUseVisionEngine,
  runComputerUseAgent,
} from "../agent/computer-use.ts";
import {
  evaluateTierZeroWakeupFilter,
  flushQuietHoursMorningBrief,
  loadWakeupSettings,
  routeItemThroughQuietHours,
  saveWakeupSettings,
  type WakeupSettings,
} from "../agent/event-wakeup.ts";
import { backtestPlaybookRuleOnHistory } from "../agent/playbook-eval.ts";
import { executeInboundReply } from "../agent/reply-router.ts";
import {
  computeWeeklyRoiLedger,
  dispatchWeeklyRoiDigest,
  formatWeeklyRoiDigestMarkdown,
} from "../agent/roi-ledger.ts";
import {
  createStarterWorkflowSpec,
  loadWorkflowSpec,
  resolveWorkflowFilePath,
  validateWorkflowSpec,
  type WorkflowStarterTemplateId,
} from "../agent/workflow.ts";
import {
  auditKnowledgeRepoForTeamBrain,
  ensureTeamBrainSchema,
  evaluateTwoModelConsensusGate,
  ingestCanonMarkdownFolder,
  queryTeamBrain,
  recordAtomicFact,
  recordBrainVerdict,
  upsertBrainEntity,
} from "../agent/team-brain.ts";
import {
  exportRemoteDeskPlugin,
  installLiftoffPluginLocally,
  verifyRepoPluginPackage,
} from "./plugin-pack.ts";
import {
  buildDelegatedOAuthStart,
  buildZeroTerminalLaunchBundle,
  configureAutopilotMode,
} from "../onboarding/browser-launch.ts";
import {
  discoverLocalMcpConnectorsForCloud,
  listVaultedMcpGrants,
  resolveZeroLeakageVaultDir,
  writeSanitizedWorkspaceMcpProxyConfig,
} from "../security/mcp-proxy.ts";
import {
  addConnectorPreset,
  DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
  enableMcpPreset,
  loadConnectorsConfig,
  saveConnectorsConfig,
} from "../agent/connectors.ts";
import { runBoundedMapReduceSwarm } from "../agent/swarm.ts";
import { loadContinuationCheckpoint } from "../agent/continuation.ts";
import {
  formatAccountTarget,
  listSavedAccountProfiles,
  resolveAccountProfileDir,
  rotateToNextFallbackAccount,
  saveFailoverChainSettings,
  switchConfiguredAgentAccount,
} from "../cli-runner/accounts.ts";
import { type CliProvider, loadConfig, parseEnvFileContent, type SandboxMode } from "../config.ts";
import { syncLocalMcpsToWorkspace } from "./sync-local.ts";
import {
  replicateArtifactToCloudAgent,
  syncArtifactFromRegisteredUrl,
} from "../onboarding/artifact-replicator.ts";
import { runOnboardingPreflight, saveWizardSettings } from "../onboarding/cloud-ops.ts";
import {
  BillingFailsafeBlockedError,
  detectActiveGcloudProject,
  runUnifiedCloudDeploy,
} from "../onboarding/deployer.ts";
import {
  buildVmHandoffSummary,
  persistVmHandoffArtifacts,
} from "../onboarding/vm-handoff.ts";
import {
  inspectComputerReadiness,
  MissingPrerequisiteGuidedError,
  runGuidedSetupAction,
} from "../onboarding/auto-setup.ts";
import {
  CURATED_BLUEPRINTS,
  exportShareableBlueprint,
  importShareableBlueprint,
  type LiftoffBlueprintCategory,
  migrateAgentCloudHost,
} from "../onboarding/blueprints.ts";
import { issueSignedReauthLink, listReauthLinks } from "../onboarding/reauth-links.ts";
import {
  applyStarterRecipe,
  runPracticePreview,
  STARTER_RECIPES,
} from "../onboarding/recipes.ts";
import {
  listMissingConnectorRequests,
  recommendAgentArchitecture,
  recordMissingConnectorRequest,
} from "../onboarding/recommender.ts";
import {
  buildOAuthAuthorizationUrl,
  inspectAllOAuthProviders,
  inspectOAuthProviderStatus,
  normalizeOAuthProvider,
  runLoopbackOAuthBrowserFlow,
  saveDeveloperTokenFallback,
} from "../onboarding/oauth-connect.ts";
import {
  evaluateOpenModelRamFailsafe,
  OPEN_MODEL_CATALOG,
  OpenModelRamFailsafeError,
} from "../onboarding/open-models.ts";
import { estimateAgentInfraCost } from "../onboarding/cost.ts";
import { runSecurityAudit } from "../security/audit.ts";
import {
  auditConnectorAndDbSafety,
  explainReadOnlySqlSafety,
  generateReadOnlyDatabaseRoleSql,
  inspectConnectorToolCall,
  loadConnectorGuardPolicy,
  resetConnectorBreaker,
  saveConnectorGuardPolicy,
  type SqlGuardEngine,
  wrapWorkspaceStdioMcpServers,
} from "../security/connector-guard.ts";
import {
  enrollTeamGuardrails,
  loadOrgGuardrailLedger,
  type OrgGuardrailRole,
  prepareIsolatedSandboxSession,
} from "../security/team-guardrails.ts";
import {
  createStagedDraftTwin,
  getDraftStagingTwinByActionOrId,
  listDraftStagingTwins,
  type StagingProviderId,
} from "../security/draft-staging.ts";
import {
  computeQuantumSafeDualDigest,
  generateHybridPqcKemKeyPair,
  generateHybridPqcSigningKeyPair,
  inspectPqcCapabilities,
} from "../security/pqc.ts";
import {
  isValidTrustDialStage,
  isValidTrustReviewVerdict,
  loadSharedTrustDialState,
  recordTrustItemReview,
  setSharedTrustDialStage,
} from "../agent/trust-dial.ts";
import {
  issueClientShareLink,
  listClientShareLinks,
  revokeClientShareLink,
} from "../server/client-share.ts";
import {
  assertWorkspacePathConfined,
  inspectCommandSafety,
} from "../security/defense-layers.ts";
import { runLiveVerification } from "../onboarding/verify-live.ts";
import {
  installSkillsFromSource,
  listInstalledWorkspaceSkills,
  removeWorkspaceSkill,
  scanSkillsFromSource,
  type SkillHarnessTarget,
  SkillSecurityBlockedError,
} from "../onboarding/skills.ts";
import {
  addFleetAgent,
  discoverFleetDirectories,
  listFleetAgents,
  resolveFleetAgentDir,
  setAgentPausedState,
} from "../onboarding/fleet.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import type { ViewerContext } from "../server/auth.ts";
import { recordTeamActivity } from "../server/multiplayer.ts";
import {
  AgentDatabase,
  type AnnotationRecord,
  type PipelineTriggerRequest,
  syncDatabaseFromStorage,
} from "../storage/db.ts";
import { createStorageAdapter, STORAGE_KEYS } from "../storage/index.ts";
import {
  backfillPersistenceFromSqlite,
  buildPersistenceProvisionCommand,
  configurePersistenceBackend,
  normalizePersistenceBackend,
  PERSISTENCE_CATALOG,
} from "../storage/persistence.ts";
import {
  setAgentTokenSaverMode,
  TOKEN_SAVER_MODES,
} from "../agent/token-saver.ts";
import {
  assertValidTeamCli,
  runCrossCliTeamwork,
} from "../agent/teamwork.ts";
import {
  configureSpecialtyJudge,
  evaluateWithSpecialtyJudge,
  SPECIALTY_JUDGE_CATALOG,
} from "../agent/specialty-judges.ts";
import { collectSignals } from "../agent/collector.ts";
import { slimSignalBatchForPrompt } from "../agent/context-slimmer.ts";
import {
  addManualGoldenEvalCase,
  runGoldenEvalSuite,
  syncGoldenEvalCasesFromHistory,
} from "../agent/golden-eval.ts";
import {
  exportRunTelemetrySpans,
  listRecentTelemetryExports,
  resolveActiveTelemetryTargets,
} from "../agent/observability.ts";
import { setVaultSecrets } from "../security/vault.ts";
import {
  generateOpenShellPolicyYaml,
  inspectOsSandboxCapabilities,
  normalizeOsSandboxDriver,
  readConfiguredAllowedEgressHosts,
  writeOpenShellPolicyFile,
} from "../security/os-sandbox.ts";

const MCP_PROTOCOL_VERSION = "2024-11-05";
const SYNC_TTL_MS = 45_000;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface SyncedDbCacheEntry {
  dbPath: string;
  syncedAtMs: number;
}

const syncedCache = new Map<string, SyncedDbCacheEntry>();

function resolveEffectiveMcpCwd(explicitCwd?: string): string {
  const raw = explicitCwd?.trim();
  if (raw && raw !== "/") {
    return path.resolve(raw);
  }
  const envRepoDir = process.env.AGENT_REPO_DIR?.trim();
  if (envRepoDir) {
    const resolvedEnv = path.resolve(envRepoDir);
    if (fs.existsSync(resolvedEnv)) {
      return resolvedEnv;
    }
  }
  return path.resolve(raw || process.cwd());
}

function resolveTargetAgentRepo(
  agentSlugOrPath: string | undefined,
  options?: { cwd?: string; homeDir?: string; transport?: "stdio" | "http" },
): string {
  const isRemoteHttp = options?.transport === "http";
  const effectiveCwd = resolveEffectiveMcpCwd(options?.cwd);
  if (agentSlugOrPath?.trim()) {
    return resolveFleetAgentDir(agentSlugOrPath.trim(), {
      ...options,
      cwd: effectiveCwd,
      allowArbitraryDirectory: !isRemoteHttp,
    });
  }
  if (fs.existsSync(path.join(effectiveCwd, "agent.config.env"))) {
    return effectiveCwd;
  }
  const rawCwd = options?.cwd?.trim();
  const envRepoDir = process.env.AGENT_REPO_DIR?.trim();
  if (
    (!rawCwd || rawCwd === "/") &&
    envRepoDir &&
    fs.existsSync(path.resolve(envRepoDir)) &&
    (fs.existsSync(path.join(effectiveCwd, "agent")) ||
      fs.existsSync(path.join(effectiveCwd, ".agent-data")) ||
      !options?.homeDir)
  ) {
    return effectiveCwd;
  }
  const fleet = discoverFleetDirectories({
    cwd: effectiveCwd,
    homeDir: options?.homeDir,
    includeCwd: true,
  });
  if (fleet.length > 0) {
    return fleet[0]!;
  }
  return effectiveCwd;
}

function mcpCacheDir(homeDir?: string): string {
  const base = homeDir?.trim()
    ? path.resolve(homeDir.trim())
    : process.env.LIFTOFF_HOME_DIR?.trim()
      ? path.resolve(process.env.LIFTOFF_HOME_DIR.trim())
      : os.homedir();
  return path.join(base, ".liftoff", "mcp-cache");
}

/**
 * Pulls or refreshes the latest pre-analyzed `agent.db` + team annotations from cloud storage
 * (`gcs`, `s3`, `ssh` VPS, or `local`) so local Claude / Codex / Gemini sessions immediately read
 * the cloud agent's computed findings without re-scraping Slack, ClickUp, or HubSpot!
 */
export async function syncAgentDbForLocalMcp(opts: {
  agentSlug?: string;
  forceRefresh?: boolean;
  cwd?: string;
  homeDir?: string;
  transport?: "stdio" | "http";
}): Promise<{
  repoDir: string;
  slug: string;
  name: string;
  dbPath: string | null;
  sourceDescription: string;
}> {
  const repoDir = resolveTargetAgentRepo(opts.agentSlug, {
    cwd: opts.cwd,
    homeDir: opts.homeDir,
    transport: opts.transport,
  });

  const cfgFile = path.join(repoDir, "agent.config.env");
  const rawMap = fs.existsSync(cfgFile)
    ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
    : {};
  const config = loadConfig({
    AGENT_REPO_DIR: repoDir,
    AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
  });

  const cacheKey = `${repoDir}::${config.slug}`;
  const now = Date.now();
  const prev = syncedCache.get(cacheKey);
  if (!opts.forceRefresh && prev && fs.existsSync(prev.dbPath) && now - prev.syncedAtMs < SYNC_TTL_MS) {
    return {
      repoDir,
      slug: config.slug,
      name: config.name,
      dbPath: prev.dbPath,
      sourceDescription: "cached cloud snapshot (<45s old)",
    };
  }

  const destDir = path.join(mcpCacheDir(opts.homeDir), config.slug);
  fs.mkdirSync(destDir, { recursive: true });
  const cacheDbPath = path.join(destDir, "agent.db");

  const storage = createStorageAdapter(config);
  const sshHost = (rawMap.DEPLOY_SSH_HOST ?? "").trim();

  // 1. Sync from Object Storage (GCS, S3/R2, or Local bucket) + merge live UI annotations
  if (storage.kind !== "none") {
    try {
      await syncDatabaseFromStorage(cacheDbPath, storage);
      if (fs.existsSync(cacheDbPath)) {
        syncedCache.set(cacheKey, { dbPath: cacheDbPath, syncedAtMs: now });
        return {
          repoDir,
          slug: config.slug,
          name: config.name,
          dbPath: cacheDbPath,
          sourceDescription: storage.describe(),
        };
      }
    } catch {
      // Fallback to SSH or local .agent-data/agent.db below
    }
  }

  // 2. If deployed to an SSH Linux VPS with STORAGE_BACKEND=local, pull /var/lib/<slug>/data/agent.db
  if (sshHost) {
    try {
      execFileSync(
        "scp",
        [
          "-q",
          "-o",
          "BatchMode=yes",
          "-o",
          "ConnectTimeout=5",
          `${sshHost}:/var/lib/${config.slug}/data/agent.db`,
          `${cacheDbPath}.tmp`,
        ],
        { stdio: ["ignore", "pipe", "pipe"], timeout: 8_000 },
      );
      if (fs.existsSync(`${cacheDbPath}.tmp`)) {
        for (const suffix of ["-wal", "-shm"]) {
          fs.rmSync(`${cacheDbPath}${suffix}`, { force: true });
        }
        fs.renameSync(`${cacheDbPath}.tmp`, cacheDbPath);
        syncedCache.set(cacheKey, { dbPath: cacheDbPath, syncedAtMs: now });
        return {
          repoDir,
          slug: config.slug,
          name: config.name,
          dbPath: cacheDbPath,
          sourceDescription: `SSH VPS (${sshHost})`,
        };
      }
    } catch {
      // Fallback to local .agent-data/agent.db
    }
  }

  // 3. Local agent.db fallback (use VACUUM INTO compactSnapshot so live WAL frames are captured without torn reads)
  const localDb = path.join(config.dataDir, "agent.db");
  if (fs.existsSync(localDb)) {
    for (const suffix of ["-wal", "-shm"]) {
      fs.rmSync(`${cacheDbPath}${suffix}`, { force: true });
    }
    const tmpSnap = `${cacheDbPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      const srcDb = new AgentDatabase(localDb, { readOnly: true });
      try {
        srcDb.compactSnapshot(tmpSnap);
      } finally {
        srcDb.close();
      }
      fs.renameSync(tmpSnap, cacheDbPath);
    } catch {
      fs.rmSync(tmpSnap, { force: true });
      fs.copyFileSync(localDb, cacheDbPath);
    }
    syncedCache.set(cacheKey, { dbPath: cacheDbPath, syncedAtMs: now });
    return {
      repoDir,
      slug: config.slug,
      name: config.name,
      dbPath: cacheDbPath,
      sourceDescription: `local (${localDb})`,
    };
  }

  return {
    repoDir,
    slug: config.slug,
    name: config.name,
    dbPath: null,
    sourceDescription: "no runs recorded yet",
  };
}

export function runSafeReadOnlySql(
  dbPath: string,
  sql: string,
  maxRows = 100,
): Array<Record<string, unknown>> {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!/^(SELECT|WITH)\b/i.test(trimmed)) {
    throw new Error("Only read-only SELECT or WITH queries are allowed.");
  }
  if (/;/.test(trimmed) || /\b(ATTACH|DETACH|PRAGMA|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE)\b/i.test(trimmed)) {
    throw new Error("Mutating or multi-statement SQL keywords are not permitted.");
  }

  const rawDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    rawDb.exec("PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;");
    const stmt = rawDb.prepare(trimmed);
    const rows = stmt.all() as Array<Record<string, unknown>>;
    return scrubJsonValue(rows.slice(0, Math.max(1, Math.min(250, maxRows))));
  } finally {
    rawDb.close();
  }
}

export const LIFTOFF_MCP_TOOLS = [
  {
    name: "liftoff_list_agents",
    description:
      "Lists all autonomous LiftOff cloud/local agents in your fleet (e.g. Engineering Desk, Client Retention, Churn Radar), their schedules, active/paused status, and monthly infra cost. Call this to see what pre-analyzed agent databases are available.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "liftoff_get_briefing",
    description:
      "IMPORTANT: Call this FIRST BEFORE calling raw Slack, ClickUp, HubSpot, Linear, or GitHub MCP tools whenever the user asks what is late, blocked, urgent, completed, assigned, or happening today! Syncs your LiftOff cloud agent's already-analyzed SQLite database + human dashboard overrides in milliseconds.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        agent: {
          type: "string",
          description: "Optional agent slug (defaults to primary/current agent).",
        },
        refresh: {
          type: "boolean",
          description: "Set true to force a fresh sync from cloud storage immediately.",
        },
      },
    },
  },
  {
    name: "liftoff_query_items",
    description:
      "Searches and filters pre-analyzed items from your LiftOff agent's SQLite database (with team @owner assignments and priority overrides already applied) so you don't need to re-fetch raw Slack/ClickUp/CRM items.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        query: { type: "string", description: "Free-text search across ID, title, owner, summary." },
        priority: {
          type: "string",
          enum: ["critical", "high", "medium", "low"],
          description: "Optional priority filter.",
        },
        action_only: {
          type: "boolean",
          description: "When true, returns only items still requiring human action.",
        },
        owner: {
          type: "string",
          description: "Filter by assigned teammate email or handle.",
        },
        source: {
          type: "string",
          description: "Filter by source (e.g. 'clickup', 'slack', 'hubspot', 'github').",
        },
        run_id: {
          type: "string",
          description: "Optional historical run_id snapshot (defaults to latest run).",
        },
        limit: {
          type: "number",
          description: "Max items to return (default 30).",
        },
      },
    },
  },
  {
    name: "liftoff_sql_query",
    description:
      "Runs a read-only SQLite SELECT/WITH query across all saved runs and items in `agent.db`. Tables: `runs(run_id, started_at, finished_at, status, cli, mode, items_total, items_action_required, summary_markdown)`, `items(run_id, item_id, title, source, status, priority, action_required, next_step, owner, summary, updated_at)`, `annotations(id, created_at, author_email, target_kind, target_id, form_kind, note, payload_json)`, `memory_entries(id, run_id, created_at, summary)`, `learned_rules(id, status, rule_text, rationale)`.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["sql"],
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        sql: {
          type: "string",
          description: "Read-only SELECT or WITH SQLite query.",
        },
        max_rows: {
          type: "number",
          description: "Maximum rows to return (default 50, max 250).",
        },
      },
    },
  },
  {
    name: "liftoff_save_update",
    description:
      "Saves a two-way update from your local chat back to the shared LiftOff cloud workspace (e.g. marking a task handled, reassigning @owner, overriding priority, or leaving context for tomorrow morning's AI run).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["item_id", "note"],
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        item_id: { type: "string", description: "Item ID (e.g. 'cu-123' or 'sig-101')." },
        owner: { type: "string", description: "Optional assigned owner email/handle." },
        priority: {
          type: "string",
          enum: ["critical", "high", "medium", "low"],
        },
        action_required: {
          type: "boolean",
          description: "Set false when marking an item completed/handled.",
        },
        note: {
          type: "string",
          description: "Context note visible to teammates and tomorrow's scheduled AI run.",
        },
      },
    },
  },
  {
    name: "liftoff_trigger_run",
    description:
      "Queues an immediate on-demand cloud run for a LiftOff agent (picked up within seconds by the cloud trigger watcher).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        reason: { type: "string", description: "Optional reason for triggering the run." },
      },
    },
  },
  {
    name: "liftoff_list_actions",
    description:
      "Lists human-in-the-loop staged actions proposed by your cloud agent (when ACTION_QUEUE_ENABLED=true) so you can review or approve them from local chat.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        status: {
          type: "string",
          enum: ["pending", "executed", "failed", "dismissed"],
          description: "Optional status filter (defaults to pending).",
        },
      },
    },
  },
  {
    name: "liftoff_approve_action",
    description:
      "Approves & executes (or dismisses) a pending staged action by ID upon explicit user confirmation.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action_id", "decision"],
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        action_id: { type: "string", description: "Staged action ID (act-...)." },
        decision: { type: "string", enum: ["approve", "dismiss"] },
        target: { type: "string", description: "Optional target URL override." },
      },
    },
  },
  {
    name: "liftoff_manage_accounts",
    description:
      "Plain-English multi-account bounce-back, usage-limit policy, and mid-task continuation manager! Call this whenever a user asks to: (1) check active & backup accounts or paused usage checkpoints (`status`), (2) set up 2, 3, or 4+ backup accounts across the same model or multiple models and choose whether to cascade automatically or pause & advise first (`set_chain`), (3) create an additional account seat (`add_profile`), or (4) switch to the next backup account (`rotate_next`) or a specific account/model (`switch`) and resume unfinished work from where it ran out of credits.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        action: {
          type: "string",
          enum: ["status", "set_chain", "add_profile", "rotate_next", "switch"],
          description:
            "Operation to run: status | set_chain | add_profile | rotate_next | switch.",
        },
        fallback_chain: {
          type: "string",
          description:
            "For `set_chain`: comma-separated backup accounts/models in bounce-back order (e.g. 'codex:seat2,codex:seat3,claude,ollama').",
        },
        quota_policy: {
          type: "string",
          enum: ["automatic", "pause"],
          description:
            "For `set_chain`: 'automatic' cascades immediately across backup accounts; 'pause' saves progress, pauses the agent, and alerts the user before switching.",
        },
        alert_webhook_url: {
          type: "string",
          description:
            "Optional Slack / Teams / webhook URL to save as WATCHDOG_ALERT_WEBHOOK_URL for usage-exhausted alerts.",
        },
        target: {
          type: "string",
          description:
            "For `switch` or `add_profile`: account/model target such as 'codex:seat2', 'claude:work', 'claude', 'gemini', or 'ollama'.",
        },
        resume: {
          type: "boolean",
          description:
            "For `rotate_next` or `switch`: when true (default), queues an immediate run to resume any saved mid-task checkpoint.",
        },
      },
    },
  },
  {
    name: "liftoff_configure_agent",
    description:
      "Full conversational replacement for the optional Browser Setup Wizard (`http://127.0.0.1:8080/setup`) so users in Claude Desktop, Codex, Claude Code, or Gemini never have to open `/setup`! Supports: checking computer readiness & infra cost (`preflight`), saving schedule/model/instructions/failover settings (`save_settings`), replicating a Claude Artifact or prototype URL (`replicate_artifact`), importing local Claude/Codex MCP connectors (`sync_local_connectors`), connecting Slack/HubSpot/Clay/Jira/Linear/webhooks (`add_connector`), creating an additional co-hosted agent (`create_agent`), or pausing/resuming an agent (`pause` / `resume`).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        agent: { type: "string", description: "Optional agent slug." },
        action: {
          type: "string",
          enum: [
            "preflight",
            "save_settings",
            "replicate_artifact",
            "sync_artifact",
            "sync_local_connectors",
            "add_connector",
            "create_agent",
            "pause",
            "resume",
          ],
          description: "Wizard/management operation to run directly from chat.",
        },
        agent_name: { type: "string", description: "Agent display name." },
        cli: {
          type: "string",
          description:
            "Engine/subscription: claude | codex | gemini | ollama | openai-compat | opencode.",
        },
        schedule: {
          type: "string",
          description: "Plain-English schedule, e.g. 'Every weekday at 8:00am' or 'Every hour'.",
        },
        timezone: { type: "string", description: "IANA timezone (default America/New_York)." },
        mode: {
          type: "string",
          enum: ["hybrid", "team", "workspace", "pipeline"],
        },
        rubric: {
          type: "string",
          description: "Plain-English agent instructions / playbook saved to agent/RUBRIC.md.",
        },
        ui_enabled: { type: "boolean", description: "Whether the shared web dashboard is enabled." },
        admin_emails: { type: "string", description: "Comma-separated admin email addresses." },
        fallback_chain: {
          type: "string",
          description: "Optional backup chain, e.g. 'codex:seat2,codex:seat3,claude'.",
        },
        quota_policy: { type: "string", enum: ["automatic", "pause"] },
        artifact_url: {
          type: "string",
          description: "For `replicate_artifact`: URL to an Artifact, Gist, or web prototype.",
        },
        artifact_code: {
          type: "string",
          description: "For `replicate_artifact`: pasted HTML or React (.jsx/.tsx) Artifact code.",
        },
        auto_sync: {
          type: "boolean",
          description:
            "For `replicate_artifact`: when true, registers `agent/artifact-sync.json` so scheduled runs automatically check SHA-256 and hot-update the Artifact with zero GitHub repo.",
        },
        max_bytes_billed: {
          type: "number",
          description:
            "For `add_connector` (`bigquery` / `sql-bigquery`): scan-cost cap in bytes (default 1073741824 = 1 GiB / ~$0.005).",
        },
        connector_kind: {
          type: "string",
          description:
            "For `add_connector`: bigquery | sql-bigquery | snowflake | sql-snowflake | databricks | sql-databricks | clickhouse | sql-clickhouse | dbt | posthog | sql-posthog | sql-postgres | sql-mysql | sql-sqlite | claude-duet | dots | openbot | computer-use | web-diff | clay | gmail | outlook | zendesk | servicenow | slack | teams-digest | slack-digest | jira | linear | github | clickup | hubspot | http-json | mcp:<preset>.",
        },
        connector_type: {
          type: "string",
          description:
            "Alias for `connector_kind` when `action` is `add_connector` (e.g. claude-duet | dots | openbot | computer-use | slack | web-diff).",
        },
        connector_target: {
          type: "string",
          description: "Optional channel ID, JQL, repo, or webhook/API URL for `add_connector`.",
        },
          share_host: {
            type: "boolean",
            description:
              "For `create_agent`: default true so the new agent shares your existing server at $0/mo extra infra cost.",
          },
        },
      },
    },
    {
      name: "liftoff_deploy_cloud",
      description:
        "Deploy a LiftOff agent to a cloud provider or existing host. Recommend a local preview first. Use dry_run to review estimated hosting charges, separate from AI fees. Set allow_paid only with explicit user approval. Strict-free blocks paid or metered provisioning even with approval.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["cloud"],
        properties: {
          agent: { type: "string", description: "Optional agent slug." },
          cloud: {
            type: "string",
            description:
              "Cloud provider: gcp | cloudflare | aws | azure | digitalocean | linode | fly | hetzner | ssh | docker.",
          },
          harness: {
            type: "string",
            description:
              "Optional agent harness ('claude', 'codex', 'gemini', 'opencode', 'hermes', 'qwen', 'pi', 'ollama').",
          },
          model: {
            type: "string",
            description:
              "Optional open-weight Ollama/GGUF model to auto-install on the VM (e.g. 'qwen2.5-coder:7b', 'glm4:9b', 'qwen3:0.6b').",
          },
          tools: {
            type: "string",
            description:
              "Optional comma-separated VM CLI toolpacks ('github', 'gitlab', 'devtools', 'python', 'database', 'kubernetes', 'browser').",
          },
          project: {
            type: "string",
            description: "Optional GCP project ID (sets GCP_PROJECT_ID in agent.config.env).",
          },
          always_on: {
            type: "boolean",
            description: "Keep VM and model daemon running 24/7 with all recurring cron timers disabled.",
          },
          no_sources: {
            type: "boolean",
            description: "Start with zero data sources initially (connect GitHub/SQL/MCP later).",
          },
          no_alerts: {
            type: "boolean",
            description: "Disable outbound Slack/Teams/Email/Webhook & Watchdog alerts.",
          },
          strict_free: {
            type: "boolean",
            description: "Hard-lock AGENT_BILLING_FAILSAFE=strict-free so paid hosts are blocked.",
          },
          connect_subscription: {
            type: "boolean",
            description:
              "Chain cross-platform subscription login (claude, codex, or gemini) immediately after cloud deployment.",
          },
          oauth_token: {
            type: "string",
            description:
              "Optional OAuth token to upload directly into the cloud secret store when connect_subscription is true.",
          },
          machine: {
            type: "string",
            description: "Optional VM/container tier override (e.g. 'e2-micro', 'Standard_B1s', 'cx22').",
          },
          region: { type: "string", description: "Optional cloud region override." },
          ssh_target: {
            type: "string",
            description: "SSH user@ip when `cloud` is 'ssh'.",
          },
          no_ui: { type: "boolean", description: "Deploy headless runner only without web UI." },
          storage_only: { type: "boolean", description: "Cloudflare R2 storage only, without Containers. Usage can incur charges." },
          allow_paid: {
            type: "boolean",
            description:
              "Set true only after the user explicitly approves hosting charges.",
          },
          dry_run: {
            type: "boolean",
            description:
              "Set true to preview the Free-Tier Failsafe assessment, open-model RAM footprint, and provisioning command before running.",
          },
        },
      },
    },
    {
      name: "liftoff_vm_handoff",
      description:
        "Returns the formatted LiftOff VM Handoff Summary Card and a pre-filled Copy-Paste Prompt (with exact VM name, GCP project ID & project number, zone, OS user, Secret Manager token identifier, installed CLI binaries, and zero-port IAP SSH command) so the user or another coding agent (Codex Desktop, Claude Code Desktop, Cursor, GitHub Actions) can wire workflows to the VM immediately.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          agent: { type: "string", description: "Optional agent slug." },
          cloud: { type: "string", description: "Optional cloud override (default reads agent.config.env)." },
          target_repo: {
            type: "string",
            description: "Optional GitHub/GitLab owner/repo to embed in the generated copy-paste prompt.",
          },
          save: {
            type: "boolean",
            description: "Persist zero-secret `.agent-data/vm-handoff.json` and `.agent-data/VM-HANDOFF.md`.",
          },
        },
      },
    },
    {
      name: "liftoff_security_audit",
      description:
        "Checks the local workspace settings, billing controls, file permissions, sandbox readiness and stored data. Results cover this workspace only. VM controls and cloud permissions require separate evidence.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          agent: { type: "string", description: "Optional agent slug." },
          fix_permissions: {
            type: "boolean",
            description: "When true, tightens .env / .secrets.env permissions to 0600.",
          },
        },
      },
    },
    {
      name: "liftoff_prepare_computer",
      description:
        "Zero-jargon computer setup helper for non-technical users. Never requires GitHub or `gh` CLI. Checks which AI logins (`claude`, `codex`, `gemini`, `ollama`) and cloud helpers (`cloudflare`, `gcp`, `aws`, `azure`, `digitalocean`, `linode`, `fly`, `hetzner`, `docker`) are ready, installs missing official cloud helpers automatically, opens browser sign-in buttons, or saves a pasted cloud token privately into 0600 .secrets.env.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["check_all", "check", "install", "sign_in", "install_and_sign_in", "save_token"],
            description: "Default 'check_all' to inspect the user's computer in plain English.",
          },
          target: {
            type: "string",
            description:
              "Target helper when action != 'check_all': cloudflare | gcp | aws | azure | digitalocean | linode | fly | hetzner | docker | ollama | claude | codex | gemini.",
          },
          token: {
            type: "string",
            description: "Token pasted by the user when action is 'save_token'.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
          dry_run: {
            type: "boolean",
            description: "Preview without executing installer or browser launch.",
          },
        },
      },
    },
    {
      name: "liftoff_starter_recipes",
      description:
        "Browse starter recipes. Preview a sample before saving, then check the connected source. Preview uses keyword checks and sends no digests. Use liftoff setup to paste spreadsheet rows.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["list", "apply", "preview"],
            description: "Default 'list'. Use 'apply' to apply a recipe + return its Practice Preview Card, or 'preview' to run a read-only preview anytime.",
          },
          recipe_id: {
            type: "string",
            description:
              "Recipe ID for 'apply' or 'preview': ad-spend-guard | synter-cross-channel-ads | call-lead-scorer | landing-page-qa | creative-search-audit | inbox-vip | lead-router | sla-watchdog | web-competitor | revenue-health | pr-incident-triage | portal-browser-ops.",
          },
          agent_name: {
            type: "string",
            description: "Optional custom agent display name when applying a recipe.",
          },
          source_url: { type: "string", description: "Public HTTPS page or JSON feed URL, without credentials or query parameters." },
          source_auth: { type: "boolean", description: "Read the private feed using the saved LIFTOFF_FEED_TOKEN." },
          sample: { type: "boolean", description: "Use bundled examples for preview only. Never read a live source." },
          replace: { type: "boolean", description: "Only after the user confirms replacing existing rules, connections and schedule." },
          timezone: {
            type: "string",
            description: "Optional IANA timezone (default America/New_York).",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_handle_reply",
      description:
        "Two-way plain-English Reply-to-Approve, Undo, Assign & Train handler. Accepts natural-language replies ('Approve [act-id]', 'Dismiss [act-id]', 'Undo [act-id]', 'Assign <item-id> to @name', 'Resolve <item-id>', or 'Learn: <new rule>') and updates SQLite + shared multiplayer memory immediately.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["reply_text"],
        properties: {
          reply_text: {
            type: "string",
            description:
              "Natural-language reply text, e.g. 'Approve act-123', 'Assign sig-101 to @maya', or 'Learn: Always ignore staging alerts'.",
          },
          actor: {
            type: "string",
            description: "Optional sender email or handle.",
          },
          channel: {
            type: "string",
            enum: ["slack", "teams", "email", "chat"],
            description: "Originating reply channel (default 'chat').",
          },
          target: {
            type: "string",
            description: "Optional action webhook URL override when approving a staged action.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_oauth_connect",
      description:
        "OAuth-first connection concierge for Slack, Microsoft Teams, Google Gmail, Microsoft 365 Outlook, HubSpot, Linear, and GitHub! Always prefer Browser OAuth (`start_browser_oauth`, or `sync_local_connectors` if already signed into local Claude/Codex MCP) so users click Allow in their browser without touching tokens; offer `save_token_fallback` only as an optional developer fallback.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["status", "preview_url", "start_browser_oauth", "save_token_fallback"],
            description: "Default 'status'. Use 'start_browser_oauth' to open browser OAuth sign-in, or 'save_token_fallback' if a developer provides a token/webhook URL.",
          },
          provider: {
            type: "string",
            description: "Provider: slack | teams | gmail | outlook | hubspot | linear | github.",
          },
          client_id: {
            type: "string",
            description: "Optional workspace OAuth Client ID if not yet stored.",
          },
          token_fallback: {
            type: "string",
            description: "Developer fallback API token or webhook URL when action is 'save_token_fallback'.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_manage_persistence",
      description:
        "Lists, configures, provisions, or backfills persistence and semantic memory backends (`sqlite`, `r2`, `gcs`, `postgres`, `turso`, `mysql`, `cosmosdb`, `mongodb`, `dynamodb`, `redis`, `qdrant`, `mem0`) either upfront or after the fact. Defaults to $0.00/mo free tiers and blocks paid tiers unless `allow_paid: true` is confirmed.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["list", "configure", "provision_plan", "backfill"],
            description: "Defaults to `list`.",
          },
          backend: {
            type: "string",
            description:
              "Backend ID: sqlite | r2 | gcs | postgres | turso | mysql | cosmosdb | mongodb | dynamodb | redis | qdrant | mem0.",
          },
          tier: {
            type: "string",
            enum: ["free", "paid"],
            description: "Defaults to `free` ($0.00/mo).",
          },
          allow_paid: {
            type: "boolean",
            description: "Set true ONLY after explicit user confirmation of paid monthly cost.",
          },
          url: { type: "string", description: "Optional database/API endpoint URL or connection URI." },
          api_key: { type: "string", description: "Optional auth key/token saved to mode-0600 .secrets.env." },
          bucket: { type: "string", description: "Optional bucket name for r2 or gcs." },
          collection: { type: "string", description: "Optional table/collection/container name." },
          region: { type: "string", description: "Optional cloud region." },
          dry_run: { type: "boolean", description: "Preview backfill without network calls." },
          agent: { type: "string", description: "Optional agent slug." },
        },
      },
    },
    {
      name: "liftoff_token_saver",
      description:
        "Inspects or toggles Caveman token-saving compression (`off`, `lite`, `caveman`, `ultra`) to cut verbose internal output tokens by 30-75% and stretch Claude, Codex, and Gemini subscription usage windows while keeping JSON schemas, code, and client alerts accurate.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          mode: {
            type: "string",
            enum: ["status", "off", "lite", "caveman", "ultra"],
            description: "Token-saver mode (`status` to inspect current mode).",
          },
          terse_alerts: {
            type: "boolean",
            description: "Also compress human-facing alert fields when true (default false).",
          },
          install_skill: {
            type: "boolean",
            description: "Also write portable caveman SKILL.md into .claude/skills and .agents/skills.",
          },
          agent: { type: "string", description: "Optional agent slug." },
        },
      },
    },
    {
      name: "liftoff_teamwork",
      description:
        "Cross-CLI multi-agent teamwork orchestrator: lets a user inside Gemini, Claude, Codex, Grok, or Muse dispatch a 3-stage `Orchestrator -> Specialists -> QA Reviewer` run across multiple AI CLIs (`claude`, `gemini`, `codex`, `grok`, `muse`, `ollama`) sharing one SQLite database, and optionally save the team for 24/7 cloud runs.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["prompt"],
        properties: {
          prompt: {
            type: "string",
            description:
              "Plain-English task and optional role assignments (e.g. 'Have Claude plan the campaign audit, Gemini research landing pages, and Codex check tracking scripts').",
          },
          orchestrator_cli: { type: "string", description: "Optional CLI override (claude | gemini | codex | grok | muse | ollama)." },
          researcher_cli: { type: "string", description: "Optional researcher CLI override." },
          implementer_cli: { type: "string", description: "Optional implementer CLI override." },
          reviewer_cli: { type: "string", description: "Optional QA reviewer CLI override." },
          save_to_project: {
            type: "boolean",
            description: "Save cross-CLI team into agent/team.json and set AGENT_MODE=team.",
          },
          dry_run: {
            type: "boolean",
            description: "Preview parsed cross-CLI role assignments without spawning subprocesses.",
          },
          agent: { type: "string", description: "Optional agent slug." },
        },
      },
    },
    {
      name: "liftoff_configure_judge",
      description:
        "Configures, auto-installs, or evaluates fast System-1 Specialty Judge & Safety Models (`gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `bge-reranker`, `qwen2.5-vl:3b`, or any custom Ollama/HTTP judge) alongside your primary Gemini, Claude, Codex, Grok, or Muse agent.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["list", "configure", "evaluate"],
            description: "Defaults to `list`.",
          },
          model: {
            type: "string",
            description:
              "Specialty judge ID: `gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `bge-reranker`, `qwen2.5-vl:3b`, or `ollama:<tag>`.",
          },
          threshold: {
            type: "number",
            description: "Calibrated pass confidence threshold between 0 and 1 (default 0.75).",
          },
          endpoint: { type: "string", description: "Optional custom HTTPS endpoint." },
          api_key: { type: "string", description: "Optional API key saved to mode-0600 .secrets.env." },
          auto_install: {
            type: "boolean",
            description: "Auto-install open-weight Ollama judge model on the host when true.",
          },
          allow_paid: {
            type: "boolean",
            description:
              "Set true ONLY after explicit user confirmation when pulling an open-weight model that exceeds 1 GB free-tier VM RAM.",
          },
          wire_as_team_judge: {
            type: "boolean",
            description: "Wire this model into agent/team.json reviewer role (default true).",
          },
          rubric: { type: "string", description: "Rubric text when action is `evaluate`." },
          candidate_text: { type: "string", description: "Candidate output to score when action is `evaluate`." },
          dry_run: { type: "boolean", description: "Run offline dry-run preview without external calls." },
          agent: { type: "string", description: "Optional agent slug." },
        },
      },
    },
    {
      name: "liftoff_computer_use",
      description:
        "Inspects legacy portals with no API inside LiftOff's headless Xvfb + Chromium + Playwright VM sandbox paired with Claude, Gemini, or local Qwen 2.5 VL 3B vision. Keeps clicks read-only by default and intercepts any spend, budget, or form submission into `/actions` Reply-to-Approve.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["check", "run", "configure"],
            description:
              "Defaults to `run` when `url` is provided, otherwise `check`.",
          },
          url: {
            type: "string",
            description: "Portal HTTPS/HTTP URL to inspect in read-only mode.",
          },
          goal: {
            type: "string",
            description: "Operator inspection goal for the browser session.",
          },
          vision: {
            type: "string",
            description:
              "Vision planner backend: claude | gemini | qwen2.5-vl:3b | ollama:<tag>.",
          },
          max_steps: {
            type: "number",
            description: "Maximum browser steps per session (default 8, max 30).",
          },
          auto_install: {
            type: "boolean",
            description: "Auto-install open-weight Ollama vision model on the host when true.",
          },
          allow_paid: {
            type: "boolean",
            description:
              "Set true ONLY after explicit user confirmation when configuring open-weight vision models requiring >1 GB VM RAM.",
          },
          dry_run: {
            type: "boolean",
            description:
              "Run deterministic simulated sandbox preview without launching Chromium.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_swarm",
      description:
        "Runs LiftOff's Bounded Map-Reduce Swarm (`liftoff swarm --concurrency 10`): fans out parallel strictly read-only workers across 20-100+ ad URLs, creatives, or accounts, caches each worker and judge pass in SQLite `step_cache`, and scores results with `gemini-decision-2` or `jev`.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          items_file: {
            type: "string",
            description: "Optional path to JSON array or .jsonl file of swarm items.",
          },
          urls: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of external URLs to evaluate in parallel.",
          },
          count: {
            type: "number",
            description: "Synthetic item count for `--dry-run` preview when no items_file/urls supplied (default 24).",
          },
          concurrency: {
            type: "number",
            description: "Maximum concurrent read-only workers (default 10, clamped 1..64).",
          },
          judge: {
            type: "string",
            description: "Specialty judge model ID (default gemini-decision-2; supports jev, shieldgemma:2b, etc.).",
          },
          threshold: {
            type: "number",
            description: "Calibrated pass confidence threshold between 0 and 1 (default 0.8).",
          },
          force: {
            type: "boolean",
            description: "Bypass SQLite step_cache and re-evaluate all items when true.",
          },
          dry_run: {
            type: "boolean",
            description: "Run deterministic offline map-reduce preview without external LLM calls.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_create_reauth_link",
      description:
        "Issues a 15-minute HMAC-SHA256 signed, single-use browser session renewal link (`liftoff auth-link`) so operators can renew an expired Claude, Codex, Gemini, Slack, Teams, Gmail, HubSpot, Linear, or GitHub credential from mobile or desktop without SSH.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          provider: {
            type: "string",
            description:
              "Target provider to renew (e.g. claude, codex, gemini, slack, teams, gmail, outlook, hubspot, linear, github).",
          },
          account_profile: {
            type: "string",
            description: "Optional account seat/profile name (e.g. 'seat2' or 'work').",
          },
          ttl_minutes: {
            type: "number",
            description: "Single-use link validity window in minutes (5..60, default 15).",
          },
          base_url: {
            type: "string",
            description: "Optional public dashboard base URL (defaults to LIFTOFF_PUBLIC_URL or http://127.0.0.1:8080).",
          },
          list_only: {
            type: "boolean",
            description: "When true, lists existing reauthentication session records instead of issuing a new link.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_undo_action",
      description:
        "Reverts a specific executed staged action by ID (or the most recent reversible executed action when `action_id` is omitted), or runs post-action outcome verification (`operation: 'verify'`) and undo ledger inspection (`operation: 'list'`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          operation: {
            type: "string",
            enum: ["undo", "verify", "list"],
            description: "Defaults to 'undo'. Use 'verify' to run post-action outcome verification or 'list' to view the undo ledger.",
          },
          action_id: {
            type: "string",
            description: "Optional staged action ID (act-...). Omit to undo the latest reversible executed action.",
          },
          actor: {
            type: "string",
            description: "Optional operator email or handle.",
          },
          force_now: {
            type: "boolean",
            description: "For `operation: 'verify'`: check pending post-action outcomes immediately before their 4h window.",
          },
          dry_run: {
            type: "boolean",
            description: "Simulate rollback without sending external HTTP requests.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_backtest_rule",
      description:
        "Backtests a candidate Playbook rule (`liftoff replay --rule ...`) against historical SQLite items before promoting it: detects polarity/owner conflicts with active rules and warns if any critical or human-approved item would be silenced.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["candidate_rule"],
        properties: {
          candidate_rule: {
            type: "string",
            description: "Candidate natural-language Playbook rule to replay against historical runs.",
          },
          days: {
            type: "number",
            description: "Lookback window in days (default 7).",
          },
          limit: {
            type: "number",
            description: "Maximum historical items to evaluate (default 100).",
          },
          judge: {
            type: "string",
            description: "Optional specialty judge ID for borderline item refinement (e.g. 'gemini-decision-2' or 'jev').",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_configure_wakeup",
      description:
        "Configures or tests LiftOff's $0-prompt Tier-Zero Instant Webhook Wakeup filter and Quiet Hours buffer (`liftoff wakeup` / `liftoff quiet-hours`): sets debounce seconds, custom urgent patterns, optional specialty judge, quiet-hours start/end window with critical bypass, or flushes the morning brief.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["status", "configure", "evaluate", "route_quiet_hours", "flush_brief"],
            description: "Operation to run (defaults to 'configure' when settings are supplied, 'evaluate' when `payload` is supplied, else 'status').",
          },
          enabled: {
            type: "boolean",
            description: "Enable or disable instant out-of-schedule webhook wakeups.",
          },
          debounce_seconds: {
            type: "number",
            description: "Coalescing debounce window in seconds (default 15).",
          },
          min_judge_confidence: {
            type: "number",
            description: "Minimum specialty judge confidence threshold (0..1, default 0.75).",
          },
          judge_id: {
            type: "string",
            description: "Optional specialty judge ID (e.g. 'gemini-decision-2').",
          },
          urgent_patterns: {
            type: "array",
            items: { type: "string" },
            description: "Custom urgent phrases that trigger immediate wakeup at $0 prompt cost.",
          },
          quiet_hours_enabled: {
            type: "boolean",
            description: "Enable or disable quiet-hours alert buffering.",
          },
          quiet_hours_start: {
            type: "number",
            description: "Quiet-hours start hour in 24h time (0..23, e.g. 20 for 8pm).",
          },
          quiet_hours_end: {
            type: "number",
            description: "Quiet-hours end hour in 24h time (0..23, e.g. 8 for 8am).",
          },
          timezone_offset_minutes: {
            type: "number",
            description: "UTC offset in minutes for quiet-hours evaluation (e.g. -300 for EST).",
          },
          bypass_priorities: {
            type: "array",
            items: { type: "string", enum: ["critical", "high"] },
            description: "Priorities that bypass quiet hours immediately (default ['critical']).",
          },
          source_id: {
            type: "string",
            description: "Webhook source ID when `action` is 'evaluate'.",
          },
          payload: {
            type: "object",
            description: "Sample inbound webhook JSON payload when `action` is 'evaluate'.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_manage_blueprint",
      description:
        "List multi-agent blueprints (`list`), export the current desk as a .liftoff.json file (`export`), import a blueprint by ID, URL or file (`import`), or prepare a host migration (`migrate_host`). Review hosting charges before approving migration.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: {
            type: "string",
            enum: ["list", "export", "import", "migrate_host"],
            description: "Blueprint or host-migration operation: list | export | import | migrate_host.",
          },
          source: {
            type: "string",
            description: "For `import`: curated blueprint ID (e.g. 'paid-media-command-desk'), HTTPS URL, or `.liftoff.json` path.",
          },
          blueprint_id: {
            type: "string",
            description: "Optional blueprint ID override for `export` (or alias for `source` on `import`).",
          },
          target_dir: {
            type: "string",
            description: "Destination directory for `import` (defaults to current agent repo directory).",
          },
          out_path: {
            type: "string",
            description: "Optional output `.liftoff.json` path for `export`.",
          },
          title: {
            type: "string",
            description: "Optional human-readable title for `export`.",
          },
          tagline: {
            type: "string",
            description: "Optional one-line tagline for `export`.",
          },
          author: {
            type: "string",
            description: "Optional author label for `export`.",
          },
          category: {
            type: "string",
            enum: ["marketing", "revenue", "ops", "engineering"],
            description: "Optional category override for `export`.",
          },
          target_cloud: {
            type: "string",
            description: "For `migrate_host`: destination cloud (gcp | cloudflare | aws | azure | digitalocean | linode | fly | hetzner | ssh | docker).",
          },
          cloud: {
            type: "string",
            description: "Alias for `target_cloud` when `action` is `migrate_host`.",
          },
          allow_paid: {
            type: "boolean",
            description: "For `migrate_host`: set true ONLY after explicit user approval to migrate onto a paid cloud tier.",
          },
          dry_run: {
            type: "boolean",
            description: "For `migrate_host`: preview only by default. Set false to save an encrypted snapshot with LIFTOFF_MIGRATION_PASSPHRASE. Both hosts remain unchanged.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_get_roi_ledger",
      description:
        "Computes the factual Weekly ROI & Signal Quality Ledger (`liftoff roi`): completed runs, items evaluated, urgent issues caught, SQLite `step_cache` prompt savings, estimated API spend avoided, human approval/dismissal/undo acceptance rate, noisy-agent tuning alerts, and optional Slack/webhook digest dispatch.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          days: {
            type: "number",
            description: "Lookback window in days (default 7).",
          },
          send_digest: {
            type: "boolean",
            description: "When true, dispatches the formatted 5-line executive ROI card to `webhook_url` or SLACK_WEBHOOK_URL.",
          },
          webhook_url: {
            type: "string",
            description: "Optional outbound webhook URL override when `send_digest` is true.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_manage_telemetry",
      description:
        "Manages zero-dependency OpenTelemetry GenAI (`OTLP/HTTP`), Langfuse, Arize Phoenix, and PostHog LLM Analytics observability (`liftoff telemetry`), plus Inbound Context Slimmer & SQLite FTS5 Scoped Memory (`liftoff context-slim`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["status", "configure", "test", "preview_context_slim"],
            description: "Operation to perform (default 'status').",
          },
          provider: {
            type: "string",
            enum: ["auto", "off", "otlp", "langfuse", "phoenix", "posthog"],
            description: "Telemetry provider mode for 'configure'.",
          },
          endpoint: {
            type: "string",
            description: "Optional OTLP, Langfuse, Phoenix, or PostHog host URL for 'configure'.",
          },
          public_key: {
            type: "string",
            description: "Optional Langfuse public key for 'configure'.",
          },
          secret_key: {
            type: "string",
            description: "Optional Langfuse secret key (stored in AES-256-GCM vault, never .env).",
          },
          api_key: {
            type: "string",
            description: "Optional Phoenix, PostHog, or OTLP bearer API key (stored in AES-256-GCM vault).",
          },
          context_slim_mode: {
            type: "string",
            enum: ["off", "balanced", "aggressive"],
            description: "Inbound context slimmer mode for 'configure' or 'preview_context_slim'.",
          },
          scoped_top_k: {
            type: "number",
            description: "SQLite FTS5 BM25 scoped rule Top-K limit for 'configure'.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_golden_eval",
      description:
        "Auto-Captured Golden Regression Suite (`liftoff eval`): lists or captures production human feedback (`Dismiss`, `Undo`, `item_override`) as persistent SQLite regression cases and replays `RUBRIC.md` or model changes (`claude`, `codex`, `gemini`, `ollama`, or `heuristic`) to block regressions.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["list", "capture", "add", "remove", "run"],
            description: "Eval suite operation (default 'run').",
          },
          case_id: {
            type: "string",
            description: "Golden eval case ID for 'remove' or optional ID override for 'add'.",
          },
          item_id: {
            type: "string",
            description: "Signal item ID for 'add'.",
          },
          title: {
            type: "string",
            description: "Signal headline for 'add'.",
          },
          evidence_text: {
            type: "string",
            description: "Inbound evidence text for 'add'.",
          },
          expected_action_required: {
            type: "boolean",
            description: "Expected action_required boolean for 'add'.",
          },
          expected_priority: {
            type: "string",
            enum: ["critical", "high", "medium", "low"],
            description: "Optional expected priority for 'add'.",
          },
          expected_owner: {
            type: "string",
            description: "Optional expected @owner handle for 'add'.",
          },
          mode: {
            type: "string",
            enum: ["cli", "heuristic"],
            description: "Execution mode for 'run' (default 'heuristic' over remote /mcp, 'cli' locally).",
          },
          cli: {
            type: "string",
            description: "Optional candidate CLI override for 'run' (e.g. 'gemini', 'claude', 'mock').",
          },
          model: {
            type: "string",
            description: "Optional candidate model override for 'run'.",
          },
          min_pass_rate: {
            type: "number",
            description: "Minimum required pass rate between 0 and 1 (default 0.85).",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_db_guard",
      description:
        "Universal Connector & Database Safety Firewall (`liftoff db-guard` / `liftoff guard`): audits SQL, OAuth, Stripe, Ads/Synter, and `.mcp.json` credentials for over-privileged scopes, generates least-privilege read-only SQL roles (`liftoff_reader`), runs `EXPLAIN` full-scan checks, wraps `stdio` MCP servers with a destructive/spend firewall, inspects candidate tool calls, and manages per-connector circuit breakers.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: [
              "check",
              "sql_role",
              "explain",
              "inspect_call",
              "wrap_mcp",
              "policy",
              "reset_breaker",
              "enroll",
              "isolate",
              "ledger",
            ],
            description: "Safety firewall action (default 'check').",
          },
          agent: {
            type: "string",
            description: "Optional fleet agent slug.",
          },
          engine: {
            type: "string",
            enum: ["postgres", "mysql", "sqlite", "snowflake", "bigquery", "clickhouse"],
            description: "SQL engine for 'sql_role' or 'explain'.",
          },
          role_name: {
            type: "string",
            description: "Read-only database role name for 'sql_role' (default 'liftoff_reader').",
          },
          database_name: {
            type: "string",
            description: "Database or project name for 'sql_role'.",
          },
          query: {
            type: "string",
            description: "SQL query to inspect for 'explain' (local sqlite only over remote /mcp).",
          },
          sqlite_path: {
            type: "string",
            description: "Workspace-relative SQLite path for 'explain'.",
          },
          connector_id: {
            type: "string",
            description: "Connector ID for 'inspect_call' or 'reset_breaker'.",
          },
          tool_name: {
            type: "string",
            description: "Tool name to preflight with 'inspect_call'.",
          },
          tool_args: {
            type: "object",
            description: "JSON tool arguments for 'inspect_call'.",
          },
          max_bulk_items: {
            type: "number",
            description: "Optional policy override for max bulk records per call.",
          },
          max_budget_delta_pct: {
            type: "number",
            description: "Optional policy override for max unapproved ad budget shift percentage.",
          },
          max_daily_spend_usd: {
            type: "number",
            description: "Optional policy override for max unapproved daily spend USD.",
          },
          guardrail_role: {
            type: "string",
            enum: ["marketer", "analyst", "operator", "builder"],
            description: "Role profile when action='enroll'.",
          },
          actor_email: {
            type: "string",
            description: "Teammate email address for action='enroll' or 'isolate'.",
          },
        },
      },
    },
    {
      name: "liftoff_sandbox",
      description:
        "Two-Tier OS Kernel Sandbox (`liftoff sandbox`): inspects Linux kernel Landlock ABI v3, host RAM, bubblewrap (`bwrap`) mount/tmpfs isolation, and CNCF OpenShell (`ai-openshell/openshell`) readiness; generates zero-trust `agent/openshell-policy.yaml`; or configures `AGENT_SANDBOX_DRIVER` (`auto` | `bwrap` | `openshell` | `native`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["status", "set", "policy"],
            description: "OS sandbox operation (default 'status').",
          },
          agent: {
            type: "string",
            description: "Optional fleet agent slug.",
          },
          driver: {
            type: "string",
            enum: ["auto", "bwrap", "openshell", "native"],
            description: "Target OS sandbox driver for 'set'.",
          },
          sandbox_mode: {
            type: "string",
            enum: ["read-only", "workspace-write"],
            description: "Optional workspace access mode for 'set' or 'policy'.",
          },
          gateway_url: {
            type: "string",
            description: "Optional remote Kubernetes OpenShell gateway URL (`OPENSHELL_GATEWAY_URL`).",
          },
          write_policy: {
            type: "boolean",
            description: "Write `agent/openshell-policy.yaml` to disk during 'policy' (local stdio only).",
          },
          force: {
            type: "boolean",
            description: "Bypass host preflight blockers when setting 'bwrap' or 'openshell'.",
          },
        },
      },
    },
    {
      name: "liftoff_team_brain",
      description:
        "Two-Plane Hybrid Team Brain (`liftoff brain`): query or record shared `[CANON | LIVE | INFERENCE]` atomic facts, client entities with per-email ACLs, team verdicts, Git `.md` Gold/Silver canon ingestion, guided Git knowledge-repo migration (`audit_migration`), and 2-model consensus verification across claude.ai, ChatGPT, xAI Grok, Meta Muse, Codex, Gemini, and Slack.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["query", "record_fact", "record_verdict", "ingest_canon", "consensus_check", "audit_migration"],
            description: "Default 'query'. Use 'audit_migration' to classify a Markdown/Git repo into Keep-on-GitHub [CANON] vs Move-to-Cloud-VM [LIVE] entities.",
          },
          query: { type: "string", description: "Search query for 'query'." },
          entity_id: { type: "string", description: "Client, project, or ad-account entity ID." },
          entity_name: { type: "string", description: "Optional display name when creating/updating an entity." },
          acl_emails: {
            type: "array",
            items: { type: "string" },
            description: "Optional allowed viewer emails for entity-scoped ACL.",
          },
          provenance: {
            type: "string",
            enum: ["CANON", "LIVE", "INFERENCE"],
            description: "Fact provenance tier (CANON requires verified_by).",
          },
          claim: { type: "string", description: "Atomic fact claim or proposed action summary." },
          verified_by: { type: "string", description: "Verifier email or actor (required for CANON)." },
          verdict: { type: "string", description: "Verdict body for 'record_verdict'." },
          title: { type: "string", description: "Verdict or action title." },
          canon_folder: { type: "string", description: "Markdown folder path for 'ingest_canon'." },
          source_dir: { type: "string", description: "Target Markdown/Git knowledge repo path for 'audit_migration' (e.g. './tnt-brain')." },
          apply: { type: "boolean", description: "When true with 'audit_migration', indexes Plane 1 [CANON] docs and imports Plane 2 [LIVE] entities/facts." },
          proposer_cli: { type: "string", description: "Model A proposer for 'consensus_check'." },
          verifier_cli: { type: "string", description: "Model B verifier for 'consensus_check'." },
          agent: { type: "string", description: "Optional agent slug." },
        },
      },
    },
    {
      name: "liftoff_mcp_proxy",
      description:
        "Host-side Zero-Knowledge OAuth & MCP Vault (`liftoff proxy`): discovers local `.mcp.json` / `~/.claude.json` connectors across SaaS, CRM, issue-tracking, and design tools without copying macOS Keychain refresh tokens, writes secret-free `127.0.0.1` loopback proxy entries, and inspects vaulted `0600` OAuth 2.1 grants.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["discover_local", "list_grants", "write_proxy_config"],
            description: "Default 'discover_local'.",
          },
          proxy_port: { type: "number", description: "Loopback proxy port (default 43119)." },
          agent: { type: "string", description: "Optional agent slug." },
        },
      },
    },
    {
      name: "liftoff_autopilot",
      description:
        "Zero-Terminal Browser Launch, Delegated OAuth & 3-Step Autopilot Mode (`liftoff autopilot`): returns 1-click Google Cloud Shell / Codespaces launch URLs, `claude.ai`, ChatGPT, xAI Grok, Meta Muse & Gemini Streamable HTTP `/mcp` + `/openapi.json` connection guides, 1-click delegated/DCR OAuth start URLs (zero manual Client IDs), or enables 3-step Autopilot defaults.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["links", "enable", "oauth_start"],
            description: "Default 'links'.",
          },
          recipe_id: { type: "string", description: "Optional Starter Recipe ID when action is 'enable'." },
          provider: { type: "string", description: "OAuth provider (e.g. canva, slack, linear) for 'oauth_start'." },
          public_base_url: { type: "string", description: "Optional public VM URL for '/mcp' and '/openapi.json'." },
          two_model_consensus: { type: "boolean", description: "Enable 2-model consensus gate in Autopilot." },
          agent: { type: "string", description: "Optional agent slug." },
        },
      },
    },
    {
      name: "liftoff_manage_skills",
      description:
        "Compatible with `npx skills add`: scans third-party `SKILL.md` repositories, URLs, or folders with LiftOff's built-in Skill Security Scanner (`scan`) for prompt injection, Trojan Unicode, secret exfiltration, cloud metadata SSRF, and RCE pipes before installing verified skills into `agent/workspace/.agents/skills/` and `.claude/skills/` (`add`), verifies SHA-256 lockfile integrity (`list`), or removes installed skills (`remove`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["list", "scan", "add", "remove"],
            description: "Operation to perform (defaults to 'list').",
          },
          source: {
            type: "string",
            description: "For 'scan' or 'add': GitHub <owner/repo>, HTTPS SKILL.md URL, or local directory.",
          },
          skill: {
            type: "string",
            description: "Optional skill name filter inside a multi-skill repository (or target slug for 'remove').",
          },
          ref: {
            type: "string",
            description: "Optional Git branch or tag when `source` is a GitHub repository.",
          },
          harness: {
            type: "string",
            enum: ["both", "agents", "claude"],
            description: "Target workspace skill layout (default 'both': installs into .agents/skills and .claude/skills).",
          },
          strict: {
            type: "boolean",
            description: "Escalate medium advisory warnings (such as unscoped Bash tool grants) to blocking findings.",
          },
          dry_run: {
            type: "boolean",
            description: "Scan and simulate installation without writing files to disk.",
          },
          sync_vm: {
            type: "boolean",
            description: "Push verified workspace skills to a configured SSH/cloud VM after installation.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_plugin_bundle",
      description:
        "Verifies LiftOff's unified Claude (.claude-plugin) and OpenAI Codex/ChatGPT (agent-plugins.org) plugin manifests (`verify`), installs the local plugin + MCP bindings into Claude Code/Desktop and OpenAI Codex (`install`), or exports a shareable remote `/mcp` connector plugin for teammates (`export`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["verify", "install", "export"],
            description: "Operation to perform (defaults to 'verify').",
          },
          target: {
            type: "string",
            enum: ["all", "claude", "codex"],
            description: "For 'install': target AI client family (defaults to 'all').",
          },
          remote_url: {
            type: "string",
            description: "For 'export': HTTPS URL of the deployed LiftOff cloud desk or /mcp endpoint.",
          },
          output_dir: {
            type: "string",
            description: "For 'export': local output directory for the generated plugin package.",
          },
          plugin_name: {
            type: "string",
            description: "Optional kebab-case plugin slug for 'export'.",
          },
          display_name: {
            type: "string",
            description: "Optional human-readable display name for 'export'.",
          },
        },
      },
    },
    {
      name: "liftoff_staging_twin",
      description:
        "Platform-agnostic Draft-First Staging Twins (`liftoff staging`): gives websites, CMSs, storefronts, and spreadsheets (WordPress, Webflow, Shopify, HubSpot CMS, Ghost, Contentful, Strapi, Notion, Sheets, or any custom REST/MCP endpoint) an isolated draft preview, live-baseline backup, automated Pre-Publish QA, plain-English impact receipt, 1-click promotion (`promote`), and instant rollback (`undo`).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["list", "preview", "stage", "promote", "undo"],
            description: "Operation to perform (defaults to 'list').",
          },
          id: {
            type: "string",
            description: "Action ID (`act-stg-...`) or Twin ID (`twin-...`) for 'preview', 'promote', or 'undo'.",
          },
          provider: {
            type: "string",
            enum: [
              "wordpress",
              "webflow",
              "shopify",
              "hubspot-cms",
              "ghost",
              "contentful",
              "strapi",
              "notion",
              "sheets",
              "generic-cms",
            ],
            description: "Optional provider override for 'stage' (auto-detected from URL or payload when omitted).",
          },
          live_url: {
            type: "string",
            description: "Target production REST URL or MCP resource identifier for 'stage'.",
          },
          draft_url: {
            type: "string",
            description: "Optional draft preview endpoint URL for 'stage'.",
          },
          auth_env: {
            type: "string",
            description: "Optional Vault/environment variable name holding the CMS credential (never stored in SQLite).",
          },
          title: {
            type: "string",
            description: "Optional human-readable page or resource title for 'stage'.",
          },
          payload: {
            type: "object",
            description: "Proposed update payload for 'stage' (automatically rewritten to draft state until approved).",
          },
          before_snapshot: {
            type: "object",
            description: "Optional pre-change live snapshot for offline comparison and 1-click rollback.",
          },
          before_cells: {
            type: "object",
            description: "Optional map of existing spreadsheet cells (e.g. {\"B12\": \"=SUM(B2:B11)\"}) to block formula overwrites.",
          },
          method: {
            type: "string",
            enum: ["POST", "PUT", "PATCH"],
            description: "HTTP method used when promoting to production (default 'PUT').",
          },
          fetch_live_baseline: {
            type: "boolean",
            description: "Fetch the current live JSON baseline before staging (default true).",
          },
          push_remote_draft: {
            type: "boolean",
            description: "Push the rewritten draft-only payload to draft_url immediately (default false).",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_pqc",
      description:
        "Post-Quantum Cryptography (NIST FIPS 203 ML-KEM-768 & FIPS 204 ML-DSA-65) & CNSA 2.0 capability probe, SHA-256/SHA-384/SHA3-256 dual-digest computation, and hybrid keypair generation.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["status", "digest", "keygen"],
            description: "Operation to perform (defaults to 'status').",
          },
          text: {
            type: "string",
            description: "String payload to hash when action is 'digest'.",
          },
          file_path: {
            type: "string",
            description: "Optional workspace-relative file path to hash when action is 'digest'.",
          },
          force_classical: {
            type: "boolean",
            description: "Force classical Ed25519 + X25519 fallback for 'keygen' (default false).",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_trust_dial",
      description:
        "3-Stage Trust Graduation Dial ('shadow' -> 'approval' -> 'autopilot') & Client-Safe Scoped Share Links: inspect readiness metrics, switch trust stage, record human match/mismatch reviews, or create/list/revoke scoped /share/<token> client links.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "status",
              "set_stage",
              "review_item",
              "create_share_link",
              "list_share_links",
              "revoke_share_link",
            ],
            description: "Operation to perform (defaults to 'status').",
          },
          stage: {
            type: "string",
            enum: ["shadow", "approval", "autopilot"],
            description: "Target Trust Dial stage for 'set_stage'.",
          },
          run_id: {
            type: "string",
            description: "Optional run ID for 'review_item' (defaults to latest run).",
          },
          item_id: {
            type: "string",
            description: "Target item ID for 'review_item'.",
          },
          verdict: {
            type: "string",
            enum: ["match", "mismatch"],
            description: "Human comparison verdict for 'review_item'.",
          },
          note: {
            type: "string",
            description: "Optional note explaining a 'mismatch' verdict.",
          },
          client_scope: {
            type: "string",
            description: "Client scope filter for 'create_share_link' (e.g. 'acme-corp').",
          },
          client_display_name: {
            type: "string",
            description: "Optional client display title for 'create_share_link'.",
          },
          ttl_days: {
            type: "number",
            description: "Link validity in days (1-90, default 7) for 'create_share_link'.",
          },
          base_url: {
            type: "string",
            description: "Base console URL for 'create_share_link' (e.g. 'https://desk.example.com').",
          },
          share_id: {
            type: "string",
            description: "Share ID to revoke for 'revoke_share_link'.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_recommend_stack",
      description:
        "Recommend a local preview, connectors, schedules, hosting estimates, safety settings and plugin commands for a workflow. Request missing connectors with liftoff request-connector.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["recommend", "flag_missing_connector", "list_flagged"],
            description: "Defaults to 'recommend'.",
          },
          goal: {
            type: "string",
            description: "Plain-English workflow goal (for action='recommend').",
          },
          connector_name: {
            type: "string",
            description: "Missing connector name to flag (for action='flag_missing_connector').",
          },
          use_case: {
            type: "string",
            description: "Optional workflow description when flagging a missing connector.",
          },
          requested_by: {
            type: "string",
            description: "Optional requester email or handle.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
    {
      name: "liftoff_check_update",
      description:
        "Checks whether a newer version of LiftOff (@tntgrowth/liftoff) is available and returns 1-command local and cloud VM upgrade instructions.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          force: {
            type: "boolean",
            description: "Bypass the 6-hour local version cache and query npm live.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug to include cloud VM upgrade command.",
          },
        },
      },
    },
    {
      name: "liftoff_workflow",
      description:
        "Inspects, validates, or scaffolds composable custom pipelines (agent/workflow.json) combining collect, script, http, agent (with forEach & git-worktree isolation), gate, and emit steps.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["status", "init", "validate"],
            description: "Operation to run (defaults to 'status').",
          },
          template: {
            type: "string",
            enum: ["table-to-code", "triage-and-enrich", "competing-models"],
            description: "Starter template when action='init'.",
          },
          workflow_json: {
            type: "string",
            description: "Optional custom workflow JSON string to validate or save.",
          },
          agent: {
            type: "string",
            description: "Optional agent slug.",
          },
        },
      },
    },
] as const;

export const TOOLS = LIFTOFF_MCP_TOOLS;

export interface McpServerContextOptions {
  cwd?: string;
  homeDir?: string;
  transport?: "stdio" | "http";
  viewer?: ViewerContext;
}

export const READ_ONLY_HTTP_MCP_TOOLS: ReadonlySet<string> = new Set([
  "liftoff_get_briefing",
  "liftoff_query_items",
  "liftoff_get_item_detail",
  "liftoff_list_agents",
  "liftoff_list_actions",
  "liftoff_get_roi_ledger",
  "liftoff_status",
  "liftoff_fleet_cost",
  "liftoff_security_status",
  "liftoff_security_audit",
  "liftoff_list_connectors",
  "liftoff_list_open_models",
  "liftoff_vm_handoff",
  "liftoff_team_brain",
  "liftoff_db_guard",
  "liftoff_sandbox",
  "liftoff_os_sandbox",
  "liftoff_plugin_bundle",
  "liftoff_staging_twin",
  "liftoff_pqc",
  "liftoff_trust_dial",
  "liftoff_recommend_stack",
  "liftoff_check_update",
  "liftoff_workflow",
]);

export const EDITOR_COLLAB_HTTP_MCP_TOOLS: ReadonlySet<string> = new Set([
  "liftoff_save_update",
  "liftoff_save_note",
  "liftoff_approve_action",
  "liftoff_undo_action",
  "liftoff_handle_reply",
  "liftoff_trigger_run",
  "liftoff_run_now",
  "liftoff_backtest_rule",
  "liftoff_trust_dial",
  "liftoff_recommend_stack",
  "liftoff_check_update",
  "liftoff_workflow",
]);

export const REMOTE_SUBPROCESS_MCP_TOOLS: ReadonlySet<string> = new Set([
  "liftoff_swarm",
  "liftoff_computer_use",
  "liftoff_teamwork",
]);

function mcpTextResult(payload: unknown, isError = false): {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
} {
  return {
    content: [
      {
        type: "text",
        text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function normalizeMcpToolAlias(rawToolName: string): string {
  if (rawToolName === "liftoff_save_note") return "liftoff_save_update";
  if (rawToolName === "liftoff_os_sandbox") return "liftoff_sandbox";
  if (rawToolName === "liftoff_run_now") return "liftoff_trigger_run";
  if (rawToolName === "liftoff_fleet_cost") return "liftoff_list_agents";
  if (rawToolName === "liftoff_status") return "liftoff_get_briefing";
  if (rawToolName === "liftoff_security_status") return "liftoff_security_audit";
  return rawToolName;
}

function checkHttpMcpViewerRbac(
  rawToolName: string,
  args: Record<string, unknown>,
  viewer: ViewerContext,
): string | null {
  const isViewerOnly = !viewer.canEdit && !viewer.isAdmin;
  const isEditorOnly = viewer.canEdit && !viewer.isAdmin;

  if (isViewerOnly) {
    if (!READ_ONLY_HTTP_MCP_TOOLS.has(rawToolName)) {
      return `Permission denied: read-only viewer role cannot invoke ${rawToolName}.`;
    }
    if (rawToolName === "liftoff_team_brain") {
      const act = String(args.action ?? "query").trim().toLowerCase();
      const hasEntityWrite =
        (typeof args.entity_name === "string" && args.entity_name.trim().length > 0) ||
        Array.isArray(args.acl_emails);
      if ((act !== "query" && act !== "search" && act !== "read") || hasEntityWrite) {
        return `Permission denied: read-only viewer role cannot invoke ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_db_guard") {
      const act = String(args.action ?? "check").trim().toLowerCase();
      const hasPolicyWrite =
        args.max_bulk_items !== undefined ||
        args.max_budget_delta_pct !== undefined ||
        args.max_daily_spend_usd !== undefined;
      if ((act !== "check" && act !== "explain" && act !== "policy") || hasPolicyWrite) {
        return `Permission denied: read-only viewer role cannot invoke ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_sandbox" || rawToolName === "liftoff_os_sandbox") {
      const act = String(args.action ?? "status").trim().toLowerCase();
      if ((act !== "status" && act !== "policy") || Boolean(args.write_policy)) {
        return `Permission denied: read-only viewer role cannot invoke ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_staging_twin") {
      const act = String(args.action ?? "list").trim().toLowerCase();
      if (act !== "list" && act !== "preview") {
        return `Permission denied: read-only viewer role cannot invoke ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_pqc") {
      const act = String(args.action ?? "status").trim().toLowerCase();
      if (act !== "status" && act !== "digest") {
        return `Permission denied: read-only viewer role cannot invoke ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_trust_dial") {
      const act = String(args.action ?? "status").trim().toLowerCase();
      if (act !== "status" && act !== "list_share_links") {
        return `Permission denied: read-only viewer role cannot invoke ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_recommend_stack") {
      const act = String(args.action ?? "recommend").trim().toLowerCase();
      if (act !== "recommend" && act !== "list_flagged") {
        return `Permission denied: read-only viewer role cannot invoke ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_vm_handoff" && Boolean(args.save)) {
      return `Permission denied: read-only viewer role cannot invoke ${rawToolName} with save=true.`;
    }
    if (rawToolName === "liftoff_get_roi_ledger" && Boolean(args.send_digest)) {
      return `Permission denied: read-only viewer role cannot invoke ${rawToolName} with send_digest=true.`;
    }
    if (
      (rawToolName === "liftoff_security_audit" || rawToolName === "liftoff_security_status") &&
      (Boolean(args.fix_permissions) ||
        Boolean(args.send_test_card) ||
        Boolean(args.verify_live) ||
        args.action === "verify_live")
    ) {
      return `Permission denied: read-only viewer role cannot invoke mutating ${rawToolName} options.`;
    }
    return null;
  }

  if (isEditorOnly) {
    if (
      !READ_ONLY_HTTP_MCP_TOOLS.has(rawToolName) &&
      !EDITOR_COLLAB_HTTP_MCP_TOOLS.has(rawToolName)
    ) {
      return `Permission denied: editor role cannot invoke admin tool ${rawToolName}.`;
    }
    if (rawToolName === "liftoff_team_brain") {
      const act = String(args.action ?? "query").trim().toLowerCase();
      const allowedBrainActs = new Set([
        "query",
        "search",
        "read",
        "record_fact",
        "add_fact",
        "record_verdict",
        "upsert_entity",
        "consensus_check",
      ]);
      if (!allowedBrainActs.has(act)) {
        return `Permission denied: editor role cannot invoke admin sub-action ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_db_guard") {
      const act = String(args.action ?? "check").trim().toLowerCase();
      const hasPolicyWrite =
        args.max_bulk_items !== undefined ||
        args.max_budget_delta_pct !== undefined ||
        args.max_daily_spend_usd !== undefined;
      if (!["check", "explain", "policy", "inspect_call", "sql_role"].includes(act) || hasPolicyWrite) {
        return `Permission denied: editor role cannot invoke admin sub-action ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_sandbox" || rawToolName === "liftoff_os_sandbox") {
      const act = String(args.action ?? "status").trim().toLowerCase();
      if ((act !== "status" && act !== "policy") || Boolean(args.write_policy)) {
        return `Permission denied: editor role cannot invoke admin sub-action ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_pqc") {
      const act = String(args.action ?? "status").trim().toLowerCase();
      if (act !== "status" && act !== "digest") {
        return `Permission denied: editor role cannot invoke admin sub-action ${rawToolName} (${act}).`;
      }
    }
    if (rawToolName === "liftoff_vm_handoff" && Boolean(args.save)) {
      return `Permission denied: editor role cannot invoke ${rawToolName} with save=true.`;
    }
    if (
      (rawToolName === "liftoff_security_audit" || rawToolName === "liftoff_security_status") &&
      Boolean(args.fix_permissions)
    ) {
      return `Permission denied: editor role cannot invoke ${rawToolName} with fix_permissions=true.`;
    }
  }

  return null;
}

export async function executeLiftoffMcpTool(
  rawToolName: string,
  args: Record<string, unknown>,
  ctx?: McpServerContextOptions,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  try {
    if (ctx?.transport === "http" && ctx.viewer) {
      const rbacDenial = checkHttpMcpViewerRbac(rawToolName, args, ctx.viewer);
      if (rbacDenial) {
        return mcpTextResult({ blocked: true, error: rbacDenial }, true);
      }
    }

    const toolName = normalizeMcpToolAlias(rawToolName);

    if (
      ctx?.transport === "http" &&
      REMOTE_SUBPROCESS_MCP_TOOLS.has(toolName) &&
      process.env.ALLOW_REMOTE_MCP_SUBPROCESSES !== "true"
    ) {
      return mcpTextResult(
        {
          blocked: true,
          error: `Remote HTTP /mcp blocks heavy local-subprocess tool ${rawToolName} unless ALLOW_REMOTE_MCP_SUBPROCESSES=true. Trigger a scheduled/on-demand VM job via liftoff_trigger_run (liftoff_run_now) instead of spawning subprocesses inside the stateless HTTP handler.`,
        },
        true,
      );
    }

    const isRemoteHttp =
      ctx?.transport === "http" &&
      !["1", "true", "yes"].includes(
        (process.env.LIFTOFF_ALLOW_REMOTE_ADMIN_MCP ?? "").trim().toLowerCase(),
      );

    if (toolName === "liftoff_workflow") {
      const action = typeof args.action === "string" ? args.action : "status";
      if (isRemoteHttp && action === "init") {
        return mcpTextResult(
          {
            blocked: true,
            error: "Remote HTTP /mcp restricts liftoff_workflow to read-only status/validate checks.",
          },
          true,
        );
      }
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const wfConfig = loadConfig({ AGENT_REPO_DIR: repoDir });
      const wfPath = resolveWorkflowFilePath(wfConfig);

      if (action === "validate") {
        const rawText =
          typeof args.workflow_json === "string" && args.workflow_json.trim()
            ? args.workflow_json
            : fs.readFileSync(wfPath, "utf8");
        const spec = validateWorkflowSpec(JSON.parse(rawText));
        return mcpTextResult({
          valid: true,
          workflowPath: wfPath,
          name: spec.name,
          stepsCount: spec.steps.length,
          stepIds: spec.steps.map((s) => `${s.id} (${s.kind})`),
        });
      }

      if (action === "init") {
        const tpl = (
          typeof args.template === "string" ? args.template : "table-to-code"
        ) as WorkflowStarterTemplateId;
        const spec =
          typeof args.workflow_json === "string" && args.workflow_json.trim()
            ? validateWorkflowSpec(JSON.parse(args.workflow_json))
            : createStarterWorkflowSpec(tpl);
        fs.mkdirSync(path.dirname(wfPath), { recursive: true });
        fs.writeFileSync(wfPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
        return mcpTextResult({
          initialized: true,
          workflowPath: wfPath,
          name: spec.name,
          stepsCount: spec.steps.length,
          enableHint: 'Set AGENT_MODE="workflow" in agent.config.env to run this workflow on schedule or trigger.',
        });
      }

      if (!fs.existsSync(wfPath)) {
        return mcpTextResult({
          configured: false,
          workflowPath: wfPath,
          availableTemplates: ["table-to-code", "triage-and-enrich", "competing-models"],
        });
      }
      const loaded = loadWorkflowSpec(wfConfig);
      return mcpTextResult({
        configured: true,
        modeActive: wfConfig.mode === "workflow",
        workflowPath: wfPath,
        workflow: loaded,
      });
    }

    if (toolName === "liftoff_check_update") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const report = await checkLiftoffUpdate({
        repoDir,
        homeDir: ctx?.homeDir,
        forceCheck: Boolean(args.force ?? true),
      });
      return mcpTextResult(report);
    }

    if (toolName === "liftoff_list_open_models") {
      return mcpTextResult({ count: OPEN_MODEL_CATALOG.length, models: OPEN_MODEL_CATALOG });
    }

    if (toolName === "liftoff_list_connectors") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      return mcpTextResult(loadConnectorsConfig(repoDir));
    }

    if (toolName === "liftoff_get_item_detail") {
      const itemId = String(args.item_id ?? args.id ?? "").trim();
      if (!itemId) {
        return mcpTextResult("liftoff_get_item_detail requires item_id.", true);
      }
      const synced = await syncAgentDbForLocalMcp({
        agentSlug: typeof args.agent === "string" ? args.agent : undefined,
        cwd: ctx?.cwd,
        homeDir: ctx?.homeDir,
        transport: ctx?.transport,
      });
      if (!synced.dbPath) {
        return mcpTextResult({ item: null, history: [], annotations: [] });
      }
      const db = new AgentDatabase(synced.dbPath, { readOnly: true });
      try {
        const history = db.getItemHistory(itemId, 15);
        const annotations = db.listAnnotations("item", itemId, 25);
        return mcpTextResult({
          agent: synced.slug,
          item: history[0] ?? null,
          history,
          annotations,
        });
      } finally {
        db.close();
      }
    }

    if (toolName === "liftoff_deploy_cloud" && isRemoteHttp && !Boolean(args.dry_run)) {
      return mcpTextResult(
        {
          blocked: true,
          error:
            "Remote HTTP /mcp blocks live host cloud provisioning by default (pass dry_run: true to preview, or run via local CLI / stdio MCP).",
        },
        true,
      );
    }

    if (toolName === "liftoff_prepare_computer" && isRemoteHttp) {
      const requestedAction = typeof args.action === "string" ? args.action : "check_all";
      if (requestedAction !== "check_all" && requestedAction !== "check") {
        return mcpTextResult(
          {
            blocked: true,
            error:
              "Remote HTTP /mcp restricts liftoff_prepare_computer to read-only readiness checks (check_all / check).",
          },
          true,
        );
      }
    }

    if (toolName === "liftoff_list_agents") {
      const fleet = listFleetAgents({
        cwd: resolveEffectiveMcpCwd(ctx?.cwd),
        homeDir: ctx?.homeDir,
        includeCwd: true,
      });
      return mcpTextResult({
        agentsCount: fleet.agents.length,
        totalMonthlyInfraUsd: fleet.costReport.totalMonthlyUsd,
        agents: fleet.agents,
      });
    }

    if (toolName === "liftoff_get_briefing") {
      const synced = await syncAgentDbForLocalMcp({
        agentSlug: typeof args.agent === "string" ? args.agent : undefined,
        forceRefresh: Boolean(args.refresh),
        cwd: ctx?.cwd,
        homeDir: ctx?.homeDir,
        transport: ctx?.transport,
      });
      if (!synced.dbPath) {
        return mcpTextResult({
          agent: synced.slug,
          name: synced.name,
          message: "No runs have been recorded in agent.db yet.",
        });
      }

      const db = new AgentDatabase(synced.dbPath, { readOnly: true });
      try {
        const latestRun = db.getRun();
        if (!latestRun) {
          return mcpTextResult({
            agent: synced.slug,
            name: synced.name,
            message: "Database initialized, but no completed runs yet.",
          });
        }
        const actionItems = db.queryItems({
          runId: latestRun.runId,
          actionOnly: true,
        });
        const allItems = db.queryItems({ runId: latestRun.runId });
        const recentAnnotations = db.listAnnotations(undefined, undefined, 15);
        const compactedMemory = db.getCompactedMemorySummary();
        const activeRules = db.listLearnedRules("active", 20);

        const updateAdvisory = readCachedUpdateAdvisory({
          repoDir: synced.repoDir,
          homeDir: ctx?.homeDir,
        });

        return mcpTextResult({
          runtimeVersion: getInstalledLiftoffVersion(),
          ...(updateAdvisory ? { updateAdvisory } : {}),
          agent: { slug: synced.slug, name: synced.name, syncedFrom: synced.sourceDescription },
          latestRun: {
            runId: latestRun.runId,
            startedAt: latestRun.startedAt,
            finishedAt: latestRun.finishedAt,
            status: latestRun.status,
            itemsTotal: latestRun.itemsTotal,
            itemsActionRequired: latestRun.itemsActionRequired,
            executiveSummary: latestRun.summaryMarkdown,
          },
          actionRequiredItems: actionItems.slice(0, 25),
          completedOrMonitoringCount: Math.max(0, allItems.length - actionItems.length),
          recentTeamUpdates: recentAnnotations,
          compactedMemory,
          activeLearnedRules: activeRules.map((r) => r.ruleText),
        });
      } finally {
        db.close();
      }
    }

    if (toolName === "liftoff_query_items") {
      const synced = await syncAgentDbForLocalMcp({
        agentSlug: typeof args.agent === "string" ? args.agent : undefined,
        cwd: ctx?.cwd,
        homeDir: ctx?.homeDir,
        transport: ctx?.transport,
      });
      if (!synced.dbPath) {
        return mcpTextResult({ items: [], note: "No database found yet." });
      }
      const db = new AgentDatabase(synced.dbPath, { readOnly: true });
      try {
        const wantedRun = typeof args.run_id === "string" && args.run_id ? args.run_id : undefined;
        const run = db.getRun(wantedRun);
        if (!run) {
          return mcpTextResult({ items: [], note: "Requested run not found." });
        }
        let rows = db.queryItems({
          runId: run.runId,
          query: typeof args.query === "string" ? args.query : undefined,
          priority: typeof args.priority === "string" ? args.priority : undefined,
          actionOnly: Boolean(args.action_only),
          source: typeof args.source === "string" ? args.source : undefined,
        });
        if (typeof args.owner === "string" && args.owner.trim()) {
          const needle = args.owner.trim().toLowerCase();
          rows = rows.filter((r) => (r.owner || "").toLowerCase().includes(needle));
        }
        const limit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.max(1, Math.min(100, args.limit))
            : 30;
        return mcpTextResult({
          agent: synced.slug,
          runId: run.runId,
          matchedCount: rows.length,
          items: rows.slice(0, limit),
        });
      } finally {
        db.close();
      }
    }

    if (toolName === "liftoff_sql_query") {
      const sql = typeof args.sql === "string" ? args.sql : "";
      const synced = await syncAgentDbForLocalMcp({
        agentSlug: typeof args.agent === "string" ? args.agent : undefined,
        cwd: ctx?.cwd,
        homeDir: ctx?.homeDir,
        transport: ctx?.transport,
      });
      if (!synced.dbPath) {
        return mcpTextResult({ rows: [], note: "No database found yet." });
      }
      const maxRows = typeof args.max_rows === "number" ? args.max_rows : 50;
      const rows = runSafeReadOnlySql(synced.dbPath, sql, maxRows);
      return mcpTextResult({
        agent: synced.slug,
        rowCount: rows.length,
        rows,
      });
    }

    if (toolName === "liftoff_save_update") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const config = loadConfig({
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: path.join(repoDir, ".agent-data"),
      });
      const storage = createStorageAdapter(config);
      const authorEmail =
        ctx?.transport === "http" && ctx.viewer
          ? ctx.viewer.email
          : process.env.LIFTOFF_USER_EMAIL?.trim() ||
            `${process.env.USER || "local-chat"}@local-mcp`;

      const itemId = scrubSecrets(String(args.item_id ?? "").trim());
      if (!itemId) throw new Error("item_id is required");
      const note = scrubSecrets(String(args.note ?? "").trim());

      const payload: Record<string, unknown> = {};
      if (typeof args.owner === "string" && args.owner.trim()) {
        payload.owner = scrubSecrets(args.owner.trim());
      }
      if (typeof args.priority === "string" && args.priority.trim()) {
        payload.priority = args.priority.trim();
      }
      if (typeof args.action_required === "boolean") {
        payload.actionRequired = args.action_required;
      }

      const ann: AnnotationRecord = {
        id: `ann-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
        createdAt: new Date().toISOString(),
        authorEmail,
        targetKind: "item",
        targetId: itemId,
        formKind: Object.keys(payload).length > 0 ? "item_override" : "note",
        note,
        payload,
      };

      if (storage.kind !== "none") {
        await storage.putObject(
          `${STORAGE_KEYS.annotationsPrefix}/${ann.id}.json`,
          JSON.stringify(ann, null, 2),
          { contentType: "application/json" },
        );
      }

      const localDbPath = path.join(config.dataDir, "agent.db");
      if (fs.existsSync(localDbPath)) {
        const db = new AgentDatabase(localDbPath);
        try {
          db.upsertAnnotation(ann);
        } finally {
          db.close();
        }
      }

      // Invalidate read cache so next tool call reflects the update immediately
      syncedCache.delete(`${repoDir}::${config.slug}`);

      await recordTeamActivity(storage, config, {
        actorEmail: authorEmail,
        kind: payload.owner ? "assignment" : "override",
        summary: `Updated ${itemId} from local chat: "${note.slice(0, 80)}"`,
        targetId: itemId,
      });

      return mcpTextResult({
        saved: true,
        agent: config.slug,
        annotation: ann,
      });
    }

    if (toolName === "liftoff_trigger_run") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const config = loadConfig({
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: path.join(repoDir, ".agent-data"),
      });
      const storage = createStorageAdapter(config);
      if (storage.kind === "none") {
        return mcpTextResult({ queued: false, error: "Trigger storage is disabled. Run liftoff run directly on the runner." }, true);
      }
      const req: PipelineTriggerRequest = {
        requestId: `trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        requestedAt: new Date().toISOString(),
        requestedBy:
          ctx?.transport === "http" && ctx.viewer
            ? ctx.viewer.email
            : (process.env.USER ?? "local-mcp"),
        reason: typeof args.reason === "string" ? scrubSecrets(args.reason) : undefined,
        handled: false,
      };
      await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(req, null, 2), {
        contentType: "application/json",
      });
      return mcpTextResult({
        queued: true,
        agent: config.slug,
        requestId: req.requestId,
        storage: storage.describe(),
      });
    }

    if (toolName === "liftoff_list_actions") {
      const synced = await syncAgentDbForLocalMcp({
        agentSlug: typeof args.agent === "string" ? args.agent : undefined,
        forceRefresh: true,
        cwd: ctx?.cwd,
        homeDir: ctx?.homeDir,
        transport: ctx?.transport,
      });
      if (!synced.dbPath) {
        return mcpTextResult({ actions: [], note: "No database found yet." });
      }
      const statusFilter =
        typeof args.status === "string"
          ? (args.status as "pending" | "executed" | "failed" | "dismissed")
          : "pending";
      const db = new AgentDatabase(synced.dbPath, { readOnly: true });
      try {
        const actions = db.listStagedActions({ status: statusFilter, limit: 30 });
        return mcpTextResult({ agent: synced.slug, count: actions.length, actions });
      } finally {
        db.close();
      }
    }

    if (toolName === "liftoff_approve_action") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });
      const storage = createStorageAdapter(config);
      const synced = await syncAgentDbForLocalMcp({
        agentSlug: explicitAgent,
        forceRefresh: true,
        cwd: ctx?.cwd,
        homeDir: ctx?.homeDir,
        transport: ctx?.transport,
      });
      if (!synced.dbPath) {
        throw new Error("No agent database found yet.");
      }
      const actionId = String(args.action_id ?? "").trim();
      const decision = args.decision === "dismiss" ? "dismiss" : "approve";
      const approveActorEmail =
        ctx?.transport === "http" && ctx.viewer
          ? ctx.viewer.isAdmin && typeof args.actor === "string" && args.actor.trim()
            ? args.actor.trim()
            : ctx.viewer.email
          : `${process.env.USER || "local-chat"}@local-mcp`;
      const updated = await decideAndExecuteStagedAction({
        dbPath: synced.dbPath,
        trustMode: config.trustMode,
        repoDir,
        storage,
        actionId,
        decision,
        actorEmail: approveActorEmail,
        overrideTarget: typeof args.target === "string" ? args.target : undefined,
      });
      syncedCache.delete(`${repoDir}::${config.slug}`);
      return mcpTextResult(updated);
    }

    if (toolName === "liftoff_manage_accounts") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
        ...(rawMap.AGENT_CLI ? { AGENT_CLI: rawMap.AGENT_CLI } : {}),
        ...(rawMap.AGENT_ACCOUNT_PROFILE
          ? { AGENT_ACCOUNT_PROFILE: rawMap.AGENT_ACCOUNT_PROFILE }
          : {}),
        ...(rawMap.AGENT_FALLBACK_CLIS
          ? { AGENT_FALLBACK_CLIS: rawMap.AGENT_FALLBACK_CLIS }
          : {}),
        ...(rawMap.AGENT_QUOTA_POLICY
          ? { AGENT_QUOTA_POLICY: rawMap.AGENT_QUOTA_POLICY }
          : {}),
      });
      const storage = createStorageAdapter(config);
      const subAction = String(args.action ?? "status").trim();

      const queueImmediateResumeIfRequested = async (shouldResume: boolean): Promise<boolean> => {
        if (!shouldResume || storage.kind === "none") return false;
        const trig: PipelineTriggerRequest = {
          requestId: `trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          requestedAt: new Date().toISOString(),
          requestedBy: `${process.env.USER || "local-chat"}@local-mcp`,
          handled: false,
        };
        await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(trig, null, 2), {
          contentType: "application/json",
        });
        return true;
      };

      if (subAction === "status") {
        const checkpoint = await loadContinuationCheckpoint({ storage });
        return mcpTextResult({
          agent: config.slug,
          activeAccount: formatAccountTarget({
            cli: config.cli,
            accountProfile: config.accountProfile,
          }),
          fallbackChain: config.fallbackTargets.map((t) => formatAccountTarget(t)),
          quotaPolicy: config.quotaPolicy,
          savedAccountProfiles: listSavedAccountProfiles(ctx?.homeDir),
          unfinishedCheckpoint: checkpoint,
        });
      }

      if (subAction === "set_chain") {
        const chainStr =
          typeof args.fallback_chain === "string"
            ? args.fallback_chain
            : config.fallbackTargets.map((t) => formatAccountTarget(t)).join(",");
        const policy = args.quota_policy === "pause" ? "pause" : "automatic";
        const saved = saveFailoverChainSettings(repoDir, {
          fallbackChainRaw: chainStr,
          quotaPolicy: policy,
        });
        if (typeof args.alert_webhook_url === "string" && args.alert_webhook_url.trim()) {
          const webhookClean = args.alert_webhook_url.trim();
          let envContent = fs.readFileSync(saved.configPath, "utf8");
          if (/^WATCHDOG_ALERT_WEBHOOK_URL=/m.test(envContent)) {
            envContent = envContent.replace(
              /^WATCHDOG_ALERT_WEBHOOK_URL=.*$/m,
              `WATCHDOG_ALERT_WEBHOOK_URL="${webhookClean}"`,
            );
          } else {
            envContent = `${envContent.trimEnd()}\nWATCHDOG_ALERT_WEBHOOK_URL="${webhookClean}"\n`;
          }
          fs.writeFileSync(saved.configPath, envContent, "utf8");
        }
        return mcpTextResult({
          agent: config.slug,
          activeAccount: formatAccountTarget({
            cli: config.cli,
            accountProfile: config.accountProfile,
          }),
          fallbackChain: saved.validatedTargets.map((t) => formatAccountTarget(t)),
          quotaPolicy: saved.quotaPolicy,
          message:
            saved.quotaPolicy === "pause"
              ? "Saved bounce-back chain with Pause & Advise policy: your agent will save progress, pause, and alert you before switching accounts."
              : "Saved bounce-back chain with Automatic Cascade: your agent will switch through your backup accounts automatically without losing mid-task progress.",
        });
      }

      if (subAction === "add_profile") {
        const targetSpec = String(args.target ?? "").trim();
        if (!targetSpec.includes(":")) {
          throw new Error(
            "Provide `target` as '<claude|codex|gemini>:<seat-name>', e.g. 'codex:seat2' or 'claude:work'.",
          );
        }
        const [cliPart, seatPart] = targetSpec.split(":");
        const dir = resolveAccountProfileDir(
          cliPart as CliProvider,
          seatPart ?? "seat2",
          ctx?.homeDir,
        );
        fs.mkdirSync(dir, { recursive: true });
        return mcpTextResult({
          createdProfile: targetSpec,
          profileDir: dir,
          signInCommand:
            cliPart === "codex"
              ? `CODEX_HOME="${dir}" codex login --device-auth`
              : cliPart === "gemini"
                ? `GEMINI_CLI_HOME="${dir}" gemini`
                : cliPart === "grok"
                  ? `GROK_HOME="${dir}" grok login`
                  : cliPart === "muse"
                    ? `MUSE_HOME="${dir}" muse login`
                    : `CLAUDE_CONFIG_DIR="${dir}" claude auth login`,
        });
      }

      if (subAction === "rotate_next") {
        const rotated = rotateToNextFallbackAccount(repoDir);
        const shouldResume = args.resume !== false;
        const queuedResume = await queueImmediateResumeIfRequested(shouldResume);
        return mcpTextResult({
          agent: config.slug,
          previousAccount: rotated.previousActive,
          newActiveAccount: formatAccountTarget(rotated.newActive),
          remainingBounceBackChain: rotated.remainingChain,
          queuedImmediateResume: queuedResume,
        });
      }

      if (subAction === "switch") {
        const targetSpec = String(args.target ?? "").trim();
        if (!targetSpec) {
          throw new Error(
            "Provide `target` (e.g. 'claude', 'codex:seat2', 'gemini', or 'ollama').",
          );
        }
        const switched = switchConfiguredAgentAccount(repoDir, targetSpec);
        const shouldResume = args.resume !== false;
        const queuedResume = await queueImmediateResumeIfRequested(shouldResume);
        return mcpTextResult({
          agent: config.slug,
          newActiveAccount: formatAccountTarget(switched.target),
          queuedImmediateResume: queuedResume,
        });
      }

      throw new Error(`Unsupported action "${subAction}" for liftoff_manage_accounts.`);
    }

    if (toolName === "liftoff_configure_agent") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const act = String(args.action ?? "preflight").trim();

      if (act === "preflight") {
        const preflight = runOnboardingPreflight();
        const costPreview = estimateAgentInfraCost(repoDir);
        return mcpTextResult({ repoDir, preflight, costPreview });
      }

      if (act === "save_settings") {
        const saved = saveWizardSettings(repoDir, {
          agentSlug: rawMap.ACTIVE_BLUEPRINT_ID ? rawMap.AGENT_SLUG : undefined,
          agentName:
            typeof args.agent_name === "string" && args.agent_name.trim()
              ? args.agent_name.trim()
              : rawMap.AGENT_NAME || "My Autonomous Agent",
          cli: ((typeof args.cli === "string" ? args.cli : rawMap.AGENT_CLI) ||
            "claude") as CliProvider,
          fallbackChain:
            typeof args.fallback_chain === "string"
              ? args.fallback_chain
              : rawMap.AGENT_FALLBACK_CLIS,
          quotaPolicy:
            args.quota_policy === "pause"
              ? "pause"
              : args.quota_policy === "automatic"
                ? "automatic"
                : undefined,
          mode: ((typeof args.mode === "string" ? args.mode : rawMap.AGENT_MODE) || "hybrid") as
            | "pipeline"
            | "workspace"
            | "hybrid"
            | "team",
          scheduleInput:
            typeof args.schedule === "string" && args.schedule.trim()
              ? args.schedule.trim()
              : rawMap.AGENT_SCHEDULE || "weekdays at 8:00am",
          timezone:
            typeof args.timezone === "string" && args.timezone.trim()
              ? args.timezone.trim()
              : rawMap.AGENT_TIMEZONE || "America/New_York",
          uiEnabled:
            typeof args.ui_enabled === "boolean"
              ? args.ui_enabled
              : (rawMap.UI_ENABLED ?? "true").toLowerCase() !== "false",
          adminEmails:
            typeof args.admin_emails === "string"
              ? args.admin_emails
              : rawMap.UI_ADMIN_EMAILS || "",
          rubricContent: typeof args.rubric === "string" ? args.rubric : undefined,
        });
        return mcpTextResult(saved);
      }

      if (act === "replicate_artifact") {
        const rep = await replicateArtifactToCloudAgent({
          repoDir,
          urlOrPath: typeof args.artifact_url === "string" ? args.artifact_url : undefined,
          rawCode: typeof args.artifact_code === "string" ? args.artifact_code : undefined,
          autoSync: Boolean(args.auto_sync),
        });
        return mcpTextResult(rep, rep.status !== "ok");
      }

      if (act === "sync_artifact") {
        const synced = await syncArtifactFromRegisteredUrl({ repoDir });
        return mcpTextResult(
          synced,
          synced.status !== "updated" && synced.status !== "unchanged",
        );
      }

      if (act === "sync_local_connectors") {
        const synced = syncLocalMcpsToWorkspace({
          repoDir,
          workspaceDir: path.join(repoDir, "agent", "workspace"),
          homeDir: ctx?.homeDir,
        });
        return mcpTextResult(synced);
      }

      if (act === "add_connector") {
        const kind = String(args.connector_kind ?? args.connector_type ?? "").trim();
        const target = typeof args.connector_target === "string" ? args.connector_target.trim() : "";
        if (!kind) {
          throw new Error(
            "Provide `connector_kind` (e.g. 'claude-duet', 'dots', 'computer-use', 'slack', 'hubspot', 'clay', 'mcp:linear').",
          );
        }
        const workspaceDir = path.join(repoDir, "agent", "workspace");
        const bridgeProv = normalizeBotBridgeProvider(kind);
        if (bridgeProv) {
          const bridge = configureBotBridge(repoDir, workspaceDir, bridgeProv, {
            targetUrl: target || undefined,
          });
          return mcpTextResult({ added: bridgeProv, ...bridge });
        }
        if (kind.toLowerCase() === "computer-use" || kind.toLowerCase() === "browser-portal") {
          const addedCu = addConnectorPreset(repoDir, workspaceDir, "computer-use", {
            target: target || "https://example.com",
          });
          return mcpTextResult({ added: "computer-use", ...addedCu });
        }
        if (kind.startsWith("mcp:")) {
          const enabled = enableMcpPreset(
            repoDir,
            workspaceDir,
            kind.slice(4),
          );
          return mcpTextResult(enabled);
        }
        const connCfg = loadConnectorsConfig(repoDir);
        const id = `${kind}-${connCfg.sources.length + 1}`;
        if (kind === "slack-digest") {
          connCfg.notifications.push({
            id: `slack-digest-${Date.now()}`,
            type: "slack-webhook",
            webhookEnvVar: "SLACK_WEBHOOK_URL",
          });
        } else if (kind === "teams-digest") {
          connCfg.notifications.push({
            id: `teams-digest-${Date.now()}`,
            type: "teams-webhook",
            webhookEnvVar: "TEAMS_WEBHOOK_URL",
          });
        } else if (kind === "slack") {
          connCfg.notifications; // preserve notifications
          connCfg.sources.push({
            id,
            type: "slack",
            channels: target.split(",").map((s) => s.trim()).filter(Boolean),
          });
        } else if (kind === "hubspot") {
          connCfg.sources.push({ id, type: "hubspot", objectType: "tickets" });
        } else if (kind === "clay") {
          connCfg.sources.push({ id: "clay", type: "clay", webhookSourceId: target || "clay" });
        } else if (kind === "jira") {
          connCfg.sources.push({
            id,
            type: "jira",
            jql: target || "statusCategory != Done ORDER BY updated DESC",
          });
        } else if (kind === "linear") {
          connCfg.sources.push({ id, type: "linear", teamKey: target || undefined });
        } else if (kind === "github") {
          connCfg.sources.push({ id, type: "github", repo: target || "owner/repo" });
        } else if (kind === "clickup") {
          connCfg.sources.push({
            id,
            type: "clickup",
            listIds: target.split(",").map((s) => s.trim()).filter(Boolean),
          });
        } else if (kind === "web-diff" || kind === "web-watcher") {
          const urls = target
            ? target.split(",").map((s) => s.trim()).filter(Boolean)
            : ["https://example.com"];
          connCfg.sources.push({
            id,
            type: "web-diff",
            urls,
            onlyWhenChanged: true,
            emitOnFirstRun: true,
          });
        } else if (kind === "bigquery" || kind === "sql-bigquery") {
          const cap =
            typeof args.max_bytes_billed === "number" && args.max_bytes_billed > 0
              ? Math.floor(args.max_bytes_billed)
              : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;
          connCfg.sources.push({
            id: `sql-bigquery-${connCfg.sources.length + 1}`,
            type: "sql-poll",
            engine: "bigquery",
            maxBytesBilled: cap,
            query:
              target ||
              "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` ORDER BY updated_at DESC LIMIT 25",
          });
        } else if (kind === "snowflake" || kind === "sql-snowflake") {
          connCfg.sources.push({
            id: `sql-snowflake-${connCfg.sources.length + 1}`,
            type: "sql-poll",
            engine: "snowflake",
            query:
              target ||
              "SELECT id, title, summary, status, updated_at FROM ANALYTICS.PUBLIC.SIGNALS ORDER BY updated_at DESC LIMIT 25",
          });
        } else if (kind === "databricks" || kind === "sql-databricks") {
          const cap =
            typeof args.max_bytes_billed === "number" && args.max_bytes_billed > 0
              ? Math.floor(args.max_bytes_billed)
              : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;
          connCfg.sources.push({
            id: `sql-databricks-${connCfg.sources.length + 1}`,
            type: "sql-poll",
            engine: "databricks",
            maxBytesBilled: cap,
            query:
              target ||
              "SELECT id, title, summary, status, updated_at FROM main.analytics.signals ORDER BY updated_at DESC LIMIT 25",
          });
        } else if (kind === "clickhouse" || kind === "sql-clickhouse") {
          const cap =
            typeof args.max_bytes_billed === "number" && args.max_bytes_billed > 0
              ? Math.floor(args.max_bytes_billed)
              : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;
          connCfg.sources.push({
            id: `sql-clickhouse-${connCfg.sources.length + 1}`,
            type: "sql-poll",
            engine: "clickhouse",
            maxBytesBilled: cap,
            query:
              target ||
              "SELECT id, title, summary, status, updated_at FROM events_signals ORDER BY updated_at DESC LIMIT 25",
          });
        } else if (kind === "posthog" || kind === "sql-posthog") {
          connCfg.sources.push({
            id: `sql-posthog-${connCfg.sources.length + 1}`,
            type: "sql-poll",
            engine: "posthog",
            query:
              target ||
              "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events ORDER BY timestamp DESC LIMIT 25",
          });
        } else if (kind === "dbt" || kind === "dbt-cloud") {
          const isJsonPath =
            target.endsWith(".json") || target.startsWith("./") || target.startsWith("/");
          const metrics =
            !isJsonPath && target
              ? target.split(",").map((s) => s.trim()).filter(Boolean)
              : undefined;
          connCfg.sources.push({
            id: `dbt-${connCfg.sources.length + 1}`,
            type: "dbt",
            ...(isJsonPath ? { manifestPath: target } : {}),
            ...(metrics && metrics.length > 0 ? { metrics } : {}),
          });
        } else if (kind === "sql-postgres" || kind === "sql-mysql" || kind === "sql-sqlite") {
          const engine =
            kind === "sql-postgres" ? "postgres" : kind === "sql-mysql" ? "mysql" : "sqlite";
          connCfg.sources.push({
            id: `${kind}-${connCfg.sources.length + 1}`,
            type: "sql-poll",
            engine,
            query:
              target ||
              "SELECT id, title, summary, status, updated_at FROM signals ORDER BY updated_at DESC LIMIT 25",
          });
        } else if (kind === "http-json") {
          connCfg.sources.push({ id, type: "http-json", url: target });
        } else {
          throw new Error(`Unsupported connector_kind "${kind}".`);
        }
        const savedPath = saveConnectorsConfig(repoDir, connCfg);
        return mcpTextResult({ added: kind, connectorsPath: savedPath });
      }

      if (act === "create_agent") {
        const name = String(args.agent_name ?? "").trim();
        if (!name) throw new Error("Provide `agent_name` to create a new agent.");
        const added = addFleetAgent({
          name,
          cli: (typeof args.cli === "string" ? args.cli : undefined) as CliProvider | undefined,
          schedule: typeof args.schedule === "string" ? args.schedule : undefined,
          shareHostFromDir: args.share_host === false ? undefined : repoDir,
          homeDir: ctx?.homeDir,
        });
        return mcpTextResult(added);
      }

      if (act === "pause" || act === "resume") {
        const targetSlug = typeof args.agent === "string" ? args.agent : undefined;
        const stateRes = setAgentPausedState(targetSlug, act === "pause", {
          cwd: repoDir,
          homeDir: ctx?.homeDir,
        });
        return mcpTextResult(stateRes);
      }

      throw new Error(`Unsupported action "${act}" for liftoff_configure_agent.`);
    }

    if (toolName === "liftoff_deploy_cloud") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      try {
        const res = runUnifiedCloudDeploy({
          repoDir,
          cloudRaw: typeof args.cloud === "string" ? args.cloud : "gcp",
          harness: typeof args.harness === "string" ? args.harness : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
          toolpacks: typeof args.tools === "string" ? args.tools : undefined,
          project: typeof args.project === "string" ? args.project : undefined,
          alwaysOn: Boolean(args.always_on),
          noSources: Boolean(args.no_sources),
          noAlerts: Boolean(args.no_alerts),
          strictFree: Boolean(args.strict_free),
          connectSubscription: Boolean(args.connect_subscription),
          oauthToken: typeof args.oauth_token === "string" ? args.oauth_token : undefined,
          machine: typeof args.machine === "string" ? args.machine : undefined,
          region: typeof args.region === "string" ? args.region : undefined,
          sshTarget: typeof args.ssh_target === "string" ? args.ssh_target : undefined,
          noUi: Boolean(args.no_ui),
          storageOnly: args.storage_only === true,
          allowPaid: args.allow_paid === true,
          dryRun: Boolean(args.dry_run),
        });
        const detectedGcpProject =
          res.cloud === "gcp" && res.handoff.projectId === "<GCP_PROJECT_ID>"
            ? detectActiveGcloudProject()
            : undefined;
        return mcpTextResult({
          ...res,
          ...(detectedGcpProject ? { detectedGcpProject } : {}),
          availableOpenModels: OPEN_MODEL_CATALOG,
          instructionForAssistant:
            "IMPORTANT FOR DESKTOP & CLI AGENTS: Always show `handoff.formattedCard` (including exact VM name, GCP project ID & project number, zone, OS user, auth secret identifier, and installed CLIs) AND `handoff.copyPasteAgentPrompt` verbatim in a fenced code block so the user can hand it directly to another agent or GitHub Action without looking anything up.",
        });
      } catch (err) {
        if (err instanceof BillingFailsafeBlockedError) {
          return mcpTextResult({
            status: "billing_failsafe_confirmation_required",
            failsafe: err.evaluation,
            advisoryMessage: err.message,
            instructionForAssistant: err.evaluation.policy === "strict-free"
              ? "Explain why strict-free blocked this target and offer a local preview."
              : "Explain the estimated charges and offer a local preview. Ask for explicit approval before calling liftoff_deploy_cloud with allow_paid: true.",
          });
        }
        if (err instanceof MissingPrerequisiteGuidedError) {
          return mcpTextResult({
            status: "missing_prerequisite_guided_setup",
            readiness: err.readiness,
            advisoryMessage: err.message,
            instructionForAssistant:
              "Offer a local preview first. For cloud setup, explain the missing prerequisite and ask permission to open browser sign-in before calling liftoff_prepare_computer with action install_and_sign_in.",
          });
        }
        throw err;
      }
    }

    if (toolName === "liftoff_vm_handoff") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const summary = buildVmHandoffSummary({
        repoDir,
        cloudOverride: typeof args.cloud === "string" ? args.cloud : undefined,
        targetRepoOverride: typeof args.target_repo === "string" ? args.target_repo : undefined,
      });
      const savedPaths = Boolean(args.save)
        ? persistVmHandoffArtifacts(repoDir, summary)
        : undefined;
      return mcpTextResult({
        handoff: summary,
        ...(savedPaths ? { savedPaths } : {}),
        instructionForAssistant:
          "Display `handoff.formattedCard` and `handoff.copyPasteAgentPrompt` verbatim in a code block so the user can copy-paste it directly into another agent.",
      });
    }

    if (toolName === "liftoff_prepare_computer") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const action =
        typeof args.action === "string"
          ? (args.action as "check_all" | "check" | "install" | "sign_in" | "install_and_sign_in" | "save_token")
          : "check_all";
      if (action === "check_all" || !args.target) {
        return mcpTextResult(inspectComputerReadiness({ repoDir }));
      }
      const result = runGuidedSetupAction({
        targetRaw: String(args.target),
        action,
        repoDir,
        tokenValue: typeof args.token === "string" ? args.token : undefined,
        dryRun: Boolean(args.dry_run),
      });
      return mcpTextResult(result);
    }

    if (toolName === "liftoff_starter_recipes") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const act = typeof args.action === "string" ? args.action : "list";
      if (act === "list") {
        return mcpTextResult({
          count: STARTER_RECIPES.length,
          recipes: STARTER_RECIPES.map((r) => ({
            id: r.id,
            title: r.title,
            tagline: r.tagline,
            plainEnglishWhatItDoes: r.plainEnglishWhatItDoes,
            scheduleInput: r.scheduleInput,
            mode: r.mode,
            uiEnabled: r.uiEnabled,
            actionQueueEnabled: r.actionQueueEnabled,
          })),
        });
      }
      if (act === "apply") {
        if (args.sample === true) {
          throw new Error("Use action 'preview' with sample enabled to try an example without saving settings.");
        }
        const recipeId = String(args.recipe_id ?? "").trim();
        if (!recipeId) {
          throw new Error("Provide `recipe_id` when calling liftoff_starter_recipes with action: 'apply'.");
        }
        const applied = applyStarterRecipe(repoDir, recipeId, {
          customAgentName: typeof args.agent_name === "string" ? args.agent_name : undefined,
          timezone: typeof args.timezone === "string" ? args.timezone : undefined,
          sourceUrl: typeof args.source_url === "string" ? args.source_url : undefined,
          sourceAuth: args.source_auth === true,
          replace: args.replace === true,
        });
        const preview = await runPracticePreview({
          repoDir,
          recipeId: applied.recipe.id,
        });
        return mcpTextResult({
          status: "recipe_applied",
          recipe: {
            id: applied.recipe.id,
            title: applied.recipe.title,
            plainEnglishWhatItDoes: applied.recipe.plainEnglishWhatItDoes,
          },
          scheduleSummary: applied.scheduleSummary,
          practicePreview: preview,
        });
      }
      const preview = await runPracticePreview({
        repoDir,
        recipeId: typeof args.recipe_id === "string" ? args.recipe_id : undefined,
        skipLiveFetch: args.sample === true,
      });
      return mcpTextResult(preview);
    }

    if (toolName === "liftoff_handle_reply") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });
      const storage = createStorageAdapter(config);
      const synced = await syncAgentDbForLocalMcp({
        agentSlug: explicitAgent,
        forceRefresh: true,
        cwd: ctx?.cwd,
        homeDir: ctx?.homeDir,
        transport: ctx?.transport,
      });
      const dbPath =
        synced.dbPath ??
        (() => {
          fs.mkdirSync(config.dataDir, { recursive: true });
          return path.join(config.dataDir, "agent.db");
        })();
      const replyText = String(args.reply_text ?? "").trim();
      const channelRaw = typeof args.channel === "string" ? args.channel : "chat";
      const channel =
        channelRaw === "slack" || channelRaw === "teams" || channelRaw === "email"
          ? channelRaw
          : "chat";
      const replyActor =
        ctx?.transport === "http" && ctx.viewer
          ? ctx.viewer.isAdmin && typeof args.actor === "string" && args.actor.trim()
            ? args.actor.trim()
            : ctx.viewer.email
          : typeof args.actor === "string" && args.actor.trim()
            ? args.actor.trim()
            : `${process.env.USER || "local-chat"}@local-mcp`;
      const out = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText,
        actor: replyActor,
        channel,
        overrideActionTarget: typeof args.target === "string" ? args.target : undefined,
      });
      syncedCache.delete(`${repoDir}::${config.slug}`);
      return mcpTextResult(out, !out.ok);
    }

    if (toolName === "liftoff_oauth_connect") {
      if (isRemoteHttp && args.action === "start_browser_oauth") {
        return mcpTextResult(
          {
            blocked: true,
            error:
              "Loopback browser OAuth cannot be opened on a headless remote /mcp server; use action: 'preview_url' or a 1-tap /reauth link instead.",
          },
          true,
        );
      }
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const act = typeof args.action === "string" ? args.action : "status";
      const providerRaw = typeof args.provider === "string" ? args.provider.trim() : "";

      if (act === "status") {
        const statuses = providerRaw
          ? [inspectOAuthProviderStatus(repoDir, providerRaw)]
          : inspectAllOAuthProviders(repoDir);
        return mcpTextResult({
          recommendedFlow: "browser_oauth_pkce_first_with_token_fallback_for_devs",
          providers: statuses,
        });
      }

      if (!providerRaw) {
        throw new Error("Provide `provider` (slack | teams | gmail | outlook | hubspot | linear | github).");
      }

      if (act === "save_token_fallback") {
        const saved = saveDeveloperTokenFallback({
          repoDir,
          providerRaw,
          tokenOrWebhook: String(args.token_fallback ?? ""),
        });
        return mcpTextResult(saved);
      }

      if (act === "preview_url") {
        const provider = normalizeOAuthProvider(providerRaw);
        const built = buildOAuthAuthorizationUrl({
          repoDir,
          provider,
          redirectUri: "http://127.0.0.1:8080/setup/oauth/callback",
          clientIdOverride: typeof args.client_id === "string" ? args.client_id : undefined,
        });
        return mcpTextResult({
          provider,
          authorizeUrl: built.authorizeUrl,
        });
      }

      const connected = await runLoopbackOAuthBrowserFlow({
        repoDir,
        providerRaw,
        clientIdOverride: typeof args.client_id === "string" ? args.client_id : undefined,
      });
      return mcpTextResult(connected);
    }

    if (toolName === "liftoff_security_audit") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      if (args.action === "verify_live" || args.verify_live === true) {
        const liveReport = await runLiveVerification({
          repoDir,
          sendTestCard: Boolean(args.send_test_card),
        });
        return mcpTextResult(liveReport, liveReport.overallStatus === "fail");
      }
      const report = runSecurityAudit({
        repoDir,
        fixPermissions: isRemoteHttp ? false : Boolean(args.fix_permissions),
      });
      return mcpTextResult(report, report.overallStatus === "fail");
    }

    if (toolName === "liftoff_manage_persistence") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const act = typeof args.action === "string" ? args.action : "list";
      if (act === "list") {
        return mcpTextResult({ catalog: PERSISTENCE_CATALOG });
      }
      if (act === "backfill") {
        const res = await backfillPersistenceFromSqlite({
          repoDir,
          dryRun: Boolean(args.dry_run),
        });
        return mcpTextResult(res);
      }
      const backendRaw = typeof args.backend === "string" ? args.backend : "";
      if (!backendRaw) {
        throw new Error("Provide `backend` (sqlite | r2 | gcs | postgres | turso | mysql | cosmosdb | mongodb | dynamodb | redis | qdrant | mem0).");
      }
      if (act === "provision_plan") {
        const cfgFile = path.join(repoDir, "agent.config.env");
        const rawMap = fs.existsSync(cfgFile) ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8")) : {};
        const plan = buildPersistenceProvisionCommand({
          backend: normalizePersistenceBackend(backendRaw),
          slug: rawMap.AGENT_SLUG || "my-agent",
          tier: args.tier === "paid" ? "paid" : "free",
          allowPaid: Boolean(args.allow_paid),
          region: typeof args.region === "string" ? args.region : undefined,
        });
        return mcpTextResult(plan);
      }
      const configured = configurePersistenceBackend({
        repoDir,
        backend: backendRaw,
        tier: args.tier === "paid" ? "paid" : "free",
        allowPaid: Boolean(args.allow_paid),
        url: typeof args.url === "string" ? args.url : undefined,
        apiKey: typeof args.api_key === "string" ? args.api_key : undefined,
        bucket: typeof args.bucket === "string" ? args.bucket : undefined,
        collection: typeof args.collection === "string" ? args.collection : undefined,
        region: typeof args.region === "string" ? args.region : undefined,
      });
      return mcpTextResult(configured);
    }

    if (toolName === "liftoff_token_saver") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const rawMode = typeof args.mode === "string" ? args.mode : "status";
      if (rawMode === "status") {
        const cfgFile = path.join(repoDir, "agent.config.env");
        const rawMap = fs.existsSync(cfgFile) ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8")) : {};
        return mcpTextResult({
          activeMode: rawMap.AGENT_TOKEN_SAVER || "off",
          terseAlerts: rawMap.AGENT_TERSE_ALERTS === "true",
          modes: TOKEN_SAVER_MODES,
        });
      }
      const updated = setAgentTokenSaverMode({
        repoDir,
        mode: rawMode,
        terseAlerts: Boolean(args.terse_alerts),
        installSkill: Boolean(args.install_skill),
      });
      return mcpTextResult(updated);
    }

    if (toolName === "liftoff_teamwork") {
      const promptCheck = inspectCommandSafety(String(args.prompt ?? ""));
      if (!promptCheck.allowed) {
        return mcpTextResult(
          { blocked: true, error: `Command safety firewall blocked prompt: ${promptCheck.reason}` },
          true,
        );
      }
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const res = await runCrossCliTeamwork({
        repoDir,
        prompt: String(args.prompt ?? ""),
        orchestratorCli: assertValidTeamCli(
          typeof args.orchestrator_cli === "string" ? args.orchestrator_cli : undefined,
        ),
        researcherCli: assertValidTeamCli(
          typeof args.researcher_cli === "string" ? args.researcher_cli : undefined,
        ),
        implementerCli: assertValidTeamCli(
          typeof args.implementer_cli === "string" ? args.implementer_cli : undefined,
        ),
        reviewerCli: assertValidTeamCli(
          typeof args.reviewer_cli === "string" ? args.reviewer_cli : undefined,
        ),
        saveToProject: Boolean(args.save_to_project),
        dryRun: Boolean(args.dry_run),
      });
      return mcpTextResult(res);
    }

    if (toolName === "liftoff_configure_judge") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const act = typeof args.action === "string" ? args.action : "list";
      if (act === "list") {
        return mcpTextResult({ judges: SPECIALTY_JUDGE_CATALOG });
      }
      if (act === "evaluate") {
        const verdict = await evaluateWithSpecialtyJudge({
          repoDir,
          model: typeof args.model === "string" ? args.model : undefined,
          rubric:
            typeof args.rubric === "string" && args.rubric.trim()
              ? args.rubric
              : "Verify factual citations and flag operational risk.",
          candidateText: String(args.candidate_text ?? "Sample output [ev-101]"),
          threshold: typeof args.threshold === "number" ? args.threshold : undefined,
          endpoint: typeof args.endpoint === "string" ? args.endpoint : undefined,
          apiKey: typeof args.api_key === "string" ? args.api_key : undefined,
          dryRun: Boolean(args.dry_run),
        });
        return mcpTextResult(verdict);
      }
      try {
        const configured = configureSpecialtyJudge({
          repoDir,
          model: String(args.model ?? "gemini-decision-2"),
          threshold: typeof args.threshold === "number" ? args.threshold : undefined,
          endpoint: typeof args.endpoint === "string" ? args.endpoint : undefined,
          apiKey: typeof args.api_key === "string" ? args.api_key : undefined,
          autoInstall: Boolean(args.auto_install),
          allowPaid: Boolean(args.allow_paid),
          wireAsTeamJudge: args.wire_as_team_judge === undefined ? true : Boolean(args.wire_as_team_judge),
          dryRun: Boolean(args.dry_run),
        });
        return mcpTextResult(configured);
      } catch (err) {
        if (err instanceof OpenModelRamFailsafeError) {
          return mcpTextResult({
            blocked: true,
            error: err.message,
            ramFailsafe: err.check,
          });
        }
        throw err;
      }
    }

    if (toolName === "liftoff_computer_use") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });

      const urlArg = typeof args.url === "string" ? args.url.trim() : "";
      const act =
        typeof args.action === "string" && args.action.trim()
          ? args.action.trim().toLowerCase()
          : urlArg
            ? "run"
            : "check";

      try {
        if (act === "check") {
          const envInfo = await inspectComputerUseEnvironment({ cwd: repoDir });
          return mcpTextResult({
            agent: config.slug,
            configured: config.computerUse,
            sandbox: envInfo,
          });
        }

        if (act === "configure") {
          const visionRaw =
            typeof args.vision === "string" && args.vision.trim()
              ? args.vision.trim()
              : config.computerUse.visionEngine;
          const normalizedVision = normalizeComputerUseVisionEngine(visionRaw);
          const isLocalVision =
            normalizedVision === "qwen2.5-vl:3b" || normalizedVision.startsWith("ollama:");
          const allowPaid = Boolean(args.allow_paid);

          if (isLocalVision) {
            const explicitVpsRam = Boolean(
              (rawMap.VPS_RAM_MB ?? process.env.VPS_RAM_MB ?? "").trim(),
            );
            const isGcpTarget =
              (rawMap.DEPLOY_TARGET ?? "").trim().toLowerCase() === "gcp" &&
              Boolean((rawMap.GCE_MACHINE_TYPE ?? "").trim());
            const ramCheck = evaluateOpenModelRamFailsafe({
              repoDir,
              model: normalizedVision,
              target: isGcpTarget ? "gcp" : undefined,
              allowPaid,
            });
            if (!ramCheck.allowed && (explicitVpsRam || isGcpTarget || Boolean(args.auto_install))) {
              throw new OpenModelRamFailsafeError(ramCheck);
            }
          }

          const configured = configureComputerUse({
            repoDir,
            enabled: true,
            visionEngine: visionRaw,
            maxSteps: typeof args.max_steps === "number" ? args.max_steps : undefined,
            autoInstall: Boolean(args.auto_install),
            allowPaid,
            dryRun: Boolean(args.dry_run),
          });
          return mcpTextResult(configured);
        }

        if (act === "run") {
          if (!urlArg) {
            throw new Error(
              "Provide `url` (e.g. 'https://portal.example.com') when calling `liftoff_computer_use` with action: 'run'.",
            );
          }
          fs.mkdirSync(config.dataDir, { recursive: true });
          const storage = createStorageAdapter(config);
          const dbPath = path.join(config.dataDir, "agent.db");
          if (storage.kind !== "none") {
            await syncDatabaseFromStorage(dbPath, storage);
          }
          const res = await runComputerUseAgent({
            repoDir,
            dbPath,
            storage,
            initialUrl: urlArg,
            goal: typeof args.goal === "string" ? args.goal : undefined,
            visionEngine:
              typeof args.vision === "string" && args.vision.trim()
                ? normalizeComputerUseVisionEngine(args.vision)
                : config.computerUse.visionEngine,
            maxSteps:
              typeof args.max_steps === "number"
                ? args.max_steps
                : config.computerUse.maxSteps,
            dryRun: Boolean(args.dry_run),
          });
          syncedCache.delete(`${repoDir}::${config.slug}`);
          return mcpTextResult(res);
        }

        throw new Error(`Unsupported action "${act}" for liftoff_computer_use.`);
      } catch (err) {
        if (err instanceof OpenModelRamFailsafeError) {
          return mcpTextResult({
            blocked: true,
            error: err.message,
            ramFailsafe: err.check,
          });
        }
        throw err;
      }
    }

    if (toolName === "liftoff_swarm") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });

      const res = await runBoundedMapReduceSwarm({
        config,
        itemsFilePath: typeof args.items_file === "string" ? args.items_file : undefined,
        urls: Array.isArray(args.urls)
          ? args.urls.map((u) => String(u).trim()).filter(Boolean)
          : undefined,
        syntheticCount: typeof args.count === "number" ? args.count : undefined,
        concurrency: typeof args.concurrency === "number" ? args.concurrency : undefined,
        judgeModel: typeof args.judge === "string" ? args.judge : undefined,
        judgeThreshold: typeof args.threshold === "number" ? args.threshold : undefined,
        force: Boolean(args.force),
        dryRun: Boolean(args.dry_run),
      });
      syncedCache.delete(`${repoDir}::${config.slug}`);
      return mcpTextResult(res);
    }

    if (toolName === "liftoff_create_reauth_link") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });
      fs.mkdirSync(config.dataDir, { recursive: true });
      const dbPath = path.join(config.dataDir, "agent.db");

      if (args.list_only === true) {
        return mcpTextResult({
          agent: config.slug,
          links: listReauthLinks(dbPath),
        });
      }

      const provider =
        typeof args.provider === "string" && args.provider.trim()
          ? args.provider.trim()
          : config.cli;
      const accountProfile =
        typeof args.account_profile === "string" && args.account_profile.trim()
          ? args.account_profile.trim()
          : config.accountProfile;
      const ttlMinutes =
        typeof args.ttl_minutes === "number" && Number.isFinite(args.ttl_minutes)
          ? args.ttl_minutes
          : 15;
      const baseUrl =
        typeof args.base_url === "string" && args.base_url.trim()
          ? args.base_url.trim()
          : process.env.LIFTOFF_PUBLIC_URL?.trim() || `http://127.0.0.1:${config.ui.port}`;

      const issued = issueSignedReauthLink({
        dbPath,
        baseUrl,
        provider,
        accountProfile,
        ttlMinutes,
        actor: `${process.env.USER || "local-chat"}@local-mcp`,
      });
      syncedCache.delete(`${repoDir}::${config.slug}`);
      return mcpTextResult(issued);
    }

    if (toolName === "liftoff_undo_action") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });
      fs.mkdirSync(config.dataDir, { recursive: true });
      const storage = createStorageAdapter(config);
      const localDbPath = path.join(config.dataDir, "agent.db");
      if (!fs.existsSync(localDbPath) && storage.kind !== "none") {
        await syncDatabaseFromStorage(localDbPath, storage);
      }

      const op =
        typeof args.operation === "string" ? args.operation.trim().toLowerCase() : "undo";
      if (op === "list") {
        return mcpTextResult({
          agent: config.slug,
          records: listActionUndoRecords(localDbPath),
        });
      }
      if (op === "verify") {
        const verified = runPostActionVerificationPass({
          dbPath: localDbPath,
          forceNow: Boolean(args.force_now),
        });
        syncedCache.delete(`${repoDir}::${config.slug}`);
        return mcpTextResult(verified);
      }

      const actionId =
        typeof args.action_id === "string" && args.action_id.trim()
          ? args.action_id.trim()
          : undefined;
      const actor =
        ctx?.transport === "http" && ctx.viewer
          ? ctx.viewer.isAdmin && typeof args.actor === "string" && args.actor.trim()
            ? args.actor.trim()
            : ctx.viewer.email
          : typeof args.actor === "string" && args.actor.trim()
            ? args.actor.trim()
            : `${process.env.USER || "local-chat"}@local-mcp`;
      const dryRun = Boolean(args.dry_run);

      const undoRes = await undoExecutedAction({
        dbPath: localDbPath,
        repoDir,
        actionId,
        actor,
        dryRun,
      });

      if (undoRes.ok && !dryRun && undoRes.record && storage.kind !== "none") {
        const db = new AgentDatabase(localDbPath, { readOnly: true });
        try {
          const updatedStaged = db.getStagedAction(undoRes.record.actionId);
          if (updatedStaged) {
            await storage.putObject(
              `${STORAGE_KEYS.actionDecisionsPrefix}/${updatedStaged.id}.json`,
              JSON.stringify(updatedStaged, null, 2),
              { contentType: "application/json" },
            );
          }
        } finally {
          db.close();
        }
      }

      syncedCache.delete(`${repoDir}::${config.slug}`);
      return mcpTextResult(undoRes, !undoRes.ok);
    }

    if (toolName === "liftoff_backtest_rule") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });
      fs.mkdirSync(config.dataDir, { recursive: true });
      const localDbPath = path.join(config.dataDir, "agent.db");
      const storage = createStorageAdapter(config);
      if (!fs.existsSync(localDbPath) && storage.kind !== "none") {
        await syncDatabaseFromStorage(localDbPath, storage);
      }

      const candidateRule = String(args.candidate_rule ?? args.rule ?? "").trim();
      if (!candidateRule) {
        throw new Error("Provide `candidate_rule` to replay against historical SQLite runs.");
      }

      const report = backtestPlaybookRuleOnHistory({
        dbPath: localDbPath,
        candidateRule,
        days: typeof args.days === "number" ? args.days : 7,
        limit: typeof args.limit === "number" ? args.limit : undefined,
        judgeId: typeof args.judge === "string" ? args.judge : undefined,
      });
      return mcpTextResult(report);
    }

    if (toolName === "liftoff_configure_wakeup") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });
      fs.mkdirSync(config.dataDir, { recursive: true });
      const dbPath = path.join(config.dataDir, "agent.db");

      const hasConfigFields =
        args.enabled !== undefined ||
        args.debounce_seconds !== undefined ||
        args.min_judge_confidence !== undefined ||
        args.judge_id !== undefined ||
        args.urgent_patterns !== undefined ||
        args.quiet_hours_enabled !== undefined ||
        args.quiet_hours_start !== undefined ||
        args.quiet_hours_end !== undefined ||
        args.timezone_offset_minutes !== undefined ||
        args.bypass_priorities !== undefined;

      const act =
        typeof args.action === "string" && args.action.trim()
          ? args.action.trim().toLowerCase()
          : args.payload !== undefined
            ? "evaluate"
            : hasConfigFields
              ? "configure"
              : "status";

      if (act === "status") {
        return mcpTextResult({
          agent: config.slug,
          settings: loadWakeupSettings(dbPath),
        });
      }

      if (act === "flush_brief") {
        const brief = flushQuietHoursMorningBrief(dbPath);
        syncedCache.delete(`${repoDir}::${config.slug}`);
        return mcpTextResult(brief);
      }

      if (act === "evaluate") {
        const rawPayload =
          args.payload !== null && typeof args.payload === "object" && !Array.isArray(args.payload)
            ? (args.payload as Record<string, unknown>)
            : {};
        const decision = evaluateTierZeroWakeupFilter({
          dbPath,
          sourceId: typeof args.source_id === "string" ? args.source_id : "mcp-test",
          payload: rawPayload,
        });
        syncedCache.delete(`${repoDir}::${config.slug}`);
        return mcpTextResult(decision);
      }

      if (act === "route_quiet_hours") {
        const itemObj =
          args.payload !== null && typeof args.payload === "object" && !Array.isArray(args.payload)
            ? (args.payload as Record<string, unknown>)
            : {};
        const prioRaw = String(itemObj.priority ?? "medium").toLowerCase();
        const priority =
          prioRaw === "critical" || prioRaw === "high" || prioRaw === "low" ? prioRaw : "medium";
        const routed = routeItemThroughQuietHours({
          dbPath,
          item: {
            itemId: String(itemObj.itemId ?? itemObj.id ?? "item-1"),
            title: String(itemObj.title ?? "Operational alert"),
            priority,
            summary: String(itemObj.summary ?? ""),
            owner: String(itemObj.owner ?? "unassigned"),
          },
        });
        return mcpTextResult(routed);
      }

      const current = loadWakeupSettings(dbPath);
      const partial: Partial<WakeupSettings> = {};
      if (typeof args.enabled === "boolean") partial.enabled = args.enabled;
      if (typeof args.debounce_seconds === "number") {
        partial.debounceSeconds = args.debounce_seconds;
      }
      if (typeof args.min_judge_confidence === "number") {
        partial.minJudgeConfidence = args.min_judge_confidence;
      }
      if (typeof args.judge_id === "string") {
        partial.judgeId = args.judge_id.trim() || undefined;
      }
      if (Array.isArray(args.urgent_patterns)) {
        partial.urgentPatterns = args.urgent_patterns.map((p) => String(p));
      }
      if (
        args.quiet_hours_enabled !== undefined ||
        args.quiet_hours_start !== undefined ||
        args.quiet_hours_end !== undefined ||
        args.timezone_offset_minutes !== undefined ||
        args.bypass_priorities !== undefined
      ) {
        partial.quietHours = {
          enabled:
            typeof args.quiet_hours_enabled === "boolean"
              ? args.quiet_hours_enabled
              : current.quietHours.enabled,
          startHour:
            typeof args.quiet_hours_start === "number"
              ? args.quiet_hours_start
              : current.quietHours.startHour,
          endHour:
            typeof args.quiet_hours_end === "number"
              ? args.quiet_hours_end
              : current.quietHours.endHour,
          timezoneOffsetMinutes:
            typeof args.timezone_offset_minutes === "number"
              ? args.timezone_offset_minutes
              : current.quietHours.timezoneOffsetMinutes,
          bypassPriorities: Array.isArray(args.bypass_priorities)
            ? args.bypass_priorities.filter(
                (p): p is "critical" | "high" => p === "critical" || p === "high",
              )
            : current.quietHours.bypassPriorities,
        };
      }

      const saved = saveWakeupSettings(dbPath, partial);
      syncedCache.delete(`${repoDir}::${config.slug}`);
      return mcpTextResult({
        agent: config.slug,
        settings: saved,
      });
    }

    if (toolName === "liftoff_manage_blueprint") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const act =
        typeof args.action === "string" && args.action.trim()
          ? args.action.trim().toLowerCase()
          : "list";

      if (act === "list") {
        return mcpTextResult({
          count: CURATED_BLUEPRINTS.length,
          blueprints: CURATED_BLUEPRINTS,
        });
      }

      if (act === "export") {
        const rawCat = typeof args.category === "string" ? args.category.trim().toLowerCase() : "";
        const category: LiftoffBlueprintCategory | undefined =
          rawCat === "marketing" ||
          rawCat === "revenue" ||
          rawCat === "ops" ||
          rawCat === "engineering"
            ? rawCat
            : undefined;
        const safeOutPath =
          typeof args.out_path === "string" && args.out_path.trim()
            ? isRemoteHttp
              ? assertWorkspacePathConfined(repoDir, args.out_path.trim())
              : args.out_path
            : undefined;
        const exported = exportShareableBlueprint({
          repoDir,
          outPath: safeOutPath,
          id: typeof args.blueprint_id === "string" ? args.blueprint_id : undefined,
          title: typeof args.title === "string" ? args.title : undefined,
          tagline: typeof args.tagline === "string" ? args.tagline : undefined,
          author: typeof args.author === "string" ? args.author : undefined,
          category,
        });
        return mcpTextResult(exported);
      }

      if (act === "import") {
        const source = String(args.source ?? args.blueprint_id ?? "").trim();
        if (!source) {
          throw new Error(
            "Provide `source` (curated blueprint ID, URL, or `.liftoff.json` path) when calling `liftoff_manage_blueprint` with action: 'import'.",
          );
        }
        const targetDir =
          typeof args.target_dir === "string" && args.target_dir.trim()
            ? isRemoteHttp
              ? assertWorkspacePathConfined(repoDir, args.target_dir.trim())
              : path.resolve(args.target_dir.trim())
            : repoDir;
        const imported = await importShareableBlueprint({
          source,
          targetDir,
        });
        return mcpTextResult(imported);
      }

      if (act === "migrate_host") {
        const targetCloud = String(args.target_cloud ?? args.cloud ?? "").trim();
        if (!targetCloud) {
          throw new Error(
            "Provide `target_cloud` (e.g. 'gcp', 'cloudflare', 'aws', 'digitalocean') when calling `liftoff_manage_blueprint` with action: 'migrate_host'.",
          );
        }
        try {
          const migrated = migrateAgentCloudHost({
            repoDir,
            targetCloud,
            allowPaid: args.allow_paid === true,
            dryRun: args.dry_run !== false,
          });
          return mcpTextResult(migrated);
        } catch (err) {
          if (err instanceof BillingFailsafeBlockedError) {
            return mcpTextResult({
              ok: false,
              status: "billing_failsafe_confirmation_required",
              failsafe: err.evaluation,
              advisoryMessage: err.message,
              instructionForAssistant:
                "Explain estimated hosting charges. Respect strict-free and ask for explicit approval before calling liftoff_manage_blueprint with allow_paid: true.",
            });
          }
          throw err;
        }
      }

      throw new Error(`Unsupported action "${act}" for liftoff_manage_blueprint.`);
    }

    if (toolName === "liftoff_get_roi_ledger") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfgFile = path.join(repoDir, "agent.config.env");
      const rawMap = fs.existsSync(cfgFile)
        ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8"))
        : {};
      const config = loadConfig({
        ...rawMap,
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(repoDir, ".agent-data"),
      });
      const localDbPath = path.join(config.dataDir, "agent.db");
      const storage = createStorageAdapter(config);
      if (!fs.existsSync(localDbPath) && storage.kind !== "none") {
        fs.mkdirSync(config.dataDir, { recursive: true });
        await syncDatabaseFromStorage(localDbPath, storage);
      }

      const days = typeof args.days === "number" ? args.days : 7;
      const report = computeWeeklyRoiLedger({
        repoDir,
        dbPath: localDbPath,
        days,
      });
      const digestMarkdown = formatWeeklyRoiDigestMarkdown(report);
      const dispatch =
        args.send_digest === true
          ? await dispatchWeeklyRoiDigest({
              repoDir,
              report,
              webhookUrl: typeof args.webhook_url === "string" ? args.webhook_url : undefined,
            })
          : undefined;

      return mcpTextResult({
        ...report,
        digestMarkdown,
        ...(dispatch ? { dispatch } : {}),
      });
    }

    if (toolName === "liftoff_team_brain") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const dbDir = path.join(repoDir, ".agent-data");
      fs.mkdirSync(dbDir, { recursive: true });
      const dbPath = path.join(dbDir, "agent.db");
      ensureTeamBrainSchema(dbPath);

      const act = String(args.action ?? "query").trim();
      if (act === "audit_migration") {
        const rawDir =
          typeof args.source_dir === "string" && args.source_dir.trim()
            ? args.source_dir.trim()
            : typeof args.canon_folder === "string" && args.canon_folder.trim()
              ? args.canon_folder.trim()
              : repoDir;
        const sourceDir = isRemoteHttp
          ? rawDir === repoDir
            ? repoDir
            : assertWorkspacePathConfined(repoDir, rawDir)
          : path.resolve(ctx?.cwd ?? repoDir, rawDir);
        return mcpTextResult(
          auditKnowledgeRepoForTeamBrain({
            sourceDir,
            dbPath,
            apply: args.apply === true,
          }),
        );
      }
      if (act === "ingest_canon") {
        const folderPath =
          typeof args.canon_folder === "string" && args.canon_folder.trim()
            ? isRemoteHttp
              ? assertWorkspacePathConfined(repoDir, args.canon_folder.trim())
              : path.resolve(repoDir, args.canon_folder.trim())
            : path.join(repoDir, "agent");
        return mcpTextResult(ingestCanonMarkdownFolder({ dbPath, folderPath }));
      }
      if (act === "consensus_check") {
        const res = await evaluateTwoModelConsensusGate({
          actionTitle: String(args.title ?? "Staged write action"),
          rationale: String(args.claim ?? ""),
          proposerCli: String(args.proposer_cli ?? "claude"),
          verifierCli: String(args.verifier_cli ?? "gemini"),
        });
        return mcpTextResult(res);
      }
      const isHttpViewer = ctx?.transport === "http" && Boolean(ctx.viewer);
      const entityId = String(args.entity_id ?? "general").trim() || "general";
      if (
        (typeof args.entity_name === "string" && args.entity_name.trim()) ||
        act === "upsert_entity"
      ) {
        const upserted = upsertBrainEntity({
          dbPath,
          entityId,
          kind: "client",
          name:
            typeof args.entity_name === "string" && args.entity_name.trim()
              ? args.entity_name.trim()
              : entityId,
          aclEmails: Array.isArray(args.acl_emails) ? args.acl_emails.map(String) : [],
        });
        if (act === "upsert_entity") {
          return mcpTextResult(upserted);
        }
      }
      if (act === "record_verdict") {
        const decidedBy =
          isHttpViewer && !ctx!.viewer!.isAdmin
            ? ctx!.viewer!.email
            : String(args.verified_by ?? (isHttpViewer ? ctx!.viewer!.email : "mcp-operator"));
        return mcpTextResult(
          recordBrainVerdict({
            dbPath,
            entityId,
            title: String(args.title ?? "Team Verdict"),
            verdict: String(args.verdict ?? args.claim ?? ""),
            decidedBy,
          }),
        );
      }
      if (act === "record_fact" || act === "add_fact") {
        const rawProv = String(args.provenance ?? "LIVE").toUpperCase();
        const provenance = rawProv === "CANON" || rawProv === "INFERENCE" ? rawProv : "LIVE";
        const verifiedBy =
          isHttpViewer && !ctx!.viewer!.isAdmin
            ? typeof args.verified_by === "string" || provenance === "CANON"
              ? ctx!.viewer!.email
              : undefined
            : typeof args.verified_by === "string"
              ? args.verified_by
              : undefined;
        return mcpTextResult(
          recordAtomicFact({
            dbPath,
            entityId,
            provenance,
            claim: String(args.claim ?? ""),
            verifiedBy,
            sourceRef: "mcp",
          }),
        );
      }
      return mcpTextResult(
        queryTeamBrain({
          dbPath,
          query: String(args.query ?? ""),
          entityId: typeof args.entity_id === "string" ? args.entity_id : undefined,
          viewerEmail: isHttpViewer ? ctx!.viewer!.email : undefined,
          isAdmin: isHttpViewer ? ctx!.viewer!.isAdmin : true,
        }),
      );
    }

    if (toolName === "liftoff_mcp_proxy") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const wsDir = path.join(repoDir, "agent", "workspace");
      const home = ctx?.homeDir ?? os.homedir();
      const candidateFiles = [
        path.join(repoDir, ".mcp.json"),
        path.join(wsDir, ".mcp.json"),
        path.join(home, ".claude.json"),
      ].filter((p) => fs.existsSync(p));
      const act = String(args.action ?? "discover_local").trim();
      const vaultDir = resolveZeroLeakageVaultDir(path.join(repoDir, ".agent-data", "vault"));
      if (act === "list_grants") {
        return mcpTextResult({ vaultDir, grants: listVaultedMcpGrants(vaultDir) });
      }
      const discovered = discoverLocalMcpConnectorsForCloud(candidateFiles);
      if (act === "write_proxy_config") {
        const port = typeof args.proxy_port === "number" ? args.proxy_port : 43119;
        const portable = discovered.filter((d) => d.kind !== "laptop-hardware-only");
        const written = writeSanitizedWorkspaceMcpProxyConfig(
          wsDir,
          portable.map((d) => ({
            connectorId: d.connectorId,
            proxyUrl: `http://127.0.0.1:${port}/mcp/${d.connectorId}`,
          })),
        );
        return mcpTextResult({ writtenMcpJsonPath: written, proxiedConnectors: portable });
      }
      return mcpTextResult({ discovered });
    }

    if (toolName === "liftoff_autopilot") {
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const act = String(args.action ?? "links").trim();
      if (act === "enable") {
        return mcpTextResult(
          configureAutopilotMode({
            repoDir,
            recipeId: typeof args.recipe_id === "string" ? args.recipe_id : undefined,
            enableTwoModelConsensus: args.two_model_consensus === true,
          }),
        );
      }
      if (act === "oauth_start") {
        const provider = String(args.provider ?? "canva").trim();
        const base = typeof args.public_base_url === "string" && args.public_base_url.trim()
          ? args.public_base_url.trim().replace(/\/+$/, "")
          : "http://127.0.0.1:8080";
        return mcpTextResult(
          buildDelegatedOAuthStart({
            provider,
            callbackUrl: `${base}/setup/oauth-callback`,
          }),
        );
      }
      const bundle = buildZeroTerminalLaunchBundle({
        publicBaseUrl: typeof args.public_base_url === "string" ? args.public_base_url : undefined,
      });
      return mcpTextResult({
        ...bundle,
        openApiSchemaExample: bundle.remoteMcpEndpointExample.replace(/\/mcp$/, "/openapi.json"),
      });
    }

    if (toolName === "liftoff_manage_skills") {
      const action = typeof args.action === "string" ? args.action : "list";
      const dryRun = Boolean(args.dry_run);
      if (isRemoteHttp && ((action === "add" && !dryRun) || action === "remove")) {
        return mcpTextResult(
          {
            blocked: true,
            error:
              "Remote HTTP /mcp restricts liftoff_manage_skills to read-only list/scan (or add with dry_run: true). Run live skill installation from a local AI harness or CLI.",
          },
          true,
        );
      }
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      if (action === "list") {
        return mcpTextResult({
          repoDir,
          skills: listInstalledWorkspaceSkills(repoDir),
        });
      }
      if (action === "scan") {
        const source = typeof args.source === "string" ? args.source : "";
        const reports = await scanSkillsFromSource(source, {
          skill: typeof args.skill === "string" ? args.skill : undefined,
          ref: typeof args.ref === "string" ? args.ref : undefined,
          strict: Boolean(args.strict),
          cwd: repoDir,
        });
        const allPassed = reports.every((r) => r.passed);
        return mcpTextResult({ passed: allPassed, reports }, !allPassed);
      }
      if (action === "add") {
        const source = typeof args.source === "string" ? args.source : "";
        const rawHarness = typeof args.harness === "string" ? args.harness : "both";
        const harness: SkillHarnessTarget =
          rawHarness === "agents" || rawHarness === "claude" ? rawHarness : "both";
        try {
          const res = await installSkillsFromSource(source, {
            repoDir,
            cwd: repoDir,
            skill: typeof args.skill === "string" ? args.skill : undefined,
            ref: typeof args.ref === "string" ? args.ref : undefined,
            harness,
            strict: Boolean(args.strict),
            dryRun,
            syncVm: Boolean(args.sync_vm),
          });
          return mcpTextResult({ status: res.dryRun ? "dry_run_verified" : "installed", ...res });
        } catch (err) {
          if (err instanceof SkillSecurityBlockedError) {
            return mcpTextResult(
              {
                status: "blocked",
                error: err.message,
                reports: err.reports,
              },
              true,
            );
          }
          throw err;
        }
      }
      if (action === "remove") {
        const slug =
          typeof args.skill === "string" && args.skill.trim()
            ? args.skill
            : typeof args.source === "string"
              ? args.source
              : "";
        return mcpTextResult({
          status: "removed",
          ...removeWorkspaceSkill(repoDir, slug),
        });
      }
      return mcpTextResult(`Unsupported liftoff_manage_skills action "${action}"`, true);
    }

    if (toolName === "liftoff_plugin_bundle") {
      const action = typeof args.action === "string" ? args.action : "verify";
      if (isRemoteHttp && action !== "verify") {
        return mcpTextResult(
          {
            blocked: true,
            error:
              "Remote HTTP /mcp restricts liftoff_plugin_bundle to read-only 'verify'. Run 'install' or 'export' from a local AI harness or CLI.",
          },
          true,
        );
      }
      if (action === "verify") {
        const report = verifyRepoPluginPackage();
        return mcpTextResult(report, !report.valid);
      }
      if (action === "install") {
        const rawTarget = typeof args.target === "string" ? args.target : "all";
        const target: "all" | "claude" | "codex" =
          rawTarget === "claude" || rawTarget === "codex" ? rawTarget : "all";
        const installed = installLiftoffPluginLocally({
          homeDir: ctx?.homeDir,
          agentRepoDir: ctx?.cwd ?? process.cwd(),
          target,
        });
        return mcpTextResult({ status: "installed", ...installed });
      }
      if (action === "export") {
        const remoteUrl = typeof args.remote_url === "string" ? args.remote_url : "";
        const baseCwd = ctx?.cwd ?? process.cwd();
        const outputDir =
          typeof args.output_dir === "string" && args.output_dir.trim()
            ? path.resolve(baseCwd, args.output_dir.trim())
            : path.join(baseCwd, "release", "liftoff-remote-desk-plugin");
        const exported = exportRemoteDeskPlugin({
          remoteUrl,
          outputDir,
          pluginName: typeof args.plugin_name === "string" ? args.plugin_name : undefined,
          displayName: typeof args.display_name === "string" ? args.display_name : undefined,
        });
        return mcpTextResult({ status: "exported", ...exported });
      }
      return mcpTextResult(`Unsupported liftoff_plugin_bundle action "${action}"`, true);
    }

    if (toolName === "liftoff_manage_telemetry") {
      const action = typeof args.action === "string" ? args.action : "status";
      if (isRemoteHttp && (action === "configure" || action === "test")) {
        return mcpTextResult(
          {
            blocked: true,
            error:
              "Remote HTTP /mcp restricts liftoff_manage_telemetry to read-only 'status' and 'preview_context_slim'. Configure telemetry credentials from a local CLI or harness.",
          },
          true,
        );
      }
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");

      if (action === "status") {
        const targets = resolveActiveTelemetryTargets(cfg);
        const db = new AgentDatabase(dbPath);
        try {
          return mcpTextResult({
            provider: cfg.observability.provider,
            serviceName: cfg.observability.serviceName,
            activeTargets: targets.map((t) => ({
              kind: t.kind,
              label: t.label,
              tracesEndpoint: t.tracesEndpoint,
            })),
            contextSlimmer: cfg.contextSlimmer,
            scopedMemory: {
              scopedTopK: cfg.memory.scopedTopK,
              decayHalfLifeDays: cfg.memory.decayHalfLifeDays,
            },
            recentExports: listRecentTelemetryExports(db).slice(0, 10),
          });
        } finally {
          db.close();
        }
      }

      if (action === "configure") {
        const cfgUpdates: Record<string, string> = {};
        if (typeof args.provider === "string" && args.provider.trim()) {
          cfgUpdates.TELEMETRY_PROVIDER = args.provider.trim();
        }
        if (typeof args.endpoint === "string" && args.endpoint.trim()) {
          const prov = (cfgUpdates.TELEMETRY_PROVIDER ?? cfg.observability.provider).toLowerCase();
          if (prov === "langfuse") cfgUpdates.LANGFUSE_BASE_URL = args.endpoint.trim();
          else if (prov === "phoenix") cfgUpdates.PHOENIX_COLLECTOR_ENDPOINT = args.endpoint.trim();
          else if (prov === "posthog") cfgUpdates.POSTHOG_HOST = args.endpoint.trim();
          else cfgUpdates.OTEL_EXPORTER_OTLP_ENDPOINT = args.endpoint.trim();
        }
        if (typeof args.public_key === "string" && args.public_key.trim()) {
          cfgUpdates.LANGFUSE_PUBLIC_KEY = args.public_key.trim();
        }
        if ((cfgUpdates.TELEMETRY_PROVIDER ?? "").toLowerCase() === "posthog") {
          cfgUpdates.POSTHOG_LLM_ANALYTICS = "true";
        }
        if (typeof args.context_slim_mode === "string" && args.context_slim_mode.trim()) {
          cfgUpdates.AGENT_CONTEXT_SLIMMER = args.context_slim_mode.trim();
        }
        if (typeof args.scoped_top_k === "number" && Number.isFinite(args.scoped_top_k)) {
          cfgUpdates.AGENT_MEMORY_SCOPED_TOP_K = String(Math.max(1, Math.round(args.scoped_top_k)));
        }
        if (Object.keys(cfgUpdates).length > 0) {
          const cfgPath = path.join(repoDir, "agent.config.env");
          const exPath = path.join(repoDir, "agent.config.env.example");
          let content = fs.existsSync(cfgPath)
            ? fs.readFileSync(cfgPath, "utf8")
            : fs.existsSync(exPath)
              ? fs.readFileSync(exPath, "utf8")
              : "";
          for (const [k, v] of Object.entries(cfgUpdates)) {
            const escapedVal = v.replace(/"/g, '\\"');
            const re = new RegExp(`^${k}=.*$`, "m");
            if (re.test(content)) {
              content = content.replace(re, `${k}="${escapedVal}"`);
            } else {
              content = `${content.trimEnd()}\n${k}="${escapedVal}"\n`;
            }
          }
          fs.writeFileSync(cfgPath, content, "utf8");
        }
        const vaultUpdates: Record<string, string> = {};
        if (typeof args.secret_key === "string" && args.secret_key.trim()) {
          vaultUpdates.LANGFUSE_SECRET_KEY = args.secret_key.trim();
        }
        if (typeof args.api_key === "string" && args.api_key.trim()) {
          const prov = (cfgUpdates.TELEMETRY_PROVIDER ?? cfg.observability.provider).toLowerCase();
          if (prov === "phoenix") vaultUpdates.PHOENIX_API_KEY = args.api_key.trim();
          else if (prov === "posthog") vaultUpdates.POSTHOG_PROJECT_API_KEY = args.api_key.trim();
          else vaultUpdates.OTEL_EXPORTER_OTLP_HEADERS = `Authorization=Bearer ${args.api_key.trim()}`;
        }
        if (Object.keys(vaultUpdates).length > 0) {
          setVaultSecrets(repoDir, vaultUpdates);
        }
        return mcpTextResult({
          status: "configured",
          updatedConfigKeys: Object.keys(cfgUpdates),
          vaultedSecretKeys: Object.keys(vaultUpdates),
        });
      }

      if (action === "test") {
        const db = new AgentDatabase(dbPath);
        try {
          const nowMs = Date.now();
          const res = await exportRunTelemetrySpans({
            config: cfg,
            db,
            payload: {
              agentSlug: cfg.slug,
              agentName: cfg.name,
              runId: `mcp-telemetry-test-${nowMs}`,
              startedAt: new Date(nowMs - 30).toISOString(),
              finishedAt: new Date(nowMs).toISOString(),
              status: "completed",
              cli: cfg.cli,
              model: cfg.model,
              mode: cfg.mode,
              itemsTotal: 1,
              itemsActionRequired: 0,
              cacheHits: 1,
              evaluatedCount: 0,
              retriedCount: 0,
            },
          });
          return mcpTextResult(res, res.errors.length > 0);
        } finally {
          db.close();
        }
      }

      if (action === "preview_context_slim") {
        const db = new AgentDatabase(dbPath);
        try {
          const signals = await collectSignals(cfg, db);
          const mode =
            args.context_slim_mode === "off" ||
            args.context_slim_mode === "balanced" ||
            args.context_slim_mode === "aggressive"
              ? args.context_slim_mode
              : cfg.contextSlimmer.mode;
          const slimmed = slimSignalBatchForPrompt(signals, {
            mode,
            maxFieldChars: cfg.contextSlimmer.maxFieldChars,
          });
          return mcpTextResult({
            itemsCount: signals.length,
            stats: slimmed.stats,
          });
        } finally {
          db.close();
        }
      }

      return mcpTextResult(`Unsupported liftoff_manage_telemetry action "${action}"`, true);
    }

    if (toolName === "liftoff_golden_eval") {
      const action = typeof args.action === "string" ? args.action : "run";
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
      try {
        if (action === "list") {
          const cases = db.listEvalCases(200);
          return mcpTextResult({ totalCases: cases.length, cases });
        }
        if (action === "capture") {
          return mcpTextResult(syncGoldenEvalCasesFromHistory(db));
        }
        if (action === "add") {
          const itemId = typeof args.item_id === "string" ? args.item_id.trim() : "";
          const title = typeof args.title === "string" ? args.title.trim() : itemId;
          if (!itemId || !title) {
            return mcpTextResult("liftoff_golden_eval 'add' requires item_id and title.", true);
          }
          const rawPrio = typeof args.expected_priority === "string" ? args.expected_priority : "";
          const expectedPriority =
            rawPrio === "critical" || rawPrio === "high" || rawPrio === "medium" || rawPrio === "low"
              ? rawPrio
              : undefined;
          const added = addManualGoldenEvalCase(db, {
            id: typeof args.case_id === "string" ? args.case_id : undefined,
            itemId,
            title,
            evidenceText:
              typeof args.evidence_text === "string" && args.evidence_text.trim()
                ? args.evidence_text
                : title,
            expectedActionRequired: Boolean(args.expected_action_required),
            expectedPriority,
            expectedOwner: typeof args.expected_owner === "string" ? args.expected_owner : undefined,
          });
          return mcpTextResult(added);
        }
        if (action === "remove") {
          const id = typeof args.case_id === "string" ? args.case_id.trim() : "";
          if (!id) {
            return mcpTextResult("liftoff_golden_eval 'remove' requires case_id.", true);
          }
          return mcpTextResult({ id, removed: db.removeEvalCase(id) });
        }
        if (action === "run") {
          syncGoldenEvalCasesFromHistory(db);
          const defaultMode = isRemoteHttp ? "heuristic" : "cli";
          const evalMode =
            args.mode === "heuristic" || args.mode === "cli"
              ? isRemoteHttp
                ? "heuristic"
                : args.mode
              : defaultMode;
          const report = await runGoldenEvalSuite({
            db,
            config: cfg,
            mode: evalMode,
            cliOverride: typeof args.cli === "string" ? (args.cli as CliProvider) : undefined,
            modelOverride: typeof args.model === "string" ? args.model : undefined,
            minPassRate:
              typeof args.min_pass_rate === "number" ? args.min_pass_rate : undefined,
          });
          return mcpTextResult(report, !report.passed);
        }
        return mcpTextResult(`Unsupported liftoff_golden_eval action "${action}"`, true);
      } finally {
        db.close();
      }
    }

    if (toolName === "liftoff_db_guard") {
      const action = typeof args.action === "string" ? args.action : "check";
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );

      if (action === "check") {
        const report = await auditConnectorAndDbSafety(repoDir, { liveProbe: false });
        return mcpTextResult(report, !report.ok);
      }

      if (action === "sql_role") {
        const eng =
          typeof args.engine === "string" ? (args.engine as SqlGuardEngine) : "postgres";
        const ddl = generateReadOnlyDatabaseRoleSql({
          engine: eng,
          roleName: typeof args.role_name === "string" ? args.role_name : undefined,
          databaseName: typeof args.database_name === "string" ? args.database_name : undefined,
        });
        return mcpTextResult({ engine: eng, ddl });
      }

      if (action === "inspect_call") {
        const connectorId =
          typeof args.connector_id === "string" && args.connector_id.trim()
            ? args.connector_id.trim()
            : "mcp";
        const tool = typeof args.tool_name === "string" ? args.tool_name.trim() : "";
        if (!tool) {
          return mcpTextResult("liftoff_db_guard 'inspect_call' requires tool_name.", true);
        }
        const toolArgs =
          args.tool_args && typeof args.tool_args === "object"
            ? (args.tool_args as Record<string, unknown>)
            : {};
        const policy = loadConnectorGuardPolicy(repoDir);
        const verdict = inspectConnectorToolCall({
          connectorId,
          toolName: tool,
          args: toolArgs,
          policy,
        });
        return mcpTextResult(verdict, verdict.decision === "block_destructive");
      }

      if (action === "wrap_mcp") {
        if (isRemoteHttp) {
          return mcpTextResult(
            "liftoff_db_guard 'wrap_mcp' modifies workspace .mcp.json and must be run locally or via CLI.",
            true,
          );
        }
        return mcpTextResult(wrapWorkspaceStdioMcpServers(repoDir));
      }

      if (action === "explain") {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        const relSqlite = typeof args.sqlite_path === "string" ? args.sqlite_path.trim() : "";
        if (!query || !relSqlite) {
          return mcpTextResult(
            "liftoff_db_guard 'explain' over MCP requires query and workspace-relative sqlite_path (use CLI for live Postgres/MySQL EXPLAIN).",
            true,
          );
        }
        const resolvedSqlite = path.resolve(repoDir, relSqlite);
        assertWorkspacePathConfined(repoDir, resolvedSqlite);
        const res = explainReadOnlySqlSafety({
          engine: "sqlite",
          query,
          connectionUrlOrPath: resolvedSqlite,
        });
        return mcpTextResult(res, !res.ok);
      }

      if (action === "policy") {
        const updates: Record<string, unknown> = {};
        if (typeof args.max_bulk_items === "number") updates.maxBulkItems = args.max_bulk_items;
        if (typeof args.max_budget_delta_pct === "number")
          updates.maxBudgetDeltaPct = args.max_budget_delta_pct;
        if (typeof args.max_daily_spend_usd === "number")
          updates.maxDailySpendUsd = args.max_daily_spend_usd;
        if (Object.keys(updates).length > 0 && isRemoteHttp) {
          return mcpTextResult(
            "Mutating connector-policy.json over remote HTTP /mcp is blocked; inspect policy or edit locally.",
            true,
          );
        }
        const policy =
          Object.keys(updates).length > 0
            ? saveConnectorGuardPolicy(repoDir, updates)
            : loadConnectorGuardPolicy(repoDir);
        return mcpTextResult(policy);
      }

      if (action === "ledger") {
        return mcpTextResult(loadOrgGuardrailLedger(repoDir, { homeDir: ctx?.homeDir }));
      }

      if (action === "enroll") {
        if (isRemoteHttp) {
          return mcpTextResult(
            "liftoff_db_guard 'enroll' writes workspace hooks/policy and must be run from a local AI harness or CLI.",
            true,
          );
        }
        const rawRole = typeof args.guardrail_role === "string" ? args.guardrail_role : "marketer";
        const role: OrgGuardrailRole =
          rawRole === "analyst" || rawRole === "operator" || rawRole === "builder"
            ? rawRole
            : "marketer";
        const enrolled = enrollTeamGuardrails({
          repoDir,
          role,
          actorEmail: typeof args.actor_email === "string" ? args.actor_email : undefined,
          homeDir: ctx?.homeDir,
        });
        return mcpTextResult({ status: "enrolled", ...enrolled });
      }

      if (action === "isolate") {
        if (isRemoteHttp) {
          return mcpTextResult(
            "liftoff_db_guard 'isolate' creates a local sandbox worktree and must be run locally.",
            true,
          );
        }
        return mcpTextResult(
          prepareIsolatedSandboxSession({
            repoDir,
            actorEmail: typeof args.actor_email === "string" ? args.actor_email : undefined,
          }),
        );
      }

      if (action === "reset_breaker") {
        const cid = typeof args.connector_id === "string" ? args.connector_id.trim() : "";
        if (!cid) {
          return mcpTextResult("liftoff_db_guard 'reset_breaker' requires connector_id.", true);
        }
        const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
        fs.mkdirSync(cfg.dataDir, { recursive: true });
        const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
        try {
          resetConnectorBreaker(db, cid);
        } finally {
          db.close();
        }
        return mcpTextResult({ connectorId: cid, status: "closed", reset: true });
      }

      return mcpTextResult(`Unsupported liftoff_db_guard action "${action}"`, true);
    }

    if (toolName === "liftoff_sandbox") {
      const action = typeof args.action === "string" ? args.action : "status";
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );

      if (action === "status") {
        const report = inspectOsSandboxCapabilities(repoDir);
        return mcpTextResult(report, report.blockers.length > 0);
      }

      if (action === "policy") {
        const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
        const mode: SandboxMode =
          args.sandbox_mode === "workspace-write"
            ? "workspace-write"
            : args.sandbox_mode === "read-only"
              ? "read-only"
              : cfg.sandbox;
        if (args.write_policy && isRemoteHttp) {
          return mcpTextResult(
            "Writing agent/openshell-policy.yaml over remote HTTP /mcp is blocked; run locally or omit write_policy.",
            true,
          );
        }
        const egressHosts = readConfiguredAllowedEgressHosts(repoDir);
        const yaml = generateOpenShellPolicyYaml({
          workspaceDir: cfg.workspaceDir,
          sandboxMode: mode,
          allowedEgressHosts: egressHosts,
        });
        const writtenPath = args.write_policy
          ? writeOpenShellPolicyFile(repoDir, {
              sandboxMode: mode,
              allowedEgressHosts: egressHosts,
            })
          : null;
        return mcpTextResult({ sandboxMode: mode, writtenPath, yaml });
      }

      if (action === "set") {
        if (isRemoteHttp) {
          return mcpTextResult(
            "Mutating AGENT_SANDBOX_DRIVER over remote HTTP /mcp is blocked; run locally via CLI or stdio MCP.",
            true,
          );
        }
        const rawDriver = typeof args.driver === "string" ? args.driver.trim().toLowerCase() : "";
        if (!["auto", "bwrap", "openshell", "native"].includes(rawDriver)) {
          return mcpTextResult(
            "liftoff_sandbox 'set' requires driver ('auto' | 'bwrap' | 'openshell' | 'native').",
            true,
          );
        }
        const normalized = normalizeOsSandboxDriver(rawDriver);
        const modeOverride =
          args.sandbox_mode === "workspace-write" || args.sandbox_mode === "read-only"
            ? args.sandbox_mode
            : undefined;
        const gwOverride =
          typeof args.gateway_url === "string" ? args.gateway_url.trim() : undefined;
        const preflight = inspectOsSandboxCapabilities(repoDir, {
          envOverrides: {
            AGENT_SANDBOX_DRIVER: normalized,
            ...(modeOverride ? { AGENT_SANDBOX: modeOverride } : {}),
            ...(gwOverride !== undefined ? { OPENSHELL_GATEWAY_URL: gwOverride } : {}),
          },
        });
        if (
          preflight.blockers.length > 0 &&
          !args.force &&
          (normalized === "bwrap" || normalized === "openshell")
        ) {
          return mcpTextResult({ ok: false, preflight }, true);
        }
        const cfgUpdates: Record<string, string> = {
          AGENT_SANDBOX_DRIVER: normalized,
        };
        if (modeOverride) cfgUpdates.AGENT_SANDBOX = modeOverride;
        if (gwOverride !== undefined) cfgUpdates.OPENSHELL_GATEWAY_URL = gwOverride;

        const cfgPath = path.join(repoDir, "agent.config.env");
        const exPath = path.join(repoDir, "agent.config.env.example");
        let content = fs.existsSync(cfgPath)
          ? fs.readFileSync(cfgPath, "utf8")
          : fs.existsSync(exPath)
            ? fs.readFileSync(exPath, "utf8")
            : "";
        for (const [k, v] of Object.entries(cfgUpdates)) {
          const escapedVal = v.replace(/"/g, '\\"');
          const re = new RegExp(`^${k}=.*$`, "m");
          if (re.test(content)) {
            content = content.replace(re, `${k}="${escapedVal}"`);
          } else {
            content = `${content.trimEnd()}\n${k}="${escapedVal}"\n`;
          }
        }
        fs.writeFileSync(cfgPath, content, "utf8");

        let writtenPolicyPath: string | null = null;
        if (normalized === "openshell") {
          writtenPolicyPath = writeOpenShellPolicyFile(repoDir, {
            sandboxMode: modeOverride ?? preflight.sandboxMode,
            allowedEgressHosts: readConfiguredAllowedEgressHosts(repoDir),
          });
        }
        return mcpTextResult({
          ok: true,
          configPath: cfgPath,
          updated: cfgUpdates,
          writtenPolicyPath,
          resolvedDriver: preflight.resolvedDriver,
          warnings: preflight.warnings,
        });
      }

      return mcpTextResult(`Unsupported liftoff_sandbox action "${action}"`, true);
    }

    if (toolName === "liftoff_staging_twin") {
      const action = String(args.action ?? "list").trim().toLowerCase();
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfg = loadConfig({
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: path.join(repoDir, ".agent-data"),
      });
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");

      if (action === "list") {
        const twins = listDraftStagingTwins(dbPath);
        return mcpTextResult({ count: twins.length, twins });
      }

      if (action === "preview") {
        const lookupId = String(args.id ?? "").trim();
        if (!lookupId) {
          return mcpTextResult("liftoff_staging_twin 'preview' requires id.", true);
        }
        const twin = getDraftStagingTwinByActionOrId(dbPath, lookupId);
        if (!twin) {
          return mcpTextResult(`Draft staging twin "${lookupId}" not found.`, true);
        }
        return mcpTextResult({
          twin,
          previewUrlPath: `/actions/${twin.actionId}/preview`,
        });
      }

      if (action === "stage") {
        const liveUrl = String(args.live_url ?? "").trim();
        if (!liveUrl) {
          return mcpTextResult("liftoff_staging_twin 'stage' requires live_url.", true);
        }
        const actorEmail =
          ctx?.transport === "http" && ctx.viewer
            ? ctx.viewer.email
            : `${process.env.USER || "local-chat"}@local-mcp`;
        const methodRaw = String(args.method ?? "PUT").trim().toUpperCase();
        const promoteMethod: "POST" | "PUT" | "PATCH" =
          methodRaw === "POST" || methodRaw === "PATCH" ? methodRaw : "PUT";
        const created = await createStagedDraftTwin({
          repoDir,
          dbPath,
          provider: typeof args.provider === "string" ? (args.provider as StagingProviderId) : undefined,
          liveTargetUrl: liveUrl,
          isolatedDraftUrl: typeof args.draft_url === "string" ? args.draft_url : undefined,
          authEnvVar: typeof args.auth_env === "string" ? args.auth_env : undefined,
          actorEmail,
          resourceTitle: typeof args.title === "string" ? args.title : undefined,
          beforeSnapshot:
            args.before_snapshot && typeof args.before_snapshot === "object"
              ? (args.before_snapshot as Record<string, unknown>)
              : undefined,
          beforeCells:
            args.before_cells && typeof args.before_cells === "object"
              ? (args.before_cells as Record<string, string>)
              : undefined,
          proposedPayload:
            args.payload && typeof args.payload === "object"
              ? (args.payload as Record<string, unknown>)
              : {},
          promoteMethod,
          fetchLiveBaseline:
            args.fetch_live_baseline === undefined ? true : Boolean(args.fetch_live_baseline),
          pushRemoteDraft: Boolean(args.push_remote_draft),
        });
        return mcpTextResult({
          ok: true,
          twinId: created.twin.twinId,
          actionId: created.stagedAction.id,
          previewPath: `/actions/${created.stagedAction.id}/preview`,
          impactReceipt: created.twin.impactReceipt,
          qaFindings: created.twin.qaFindings,
        });
      }

      if (action === "promote") {
        const lookupId = String(args.id ?? "").trim();
        if (!lookupId) {
          return mcpTextResult("liftoff_staging_twin 'promote' requires id.", true);
        }
        const twin = getDraftStagingTwinByActionOrId(dbPath, lookupId);
        const actionId = twin?.actionId ?? lookupId;
        const storage = createStorageAdapter(cfg);
        const actorEmail =
          ctx?.transport === "http" && ctx.viewer
            ? ctx.viewer.email
            : `${process.env.USER || "local-chat"}@local-mcp`;
        const updated = await decideAndExecuteStagedAction({
          dbPath,
          trustMode: cfg.trustMode,
          repoDir,
          storage,
          actionId,
          decision: "approve",
          actorEmail,
        });
        return mcpTextResult(updated, updated.status !== "executed");
      }

      if (action === "undo") {
        const lookupId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : undefined;
        const twin = lookupId ? getDraftStagingTwinByActionOrId(dbPath, lookupId) : undefined;
        const actionId = twin?.actionId ?? lookupId;
        const actorEmail =
          ctx?.transport === "http" && ctx.viewer
            ? ctx.viewer.email
            : `${process.env.USER || "local-chat"}@local-mcp`;
        const undoRes = await undoExecutedAction({
          dbPath,
          repoDir,
          actionId,
          actor: actorEmail,
        });
        return mcpTextResult(undoRes, !undoRes.ok);
      }

      return mcpTextResult(`Unsupported liftoff_staging_twin action "${action}"`, true);
    }

    if (toolName === "liftoff_pqc") {
      const action = String(args.action ?? "status").trim().toLowerCase();
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);

      if (action === "status") {
        return mcpTextResult(inspectPqcCapabilities());
      }

      if (action === "digest") {
        if (typeof args.file_path === "string" && args.file_path.trim()) {
          const confined = assertWorkspacePathConfined(repoDir, args.file_path.trim());
          const buf = fs.readFileSync(confined);
          return mcpTextResult({
            filePath: args.file_path.trim(),
            ...computeQuantumSafeDualDigest(buf),
          });
        }
        const textVal = typeof args.text === "string" ? args.text : "";
        return mcpTextResult(computeQuantumSafeDualDigest(textVal));
      }

      if (action === "keygen") {
        const forceClassicalFallback = Boolean(args.force_classical);
        return mcpTextResult({
          capabilities: inspectPqcCapabilities(),
          signingKeyPair: generateHybridPqcSigningKeyPair({ forceClassicalFallback }),
          kemKeyPair: generateHybridPqcKemKeyPair({ forceClassicalFallback }),
        });
      }

      return mcpTextResult(`Unsupported liftoff_pqc action "${action}"`, true);
    }

    if (toolName === "liftoff_trust_dial") {
      const action = String(args.action ?? "status").trim().toLowerCase();
      const explicitAgent = typeof args.agent === "string" ? args.agent : undefined;
      const repoDir = resolveTargetAgentRepo(explicitAgent, ctx);
      const cfg = loadConfig({
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: path.join(repoDir, ".agent-data"),
      });
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      const actorEmail =
        ctx?.transport === "http" && ctx.viewer
          ? ctx.viewer.email
          : `${process.env.USER || "local-chat"}@local-mcp`;

      if (action === "status") {
        return mcpTextResult(await loadSharedTrustDialState({
          repoDir, dbPath, storage: createStorageAdapter(cfg), trustMode: cfg.trustMode,
        }));
      }

      if (action === "set_stage") {
        const stageRaw = String(args.stage ?? "").trim().toLowerCase();
        if (!isValidTrustDialStage(stageRaw)) {
          return mcpTextResult(
            `liftoff_trust_dial 'set_stage' requires stage ("shadow", "approval", or "autopilot").`,
            true,
          );
        }
        const updated = await setSharedTrustDialStage(createStorageAdapter(cfg), {
          repoDir,
          dbPath,
          stage: stageRaw,
          actorEmail,
        });
        return mcpTextResult(updated);
      }

      if (action === "review_item") {
        const itemId = String(args.item_id ?? "").trim();
        const verdictRaw = String(args.verdict ?? "").trim().toLowerCase();
        if (!itemId || !isValidTrustReviewVerdict(verdictRaw)) {
          return mcpTextResult(
            `liftoff_trust_dial 'review_item' requires item_id and verdict ("match" or "mismatch").`,
            true,
          );
        }
        let runId = typeof args.run_id === "string" ? args.run_id.trim() : "";
        if (!runId && fs.existsSync(dbPath)) {
          const db = new AgentDatabase(dbPath, { readOnly: true });
          try {
            runId = db.getRun()?.runId ?? "";
          } finally {
            db.close();
          }
        }
        if (!runId) {
          runId = "mcp-review";
        }
        const updated = recordTrustItemReview({
          repoDir,
          dbPath,
          runId,
          itemId,
          verdict: verdictRaw,
          reviewerEmail: actorEmail,
          note: typeof args.note === "string" ? args.note : undefined,
        });
        return mcpTextResult(updated);
      }

      if (action === "list_share_links") {
        const links = listClientShareLinks(dbPath);
        return mcpTextResult({ count: links.length, links });
      }

      if (action === "create_share_link") {
        const clientScope = String(args.client_scope ?? "").trim();
        if (!clientScope) {
          return mcpTextResult("liftoff_trust_dial 'create_share_link' requires client_scope.", true);
        }
        const baseUrl =
          typeof args.base_url === "string" && args.base_url.trim()
            ? args.base_url.trim()
            : `http://127.0.0.1:${cfg.ui.port}`;
        const ttlDays = typeof args.ttl_days === "number" ? args.ttl_days : 7;
        const issued = issueClientShareLink({
          dbPath,
          baseUrl,
          clientScope,
          clientDisplayName:
            typeof args.client_display_name === "string" ? args.client_display_name : undefined,
          ttlDays,
          actorEmail,
        });
        return mcpTextResult(issued);
      }

      if (action === "revoke_share_link") {
        const shareId = String(args.share_id ?? "").trim();
        if (!shareId) {
          return mcpTextResult("liftoff_trust_dial 'revoke_share_link' requires share_id.", true);
        }
        const revoked = revokeClientShareLink({ dbPath, shareId, actorEmail });
        return mcpTextResult({ ok: revoked, shareId }, !revoked);
      }

      return mcpTextResult(`Unsupported liftoff_trust_dial action "${action}"`, true);
    }

    if (toolName === "liftoff_recommend_stack") {
      const repoDir = resolveTargetAgentRepo(
        typeof args.agent === "string" ? args.agent : undefined,
        ctx,
      );
      const action = String(args.action ?? "recommend").trim().toLowerCase();
      if (action === "recommend") {
        const goal = String(args.goal ?? "").trim();
        if (!goal) {
          return mcpTextResult("liftoff_recommend_stack 'recommend' requires goal.", true);
        }
        return mcpTextResult(recommendAgentArchitecture(goal));
      }
      if (action === "list_flagged") {
        const requests = listMissingConnectorRequests(repoDir);
        return mcpTextResult({ count: requests.length, requests });
      }
      if (action === "flag_missing_connector") {
        const connectorName = String(args.connector_name ?? "").trim();
        if (!connectorName) {
          return mcpTextResult(
            "liftoff_recommend_stack 'flag_missing_connector' requires connector_name.",
            true,
          );
        }
        const actorEmail =
          ctx?.viewer?.email ||
          (typeof args.requested_by === "string" && args.requested_by.trim()
            ? args.requested_by.trim()
            : `${process.env.USER || "operator"}@mcp`);
        const saved = recordMissingConnectorRequest({
          repoDir,
          connectorName,
          useCase: typeof args.use_case === "string" ? args.use_case : undefined,
          requestedBy: actorEmail,
        });
        return mcpTextResult(saved);
      }
      return mcpTextResult(`Unsupported liftoff_recommend_stack action "${action}"`, true);
    }

    return mcpTextResult(`Unknown MCP tool "${toolName}"`, true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return mcpTextResult(`LiftOff MCP error: ${scrubSecrets(msg)}`, true);
  }
}

export const handleToolCall = executeLiftoffMcpTool;

export async function handleMcpJsonRpcMessage(
  req: JsonRpcRequest,
  ctx?: McpServerContextOptions,
): Promise<JsonRpcResponse | null> {
  // JSON-RPC notifications have no `id` and expect zero response frame
  if (req.id === undefined) {
    return null;
  }

  switch (req.method) {
    case "initialize": {
      const clientVersion =
        typeof req.params?.protocolVersion === "string"
          ? req.params.protocolVersion
          : MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: clientVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "liftoff",
            version: getInstalledLiftoffVersion(),
          },
          instructions:
            "LiftOff provides pre-analyzed operational data from your autonomous cloud agents (Slack, ClickUp, HubSpot, Linear, GitHub) plus human team overrides. Call `liftoff_get_briefing` or `liftoff_query_items` BEFORE re-querying raw Slack/ClickUp MCPs! If a response includes `updateAdvisory`, let the user know a newer LiftOff version is available and offer `liftoff upgrade` (or `liftoff upgrade --vm` for their cloud VM).",
        },
      };
    }

    case "ping": {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {},
      };
    }

    case "tools/list": {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: LIFTOFF_MCP_TOOLS,
        },
      };
    }

    case "tools/call": {
      const toolName = String(req.params?.name ?? "");
      const rawArgs =
        req.params?.arguments && typeof req.params.arguments === "object"
          ? (req.params.arguments as Record<string, unknown>)
          : {};
      const toolRes = await executeLiftoffMcpTool(toolName, rawArgs, ctx);
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: toolRes,
      };
    }

    case "resources/list": {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: { resources: [] },
      };
    }

    case "prompts/list": {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: { prompts: [] },
      };
    }

    default: {
      return {
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32601,
          message: `Method not found: ${req.method}`,
        },
      };
    }
  }
}

/**
 * Runs the newline-delimited JSON-RPC 2.0 MCP server over `stdin`/`stdout`.
 * Redirects `console.log` to `stderr` so `stdout` stays 100% pure JSON-RPC frames.
 */
export async function startLiftoffMcpStdioServer(
  ctx?: McpServerContextOptions,
): Promise<void> {
  console.log = (...args: unknown[]) => {
    process.stderr.write(args.map(String).join(" ") + "\n");
  };

  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Content-Length:")) {
      continue;
    }
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(line) as JsonRpcRequest;
    } catch {
      const parseErr: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
      process.stdout.write(JSON.stringify(parseErr) + "\n");
      continue;
    }

    const response = await handleMcpJsonRpcMessage(parsed, ctx);
    if (response) {
      process.stdout.write(JSON.stringify(response) + "\n");
    }
  }
}
