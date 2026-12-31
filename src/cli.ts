#!/usr/bin/env node
import { activeEngine, manageEngine } from "./onboarding/upgrade.ts";
import { handleCodeTask } from "./agent/code-task.ts";
import { offboardInventory, verifyCloudResource, previewOffboard, confirmOffboard, scopeLabels } from "./onboarding/offboard.ts";
import { describeRunStatus, nextAction, observeHostRunner, readRunStatus, recordScheduler } from "./onboarding/run-status.ts";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { decideAndExecuteStagedAction } from "./agent/action-queue.ts";
import {
  listActionUndoRecords,
  runPostActionVerificationPass,
  undoExecutedAction,
} from "./agent/action-undo-verify.ts";
import {
  configureBotBridge,
  normalizeBotBridgeProvider,
} from "./agent/bot-bridges.ts";
import {
  configureComputerUse,
  inspectComputerUseEnvironment,
  normalizeComputerUseVisionEngine,
  runComputerUseAgent,
} from "./agent/computer-use.ts";
import {
  evaluateTierZeroWakeupFilter,
  flushQuietHoursMorningBrief,
  loadWakeupSettings,
  saveWakeupSettings,
  type WakeupSettings,
} from "./agent/event-wakeup.ts";
import { backtestPlaybookRuleOnHistory } from "./agent/playbook-eval.ts";
import { collectSignals, type RawSignalItem } from "./agent/collector.ts";
import { slimSignalBatchForPrompt } from "./agent/context-slimmer.ts";
import {
  addManualGoldenEvalCase,
  runGoldenEvalSuite,
  syncGoldenEvalCasesFromHistory,
} from "./agent/golden-eval.ts";
import {
  exportRunTelemetrySpans,
  listRecentTelemetryExports,
  resolveActiveTelemetryTargets,
} from "./agent/observability.ts";
import { executeInboundReply } from "./agent/reply-router.ts";
import {
  computeWeeklyRoiLedger,
  dispatchWeeklyRoiDigest,
  formatWeeklyRoiDigestMarkdown,
} from "./agent/roi-ledger.ts";
import {
  auditKnowledgeRepoForTeamBrain,
  ensureTeamBrainSchema,
  ingestCanonMarkdownFolder,
  queryTeamBrain,
  recordAtomicFact,
} from "./agent/team-brain.ts";
import {
  exportRemoteDeskPlugin,
  installLiftoffPluginLocally,
  verifyRepoPluginPackage,
} from "./mcp/plugin-pack.ts";
import {
  buildZeroTerminalLaunchBundle,
  configureAutopilotMode,
} from "./onboarding/browser-launch.ts";
import {
  discoverLocalMcpConnectorsForCloud,
  listVaultedMcpGrants,
  resolveZeroLeakageVaultDir,
} from "./security/mcp-proxy.ts";
import {
  addConnectorPreset,
  DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
  enableMcpPreset,
  loadConnectorsConfig,
  retryNotification,
  saveConnectorsConfig,
} from "./agent/connectors.ts";
import { listUnresolvedDeliveries, readDeliveryReport, resolveDelivery } from "./agent/delivery.ts";
import { runBoundedMapReduceSwarm } from "./agent/swarm.ts";
import { runWatchdogHealthCheck } from "./agent/watchdog.ts";
import {
  dispatchToPeerAgent,
  loadPeersConfig,
  removePeerAgent,
  resolveMeshSecret,
  upsertPeerAgent,
} from "./agent/peer-mesh.ts";
import {
  isSafeLearnedRule,
  recordRunMemoryAndCompact,
  runSelfImprovementPass,
} from "./agent/memory.ts";
import { runAgentPipeline } from "./agent/pipeline.ts";
import {
  addTeamRole,
  loadTeamSpec,
  removeTeamRole,
  type RoleCliSetting,
  setTeamRolePaused,
} from "./agent/team.ts";
import {
  isValidTrustDialStage,
  isValidTrustReviewVerdict,
  loadSharedTrustDialState,
  recordTrustItemReview,
  setSharedTrustDialStage,
} from "./agent/trust-dial.ts";
import {
  killAllActiveChildProcesses,
  MockSubscriptionCliExecutor,
  ProcessSubscriptionCliExecutor,
} from "./cli-runner/executor.ts";
import { FailoverSubscriptionCliExecutor } from "./cli-runner/failover.ts";
import {
  formatAccountTarget,
  listSavedAccountProfiles,
  resolveAccountProfileDir,
  rotateToNextFallbackAccount,
  saveFailoverChainSettings,
  switchConfiguredAgentAccount,
} from "./cli-runner/accounts.ts";
import { loadContinuationCheckpoint } from "./agent/continuation.ts";
import {
  type AgentExecutionMode,
  type CliProvider,
  type ContextSlimmerMode,
  loadConfig,
  parseEnvFileContent,
  type SandboxMode,
  type TelemetryProviderSetting,
} from "./config.ts";
import { syncLocalMcpsToWorkspace } from "./mcp/sync-local.ts";
import {
  connectCloudSubscriptionCrossPlatform,
  deployToCloudProvider,
  getCloudDeploymentSummary,
  loadDeploymentTarget,
  resolveRunNow,
  runOnboardingPreflight,
  shareCloudUiAccess,
  storeCloudRuntimeSecret,
} from "./onboarding/cloud-ops.ts";
import {
  BillingFailsafeBlockedError,
  configureStandaloneAgentSettings,
  resolveSafeAgentWorkspaceDir,
  runUnifiedCloudDeploy,
} from "./onboarding/deployer.ts";
import {
  VM_HARNESS_CATALOG,
  VM_TOOLPACK_CATALOG,
} from "./onboarding/vm-capabilities.ts";
import {
  buildVmHandoffSummary,
  persistVmHandoffArtifacts,
} from "./onboarding/vm-handoff.ts";
import { copyTextToSystemClipboard } from "./onboarding/windows-compat.ts";
import {
  inspectComputerReadiness,
  MissingPrerequisiteGuidedError,
  runGuidedSetupAction,
} from "./onboarding/auto-setup.ts";
import {
  CURATED_BLUEPRINTS,
  exportShareableBlueprint,
  importShareableBlueprint,
  type LiftoffBlueprintCategory,
  inspectMigration,
  migrateAgentCloudHost,
} from "./onboarding/blueprints.ts";
import { issueSignedReauthLink, listReauthLinks } from "./onboarding/reauth-links.ts";
import {
  applyStarterRecipe,
  getRecipeSourceGuide,
  runPracticePreview,
  STARTER_RECIPES,
} from "./onboarding/recipes.ts";
import {
  formatRecommendationCardText,
  listMissingConnectorRequests,
  recommendAgentArchitecture,
  recordMissingConnectorRequest,
} from "./onboarding/recommender.ts";
import {
  inspectAllOAuthProviders,
  inspectOAuthProviderStatus,
  runLoopbackOAuthBrowserFlow,
  saveDeveloperTokenFallback,
} from "./onboarding/oauth-connect.ts";
import {
  evaluateFreeTierFailsafe,
  formatFreeTierFailsafeMessage,
} from "./onboarding/free-tier-guard.ts";
import {
  installOpenModelOnTarget,
  OPEN_MODEL_CATALOG,
  OpenModelRamFailsafeError,
} from "./onboarding/open-models.ts";
import {
  formatSecurityAuditText,
  runSecurityAudit,
} from "./security/audit.ts";
import { controlDataDir } from "./security/control-evidence.ts";
import { deploymentEvidence, formatDeploymentEvidence } from "./security/provider-review.ts";
import {
  auditConnectorAndDbSafety,
  explainReadOnlySqlSafety,
  generateReadOnlyDatabaseRoleSql,
  inspectConnectorToolCall,
  loadConnectorGuardPolicy,
  resetConnectorBreaker,
  runStdioMcpFirewallProxy,
  saveConnectorGuardPolicy,
  type SqlGuardEngine,
  wrapWorkspaceStdioMcpServers,
} from "./security/connector-guard.ts";
import {
  enrollTeamGuardrails,
  evaluatePreToolUseHook,
  loadOrgGuardrailLedger,
  type OrgGuardrailRole,
  prepareIsolatedSandboxSession,
  runSessionStopProtectedSave,
} from "./security/team-guardrails.ts";
import {
  createStagedDraftTwin,
  getDraftStagingTwinByActionOrId,
  listDraftStagingTwins,
  type StagingProviderId,
} from "./security/draft-staging.ts";
import {
  inspectExternalOutboxQuarantine,
  stageQuarantinedOutboxAction,
} from "./security/outbox-quarantine.ts";
import {
  computeQuantumSafeDualDigest,
  generateHybridPqcKemKeyPair,
  generateHybridPqcSigningKeyPair,
  inspectPqcCapabilities,
} from "./security/pqc.ts";
import {
  formatLiveVerificationText,
  runLiveVerification,
} from "./onboarding/verify-live.ts";
import { setEmergencyLockdownState } from "./security/defense-layers.ts";
import {
  generateOpenShellPolicyYaml,
  inspectOsSandboxCapabilities,
  normalizeOsSandboxDriver,
  readConfiguredAllowedEgressHosts,
  writeOpenShellPolicyFile,
} from "./security/os-sandbox.ts";
import {
  detectConfiguredCloudVaultTarget,
  inspectVaultStatus,
  migratePlaintextEnvToVault,
  removeVaultSecret,
  rotateVaultKey,
  setVaultSecrets,
  syncVaultToCloudProvider,
} from "./security/vault.ts";
import { estimateAgentInfraCost, estimateFleetInfraCost, formatFleetCostText } from "./onboarding/cost.ts";
import {
  addFleetAgent,
  discoverFleetDirectories,
  listFleetAgents,
  removeFleetAgent,
  setAgentPausedState,
} from "./onboarding/fleet.ts";
import { installLiftoffMcpToLocalClients } from "./mcp/install.ts";
import { startLiftoffMcpStdioServer } from "./mcp/server.ts";
import { slugifyAgentName } from "./onboarding/cloud-ops.ts";
import {
  replicateArtifactToCloudAgent,
  syncArtifactFromRegisteredUrl,
} from "./onboarding/artifact-replicator.ts";
import { importLocalAgentFolder } from "./onboarding/importer.ts";
import { installGlobalSkills, scaffoldAgentProject } from "./onboarding/scaffolder.ts";
import {
  formatSkillScanReportText,
  installSkillsFromSource,
  listInstalledWorkspaceSkills,
  removeWorkspaceSkill,
  scanSkillsFromSource,
  type SkillHarnessTarget,
  SkillSecurityBlockedError,
} from "./onboarding/skills.ts";
import { parseHumanSchedule } from "./onboarding/schedule.ts";
import { configureRecovery, recoveryStatus, scheduleTick } from "./onboarding/recovery.ts";
import { previewSchedule, reviewRunAccess, savedScheduleWarning } from "./onboarding/run-review.ts";
import {
  collectInteractiveWizardAnswers,
  createTerminalPromptDriver,
  formatHumanBootstrapCard,
  formatUnknownCommandMessage,
  normalizeCliInvocation,
  shouldLaunchInteractiveWizard,
  WizardCancelledError,
} from "./onboarding/tty-wizard.ts";
import { remixSharedViewWithAi, type ViewRemixRequest } from "./server/multiplayer.ts";
import {
  issueClientShareLink,
  listClientShareLinks,
  revokeClientShareLink,
} from "./server/client-share.ts";
import { startUiServer } from "./server/serve.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type PipelineTriggerRequest,
  publishDatabaseToStorage,
  syncDatabaseFromStorage,
  withSingleWriterLock,
} from "./storage/db.ts";
import {
  describeDatabaseRetention,
  syncSnapshotToExternalDb,
} from "./storage/external-db.ts";
import {
  backfillPersistenceFromSqlite,
  buildPersistenceProvisionCommand,
  configurePersistenceBackend,
  normalizePersistenceBackend,
  PERSISTENCE_CATALOG,
  PersistencePaidTierBlockedError,
} from "./storage/persistence.ts";
import {
  setAgentTokenSaverMode,
  TOKEN_SAVER_MODES,
} from "./agent/token-saver.ts";
import {
  assertValidTeamCli,
  runCrossCliTeamwork,
} from "./agent/teamwork.ts";
import {
  configureSpecialtyJudge,
  evaluateWithSpecialtyJudge,
  SPECIALTY_JUDGE_CATALOG,
} from "./agent/specialty-judges.ts";
import { createStorageAdapter, STORAGE_KEYS } from "./storage/index.ts";
import {
  createStarterWorkflowSpec,
  loadWorkflowSpec,
  resolveWorkflowFilePath,
  runComposableWorkflow,
  validateWorkflowSpec,
  type WorkflowStarterTemplateId,
} from "./agent/workflow.ts";
import {
  formatCliUpdateBanner,
  readCachedUpdateAdvisory,
  runLiftoffUpgrade,
} from "./onboarding/update-checker.ts";

const HELP_TEXT = `
LiftOff CLI - Autonomous Subscription Cloud Agents

Usage:
  liftoff <command> [options]

Easy Onboarding & Day-2 Commands:
  wizard                Interactive arrow-key launcher (auto-runs when typing \`liftoff\` in a terminal; aliases: tui, interactive, launch)
  upgrade               Check for new LiftOff releases & upgrade locally or on your cloud VM (--check, --vm, --dry-run, --json; alias: update)
  workflow <subcommand> Composable custom pipelines in agent/workflow.json (init [--template table-to-code|triage-and-enrich|competing-models] | validate | status | run)
  plugin <subcommand>   Unified Claude & OpenAI Codex plugin manager (install | verify | export --url <https://desk> --out <dir>)
  recommend "<goal>"    Recommend connections, a schedule, hosting and safeguards (--json, --copy)
  request-connector <n> Request a missing SaaS/API connector & print an http-json/webhook setup for today (list, --use-case "...", --open, --json)
  deploy -c <cloud>     Unified multi-cloud deploy (gcp | cloudflare | aws | azure | digitalocean | linode | fly | hetzner | ssh | docker)
                        Review the estimate first with --dry-run. Hosting and usage can cost extra.
                        Pass --model <tag> (e.g. glm4:9b, qwen2.5-coder:7b), --harness <cli>, --tools <packs>, --always-on, --no-sources, --no-alerts, --connect-subscription.
  set-agent <cli|model> Configure primary AI harness/CLI, open-weight VM model, --tools <packs>, schedule (--always-on), --no-sources, --no-alerts
  toolpacks             List modular VM workstation toolpacks (github, gitlab, devtools, python, database, kubernetes, browser) & harnesses
  code-task             Scope scheduled edits and review changes (set | review | clear)
  capabilities [--json] Show features available in this runtime
  status [--json]       Check this folder for recent results and active schedules
  offboard              Review agents, remove a listing or delete verified resources (--json or --dry-run only lists)
  handoff               Print formatted VM Handoff Summary Card + pre-filled Copy-Paste Prompt (--prompt-only, --copy, --repo owner/repo, --json)
  connect-subscription  Cross-platform subscription sign-in for Windows, macOS & Linux (--cli claude|codex|gemini, --token <tok>, --switch)
  migrate-host -c <cld> Plan a move or prepare a recoverable snapshot (--prepare, --verify, --restore)
  blueprint <subcmd>    Shareable zero-secret agent blueprints (list | export [--out <file>] | import <id-or-url-or-file> [--dir <path>])
  autopilot [enable]    Zero-terminal browser launch URLs, online AI /mcp + /openapi.json guides (claude.ai, ChatGPT, Grok, Muse), & 3-step Autopilot
  brain <subcmd>        Two-Plane Team Brain (query <q> | ingest [dir] | fact <claim> | migrate <repo-dir> [--apply] [--json])
  proxy [subcmd]        Zero-knowledge 127.0.0.1 MCP proxy & OAuth 2.1 vault (discover | grants)
  auth-link [provider]  Issue a 15-minute HMAC-signed 1-tap browser session renewal link without SSH (--ttl 15, --profile <name>)
  undo [act-id]         Revert the latest (or specified) executed action with SSRF & lockdown guards (--dry-run)
  verify-actions        Run post-action outcome verification checks against current item health (--now)
  replay                Backtest a candidate Playbook rule against historical SQLite runs (--rule "...", --days 7, --judge <id>)
  eval <subcmd>         Auto-captured Golden Regression Suite (list | capture | add | remove <id> | run [--cli <cli>] [--min-pass-rate 0.85])
  telemetry <subcmd>    Zero-dependency OTLP, Langfuse, Arize Phoenix & PostHog LLM Analytics exporter (status | set <provider> | test)
  context-slim <subcmd> Inbound Context Slimmer & SQLite FTS5 Scoped Memory router (status | set <off|balanced|aggressive> | preview)
  wakeup [subcmd]       Tier-zero $0-prompt instant webhook wakeup filter (status | configure | test | flush-brief)
  quiet-hours [subcmd]  Quiet-hours alert buffer with critical bypass & morning brief (status | set <start-end> | off | flush)
  roi                   Factual weekly ROI, cache savings & signal-acceptance ledger (--days 7, --send, --json)
  models <subcommand>   Manage open-weight VM models (list | install <model> [--ssh user@ip | --gcp] [--dry-run])
  security-audit        Check local workspace controls (--fix, --json)
  evidence              Show this host's last control observations [--dir DATA_DIR] [--review FILE --review-key PUBLIC_KEY] [--json]
  pqc [subcommand]      Post-Quantum & CNSA 2.0 cryptography (status | keygen [--out <dir>] [--classical] | digest <file>)
  trust [subcommand]    3-Stage Trust Graduation Dial (status | set <shadow|approval|autopilot> | review <item-id> --verdict match|mismatch)
  outbox [subcommand]   External Client Outbox Quarantine (check --to <emails> --text "..." [--subject "..."] [--stage])
  share-link [subcmd]   Client-Safe Scoped Share Links (list | create --client <scope> [--name "..."] [--ttl 7] | revoke <id>)
  db-guard [subcmd]     Universal DB & connector safety firewall (check | sql-role --engine postgres|mysql | explain | wrap-mcp | policy | reset-breaker)
                        Aliases: \`liftoff guard\` / \`liftoff connector-guard\` (blocks DELETE/DROP, caps row scans & spend jumps, wraps stdio MCPs)
  staging [subcmd]      Platform-agnostic Draft-First Staging Twins for websites, CMSs, storefronts & spreadsheets
                        (list | stage --url <u?> [--provider wordpress|webflow|shopify|hubspot-cms|...] | preview <id> | promote <id> | undo [id])
  sandbox [subcmd]      Two-tier OS kernel sandbox (status | set <auto|bwrap|openshell|native> | policy [--write])
                        Tier 1: zero-RAM bubblewrap (bwrap) mount/tmpfs confinement on $0 1 GB VMs; Tier 2: CNCF OpenShell (>= 4 GB RAM & Linux >= 6.2)
  vault <subcommand>    Zero-.env AES-256-GCM & OS Keychain vault (status | set <KEY> [VAL] | remove <KEY> | migrate --shred | rotate-key | sync -c <cloud>)
                        Works $0 across Cloudflare KMS, AWS SSM SecureString, GCP Secret Manager, Fly, systemd-creds, Docker & macOS/Linux Keychain.
  verify-live           Run local self-checks with a temporary server (--send-test-card sends a real message, --json)
  lockdown / unlock     Engage or clear the 1-command Emergency Kill-Switch (freezes runs & outbound staged actions)
  skills <subcommand>   Security-scan & install SKILL.md bundles (add <owner/repo|url|path> | scan <src> | list | remove <slug>)
                        Compatible with npx skills add (--skill/-s <name>, --harness both|agents|claude, --strict, --sync-vm)
  install-skills        Install self-contained Claude & Codex skills (~/.claude/skills & ~/.agents/skills)
  prepare [target]      Zero-jargon computer readiness check, helper installer & browser sign-in (--install, --login)
  auth [provider]       1-click Browser OAuth sign-in for slack, teams, gmail, outlook, hubspot, linear, github (--token dev fallback)
  recipes [apply <id>]  Save a template [--source-url https://...] [--source-auth] [--replace]
  preview [id]          Check saved data or use --sample with a recipe ID for an offline example
  delivery list         List unresolved notifications. Use delivery show <run> for one run.
  delivery resolve <run> <destination> <attempt> <received|missing|dismiss>
                        Verify an unknown request with the recipient, or dismiss a known failure.
  delivery retry <run> <destination> <attempt>
                        Send one known failure again after checking its destination.
  persistence <subcmd>  Choose or add persistence (sqlite | r2 | gcs | postgres | turso | mysql | cosmosdb | mongodb | dynamodb | redis | qdrant | mem0)
                        Works upfront (--persistence <id> on init/create) or after the fact (list | add <id> | provision <id> | backfill)
  token-saver [mode]    Toggle Caveman token-saving compression (off | lite | caveman | ultra) to stretch subscription limits 3-4x
  teamwork "<prompt>"   Cross-CLI multi-agent teamwork across Claude, Gemini, Codex, Grok, Muse & Ollama (--save)
  judge <subcommand>    Configure or run fast System-1 Specialty Judges (gemini-decision-2 | jev | shieldgemma:2b | llama-guard3:1b)
  computer-use [subcmd] Headless Xvfb + Chromium + Playwright VM sandbox (check | install | run --url <https://...> [--vision ...])
  swarm                 Bounded parallel Map-Reduce Swarm across 20-100+ items (--concurrency 10, --judge gemini-decision-2, --dry-run)
  reply "<message>"     Two-way reply handler: Approve [act-id], Dismiss [act-id], Undo [act-id], Assign <id> to @owner, or Learn: <rule>
  create <folder>       Create a standalone local agent project (zero GitHub account or git required!)
  setup                 Launch the point-and-click Browser Setup Wizard (http://127.0.0.1:8080/setup)
  connect <provider>    Add a zero-code connector, BigQuery/Snowflake/Databricks/ClickHouse/dbt/PostHog source, Slack/webhook alert, or MCP server (--target ..., --mcp)
  import-artifact <f>   Drop in or replicate an Artifact/Gist URL to host live at / (--auto-sync for zero-GitHub URL updates)
  sync-artifact         Check registered Artifact URL SHA-256 and hot-update agent/artifact/ when changed (--force, --json)
  agents <subcommand>   Manage multiple agents & team sub-agents:
                          list                   List all agents, active/paused state, and monthly cost
                          add <name>             Create an additional agent (--share-host for $0 extra infra!)
                          pause [slug]           Pause scheduled runs (stops unshared GCP VM -> $0 compute)
                          resume [slug]          Resume a paused agent & restart its timer/VM
                          remove <slug>          Unregister an agent (--purge-local removes files). Use offboard for servers.
                          add-role <role>        Add a specialist sub-agent role to agent/team.json
                          pause-role <role>      Temporarily pause a specialist sub-agent role
                          resume-role <role>     Resume a paused specialist sub-agent role
                          remove-role <role>     Remove a specialist sub-agent role from agent/team.json
  pause [slug]          Shorthand for \`liftoff agents pause [slug]\`
  resume [slug]         Shorthand for \`liftoff agents resume [slug]\`
  accounts <subcmd>     Manage multi-account bounce-back pool (list | add <cli:profile> | chain <csv> [--policy automatic|pause])
  switch-account <t>    Switch active account/model (<target> or --next) and optionally --resume mid-task checkpoint
  cost                  Platform-agnostic monthly & MTD infra cost report (--fleet, --live, --json)
  install-mcp           1-click connect your local Claude Desktop, Claude Code, Codex & Gemini to your SQLite or remote /mcp brain (--url <https://.../mcp>)
  join <mcp-url>        Connect a teammate's local AI harnesses & print claude.ai org/personal connector steps for a shared Team Brain URL
  mcp                   Stdio MCP server (auto-started by Claude/Codex/Gemini to read pre-analyzed SQLite data)
  import <folder>       Copy an existing local Claude/Codex agent folder into agent/workspace/
  cloud <subcommand>    Zero-console cloud helpers:
                          preflight              Check laptop logins & list GCP projects (JSON)
                          deploy                 Push code/rubric/schedule updates directly to GCP (no GitHub needed!)
                          switch-account         Switch subscription account (e.g. personal -> work) or switch AI provider
                          status                 Check Google Cloud VM and dashboard status
                          verify                 Confirm a dedicated VM identity with its provider
                          runner-status <slug>   Check timers and completed runs on the Linux server
                          run-now                Start a VM run or queue a request for the watcher
                          logs                   Show recent cloud runner logs
                          share <email>          Grant a colleague Google Sign-In dashboard access
                          revoke <email>         Remove a colleague's dashboard access
                          add-secret <ENV_NAME> [-c <cloud>]  Read secret from stdin, encrypt in Vault & sync to any cloud

Core Runtime Commands:
  init                  Create local agent.config.env and .env from example templates
  doctor                Verify Node SQLite, retention, external DB mirror, subscription CLI auth, and storage
  db-sync               Mirror persistent SQLite history to PostgreSQL (Supabase/Neon), Turso (libSQL), or MySQL (--dry-run, --json)
  run                   Execute the autonomous pipeline once (sync -> collect -> evaluate -> publish)
  compact               Compact cross-run memory in SQLite and sync to cloud storage
  learn                 Teach a new rule (--rule "...") or synthesize learned rules from overrides
  serve                 Start the optional HTTP dashboard & JSON API server
  upgrade               Manage the engine (plan | apply VERSION | status | rollback) [--vm]
  recovery              Recover the latest missed daemon run (status | enable MINUTES | disable)
  daemon                Run HTTP dashboard + trigger watcher + in-process AGENT_SCHEDULE scheduler (for Docker / Fly / Railway)
  trigger               Queue an immediate run request in object storage
  watch-trigger         Daemon on the runner VM that polls status/trigger.json and launches runs
  resolve-schedule      Convert a schedule to OnCalendar. Add --json to preview upcoming times.
`.trim();

function tryOpenBrowser(url: string): void {
  if (process.env.CI || process.env.NO_OPEN_BROWSER === "1") return;
  const opener =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(opener, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // Ignore if headless environment has no browser opener
  }
}

async function cmdInit(repoDir: string): Promise<void> {
  const src = path.join(repoDir, "agent.config.env.example");
  const dest = path.join(repoDir, "agent.config.env");
  if (fs.existsSync(dest)) {
    console.log("[skip] agent.config.env already exists");
  } else if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest);
    console.log("[ok]   Created agent.config.env from agent.config.env.example (zero .env files)");
  }
  console.log("\nTip: Store secrets with zero .env files via `liftoff vault set <KEY> <VALUE>`, or run `npm run setup`!");
}

async function cmdDoctor(overrides: Partial<NodeJS.ProcessEnv>): Promise<void> {
  const config = loadConfig(overrides);
  console.log(`=== Agent Doctor: ${config.name} (${config.slug}) ===\n`);

  console.log(`[ok] Node.js ${process.version} (built-in node:sqlite available)`);

  const apiKeysPresent = [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "XAI_API_KEY",
    "META_API_KEY",
  ].filter((k) => Boolean(process.env[k]?.trim()));
  if (apiKeysPresent.length > 0) {
    console.log(
      `[info] Detected ${apiKeysPresent.join(", ")} in shell environment: automatically stripped during CLI invocation so runs use your flat-rate subscription.`,
    );
  } else {
    console.log("[ok] Zero per-token LLM API keys in environment (subscription-only billing)");
  }

  const executor = new ProcessSubscriptionCliExecutor();
  const auth = await executor.checkAuthStatus(config.cli);
  if (auth.authenticated) {
    console.log(`[ok] Subscription CLI "${config.cli}" authenticated (${auth.detail})`);
  } else {
    console.error(`[FAIL] Subscription CLI "${config.cli}" not ready: ${auth.detail}`);
    console.error(`       Hint: ${auth.loginHint}`);
  }

  const storage = createStorageAdapter(config);
  try {
    const meta = await storage.statObject(STORAGE_KEYS.db);
    console.log(
      `[ok] Storage backend "${storage.describe()}" reachable (${
        meta ? `remote db version=${meta.version}, ${meta.size} bytes` : "no remote db uploaded yet"
      })`,
    );
  } catch (err) {
    console.error(
      `[FAIL] Storage backend "${storage.describe()}" check failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    process.exitCode = 1;
  }

  const dbRetention = describeDatabaseRetention(config);
  console.log(`[ok] Primary DB: ${dbRetention.primaryEngine} (${dbRetention.rowRetention})`);
  console.log(`[ok] Backup archive: ${dbRetention.backupRetention}`);
  console.log(`[ok] External DB mirror: ${dbRetention.externalMirror}`);

  console.log(
    `[${fs.existsSync(config.rubricPath) ? "ok" : "warn"}] Rubric path: ${config.rubricPath}`,
  );
  console.log(
    `[${fs.existsSync(config.workspaceDir) ? "ok" : "warn"}] Workspace dir: ${config.workspaceDir}`,
  );

  if (!auth.authenticated) {
    process.exitCode = 2;
  }
}

async function withSingleWriterRunnerLock<T>(
  dataDir: string,
  fn: () => Promise<T>,
): Promise<{ executed: boolean; result?: T }> {
  return await withSingleWriterLock(dataDir, fn);
}

async function executeTriggeredOrScheduledRun(
  config: ReturnType<typeof loadConfig>,
  storage: ReturnType<typeof createStorageAdapter>,
): Promise<{ mode: "wrapper" | "in-process"; runId?: string; status?: string }> {
  const runnerExec = (process.env.LIFTOFF_RUNNER_EXEC ?? "").trim();
  if (runnerExec) {
    const parts = runnerExec.split(/\s+/).filter(Boolean);
    if (parts.length > 0) {
      const code = await new Promise<number>((resolve, reject) => {
        const child = spawn(parts[0]!, parts.slice(1), { stdio: "inherit" });
        child.on("error", reject);
        child.on("close", (exitCode) => resolve(exitCode ?? 1));
      });
      if (code !== 0) {
        throw new Error(`LIFTOFF_RUNNER_EXEC exited with code ${code}`);
      }
      return { mode: "wrapper", status: parts.includes("--no-block") ? "submitted" : "completed" };
    }
  }
  const locked = await withSingleWriterRunnerLock(config.dataDir, () =>
    runAgentPipeline({ config, storage }),
  );
  if (!locked.executed || !locked.result) {
    return { mode: "in-process", status: "skipped_locked" };
  }
  return {
    mode: "in-process",
    runId: locked.result.runId,
    status: locked.result.status,
  };
}

function schedulerConfig(overrides: Partial<NodeJS.ProcessEnv>) {
  const fixed = { ...process.env, ...overrides };
  const config = loadConfig(overrides);
  const file = path.join(config.repoDir, "agent.config.env");
  const readSettings = () => fs.existsSync(file) ? parseEnvFileContent(fs.readFileSync(file, "utf8")) : {};
  const initial = readSettings();
  const externallyPaused = config.paused && (fixed.AGENT_PAUSED !== undefined || !initial.AGENT_PAUSED);
  function current() {
    if (initial.AGENT_PAUSED !== undefined && !fs.existsSync(file)) {
      throw new Error("Restore agent.config.env before resuming the agent.");
    }
    const settings = readSettings();
    const paused = externallyPaused || /^(true|on|yes|1)$/i.test(settings.AGENT_PAUSED?.trim() ?? "");
    const timezone = fixed.AGENT_TIMEZONE || settings.AGENT_TIMEZONE || config.timezone;
    return { settings, live: { ...config, timezone, paused } };
  }
  function schedule() {
    const { settings, live } = current();
    const raw = fixed.AGENT_SCHEDULE || settings.AGENT_SCHEDULE || "weekdays at 8:00am";
    const calendar = fixed.AGENT_SCHEDULE_ONCALENDAR || settings.AGENT_SCHEDULE_ONCALENDAR ||
      parseHumanSchedule(raw, live.timezone).onCalendar;
    return { live, calendar };
  }
  return { config, initial, current, schedule };
}

async function cmdWatchTrigger(
  overrides: Partial<NodeJS.ProcessEnv>,
  intervalSecs: number,
  options?: { once?: boolean; settings?: ReturnType<typeof schedulerConfig> },
): Promise<void> {
  const settings = options?.settings ?? schedulerConfig(overrides);
  const { config } = settings;
  const storage = createStorageAdapter(config);
  if (storage.kind === "none") {
    throw new Error("watch-trigger requires STORAGE_BACKEND=local, gcs, or s3");
  }

  if (!options?.once) {
    console.log(
      `Watching ${storage.describe()} -> ${STORAGE_KEYS.pipelineTrigger} every ${intervalSecs}s...`,
    );
  }

  let running = false;
  const pollOnce = async (): Promise<void> => {
    if (running) return;
    try {
      if (settings.current().live.paused) return;
      const remixObj = await storage.getObject(STORAGE_KEYS.viewRemixRequest);
      if (remixObj) {
        const remixReq = JSON.parse(remixObj.data.toString("utf8")) as ViewRemixRequest;
        if (!remixReq.handled && remixReq.requestId) {
          const { live } = settings.current();
          if (live.paused) return;
          running = true;
          const ackRemix: ViewRemixRequest = {
            ...remixReq,
            handled: true,
            handledAt: new Date().toISOString(),
          };
          await storage.putObject(STORAGE_KEYS.viewRemixRequest, JSON.stringify(ackRemix, null, 2), {
            contentType: "application/json",
          });
          await remixSharedViewWithAi({
            storage,
            config: live,
            executor: new ProcessSubscriptionCliExecutor(),
            prompt: remixReq.prompt,
            actorEmail: remixReq.requestedBy,
          });
          running = false;
          return;
        }
      }

      const obj = await storage.getObject(STORAGE_KEYS.pipelineTrigger);
      if (!obj) return;
      const req = JSON.parse(obj.data.toString("utf8")) as PipelineTriggerRequest;
      if (req.handled || !req.requestId) return;
      const { live } = settings.current();
      if (live.paused) return;

      running = true;
      console.log(
        `[${new Date().toISOString()}] Handling trigger ${req.requestId} requested by ${req.requestedBy}`,
      );

      const res = await executeTriggeredOrScheduledRun(live, storage);
      if (res.status !== "skipped_locked") {
        const latestObj = await storage.getObject(STORAGE_KEYS.pipelineTrigger);
        const latestReq = latestObj
          ? (JSON.parse(latestObj.data.toString("utf8")) as PipelineTriggerRequest)
          : req;
        if (!latestReq.requestId || latestReq.requestId === req.requestId) {
          const ack: PipelineTriggerRequest = {
            ...req,
            handled: true,
            handledAt: new Date().toISOString(),
          };
          await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(ack, null, 2), {
            contentType: "application/json",
          });
        }
      }
      console.log(
        `[${new Date().toISOString()}] Triggered run (${res.mode}) finished with status=${res.status ?? "ok"}${res.runId ? ` runId=${res.runId}` : ""}`,
      );
    } catch (err) {
      console.error(
        `[${new Date().toISOString()}] watch-trigger error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      running = false;
    }
  };

  await pollOnce();
  if (options?.once) {
    return;
  }
  setInterval(() => {
    void pollOnce();
  }, Math.max(2, intervalSecs) * 1000);
}

async function cmdDaemon(
  overrides: Partial<NodeJS.ProcessEnv>,
  opts: { intervalSecs: number; once: boolean; json: boolean },
): Promise<void> {
  const settings = schedulerConfig(overrides);
  const { config } = settings;
  const storage = createStorageAdapter(config);
  const { calendar: resolvedCal, live: initial } = settings.schedule();
  const scheduleWarning = savedScheduleWarning(settings.initial);
  if (scheduleWarning && !opts.json) console.warn(scheduleWarning);

  let schedInFlight = false;
  const evaluateScheduleOnce = async () => {
    const { live, calendar } = settings.schedule();
    if (!opts.once) recordScheduler(config.dataDir, live.paused ? undefined : calendar);
    if (schedInFlight) return { due: false, slotKey: "busy" };
    schedInFlight = true;
    try {
      return await scheduleTick(config.dataDir, calendar, live.paused, () => executeTriggeredOrScheduledRun(live, storage));
    } finally {
      schedInFlight = false;
    }
  };

  if (opts.once) {
    if (storage.kind !== "none") {
      await cmdWatchTrigger(overrides, opts.intervalSecs, { once: true, settings });
    }
    const schedRes = await evaluateScheduleOnce();
    const summary = {
      ok: true,
      mode: "daemon-once",
      slug: config.slug,
      uiEnabled: config.ui.enabled,
      storage: storage.kind,
      onCalendar: resolvedCal,
      scheduleWarning,
      scheduleTick: schedRes,
    };
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `[daemon --once] ${config.slug}: schedule="${resolvedCal}" (slot=${schedRes.slotKey}, due=${schedRes.due})`,
      );
    }
    return;
  }

  let runningUi: Awaited<ReturnType<typeof startUiServer>> | undefined;
  if (config.ui.enabled) {
    runningUi = await startUiServer({ config, storage, daemonSchedule: settings.schedule });
    console.log(
      `[daemon] ${config.name} UI & API listening on http://0.0.0.0:${runningUi.port} (auth=${config.ui.authMode})`,
    );
  }
  if (storage.kind !== "none") {
    void cmdWatchTrigger(overrides, opts.intervalSecs, { settings }).catch((err) => {
      console.error(
        `[${new Date().toISOString()}] daemon watch-trigger error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }
  recordScheduler(config.dataDir, initial.paused ? undefined : resolvedCal);
  console.log(initial.paused ? "[daemon] Agent paused. Waiting for resume." : `[daemon] In-process scheduler active (${resolvedCal})`);
  const tick = () => {
    void evaluateScheduleOnce().catch((err) => {
      console.error(
        `[${new Date().toISOString()}] daemon scheduler error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  };
  tick();
  const schedTimer = setInterval(tick, 20_000);

  const shutdown = () => {
    clearInterval(schedTimer);
    recordScheduler(config.dataDir);
    killAllActiveChildProcesses("SIGTERM");
    if (runningUi) {
      void runningUi.close().finally(() => process.exit(0));
    } else {
      process.exit(0);
    }
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function queueRun(config: ReturnType<typeof loadConfig>) {
  if (config.storage.backend === "none") {
    throw new Error("No trigger storage configured. Use liftoff run on the runner.");
  }
  const storage = createStorageAdapter(config);
  const req: PipelineTriggerRequest = {
    requestId: `trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    requestedAt: new Date().toISOString(),
    requestedBy: process.env.USER ?? "cli",
    handled: false,
  };
  await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(req, null, 2), {
    contentType: "application/json",
  });
  console.log(`Queued trigger ${req.requestId} in ${storage.describe()}`);
}

async function cmdCloud(
  repoDir: string,
  args: string[],
  cliOverride?: CliProvider,
): Promise<void> {
  const sub = args[0];
  switch (sub) {
    case "preflight": {
      const report = await runOnboardingPreflight();
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    case "deploy": {
      console.log(deployToCloudProvider(repoDir, args[1], args.slice(2)));
      return;
    }
    case "switch-account": {
      const targetCli = cliOverride ?? (args[1] as CliProvider | undefined);
      const out = connectCloudSubscriptionCrossPlatform({
        repoDir,
        cli: targetCli,
        switchAccount: true,
      });
      console.log(out.message);
      return;
    }
    case "runner-status": {
      const result = observeHostRunner(args[1]);
      console.log(JSON.stringify(result, null, 2));
      if (!result.runnerVerified) process.exitCode = 1;
      return;
    }
    case "verify": {
      console.log(JSON.stringify(await verifyCloudResource(repoDir), null, 2));
      return;
    }
    case "status": {
      const summary = getCloudDeploymentSummary(repoDir);
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    case "share": {
      const email = args[1];
      if (!email) throw new Error("Usage: agent-starter cloud share <email>");
      console.log(shareCloudUiAccess(repoDir, email, false));
      return;
    }
    case "revoke": {
      const email = args[1];
      if (!email) throw new Error("Usage: agent-starter cloud revoke <email>");
      console.log(shareCloudUiAccess(repoDir, email, true));
      return;
    }
    case "add-secret": {
      const parsedAdd = parseArgs({
        args: args.slice(1),
        allowPositionals: true,
        options: {
          cloud: { type: "string", short: "c" },
          target: { type: "string" },
          "vault-name": { type: "string" },
        },
      });
      const envName = parsedAdd.positionals[0];
      if (!envName) {
        throw new Error(
          "Usage: printf '%s' \"$VAL\" | liftoff cloud add-secret <ENV_NAME> [-c cloudflare|aws|gcp|azure|digitalocean|linode|hetzner|fly|ssh|docker|render|railway]",
        );
      }
      const val = fs.readFileSync(0, "utf8");
      console.log(
        storeCloudRuntimeSecret(repoDir, envName, val, {
          cloud: parsedAdd.values.cloud,
          sshTarget: parsedAdd.values.target,
          vaultName: parsedAdd.values["vault-name"],
        }),
      );
      return;
    }
    case "run-now": {
      const target = resolveRunNow(repoDir);
      if (target.kind === "queue") {
        const config = loadConfig({ AGENT_REPO_DIR: repoDir });
        if (config.paused) throw new Error("Resume the agent before requesting a run.");
        if (target.remote && config.storage.backend === "local") {
          throw new Error("This host uses local storage. Use Run now in its dashboard or run liftoff trigger inside the daemon container.");
        }
        await queueRun(config);
      } else {
        execFileSync(target.kind, target.args, { stdio: "inherit" });
      }
      return;
    }
    case "logs": {
      const { slug, projectId, zone, vmName } = loadDeploymentTarget(repoDir);
      execFileSync(
        "gcloud",
        [
          "compute",
          "ssh",
          vmName,
          `--project=${projectId}`,
          `--zone=${zone}`,
          `--command=sudo journalctl -u ${slug}-run.service -n 80 --no-pager`,
        ],
        { stdio: "inherit" },
      );
      return;
    }
    default:
      throw new Error(
        `Unknown cloud subcommand "${sub ?? ""}". Expected: preflight | deploy | switch-account | status | verify | runner-status | run-now | logs | share | revoke | add-secret`,
      );
  }
}

async function handleHandoffCli(rawArgv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: rawArgv,
    allowPositionals: true,
    options: {
      cloud: { type: "string", short: "c" },
      repo: { type: "string" },
      "prompt-only": { type: "boolean", default: false },
      copy: { type: "boolean", default: false },
      save: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "Usage: liftoff handoff [options]",
        "",
        "Prints the formatted VM Handoff Summary Card and a pre-filled Copy-Paste Prompt",
        "ready for another agent (Claude Code, Codex, Cursor, Antigravity) or GitHub Actions.",
        "",
        "Options:",
        "  -c, --cloud <name>    Optional cloud override (default reads agent.config.env)",
        "      --repo <o/r>      Embed target GitHub/GitLab owner/repo into the generated prompt",
        "      --prompt-only     Output only the raw Copy-Paste Prompt text",
        "      --copy            Copy the generated prompt to your OS clipboard (pbcopy / clip.exe / wl-copy)",
        "      --save            Save zero-secret .agent-data/vm-handoff.json & .agent-data/VM-HANDOFF.md",
        "      --json            Emit structured JSON output",
      ].join("\n"),
    );
    return;
  }

  const repoDir = process.cwd();
  const summary = buildVmHandoffSummary({
    repoDir,
    cloudOverride: values.cloud,
    targetRepoOverride: values.repo,
  });

  const savedPaths = values.save
    ? persistVmHandoffArtifacts(repoDir, summary)
    : undefined;

  const clipRes = values.copy
    ? copyTextToSystemClipboard(summary.copyPasteAgentPrompt)
    : { copied: false };

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          handoff: summary,
          ...(savedPaths ? { savedPaths } : {}),
          copiedToClipboard: clipRes.copied,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (values["prompt-only"]) {
    console.log(summary.copyPasteAgentPrompt);
  } else {
    console.log(summary.formattedCard);
    if (savedPaths) {
      console.log(`Saved handoff files: ${savedPaths.markdownPath}`);
    }
    if (clipRes.copied) {
      console.log(`Copied handoff prompt to clipboard (${clipRes.tool}).`);
    }
  }
}

async function handleConnectSubscriptionCli(rawArgv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rawArgv,
    allowPositionals: true,
    options: {
      cli: { type: "string" },
      token: { type: "string" },
      switch: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "Usage: liftoff connect-subscription [--cli claude|codex|gemini] [--token <oauth-token>] [--switch]",
        "",
        "Cross-platform subscription sign-in for Windows PowerShell, macOS, Linux, and Desktop Apps.",
      ].join("\n"),
    );
    return;
  }

  const res = connectCloudSubscriptionCrossPlatform({
    repoDir: process.cwd(),
    cli: values.cli ?? positionals[1],
    oauthToken: values.token,
    switchAccount: values.switch,
  });

  if (values.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(res.message);
  }
}

async function handleToolpacksCli(rawArgv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: rawArgv,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "Usage: liftoff toolpacks [--json]",
        "",
        "Lists modular VM workstation toolpacks (--tools / --toolpacks) and agent harnesses (--harness / --cli)",
        "that can be combined freely with any subscription or open-weight model on your cloud VM.",
      ].join("\n"),
    );
    return;
  }

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          toolpacks: VM_TOOLPACK_CATALOG,
          harnesses: VM_HARNESS_CATALOG,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log("=== Modular VM Workstation Toolpacks (--tools / --toolpacks) ===");
  for (const tp of VM_TOOLPACK_CATALOG) {
    console.log(
      `  ${tp.id.padEnd(11)} [${tp.binaries.join(", ")}] : ${tp.summary}`,
    );
  }
  console.log("\n=== Composable Agent Harnesses (--harness / --cli) ===");
  for (const h of VM_HARNESS_CATALOG) {
    const brainNote = h.supportsLocalOllamaBrain ? " [supports local Ollama brain]" : "";
    console.log(`  ${h.id.padEnd(11)} (${h.binary})${brainNote} : ${h.summary}`);
  }
}

async function handleSetAgentCli(rawArgv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rawArgv,
    allowPositionals: true,
    options: {
      cli: { type: "string" },
      harness: { type: "string" },
      agent: { type: "string" },
      model: { type: "string", short: "m" },
      tools: { type: "string" },
      toolpacks: { type: "string" },
      project: { type: "string" },
      schedule: { type: "string" },
      "always-on": { type: "boolean", default: false },
      "no-schedule": { type: "boolean", default: false },
      "no-sources": { type: "boolean", default: false },
      "no-alerts": { type: "boolean", default: false },
      alerts: { type: "string" },
      ui: { type: "boolean" },
      "no-ui": { type: "boolean", default: false },
      "strict-free": { type: "boolean", default: false },
      settings: { type: "string" },
      "approval-mode": { type: "string" },
      "allowed-tools": { type: "string" },
      "extra-args": { type: "string" },
      "add-dirs": { type: "string" },
      timeout: { type: "string" },
      "write-dirs": { type: "string" },
      "workspace-chown": { type: "boolean" },
      "storage-access": { type: "string" },
      "storage-prefixes": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "Usage: liftoff set-agent <cli-or-open-model> [options]",
        "",
        "Examples:",
        "  liftoff set-agent glm --always-on --no-sources --no-alerts",
        "  liftoff set-agent glm4:9b --always-on --no-sources --no-alerts",
        "  liftoff set-agent --harness opencode --model qwen2.5-coder:7b --tools github --always-on --no-sources --no-alerts",
        '  liftoff set-agent claude --schedule "every 15m" --alerts slack',
        "",
        "Options:",
        "      --cli, --harness <id> Agent harness / CLI (claude | codex | gemini | opencode | hermes | qwen | pi | glm | kimi | grok | muse | copilot | ollama)",
        "  -m, --model <tag>         Open-weight Ollama/GGUF tag (glm4:9b | qwen2.5-coder:7b | deepseek-r1:7b | phi4:14b | qwen3:0.6b)",
        "      --tools <packs>       Comma-separated VM toolpacks (github, gitlab, devtools, python, database, kubernetes, browser)",
        "      --toolpacks <packs>   Alias for --tools",
        "      --project <id>        Set GCP_PROJECT_ID directly in agent.config.env",
        '      --schedule <expr>     Plain-English schedule or "always-on" / "none"',
        "      --always-on           Keep VM and model daemon running 24/7 with no recurring cron poll",
        "      --no-schedule         Alias for --always-on",
        "      --no-sources          Start with zero inbound connectors and disable sample signals (add sources later)",
        "      --no-alerts           Disable all outbound Slack/Teams/Email/Webhook & Watchdog alerts",
        "      --alerts <dest>       Alert destination (none | slack | teams | email | webhook)",
        "      --strict-free         Persist AGENT_BILLING_FAILSAFE=strict-free in agent.config.env",
        "      --settings <path>     Provider-agnostic CLI settings file/dir or JSON (AGENT_CLI_SETTINGS_FILE)",
        "      --approval-mode <m>   Agnostic headless approval mode: read-only | auto-edit | full-auto (AGENT_APPROVAL_MODE)",
        "      --allowed-tools <t>   Comma-separated tool allow-list across CLIs (AGENT_ALLOWED_TOOLS)",
        "      --extra-args <args>   Extra CLI flags passed to the active harness (AGENT_CLI_EXTRA_ARGS)",
        "      --add-dirs <dirs>     Extra context/editable dirs exposed to CLI tools via --add-dir (AGENT_CLI_ADD_DIRS)",
        "      --timeout <dur>       Workspace execution timeout, e.g. 4h, 90m, or 0 for unlimited (AGENT_WORKSPACE_TIMEOUT_MS)",
        "      --write-dirs <dirs>   Extra writable host dirs inside bwrap/OpenShell for scripts only (AGENT_SANDBOX_WRITE_DIRS)",
        "      --workspace-chown     Opt in to chowning /opt/<slug>/agent/workspace to user agent (AGENT_WORKSPACE_CHOWN)",
        "      --storage-access <m>  Workspace script storage bridge: none | read-only | publish | scoped | full",
        "      --storage-prefixes <p> Allowed bucket prefixes for workspace scripts (AGENT_WORKSPACE_STORAGE_PREFIXES)",
        "      --dry-run             Preview resolved configuration without writing files",
        "      --json                Emit structured JSON output",
      ].join("\n"),
    );
    return;
  }

  const res = configureStandaloneAgentSettings({
    repoDir: process.cwd(),
    agentOrModel: positionals[1] ?? values.agent,
    cli: values.cli,
    harness: values.harness,
    model: values.model,
    toolpacks: values.toolpacks ?? values.tools,
    project: values.project,
    schedule: values.schedule,
    alwaysOn: values["always-on"],
    noSchedule: values["no-schedule"],
    noSources: values["no-sources"],
    noAlerts: values["no-alerts"],
    alerts: values.alerts,
    ui: values.ui,
    noUi: values["no-ui"],
    strictFree: values["strict-free"],
    settingsFile: values.settings,
    approvalMode: values["approval-mode"],
    allowedTools: values["allowed-tools"],
    extraArgs: values["extra-args"],
    addDirs: values["add-dirs"],
    timeout: values.timeout,
    writeDirs: values["write-dirs"],
    workspaceChown: values["workspace-chown"],
    storageAccess: values["storage-access"],
    storagePrefixes: values["storage-prefixes"],
    dryRun: values["dry-run"],
  });

  if (values.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const targetDesc =
    res.openModelId && res.cli === "ollama"
      ? `ollama (${res.openModelId}, recommended >= ${res.recommendedHostRamMb ?? 1024} MB VM)`
      : res.openModelId
        ? `${res.cli} + open-weight ${res.openModelId} (recommended >= ${res.recommendedHostRamMb ?? 1024} MB VM)`
        : `${res.cli}${res.model ? ` (${res.model})` : ""}`;
  const toolsDesc = res.toolpacks.length > 0 ? res.toolpacks.join(",") : "none";
  console.log(
    `[${res.dryRun ? "DRY RUN" : "CONFIGURED"}] Agent=${targetDesc} | Tools=${toolsDesc} | Schedule=${res.schedule} (OnCalendar=${res.onCalendar}) | Sources=${res.noSources ? "none (add later)" : "unchanged"} | Alerts=${res.alertChannel}`,
  );
}

async function handleUnifiedDeployCli(rawArgv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rawArgv,
    allowPositionals: true,
    options: {
      cloud: { type: "string", short: "c" },
      provider: { type: "string" },
      cli: { type: "string" },
      harness: { type: "string" },
      agent: { type: "string" },
      model: { type: "string", short: "m" },
      tools: { type: "string" },
      toolpacks: { type: "string" },
      project: { type: "string" },
      machine: { type: "string" },
      region: { type: "string" },
      schedule: { type: "string" },
      "always-on": { type: "boolean", default: false },
      "no-schedule": { type: "boolean", default: false },
      "no-sources": { type: "boolean", default: false },
      "no-alerts": { type: "boolean", default: false },
      alerts: { type: "string" },
      target: { type: "string" },
      ui: { type: "boolean" },
      "no-ui": { type: "boolean", default: false },
      "storage-only": { type: "boolean", default: false },
      "allow-paid": { type: "boolean", default: false },
      "strict-free": { type: "boolean", default: false },
      settings: { type: "string" },
      "approval-mode": { type: "string" },
      "allowed-tools": { type: "string" },
      "extra-args": { type: "string" },
      timeout: { type: "string" },
      "write-dirs": { type: "string" },
      "connect-subscription": { type: "boolean", default: false },
      token: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "Usage: liftoff deploy -c <cloud> [options]",
        "",
        "Clouds (-c / --cloud):",
        "  gcp | cloudflare | aws | azure | digitalocean | linode | fly | hetzner | ssh | docker",
        "",
        "Options:",
        "  -c, --cloud <name>    Cloud provider target (default: gcp)",
        "      --cli, --harness <id> Agent harness / CLI (claude | codex | gemini | opencode | hermes | qwen | pi | glm | kimi | grok | muse | copilot | ollama)",
        "  -m, --model <tag>         Auto-install open-weight Ollama/GGUF model on VM (e.g. glm4:9b, qwen2.5-coder:7b, qwen3:0.6b)",
        "      --tools <packs>       Modular VM workstation toolpacks (github, gitlab, devtools, python, database, kubernetes, browser)",
        "      --toolpacks <packs>   Alias for --tools",
        "      --project <id>        GCP project ID override (sets GCP_PROJECT_ID in agent.config.env)",
        "      --machine <size>      Optional VM/container tier override (e.g. e2-standard-2, Standard_B2ms, cx32)",
        "      --region <region> Optional region/location override",
        '      --schedule <expr> Schedule expression or "always-on"',
        "      --always-on       Keep VM and model daemon running 24/7 with no recurring cron poll",
        "      --no-schedule     Alias for --always-on",
        "      --no-sources      Deploy with zero data sources initially (connect GitHub/SQL/MCP later)",
        "      --no-alerts       Disable all outbound Slack/Teams/Email/Webhook alerts",
        "      --alerts <dest>   Alert channel (none | slack | teams | email | webhook)",
        "      --target <host>   SSH target user@ip when deploying with -c ssh",
        "      --no-ui           Deploy headless runner only without web UI",
        "      --storage-only    Configure R2/bucket state only (for -c cloudflare)",
        "      --allow-paid      Approve a paid deployment after reviewing its estimate",
        "      --strict-free     Block paid or unverified hosting charges",
        "      --connect-subscription  Chain cross-platform browser/token subscription sign-in immediately after deploy",
        "      --token <oauth>   Optional OAuth token to upload during --connect-subscription",
        "      --dry-run         Validate Free-Tier Failsafe & print commands without provisioning",
        "      --json            Emit structured JSON result",
      ].join("\n"),
    );
    return;
  }

  const cloudRaw = values.cloud ?? values.provider ?? positionals[1] ?? "gcp";
  try {
    const res = runUnifiedCloudDeploy({
      repoDir: process.cwd(),
      cloudRaw,
      cli: values.cli ?? values.agent,
      harness: values.harness,
      model: values.model,
      toolpacks: values.toolpacks ?? values.tools,
      project: values.project,
      machine: values.machine,
      region: values.region,
      schedule: values.schedule,
      alwaysOn: values["always-on"],
      noSchedule: values["no-schedule"],
      noSources: values["no-sources"],
      noAlerts: values["no-alerts"],
      alerts: values.alerts,
      sshTarget: values.target,
      ui: values.ui,
      noUi: values["no-ui"],
      storageOnly: values["storage-only"],
      settingsFile: values.settings,
      approvalMode: values["approval-mode"],
      allowedTools: values["allowed-tools"],
      extraArgs: values["extra-args"],
      timeout: values.timeout,
      writeDirs: values["write-dirs"],
      allowPaid: values["allow-paid"],
      strictFree: values["strict-free"],
      connectSubscription: values["connect-subscription"],
      oauthToken: values.token,
      dryRun: values["dry-run"],
    });
    if (values.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `[${res.status === "dry_run" ? "DRY RUN" : "PROVISIONER FINISHED · VERIFY HOST"}] ${res.failsafe.tierSummary} ($${res.failsafe.estimatedMonthlyUsd.toFixed(2)}/mo)`,
      );
      if (res.openModelRequested) {
        console.log(
          `Requested VM model · ${res.openModelRequested}`,
        );
      }
      if (res.toolpacksConfigured && res.toolpacksConfigured.length > 0) {
        console.log(`VM workstation toolpacks: ${res.toolpacksConfigured.join(", ")}`);
      }
      console.log(`Provisioner: ${res.command}`);
      if (res.subscriptionAuth) {
        console.log(res.subscriptionAuth.message);
      }
      console.log(`\n${res.handoff.formattedCard}`);
      if (res.savedHandoffPaths) {
        console.log(`Saved handoff card: ${res.savedHandoffPaths.markdownPath}`);
      }
    }
  } catch (err) {
    if (err instanceof BillingFailsafeBlockedError) {
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              status: "blocked_by_billing_failsafe",
              failsafe: err.evaluation,
              message: err.message,
            },
            null,
            2,
          ),
        );
      } else {
        console.error(err.message);
      }
      process.exitCode = 4;
      return;
    }
    if (err instanceof MissingPrerequisiteGuidedError) {
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              status: "missing_prerequisite_guided_setup",
              readiness: err.readiness,
              message: err.message,
            },
            null,
            2,
          ),
        );
      } else {
        console.error(
          `${err.message}\n\n1-step automatic setup: liftoff prepare ${err.readiness.target} --install --login`,
        );
      }
      process.exitCode = 5;
      return;
    }
    throw err;
  }
}

function parseQuietHoursRange(raw: string): { startHour: number; endHour: number } {
  const match = raw
    .trim()
    .match(/^(\d{1,2})(?::\d{2})?\s*(?:-|->|to)\s*(\d{1,2})(?::\d{2})?$/i);
  if (!match) {
    throw new Error(
      `Invalid quiet-hours range "${raw}". Expected 24h <start-end> such as "20-8" or "22:00-06:00".`,
    );
  }
  const startHour = Number.parseInt(match[1]!, 10);
  const endHour = Number.parseInt(match[2]!, 10);
  if (startHour < 0 || startHour > 23 || endHour < 0 || endHour > 23) {
    throw new Error(`Quiet-hours start/end hours must be between 0 and 23 (got "${raw}").`);
  }
  return { startHour, endHour };
}

async function handleMigrateHostCli(rawArgv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rawArgv,
    allowPositionals: true,
    options: {
      cloud: { type: "string", short: "c" },
      to: { type: "string" },
      "allow-paid": { type: "boolean", default: false },
      "dry-run": { type: "boolean" },
      passphrase: { type: "string" },
      prepare: { type: "boolean" },
      verify: { type: "string" },
      restore: { type: "string" },
      dir: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "Usage: liftoff migrate-host -c <cloud> [--allow-paid] [--dry-run | --prepare] [--json]",
        "liftoff migrate-host --verify FILE | --restore FILE --dir NEW_FOLDER",
        "Clouds (-c / --cloud / --to):",
        "  gcp | cloudflare | aws | azure | digitalocean | linode | fly | hetzner | ssh | docker",
      ].join("\n"),
    );
    return;
  }

  const stages = [values.prepare, values.verify !== undefined, values.restore !== undefined, values["dry-run"]].filter(Boolean);
  if (stages.length > 1 || Boolean(values.dir) !== (values.restore !== undefined)) {
    throw new Error("Choose one migration step. Restore requires a new folder with --dir.");
  }
  if (values.verify !== undefined || values.restore !== undefined) {
    const report = inspectMigration(values.verify ?? values.restore ?? "",
      values.passphrase ?? process.env.LIFTOFF_MIGRATION_PASSPHRASE ?? "", values.dir);
    console.log(values.json ? JSON.stringify(report, null, 2) : report.message);
    return;
  }
  const targetCloud = (values.cloud ?? values.to ?? positionals[1] ?? "").trim();
  if (!targetCloud) {
    throw new Error("Usage: liftoff migrate-host -c <cloud> [--allow-paid] [--dry-run | --prepare] [--json]");
  }

  try {
    const res = migrateAgentCloudHost({
      repoDir: process.cwd(),
      targetCloud,
      allowPaid: values["allow-paid"],
      dryRun: !values.prepare,
      encryptionPassphrase: values.passphrase,
    });
    if (values.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `[${res.stage.toUpperCase()}] ${res.fromCloud} -> ${res.toCloud} ($${res.estimatedMonthlyUsd.toFixed(2)}/mo)`,
      );
      for (const step of res.steps) {
        console.log(`  - ${step}`);
      }
    }
  } catch (err) {
    if (err instanceof BillingFailsafeBlockedError) {
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              ok: false,
              status: "blocked_by_billing_failsafe",
              failsafe: err.evaluation,
              message: err.message,
            },
            null,
            2,
          ),
        );
      } else {
        console.error(err.message);
      }
      process.exitCode = 4;
      return;
    }
    throw err;
  }
}

async function handleVaultCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      cloud: { type: "string", short: "c" },
      value: { type: "string" },
      target: { type: "string" },
      "vault-name": { type: "string" },
      sync: { type: "boolean", default: false },
      shred: { type: "boolean", default: true },
      "keep-plaintext": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "LiftOff Vault - Zero-.env AES-256-GCM, OS Keychain & Any-Cloud Secret Store ($0.00/mo)",
        "",
        "Usage:",
        "  liftoff vault status                         Show vault key source, stored key names, and plaintext .env warnings",
        "  liftoff vault set <KEY> [VALUE] [-c <cloud>] Encrypt secret into agent/secrets.vault.enc (and optionally sync to cloud)",
        "  liftoff vault remove <KEY>                   Delete a key from agent/secrets.vault.enc",
        "  liftoff vault migrate [--shred]              Encrypt .env & .secrets.env into vault and shred plaintext files",
        "  liftoff vault rotate-key                     Re-encrypt vault under a fresh 256-bit master key",
        "  liftoff vault sync [-c <cloud>] [--dry-run]  Sync to Cloudflare, AWS, GCP, Azure, DO, Linode, Hetzner, Fly, SSH, Docker, Render, or Railway",
      ].join("\n"),
    );
    return;
  }

  const repoDir = process.cwd();
  const sub = (positionals[1] ?? "status").trim().toLowerCase();

  if (sub === "status" || sub === "list" || sub === "ls") {
    const status = inspectVaultStatus(repoDir);
    if (values.json) {
      console.log(JSON.stringify(status, null, 2));
    } else {
      console.log(`=== LiftOff Encrypted Vault (${status.agentSlug}) ===`);
      console.log(`Vault file:  ${status.vaultPath} (${status.encryptedVaultExists ? "AES-256-GCM active" : "not created yet"})`);
      console.log(`Key unlock:  ${status.keySource} (unlocked=${status.unlocked})`);
      console.log(`Stored keys: ${status.keyNames.length > 0 ? status.keyNames.join(", ") : "(none)"}`);
      for (const rec of status.recommendations) {
        console.log(`Tip: ${rec}`);
      }
    }
    return;
  }

  if (sub === "set" || sub === "add") {
    const rawArg = (positionals[2] ?? "").trim();
    if (!rawArg) {
      throw new Error("Usage: liftoff vault set <KEY> [VALUE] (or KEY=VALUE, or pipe value via stdin)");
    }
    let key = rawArg;
    let secretVal = values.value ?? positionals.slice(3).join(" ");
    const eqIdx = rawArg.indexOf("=");
    if (eqIdx > 0) {
      key = rawArg.slice(0, eqIdx).trim();
      secretVal = rawArg.slice(eqIdx + 1);
    } else if (!secretVal && !process.stdin.isTTY) {
      secretVal = fs.readFileSync(0, "utf8").replace(/[\r\n]+$/, "");
    }
    if (!secretVal) {
      throw new Error(`Missing secret value for "${key}". Pass a value or pipe via stdin.`);
    }
    const saved = setVaultSecrets(repoDir, { [key]: secretVal });
    const autoSyncTarget =
      values.cloud?.trim() || (values.sync ? detectConfiguredCloudVaultTarget(repoDir) : undefined);
    const syncResult = autoSyncTarget
      ? syncVaultToCloudProvider(repoDir, autoSyncTarget, {
          dryRun: values["dry-run"] ?? false,
          sshTarget: values.target,
          vaultName: values["vault-name"],
        })
      : undefined;
    if (values.json) {
      console.log(JSON.stringify(syncResult ? { ...saved, cloudSync: syncResult } : saved, null, 2));
    } else {
      console.log(
        `[ok] Encrypted ${saved.savedKeys.join(", ")} into ${saved.vaultPath} (unlocked via ${saved.keySource}; zero .env files).` +
          (syncResult ? ` Cloud sync for ${syncResult.cloud} reported ${syncResult.evidence}. Provider access remains unverified.` : ""),
      );
    }
    return;
  }

  if (sub === "remove" || sub === "rm" || sub === "delete") {
    const key = (positionals[2] ?? "").trim();
    if (!key) {
      throw new Error("Usage: liftoff vault remove <KEY>");
    }
    const res = removeVaultSecret(repoDir, key);
    console.log(JSON.stringify({ ...res, scope: "local-vault", providerRevocation: "unverified" }, null, 2));
    if (!res.removed) {
      process.exitCode = 1;
    }
    return;
  }

  if (sub === "migrate" || sub === "import-env") {
    const shred = values["keep-plaintext"] ? false : (values.shred ?? true);
    const res = migratePlaintextEnvToVault(repoDir, { shredPlaintext: shred });
    if (values.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `[ok] Migrated ${res.migratedSecretKeys.length} secret(s) into ${res.vaultPath} (${res.keySource}).` +
          (res.shreddedFiles.length > 0 ? ` Shredded plaintext: ${res.shreddedFiles.join(", ")}.` : ""),
      );
    }
    return;
  }

  if (sub === "rotate-key" || sub === "rotate") {
    const res = rotateVaultKey(repoDir);
    console.log(JSON.stringify({ ...res, scope: "local-vault", providerRotation: "unverified" }, null, 2));
    return;
  }

  if (sub === "sync" || sub === "push") {
    const cloudTarget = (
      values.cloud ??
      positionals[2] ??
      detectConfiguredCloudVaultTarget(repoDir) ??
      "cloudflare"
    ).trim();
    const res = syncVaultToCloudProvider(repoDir, cloudTarget, {
      dryRun: values["dry-run"] ?? false,
      sshTarget: values.target,
      vaultName: values["vault-name"],
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  throw new Error(
    `Unknown vault subcommand "${sub}". Expected status, set, remove, migrate, rotate-key, or sync.`,
  );
}

function upsertAgentConfigEntries(repoDir: string, entries: Record<string, string>): string {
  const cfgPath = path.join(repoDir, "agent.config.env");
  const examplePath = path.join(repoDir, "agent.config.env.example");
  let content = fs.existsSync(cfgPath)
    ? fs.readFileSync(cfgPath, "utf8")
    : fs.existsSync(examplePath)
      ? fs.readFileSync(examplePath, "utf8")
      : "";
  for (const [k, v] of Object.entries(entries)) {
    const escapedVal = v.replace(/"/g, '\\"');
    const re = new RegExp(`^${k}=.*$`, "m");
    if (re.test(content)) {
      content = content.replace(re, `${k}="${escapedVal}"`);
    } else {
      content = `${content.trimEnd()}\n${k}="${escapedVal}"\n`;
    }
  }
  fs.writeFileSync(cfgPath, content, "utf8");
  return cfgPath;
}

async function handleTelemetryCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      endpoint: { type: "string" },
      "public-key": { type: "string" },
      "secret-key": { type: "string" },
      "api-key": { type: "string" },
      headers: { type: "string" },
      service: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "LiftOff Telemetry - Zero-Dependency OTLP, Langfuse, Arize Phoenix & PostHog LLM Analytics",
        "",
        "Usage:",
        "  liftoff telemetry status [--json]",
        "  liftoff telemetry set <auto|off|otlp|langfuse|phoenix|posthog> [--endpoint <url>] [--public-key <pk>] [--secret-key <sk>] [--api-key <key>]",
        "  liftoff telemetry test [--json]",
      ].join("\n"),
    );
    return;
  }

  const repoDir = process.cwd();
  const sub = (positionals[1] ?? "status").trim().toLowerCase();

  if (sub === "status") {
    const config = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
    const targets = resolveActiveTelemetryTargets(config);
    fs.mkdirSync(config.dataDir, { recursive: true });
    const db = new AgentDatabase(path.join(config.dataDir, "agent.db"));
    let recent: Array<Record<string, unknown>> = [];
    try {
      recent = listRecentTelemetryExports(db);
    } finally {
      db.close();
    }
    const payload = {
      provider: config.observability.provider,
      serviceName: config.observability.serviceName,
      activeTargets: targets.map((t) => ({
        kind: t.kind,
        label: t.label,
        tracesEndpoint: t.tracesEndpoint,
      })),
      recentExportsCount: recent.length,
      recentExports: recent.slice(0, 10),
    };
    if (values.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`=== LiftOff Agent Observability (${config.slug}) ===`);
      console.log(`Provider mode:  ${payload.provider} (service=${payload.serviceName})`);
      console.log(
        `Active targets: ${targets.length > 0 ? targets.map((t) => t.label).join(", ") : "(none configured - local trace ledger active)"}`,
      );
      console.log(`Recent exports: ${recent.length} recorded span/score batch(es)`);
    }
    return;
  }

  if (sub === "set" || sub === "configure") {
    const rawProvider = (positionals[2] ?? "auto").trim().toLowerCase();
    const validProviders: TelemetryProviderSetting[] = [
      "auto",
      "off",
      "otlp",
      "langfuse",
      "phoenix",
      "posthog",
    ];
    if (!validProviders.includes(rawProvider as TelemetryProviderSetting)) {
      throw new Error(
        `Unsupported telemetry provider "${rawProvider}". Choose auto, off, otlp, langfuse, phoenix, or posthog.`,
      );
    }
    const cfgUpdates: Record<string, string> = {
      TELEMETRY_PROVIDER: rawProvider,
    };
    if (values.service?.trim()) {
      cfgUpdates.OTEL_SERVICE_NAME = values.service.trim();
    }
    if (values.endpoint?.trim()) {
      const ep = values.endpoint.trim();
      if (rawProvider === "langfuse") {
        cfgUpdates.LANGFUSE_BASE_URL = ep;
      } else if (rawProvider === "phoenix") {
        cfgUpdates.PHOENIX_COLLECTOR_ENDPOINT = ep;
      } else if (rawProvider === "posthog") {
        cfgUpdates.POSTHOG_HOST = ep;
      } else {
        cfgUpdates.OTEL_EXPORTER_OTLP_ENDPOINT = ep;
      }
    }
    if (values["public-key"]?.trim()) {
      cfgUpdates.LANGFUSE_PUBLIC_KEY = values["public-key"].trim();
    }
    if (rawProvider === "posthog") {
      cfgUpdates.POSTHOG_LLM_ANALYTICS = "true";
    }
    const cfgPath = upsertAgentConfigEntries(repoDir, cfgUpdates);

    const vaultSecrets: Record<string, string> = {};
    if (values["secret-key"]?.trim()) {
      vaultSecrets.LANGFUSE_SECRET_KEY = values["secret-key"].trim();
    }
    if (values["api-key"]?.trim()) {
      if (rawProvider === "phoenix") {
        vaultSecrets.PHOENIX_API_KEY = values["api-key"].trim();
      } else if (rawProvider === "posthog") {
        vaultSecrets.POSTHOG_PROJECT_API_KEY = values["api-key"].trim();
      } else {
        vaultSecrets.OTEL_EXPORTER_OTLP_HEADERS = `Authorization=Bearer ${values["api-key"].trim()}`;
      }
    }
    if (values.headers?.trim()) {
      vaultSecrets.OTEL_EXPORTER_OTLP_HEADERS = values.headers.trim();
    }
    const vaultedKeys = Object.keys(vaultSecrets);
    if (vaultedKeys.length > 0) {
      setVaultSecrets(repoDir, vaultSecrets);
    }

    const out = {
      provider: rawProvider,
      configPath: cfgPath,
      updatedConfigKeys: Object.keys(cfgUpdates),
      vaultedSecretKeys: vaultedKeys,
    };
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (sub === "test") {
    const config = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
    fs.mkdirSync(config.dataDir, { recursive: true });
    const db = new AgentDatabase(path.join(config.dataDir, "agent.db"));
    try {
      const nowMs = Date.now();
      const res = await exportRunTelemetrySpans({
        config,
        db,
        payload: {
          agentSlug: config.slug,
          agentName: config.name,
          runId: `telemetry-smoke-${nowMs}`,
          startedAt: new Date(nowMs - 45).toISOString(),
          finishedAt: new Date(nowMs).toISOString(),
          status: "completed",
          cli: config.cli,
          model: config.model,
          mode: config.mode,
          itemsTotal: 1,
          itemsActionRequired: 0,
          cacheHits: 1,
          evaluatedCount: 0,
          retriedCount: 0,
          contextSlimSavedPct: 62.5,
          scopedRulesUsed: 2,
          scopedRulesTotal: 2,
        },
      });
      console.log(JSON.stringify(res, null, 2));
      if (res.errors.length > 0) {
        process.exitCode = 2;
      }
    } finally {
      db.close();
    }
    return;
  }

  throw new Error(`Unknown telemetry subcommand "${sub}". Expected status, set, or test.`);
}

async function handleContextSlimCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      mode: { type: "string" },
      file: { type: "string" },
      "max-chars": { type: "string" },
      "scoped-top-k": { type: "string" },
      "half-life-days": { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "LiftOff Context Slimmer & FTS5 Scoped Memory Router",
        "",
        "Usage:",
        "  liftoff context-slim status [--json]",
        "  liftoff context-slim set <off|balanced|aggressive> [--max-chars 1200] [--scoped-top-k 12] [--half-life-days 45]",
        "  liftoff context-slim preview [--file agent/sample-signals.json] [--mode balanced|aggressive] [--json]",
      ].join("\n"),
    );
    return;
  }

  const repoDir = process.cwd();
  const sub = (positionals[1] ?? "status").trim().toLowerCase();

  if (sub === "status") {
    const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
    const out = {
      contextSlimmer: cfg.contextSlimmer,
      scopedMemory: {
        scopedTopK: cfg.memory.scopedTopK,
        decayHalfLifeDays: cfg.memory.decayHalfLifeDays,
        maxActiveLearnedRules: cfg.memory.maxActiveLearnedRules,
      },
    };
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (sub === "set" || sub === "configure") {
    const rawMode = (positionals[2] ?? values.mode ?? "balanced").trim().toLowerCase();
    if (rawMode !== "off" && rawMode !== "balanced" && rawMode !== "aggressive") {
      throw new Error(`Invalid context-slim mode "${rawMode}". Expected off, balanced, or aggressive.`);
    }
    const updates: Record<string, string> = {
      AGENT_CONTEXT_SLIMMER: rawMode,
    };
    if (values["max-chars"]) updates.AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS = values["max-chars"];
    if (values["scoped-top-k"]) updates.AGENT_MEMORY_SCOPED_TOP_K = values["scoped-top-k"];
    if (values["half-life-days"]) updates.AGENT_MEMORY_DECAY_HALF_LIFE_DAYS = values["half-life-days"];
    const cfgPath = upsertAgentConfigEntries(repoDir, updates);
    console.log(JSON.stringify({ configPath: cfgPath, updated: updates }, null, 2));
    return;
  }

  if (sub === "preview") {
    const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
    const modeOverride = (values.mode?.trim().toLowerCase() || cfg.contextSlimmer.mode) as ContextSlimmerMode;
    let items: RawSignalItem[] = [];
    if (values.file?.trim()) {
      items = JSON.parse(fs.readFileSync(path.resolve(values.file.trim()), "utf8")) as RawSignalItem[];
    } else {
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
      try {
        items = await collectSignals(cfg, db);
      } finally {
        db.close();
      }
    }
    const slimmed = slimSignalBatchForPrompt(items, {
      mode: modeOverride,
      maxFieldChars: values["max-chars"]
        ? Number.parseInt(values["max-chars"], 10)
        : cfg.contextSlimmer.maxFieldChars,
    });
    console.log(
      JSON.stringify(
        {
          itemsCount: items.length,
          stats: slimmed.stats,
        },
        null,
        2,
      ),
    );
    return;
  }

  throw new Error(`Unknown context-slim subcommand "${sub}". Expected status, set, or preview.`);
}

async function handleEvalCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      cli: { type: "string" },
      model: { type: "string" },
      rubric: { type: "string" },
      "min-pass-rate": { type: "string" },
      offline: { type: "boolean", default: false },
      id: { type: "string" },
      "item-id": { type: "string" },
      title: { type: "string" },
      source: { type: "string" },
      text: { type: "string" },
      "expect-action": { type: "string" },
      "expect-priority": { type: "string" },
      "expect-owner": { type: "string" },
      notes: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "LiftOff Golden Eval - Auto-Captured Regression Suite for RUBRIC.md & Model Switches",
        "",
        "Usage:",
        "  liftoff eval list [--json]",
        "  liftoff eval capture [--json]",
        "  liftoff eval add --item-id <id> --title <title> --text <evidence> [--expect-action true|false] [--expect-priority high|low] [--expect-owner @owner]",
        "  liftoff eval remove <case-id>",
        "  liftoff eval run [--cli <cli>] [--model <model>] [--rubric <path>] [--min-pass-rate 0.85] [--offline] [--json]",
      ].join("\n"),
    );
    return;
  }

  const repoDir = process.cwd();
  const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
  const sub = (positionals[1] ?? "run").trim().toLowerCase();

  try {
    if (sub === "list" || sub === "ls") {
      const cases = db.listEvalCases(200);
      if (values.json) {
        console.log(JSON.stringify({ totalCases: cases.length, cases }, null, 2));
      } else {
        console.log(`=== Golden Eval Cases (${cases.length}) ===`);
        for (const c of cases) {
          console.log(
            `- [${c.id}] item=${c.itemId} (${c.capturedFrom}) expectAction=${c.expectedActionRequired}${c.expectedPriority ? ` expectPriority=${c.expectedPriority}` : ""}: ${c.title}`,
          );
        }
      }
      return;
    }

    if (sub === "capture" || sub === "sync") {
      const synced = syncGoldenEvalCasesFromHistory(db);
      console.log(JSON.stringify(synced, null, 2));
      return;
    }

    if (sub === "add") {
      const itemId = (values["item-id"] ?? positionals[2] ?? "").trim();
      const title = (values.title ?? itemId).trim();
      const evidenceText = (values.text ?? title).trim();
      if (!itemId || !title) {
        throw new Error(
          "Usage: liftoff eval add --item-id <id> --title <title> --text <evidence> [--expect-action true|false]",
        );
      }
      const expectAction = ["1", "true", "yes"].includes(
        (values["expect-action"] ?? "false").trim().toLowerCase(),
      );
      const rawPrio = values["expect-priority"]?.trim().toLowerCase();
      const expectedPriority =
        rawPrio === "critical" || rawPrio === "high" || rawPrio === "medium" || rawPrio === "low"
          ? rawPrio
          : undefined;
      const added = addManualGoldenEvalCase(db, {
        id: values.id,
        itemId,
        title,
        source: values.source,
        evidenceText,
        expectedActionRequired: expectAction,
        expectedPriority,
        expectedOwner: values["expect-owner"],
        notes: values.notes,
      });
      console.log(JSON.stringify(added, null, 2));
      return;
    }

    if (sub === "remove" || sub === "rm" || sub === "delete") {
      const id = (positionals[2] ?? values.id ?? "").trim();
      if (!id) {
        throw new Error("Usage: liftoff eval remove <case-id>");
      }
      const removed = db.removeEvalCase(id);
      console.log(JSON.stringify({ id, removed }, null, 2));
      if (!removed) process.exitCode = 1;
      return;
    }

    if (sub === "run") {
      syncGoldenEvalCasesFromHistory(db);
      const minPassRate = values["min-pass-rate"]
        ? Number.parseFloat(values["min-pass-rate"])
        : undefined;
      const report = await runGoldenEvalSuite({
        db,
        config: cfg,
        mode: values.offline ? "heuristic" : "cli",
        cliOverride: values.cli as CliProvider | undefined,
        modelOverride: values.model,
        rubricPathOverride: values.rubric,
        minPassRate,
      });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(
          `[${report.passed ? "PASS" : "FAIL"}] Golden Eval (${report.mode}:${report.cli}): ${report.passedCases}/${report.totalCases} passed (${Math.round(report.passRate * 100)}%, min=${Math.round(report.minPassRate * 100)}%, urgentRecall=${Math.round(report.urgentRecall * 100)}%, FP=${report.falsePositives}, FN=${report.falseNegatives})`,
        );
        for (const c of report.cases.filter((x) => !x.passed)) {
          console.log(`  - [FAIL] ${c.caseId} (${c.title}): ${c.reasons.join("; ")}`);
        }
      }
      if (!report.passed) {
        process.exitCode = 2;
      }
      return;
    }

    throw new Error(`Unknown eval subcommand "${sub}". Expected list, capture, add, remove, or run.`);
  } finally {
    db.close();
  }
}

async function handleDbGuardCli(rawArgs: string[]): Promise<void> {
  const repoDir = process.cwd();
  const sub = (rawArgs[1] ?? "check").trim().toLowerCase();

  if (sub === "mcp-stdio") {
    const dashDashIdx = rawArgs.indexOf("--");
    if (dashDashIdx < 0 || !rawArgs[dashDashIdx + 1]) {
      throw new Error(
        "Usage: liftoff db-guard mcp-stdio [--connector <id>] -- <upstream-command> [upstream-args...]",
      );
    }
    const beforeDash = rawArgs.slice(2, dashDashIdx);
    let connectorId = "stdio-mcp";
    for (let i = 0; i < beforeDash.length; i += 1) {
      if ((beforeDash[i] === "--connector" || beforeDash[i] === "-c") && beforeDash[i + 1]) {
        connectorId = beforeDash[i + 1]!;
        i += 1;
      }
    }
    const upstreamCommand = rawArgs[dashDashIdx + 1]!;
    const upstreamArgs = rawArgs.slice(dashDashIdx + 2);
    const code = await runStdioMcpFirewallProxy({
      repoDir,
      connectorId,
      upstreamCommand,
      upstreamArgs,
    });
    process.exitCode = code;
    return;
  }

  if (sub === "hook-pretool") {
    let rawStdin = "";
    try {
      rawStdin = fs.readFileSync(0, "utf8");
    } catch {
      rawStdin = "";
    }
    const parsedInput = rawStdin.trim() ? (JSON.parse(rawStdin) as Record<string, unknown>) : {};
    const evaluated = evaluatePreToolUseHook(parsedInput, { repoDir });
    if (evaluated.enforced) {
      console.log(JSON.stringify(evaluated.claudeHookOutput));
    }
    return;
  }

  if (sub === "hook-stop") {
    let rawStdin = "";
    try {
      rawStdin = fs.readFileSync(0, "utf8");
    } catch {
      rawStdin = "";
    }
    const parsedInput = rawStdin.trim() ? (JSON.parse(rawStdin) as Record<string, unknown>) : {};
    runSessionStopProtectedSave(parsedInput, { repoDir });
    return;
  }

  const { values, positionals } = parseArgs({
    args: rawArgs,
    allowPositionals: true,
    options: {
      engine: { type: "string", short: "e" },
      role: { type: "string" },
      user: { type: "string" },
      harness: { type: "string" },
      global: { type: "boolean", default: false },
      "no-isolate": { type: "boolean", default: false },
      database: { type: "string", short: "d" },
      schema: { type: "string" },
      query: { type: "string", short: "q" },
      url: { type: "string" },
      connector: { type: "string", short: "c" },
      tool: { type: "string", short: "t" },
      args: { type: "string" },
      "max-bulk": { type: "string" },
      "max-budget-delta": { type: "string" },
      "max-daily-spend": { type: "string" },
      live: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });

  if (sub === "check" || sub === "status" || sub === "audit") {
    const report = await auditConnectorAndDbSafety(repoDir, { liveProbe: Boolean(values.live) });
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `[${report.ok ? "PASS" : "FAIL"}] Connector & DB Guard: ${report.okCount} ok, ${report.warningCount} warning(s), ${report.criticalCount} critical`,
      );
      for (const f of report.findings) {
        console.log(`  - [${f.severity.toUpperCase()}] (${f.connectorId}) ${f.summary}`);
        if (f.remediation) {
          console.log(`      Fix: ${f.remediation}`);
        }
      }
    }
    if (!report.ok) {
      process.exitCode = 2;
    }
    return;
  }

  if (sub === "sql-role" || sub === "provision-readonly-sql" || sub === "role") {
    const engineRaw = (values.engine ?? positionals[2] ?? "postgres").trim().toLowerCase();
    const validEngines = new Set(["postgres", "mysql", "sqlite", "snowflake", "bigquery", "clickhouse"]);
    if (!validEngines.has(engineRaw)) {
      throw new Error(
        `Unsupported engine "${engineRaw}". Expected postgres, mysql, sqlite, snowflake, bigquery, or clickhouse.`,
      );
    }
    const ddl = generateReadOnlyDatabaseRoleSql({
      engine: engineRaw as SqlGuardEngine,
      roleName: values.role,
      databaseName: values.database,
      schemaName: values.schema,
    });
    if (values.json) {
      console.log(JSON.stringify({ engine: engineRaw, ddl }, null, 2));
    } else {
      console.log(ddl);
    }
    return;
  }

  if (sub === "explain") {
    const engineRaw = (values.engine ?? "sqlite").trim().toLowerCase();
    if (engineRaw !== "postgres" && engineRaw !== "mysql" && engineRaw !== "sqlite") {
      throw new Error("liftoff db-guard explain supports --engine postgres | mysql | sqlite.");
    }
    const query = (values.query ?? positionals[2] ?? "").trim();
    const conn = (values.url ?? positionals[3] ?? "").trim();
    if (!query || !conn) {
      throw new Error(
        'Usage: liftoff db-guard explain --engine postgres|mysql|sqlite --query "SELECT ..." --url <conn-or-path>',
      );
    }
    const result = explainReadOnlySqlSafety({
      engine: engineRaw,
      query,
      connectionUrlOrPath: conn,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
      process.exitCode = 2;
    }
    return;
  }

  if (sub === "wrap-mcp") {
    const res = wrapWorkspaceStdioMcpServers(repoDir);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (sub === "inspect-call" || sub === "test-call") {
    const connectorId = (values.connector ?? "mcp").trim();
    const toolName = (values.tool ?? positionals[2] ?? "").trim();
    if (!toolName) {
      throw new Error("Usage: liftoff db-guard inspect-call --connector <id> --tool <name> [--args '{...}']");
    }
    const parsedArgs = values.args ? (JSON.parse(values.args) as Record<string, unknown>) : {};
    const policy = loadConnectorGuardPolicy(repoDir);
    const verdict = inspectConnectorToolCall({ connectorId, toolName, args: parsedArgs, policy });
    console.log(JSON.stringify(verdict, null, 2));
    if (verdict.decision === "block_destructive") {
      process.exitCode = 2;
    }
    return;
  }

  if (sub === "policy") {
    const updates: Record<string, unknown> = {};
    if (values["max-bulk"]) updates.maxBulkItems = Number.parseInt(values["max-bulk"], 10);
    if (values["max-budget-delta"]) updates.maxBudgetDeltaPct = Number.parseFloat(values["max-budget-delta"]);
    if (values["max-daily-spend"]) updates.maxDailySpendUsd = Number.parseFloat(values["max-daily-spend"]);
    const saved =
      Object.keys(updates).length > 0
        ? saveConnectorGuardPolicy(repoDir, updates)
        : loadConnectorGuardPolicy(repoDir);
    console.log(JSON.stringify(saved, null, 2));
    return;
  }

  if (sub === "reset-breaker") {
    const connectorId = (positionals[2] ?? values.connector ?? "").trim();
    if (!connectorId) {
      throw new Error("Usage: liftoff db-guard reset-breaker <connector-id>");
    }
    const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
    try {
      resetConnectorBreaker(db, connectorId);
    } finally {
      db.close();
    }
    console.log(JSON.stringify({ connectorId, status: "closed", reset: true }, null, 2));
    return;
  }

  if (sub === "enroll") {
    const rawRole = (values.role ?? positionals[2] ?? "marketer").trim().toLowerCase();
    const validRoles = new Set<OrgGuardrailRole>(["marketer", "analyst", "operator", "builder"]);
    if (!validRoles.has(rawRole as OrgGuardrailRole)) {
      throw new Error(`Invalid guardrail role "${rawRole}". Expected marketer, analyst, operator, or builder.`);
    }
    const rawHarness = (values.harness ?? "both").trim().toLowerCase();
    const harness: "claude" | "codex" | "both" =
      rawHarness === "claude" || rawHarness === "codex" ? rawHarness : "both";
    const enrolled = enrollTeamGuardrails({
      repoDir,
      role: rawRole as OrgGuardrailRole,
      actorEmail: values.user,
      harness,
      globalScope: Boolean(values.global),
      isolateSandbox: !values["no-isolate"],
    });
    if (values.json) {
      console.log(JSON.stringify(enrolled, null, 2));
    } else {
      console.log(
        `[OK] Enrolled Managed Team Guardrails (role=${enrolled.policy.role}, user=${enrolled.policy.actorEmail}):`,
      );
      console.log(`  - Policy file:     ${enrolled.policyPath}`);
      console.log(`  - Claude hooks:    ${enrolled.claudeSettingsPath}`);
      if (enrolled.isolatedSandbox) {
        console.log(
          `  - Isolated work:   ${enrolled.isolatedSandbox.sandboxDir}${enrolled.isolatedSandbox.draftBranch ? ` (branch ${enrolled.isolatedSandbox.draftBranch})` : ""}`,
        );
      }
    }
    return;
  }

  if (sub === "isolate") {
    const sandbox = prepareIsolatedSandboxSession({
      repoDir,
      actorEmail: values.user,
    });
    console.log(JSON.stringify(sandbox, null, 2));
    return;
  }

  if (sub === "ledger" || sub === "seats" || sub === "activity") {
    const ledger = loadOrgGuardrailLedger(repoDir);
    if (values.json) {
      console.log(JSON.stringify(ledger, null, 2));
    } else {
      console.log(
        `Team Guardrails Ledger: ${ledger.totals.enrolledSeats} seat(s) · ${ledger.totals.blockedCount} blocked · ${ledger.totals.stagedApprovalsCount} staged · ${ledger.totals.protectedSavesCount} protected save(s)`,
      );
      for (const seat of ledger.seats.slice(0, 15)) {
        console.log(
          `  - Seat: ${seat.actorEmail} [${seat.role}] lastActive=${seat.lastActiveAt}${seat.draftBranch ? ` branch=${seat.draftBranch}` : ""}`,
        );
      }
      for (const ev of ledger.recentEvents.slice(0, 10)) {
        console.log(
          `  - [${ev.decision.toUpperCase()}] ${ev.actorEmail} (${ev.role}) ${ev.toolName}: ${ev.reason}`,
        );
      }
    }
    return;
  }

  throw new Error(
    `Unknown db-guard subcommand "${sub}". Expected check, enroll, isolate, ledger, sql-role, explain, wrap-mcp, inspect-call, policy, or reset-breaker.`,
  );
}

async function handleSandboxCli(rawArgs: string[]): Promise<void> {
  const repoDir = process.cwd();
  const { values, positionals } = parseArgs({
    args: rawArgs,
    allowPositionals: true,
    options: {
      mode: { type: "string", short: "m" },
      gateway: { type: "string", short: "g" },
      write: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "LiftOff OS Kernel Sandbox - Two-Tier Subprocess & Secret Isolation",
        "",
        "Usage:",
        "  liftoff sandbox status [--json]",
        "  liftoff sandbox set <auto|bwrap|openshell|native> [--mode read-only|workspace-write] [--gateway <https://...>] [--force] [--json]",
        "  liftoff sandbox policy [--mode read-only|workspace-write] [--write] [--json]",
      ].join("\n"),
    );
    return;
  }

  const rawSub = (positionals[1] ?? "status").trim().toLowerCase();
  const directDrivers = new Set([
    "auto",
    "bwrap",
    "bubblewrap",
    "openshell",
    "nemoclaw",
    "native",
    "off",
    "none",
  ]);
  const isDirectDriver = directDrivers.has(rawSub);
  const sub = isDirectDriver ? "set" : rawSub;

  if (sub === "status" || sub === "check" || sub === "preflight") {
    const report = inspectOsSandboxCapabilities(repoDir);
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `[${report.blockers.length === 0 ? "PASS" : "BLOCKED"}] OS Sandbox: resolved=${report.resolvedDriver} (configured=${report.configuredDriver}, mode=${report.sandboxMode})`,
      );
      console.log(
        `  Host: ${report.platform} kernel=${report.kernel.raw} (Landlock v3: ${report.kernel.supportsLandlockV3 ? "yes" : "no"}) | RAM=${report.totalRamMb} MB | extraRAM=+${report.estimatedExtraRamMb} MB`,
      );
      console.log(
        `  Drivers: bwrap=${report.bwrapUsable ? "usable" : report.bwrapAvailable ? "restricted-by-apparmor" : "not-installed"} | openshell=${report.openshellReady ? "ready" : report.openshellAvailable ? "preflight-incomplete" : "not-installed"}`,
      );
      for (const w of report.warnings) {
        console.log(`  [WARN] ${w}`);
      }
      for (const b of report.blockers) {
        console.log(`  [BLOCKER] ${b}`);
      }
    }
    if (report.blockers.length > 0) {
      process.exitCode = 2;
    }
    return;
  }

  if (sub === "set" || sub === "use" || sub === "configure") {
    const driverInput = isDirectDriver ? rawSub : (positionals[2] ?? "").trim().toLowerCase();
    if (!driverInput || !directDrivers.has(driverInput)) {
      throw new Error(
        `Invalid sandbox driver "${driverInput || "(missing)"}". Expected auto, bwrap, openshell, or native.`,
      );
    }
    const normalized = normalizeOsSandboxDriver(driverInput);
    const modeRaw = values.mode?.trim().toLowerCase();
    if (modeRaw && modeRaw !== "read-only" && modeRaw !== "workspace-write") {
      throw new Error(`Invalid --mode "${modeRaw}". Expected read-only or workspace-write.`);
    }
    const envOverrides: Record<string, string | undefined> = {
      AGENT_SANDBOX_DRIVER: normalized,
    };
    if (modeRaw) envOverrides.AGENT_SANDBOX = modeRaw;
    if (values.gateway !== undefined) envOverrides.OPENSHELL_GATEWAY_URL = values.gateway.trim();

    const preflight = inspectOsSandboxCapabilities(repoDir, { envOverrides });
    if (
      preflight.blockers.length > 0 &&
      !values.force &&
      (normalized === "bwrap" || normalized === "openshell")
    ) {
      if (values.json) {
        console.log(JSON.stringify({ ok: false, preflight }, null, 2));
      } else {
        console.error(
          `[BLOCKED] Cannot enable "${normalized}" without --force:\n  - ${preflight.blockers.join("\n  - ")}`,
        );
      }
      process.exitCode = 2;
      return;
    }

    const updates: Record<string, string> = {
      AGENT_SANDBOX_DRIVER: normalized,
    };
    if (modeRaw) updates.AGENT_SANDBOX = modeRaw;
    if (values.gateway !== undefined) updates.OPENSHELL_GATEWAY_URL = values.gateway.trim();
    const configPath = upsertAgentConfigEntries(repoDir, updates);
    let writtenPolicyPath: string | undefined;
    if (normalized === "openshell") {
      writtenPolicyPath = writeOpenShellPolicyFile(repoDir, {
        sandboxMode: (modeRaw as SandboxMode | undefined) ?? preflight.sandboxMode,
        allowedEgressHosts: readConfiguredAllowedEgressHosts(repoDir),
      });
    }
    const payload = {
      ok: true,
      configPath,
      updated: updates,
      policyPath: writtenPolicyPath ?? preflight.policyPath,
      resolvedDriver: preflight.resolvedDriver,
      warnings: preflight.warnings,
    };
    if (values.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(
        `[OK] Configured AGENT_SANDBOX_DRIVER="${normalized}" (resolved=${preflight.resolvedDriver}) in ${configPath}`,
      );
      if (writtenPolicyPath) {
        console.log(`  Wrote OpenShell zero-trust policy: ${writtenPolicyPath}`);
      }
      for (const w of preflight.warnings) {
        console.log(`  [WARN] ${w}`);
      }
    }
    return;
  }

  if (sub === "policy") {
    const cfg = loadConfig({ ...process.env, AGENT_REPO_DIR: repoDir });
    const modeRaw = values.mode?.trim().toLowerCase();
    const effectiveMode: SandboxMode =
      modeRaw === "workspace-write"
        ? "workspace-write"
        : modeRaw === "read-only"
          ? "read-only"
          : cfg.sandbox;
    const egressHosts = readConfiguredAllowedEgressHosts(repoDir);
    const yaml = generateOpenShellPolicyYaml({
      workspaceDir: cfg.workspaceDir,
      sandboxMode: effectiveMode,
      allowedEgressHosts: egressHosts,
    });
    const writtenPath = values.write
      ? writeOpenShellPolicyFile(repoDir, {
          sandboxMode: effectiveMode,
          allowedEgressHosts: egressHosts,
        })
      : undefined;
    if (values.json) {
      console.log(
        JSON.stringify(
          {
            sandboxMode: effectiveMode,
            writtenPath: writtenPath ?? null,
            yaml,
          },
          null,
          2,
        ),
      );
    } else {
      if (writtenPath) {
        console.log(`# Wrote ${writtenPath}`);
      }
      console.log(yaml);
    }
    return;
  }

  throw new Error(
    `Unknown sandbox subcommand "${rawSub}". Expected status, set <auto|bwrap|openshell|native>, or policy.`,
  );
}

async function runInteractiveCliLauncher(): Promise<void> {
  console.log("\n┌  LiftOff Interactive Launcher (zero dependencies)\n│");
  try {
    const driver = createTerminalPromptDriver();
    const plan = await collectInteractiveWizardAnswers({ driver });
    console.log("◆  Summary:");
    for (const line of plan.summaryLines) {
      console.log(`│  ${line}`);
    }
    console.log(`│  CLI equivalent: ${plan.cliEquivalent}`);
    console.log("└\n");

    const { answers } = plan;
    if (answers.goal === "fleet-status") {
      const dirs = discoverFleetDirectories({ cwd: process.cwd(), includeCwd: true });
      const report = estimateFleetInfraCost(dirs.length > 0 ? dirs : [process.cwd()], { probeLive: false });
      console.log(formatFleetCostText(report));
      return;
    }

    if (answers.goal === "browser-studio") {
      if (!fs.existsSync(path.join(answers.projectDir, "agent.config.env"))) {
        scaffoldAgentProject(answers.projectDir);
      }
      const config = loadConfig({
        AGENT_REPO_DIR: answers.projectDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "setup@localhost",
        UI_ADMIN_EMAILS: "setup@localhost",
      });
      const running = await startUiServer({
        config,
        host: "127.0.0.1",
        enableLocalSetupWizard: true,
      });
      const wizardUrl = `http://127.0.0.1:${running.port}/setup`;
      console.log(`Setup Studio running at: ${wizardUrl}\n(Press Ctrl+C when finished)`);
      tryOpenBrowser(wizardUrl);
      return;
    }

    if (answers.goal === "blueprint" && answers.blueprintId) {
      const imported = await importShareableBlueprint({
        source: answers.blueprintId,
        targetDir: answers.projectDir,
      });
      console.log(imported.nextStepPrompt);
      return;
    }

    if (answers.goal === "starter-recipe" && answers.recipeId) {
      if (!fs.existsSync(path.join(answers.projectDir, "agent.config.env"))) {
        scaffoldAgentProject(answers.projectDir);
      }
      const applied = applyStarterRecipe(answers.projectDir, answers.recipeId, {
        customAgentName: answers.agentName,
      });
      if (!answers.cloud || answers.cloud === "local") {
        const preview = await runPracticePreview({
          repoDir: answers.projectDir,
          recipeId: applied.recipe.id,
          skipLiveFetch: true,
        });
        console.log(`Applied Starter Recipe "${applied.recipe.title}" (${applied.scheduleSummary})\n`);
        console.log("=== Practice Preview Card ===");
        console.log(preview.plainEnglishSummary);
        console.log(preview.digestPreviewText);
        console.log("Open liftoff setup to connect your own data.");
      } else {
        const res = runUnifiedCloudDeploy({
          repoDir: answers.projectDir,
          cloudRaw: answers.cloud,
          project: answers.gcpProject,
          allowPaid: answers.allowPaid,
          dryRun: answers.dryRun,
        });
        console.log(res.handoff.formattedCard);
      }
      return;
    }

    if (!fs.existsSync(path.join(answers.projectDir, "agent.config.env"))) {
      scaffoldAgentProject(answers.projectDir);
      installGlobalSkills({ includeSystemCodex: false });
      installLiftoffMcpToLocalClients({ agentRepoDir: answers.projectDir });
    }

    if (!answers.cloud || answers.cloud === "local") {
      const cfgRes = configureStandaloneAgentSettings({
        repoDir: answers.projectDir,
        harness: answers.harness,
        model: answers.model,
        toolpacks: answers.toolpacks,
        project: answers.gcpProject,
        alwaysOn: answers.alwaysOn,
        noSources: answers.noSources,
        noAlerts: answers.noAlerts,
      });
      console.log(`Configured standalone agent in ${cfgRes.configPath}`);
      return;
    }

    const deployRes = runUnifiedCloudDeploy({
      repoDir: answers.projectDir,
      cloudRaw: answers.cloud,
      harness: answers.harness,
      model: answers.model,
      toolpacks: answers.toolpacks,
      project: answers.gcpProject,
      alwaysOn: answers.alwaysOn,
      noSources: answers.noSources,
      noAlerts: answers.noAlerts,
      allowPaid: answers.allowPaid,
      strictFree: !answers.allowPaid,
      connectSubscription: answers.connectSubscription,
      dryRun: answers.dryRun,
    });
    console.log(
      `[${deployRes.status === "dry_run" ? "DRY RUN" : "PROVISIONER FINISHED · VERIFY HOST"}] ${deployRes.failsafe.tierSummary} ($${deployRes.failsafe.estimatedMonthlyUsd.toFixed(2)}/mo)`,
    );
    if (deployRes.subscriptionAuth) {
      console.log(deployRes.subscriptionAuth.message);
    }
    console.log(`\n${deployRes.handoff.formattedCard}`);
  } catch (err) {
    if (err instanceof WizardCancelledError) {
      console.log("\n└  Cancelled.");
      return;
    }
    throw err;
  }
}

async function handlePluginCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      url: { type: "string" },
      out: { type: "string" },
      name: { type: "string" },
      "display-name": { type: "string" },
      description: { type: "string" },
      version: { type: "string" },
      target: { type: "string" },
      "allow-loopback": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "liftoff plugin <verify|install|export> [options]",
        "",
        "Unified Claude (.claude-plugin) & OpenAI Codex/ChatGPT (agent-plugins.org) Plugin Manager:",
        "  liftoff plugin verify [--json]                         Verify manifests, skills & SHA-256 content digest",
        "  liftoff plugin install [--target all|claude|codex]     Install LiftOff plugin + MCP into Claude & Codex",
        "  liftoff plugin export --url <https://desk> --out <dir> Generate a shareable remote /mcp connector plugin",
      ].join("\n"),
    );
    return;
  }

  const sub = (positionals[1] ?? "verify").trim().toLowerCase();
  if (sub === "verify" || sub === "status" || sub === "check") {
    const report = verifyRepoPluginPackage();
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `[${report.valid ? "OK" : "INVALID"}] ${report.pluginName} v${report.version} · ${report.skillCount} skills · platforms=${report.platforms.join(",")} · digest=${report.contentDigest.slice(0, 16)}`,
      );
      for (const issue of report.issues) {
        console.error(`  - ${issue}`);
      }
    }
    if (!report.valid) {
      process.exitCode = 1;
    }
    return;
  }

  if (sub === "install") {
    const rawTarget = (values.target ?? "all").trim().toLowerCase();
    const target: "all" | "claude" | "codex" =
      rawTarget === "claude" || rawTarget === "codex" ? rawTarget : "all";
    const res = installLiftoffPluginLocally({
      target,
      agentRepoDir: process.cwd(),
    });
    if (values.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `[OK] Installed LiftOff plugin v${res.version} (${res.target}, digest ${res.contentDigest.slice(0, 12)}):`,
      );
      if (res.claudePluginDir) console.log(`  - Claude plugin:   ${res.claudePluginDir}`);
      if (res.codexPluginDir) console.log(`  - Codex plugin:    ${res.codexPluginDir}`);
      if (res.codexMarketplacePath) console.log(`  - Codex catalog:   ${res.codexMarketplacePath}`);
      for (const mcp of res.mcpClients) {
        console.log(`  - MCP (${mcp.client}): ${mcp.configPath}`);
      }
    }
    return;
  }

  if (sub === "export") {
    const remoteUrl = values.url ?? positionals[2] ?? "";
    const outDir = values.out ?? path.join(process.cwd(), "release", "liftoff-remote-desk-plugin");
    const exported = exportRemoteDeskPlugin({
      remoteUrl,
      outputDir: outDir,
      pluginName: values.name,
      displayName: values["display-name"],
      description: values.description,
      version: values.version,
      allowLoopback: Boolean(values["allow-loopback"]),
    });
    if (values.json) {
      console.log(JSON.stringify(exported, null, 2));
    } else {
      console.log(
        `[OK] Exported dual Claude + OpenAI Codex/ChatGPT remote connector plugin "${exported.pluginName}" -> ${exported.outputDir}`,
      );
      console.log(`  - Remote MCP endpoint:   ${exported.mcpEndpointUrl}`);
      console.log(`  - Claude catalog:        ${exported.claudeMarketplacePath}`);
      console.log(`  - Codex/ChatGPT catalog: ${exported.openaiMarketplacePath}`);
      console.log(`  - SHA-256 digest:        ${exported.contentDigest}`);
    }
    return;
  }

  throw new Error(`Unknown plugin subcommand "${sub}". Expected: verify, install, or export.`);
}

async function handleStagingCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      provider: { type: "string" },
      url: { type: "string" },
      "draft-url": { type: "string" },
      "auth-env": { type: "string" },
      title: { type: "string" },
      content: { type: "string" },
      payload: { type: "string" },
      method: { type: "string" },
      from: { type: "string" },
      "fetch-baseline": { type: "boolean", default: true },
      "no-fetch-baseline": { type: "boolean", default: false },
      "push-draft": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      [
        "LiftOff Draft-First Staging Twins - Isolated Previews for Any Website, CMS, Storefront, or Spreadsheet",
        "",
        "Usage:",
        "  liftoff staging list [--json]                                  List staged draft twins & Pre-Publish QA status",
        "  liftoff staging stage --url <live-url> [options]               Capture live baseline, run QA, and stage draft preview",
        "  liftoff staging preview <action-id-or-twin-id> [--json]        Inspect side-by-side Before vs. After diff & QA report",
        "  liftoff staging promote <action-id-or-twin-id> [--from <email>] Approve & promote staged draft to production",
        "  liftoff staging undo [action-id] [--dry-run] [--json]          Revert published update back to saved live baseline",
        "",
        "Providers (--provider, auto-detected from URL/payload when omitted):",
        "  wordpress | webflow | shopify | hubspot-cms | ghost | contentful | strapi | notion | sheets | generic-cms",
      ].join("\n"),
    );
    return;
  }

  const repoDir = process.cwd();
  const cfg = loadConfig({ AGENT_REPO_DIR: repoDir });
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const dbPath = path.join(cfg.dataDir, "agent.db");
  const sub = (positionals[1] ?? "list").trim().toLowerCase();

  if (sub === "list" || sub === "ls" || sub === "status") {
    const twins = listDraftStagingTwins(dbPath);
    if (values.json) {
      console.log(JSON.stringify({ count: twins.length, twins }, null, 2));
      return;
    }
    if (twins.length === 0) {
      console.log("No draft staging twins recorded yet. Stage one via `liftoff staging stage --url <https://...>` or use Claude/Codex with `liftoff guard enroll`.");
      return;
    }
    console.log(`=== Draft-First Staging Twins (${twins.length}) ===`);
    for (const t of twins.slice(0, 20)) {
      const qaTag = t.impactReceipt.qaPassed ? "QA:PASS" : `QA:BLOCK(${t.impactReceipt.qaCriticalCount})`;
      console.log(
        `  [${t.actionId}] ${t.impactReceipt.surfaceLabel} · "${t.resourceTitle}" · ${qaTag} · preview: /actions/${t.actionId}/preview`,
      );
    }
    return;
  }

  if (sub === "preview" || sub === "show" || sub === "diff") {
    const lookup = (positionals[2] ?? "").trim();
    if (!lookup) {
      throw new Error("Usage: liftoff staging preview <action-id-or-twin-id> [--json]");
    }
    const twin = getDraftStagingTwinByActionOrId(dbPath, lookup);
    if (!twin) {
      throw new Error(`No draft staging twin found for "${lookup}".`);
    }
    if (values.json) {
      console.log(JSON.stringify(twin, null, 2));
      return;
    }
    console.log(`=== ${twin.impactReceipt.surfaceLabel} Draft Preview: ${twin.resourceTitle} ===`);
    console.log(`Action ID:    ${twin.actionId} (Twin: ${twin.twinId}, SHA-256: ${twin.payloadSha256.slice(0, 12)})`);
    console.log(`Visual URL:   http://127.0.0.1:${cfg.ui.port}/actions/${twin.actionId}/preview`);
    console.log(`QA Status:    ${twin.impactReceipt.qaPassed ? "PASSED" : `${twin.impactReceipt.qaCriticalCount} critical blocker(s)`}`);
    for (const f of twin.qaFindings) {
      console.log(`  [${f.severity.toUpperCase()}] ${f.message}`);
    }
    console.log("\nPlain-English Impact:");
    for (const line of twin.impactReceipt.beforeAfterLines) {
      console.log(`  - ${line}`);
    }
    console.log("\nChange Diff:");
    for (const blk of twin.diffBlocks) {
      const prefix = blk.kind === "added" ? "+ " : blk.kind === "removed" ? "- " : "  ";
      console.log(`  ${prefix}${blk.text}`);
    }
    return;
  }

  if (sub === "stage" || sub === "create") {
    const liveUrl = (values.url ?? positionals[2] ?? "").trim();
    if (!liveUrl) {
      throw new Error("Usage: liftoff staging stage --url <https://...> [--title '...'] [--content '...'] [--payload '{...}']");
    }
    let proposedPayload: Record<string, unknown> = {};
    if (values.payload?.trim()) {
      proposedPayload = JSON.parse(values.payload) as Record<string, unknown>;
    }
    if (values.title?.trim() && proposedPayload.title === undefined) {
      proposedPayload.title = values.title.trim();
    }
    if (values.content !== undefined && proposedPayload.content === undefined) {
      proposedPayload.content = values.content;
    }
    const methodRaw = (values.method ?? "PUT").trim().toUpperCase();
    const promoteMethod: "POST" | "PUT" | "PATCH" =
      methodRaw === "POST" || methodRaw === "PATCH" ? methodRaw : "PUT";

    const created = await createStagedDraftTwin({
      repoDir,
      dbPath,
      provider: values.provider?.trim() as StagingProviderId | undefined,
      liveTargetUrl: liveUrl,
      isolatedDraftUrl: values["draft-url"],
      authEnvVar: values["auth-env"],
      actorEmail: values.from ?? process.env.USER ?? "operator",
      resourceTitle: values.title,
      proposedPayload,
      promoteMethod,
      fetchLiveBaseline: values["no-fetch-baseline"] ? false : Boolean(values["fetch-baseline"]),
      pushRemoteDraft: Boolean(values["push-draft"]),
    });

    if (values.json) {
      console.log(JSON.stringify(created, null, 2));
    } else {
      console.log(
        `[STAGED DRAFT] ${created.twin.impactReceipt.surfaceLabel}: "${created.twin.resourceTitle}" (${created.stagedAction.id})`,
      );
      console.log(`  Visual Preview: /actions/${created.stagedAction.id}/preview`);
      console.log(
        `  Pre-Publish QA: ${created.twin.impactReceipt.qaPassed ? "PASSED" : `FLAGGED (${created.twin.qaFindings.length} finding(s))`}`,
      );
      console.log(`  Promote Live:   liftoff staging promote ${created.stagedAction.id}`);
    }
    return;
  }

  if (sub === "promote" || sub === "publish" || sub === "approve") {
    const lookup = (positionals[2] ?? "").trim();
    if (!lookup) {
      throw new Error("Usage: liftoff staging promote <action-id-or-twin-id>");
    }
    const twin = getDraftStagingTwinByActionOrId(dbPath, lookup);
    const actionId = twin?.actionId ?? lookup;
    const storage = createStorageAdapter(cfg);
    const updated = await decideAndExecuteStagedAction({
      dbPath,
      repoDir,
      trustMode: cfg.trustMode,
      storage,
      actionId,
      decision: "approve",
      actorEmail: values.from ?? `${process.env.USER || "operator"}@cli`,
    });
    if (values.json) {
      console.log(JSON.stringify(updated, null, 2));
    } else {
      console.log(`[${updated.status.toUpperCase()}] ${updated.title}: ${updated.executionResult ?? "done"}`);
    }
    if (updated.status !== "executed") {
      process.exitCode = 2;
    }
    return;
  }

  if (sub === "undo" || sub === "rollback" || sub === "revert") {
    const lookup = positionals[2]?.trim();
    const twin = lookup ? getDraftStagingTwinByActionOrId(dbPath, lookup) : undefined;
    const actionId = twin?.actionId ?? lookup;
    const undoRes = await undoExecutedAction({
      dbPath,
      repoDir,
      actionId,
      actor: values.from ?? process.env.USER ?? "cli",
      dryRun: Boolean(values["dry-run"]),
    });
    if (values.json) {
      console.log(JSON.stringify(undoRes, null, 2));
    } else {
      console.log(undoRes.message);
    }
    if (!undoRes.ok) {
      process.exitCode = 2;
    }
    return;
  }

  throw new Error(`Unknown staging subcommand "${sub}". Expected: list, stage, preview, promote, or undo.`);
}

async function handlePqcCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      text: { type: "string" },
      classical: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      "Usage: liftoff pqc [status | keygen [--out <dir>] [--classical] | digest <file> [--text \"...\"]] [--json]",
    );
    return;
  }
  const sub = (positionals[1] ?? "status").trim().toLowerCase();
  if (sub === "status") {
    const caps = inspectPqcCapabilities();
    if (values.json) {
      console.log(JSON.stringify(caps, null, 2));
    } else {
      console.log(
        `LiftOff Post-Quantum & CNSA 2.0 Capability Status (Node ${caps.nodeVersion}, OpenSSL ${caps.opensslVersion})`,
      );
      console.log(`  CNSA 2.0 Hybrid PQC Ready: ${caps.cnsa2Ready ? "YES" : "CLASSICAL FALLBACK"}`);
      console.log(`  Active KEM Suite:          ${caps.activeKemSuite} (ML-KEM-768: ${caps.mlKem768})`);
      console.log(`  Active Signature Suite:    ${caps.activeSignatureSuite} (ML-DSA-65: ${caps.mlDsa65}, SLH-DSA-128s: ${caps.slhDsaSha2_128s})`);
      console.log(`  Grover-Safe Symmetric/Hash: AES-256-GCM=${caps.aes256Gcm}, SHA-384=${caps.sha384}, SHA3-256=${caps.sha3_256}`);
    }
    return;
  }

  if (sub === "keygen") {
    const signing = generateHybridPqcSigningKeyPair({
      forceClassicalFallback: Boolean(values.classical),
    });
    const kem = generateHybridPqcKemKeyPair({
      forceClassicalFallback: Boolean(values.classical),
    });
    if (values.out?.trim()) {
      const outDir = path.resolve(process.cwd(), values.out.trim());
      fs.mkdirSync(outDir, { recursive: true });
      const sigPath = path.join(outDir, "pqc-signing-keys.json");
      const kemPath = path.join(outDir, "pqc-kem-keys.json");
      fs.writeFileSync(sigPath, `${JSON.stringify(signing, null, 2)}\n`, { mode: 0o600 });
      fs.writeFileSync(kemPath, `${JSON.stringify(kem, null, 2)}\n`, { mode: 0o600 });
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              signingSuite: signing.suite,
              kemSuite: kem.suite,
              signingKeyPath: sigPath,
              kemKeyPath: kemPath,
            },
            null,
            2,
          ),
        );
      } else {
        console.log(`[PQC KEYGEN] Wrote ${signing.suite} (${sigPath}) and ${kem.suite} (${kemPath}) with mode 0600.`);
      }
      return;
    }
    console.log(
      JSON.stringify(
        {
          signingKeyPair: signing,
          kemKeyPair: kem,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (sub === "digest" || sub === "hash") {
    const fileArg = positionals[2]?.trim();
    let payload: Buffer | string;
    let sourceLabel: string;
    if (fileArg) {
      const resolvedFile = path.resolve(process.cwd(), fileArg);
      payload = fs.readFileSync(resolvedFile);
      sourceLabel = resolvedFile;
    } else if (typeof values.text === "string") {
      payload = values.text;
      sourceLabel = "--text";
    } else {
      throw new Error('Usage: liftoff pqc digest <file> (or pass --text "...")');
    }
    const digest = computeQuantumSafeDualDigest(payload);
    if (values.json) {
      console.log(JSON.stringify({ source: sourceLabel, ...digest }, null, 2));
    } else {
      console.log(`Source:   ${sourceLabel}`);
      console.log(`Suite:    ${digest.suite}`);
      console.log(`SHA-256:  ${digest.sha256}`);
      console.log(`SHA-384:  ${digest.sha384}`);
      console.log(`SHA3-256: ${digest.sha3_256}`);
    }
    return;
  }

  throw new Error(`Unknown pqc subcommand "${sub}". Expected: status, keygen, or digest.`);
}

async function handleTrustCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      verdict: { type: "string" },
      run: { type: "string" },
      note: { type: "string" },
      from: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      "Usage: liftoff trust [status | set <shadow|approval|autopilot> | review <item-id> --verdict match|mismatch [--run <run-id>] [--note \"...\"]] [--json]",
    );
    return;
  }
  const repoDir = process.cwd();
  const rawSub = (positionals[1] ?? "status").trim().toLowerCase();

  if (rawSub === "status") {
    const cfg = loadConfig({ AGENT_REPO_DIR: repoDir });
    const state = await loadSharedTrustDialState({
      repoDir, dbPath: path.join(cfg.dataDir, "agent.db"), storage: createStorageAdapter(cfg), trustMode: cfg.trustMode,
    });
    const access = reviewRunAccess(cfg, state.stage);
    if (values.json) {
      console.log(JSON.stringify({ ...state, access }, null, 2));
    } else {
      console.log(`Trust Graduation Dial: ${state.stageLabel} (${state.stage})`);
      console.log(`  Status:    ${state.plainEnglishStatus}`);
      console.log(
        `  Agreement: ${Math.round(state.agreementRate * 100)}% (${state.matchedItems}/${state.totalReviewedItems} matched across ${state.distinctRunsReviewed} run(s))`,
      );
      console.log(`  Inputs · ${access.inputs}\n  Workspace · ${access.workspace}\n  Actions · ${access.actions}\n  Digest destinations · ${access.digests}\n  CLI billing · ${access.billing}`);
    }
    return;
  }

  if (rawSub === "set" || isValidTrustDialStage(rawSub)) {
    const stageCandidate = rawSub === "set" ? (positionals[2] ?? "").trim().toLowerCase() : rawSub;
    if (!isValidTrustDialStage(stageCandidate)) {
      throw new Error(
        `Invalid trust stage "${stageCandidate}". Expected: shadow, approval, or autopilot.`,
      );
    }
    const actorEmail = values.from?.trim() || `${process.env.USER || "operator"}@cli`;
    const cfg = loadConfig({ AGENT_REPO_DIR: repoDir });
    const updated = await setSharedTrustDialStage(createStorageAdapter(cfg), {
      repoDir,
      dbPath: path.join(cfg.dataDir, "agent.db"),
      stage: stageCandidate,
      actorEmail,
    });
    if (values.json) {
      console.log(JSON.stringify(updated, null, 2));
    } else {
      console.log(`[TRUST DIAL] Switched to ${updated.stageLabel} (${updated.stage}).`);
      console.log(`  ${updated.plainEnglishStatus}`);
    }
    return;
  }

  if (rawSub === "review") {
    const itemId = (positionals[2] ?? "").trim();
    const verdictRaw = (values.verdict ?? positionals[3] ?? "").trim().toLowerCase();
    if (!itemId || !isValidTrustReviewVerdict(verdictRaw)) {
      throw new Error(
        "Usage: liftoff trust review <item-id> --verdict match|mismatch [--run <run-id>] [--note \"...\"]",
      );
    }
    let runId = (values.run ?? "").trim();
    if (!runId) {
      const cfg = loadConfig({ AGENT_REPO_DIR: repoDir });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      if (fs.existsSync(dbPath)) {
        const db = new AgentDatabase(dbPath, { readOnly: true });
        try {
          runId = db.getRun()?.runId ?? "";
        } finally {
          db.close();
        }
      }
      if (!runId) {
        runId = "manual-cli-review";
      }
    }
    const reviewerEmail = values.from?.trim() || `${process.env.USER || "operator"}@cli`;
    const updated = recordTrustItemReview({
      repoDir,
      runId,
      itemId,
      verdict: verdictRaw,
      reviewerEmail,
      note: values.note,
    });
    if (values.json) {
      console.log(JSON.stringify(updated, null, 2));
    } else {
      console.log(`[TRUST REVIEW] Recorded "${verdictRaw}" on ${itemId} (run ${runId}).`);
      console.log(`  ${updated.plainEnglishStatus}`);
    }
    return;
  }

  throw new Error(`Unknown trust subcommand "${rawSub}". Expected: status, set, or review.`);
}

async function handleOutboxCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      to: { type: "string" },
      cc: { type: "string" },
      bcc: { type: "string" },
      subject: { type: "string" },
      text: { type: "string" },
      channel: { type: "string" },
      connector: { type: "string" },
      tool: { type: "string" },
      stage: { type: "boolean", default: false },
      from: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage: liftoff outbox [check] --to <emails> --text "..." [--subject "..."] [--channel "#ext-client"] [--stage] [--json]',
    );
    return;
  }
  const sub = (positionals[1] ?? "check").trim().toLowerCase();
  if (sub !== "check" && sub !== "inspect") {
    throw new Error(`Unknown outbox subcommand "${sub}". Expected: check.`);
  }
  const repoDir = process.cwd();
  const payload: Record<string, unknown> = {};
  if (values.to?.trim()) payload.to = values.to.trim();
  if (values.cc?.trim()) payload.cc = values.cc.trim();
  if (values.bcc?.trim()) payload.bcc = values.bcc.trim();
  if (values.subject?.trim()) payload.subject = values.subject.trim();
  if (values.text !== undefined) payload.text = values.text;
  if (values.channel?.trim()) payload.channel = values.channel.trim();

  const connectorId = values.connector?.trim() || (values.channel ? "slack" : "gmail");
  const toolName = values.tool?.trim() || (values.channel ? "post_message" : "send_email");
  const inspection = inspectExternalOutboxQuarantine({
    repoDir,
    connectorId,
    toolName,
    payload,
  });

  let stagedActionId: string | undefined;
  if (values.stage && inspection.isOutboundCommunication && inspection.requiresQuarantine) {
    const cfg = loadConfig({ AGENT_REPO_DIR: repoDir });
    const dbPath = path.join(cfg.dataDir, "agent.db");
    const staged = stageQuarantinedOutboxAction({
      dbPath,
      actorEmail: values.from?.trim() || `${process.env.USER || "operator"}@cli`,
      connectorId,
      toolName,
      payload,
      inspection,
    });
    stagedActionId = staged.id;
  }

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          ...inspection,
          ...(stagedActionId ? { stagedActionId } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `[${inspection.badgeLabel}] Quarantine required: ${inspection.requiresQuarantine ? "YES" : "NO"}`,
    );
    console.log(`  ${inspection.reason}`);
    if (stagedActionId) {
      console.log(`  Staged in /actions as: ${stagedActionId}`);
    }
  }
}

async function handleShareLinkCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      client: { type: "string" },
      name: { type: "string" },
      ttl: { type: "string" },
      "base-url": { type: "string" },
      from: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage: liftoff share-link [list | create --client <scope> [--name "..."] [--ttl 7] [--base-url <url>] | revoke <id>] [--json]',
    );
    return;
  }
  const repoDir = process.cwd();
  const cfg = loadConfig({ AGENT_REPO_DIR: repoDir });
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const dbPath = path.join(cfg.dataDir, "agent.db");
  const sub = (positionals[1] ?? (values.client ? "create" : "list")).trim().toLowerCase();

  if (sub === "list") {
    const links = listClientShareLinks(dbPath);
    if (values.json) {
      console.log(JSON.stringify({ count: links.length, links }, null, 2));
    } else if (links.length === 0) {
      console.log("No client share links issued yet. Run `liftoff share-link create --client <scope>`.");
    } else {
      for (const lnk of links) {
        const state = lnk.revokedAt ? `REVOKED (${lnk.revokedAt})` : `expires ${lnk.expiresAt}`;
        console.log(`${lnk.shareId} | ${lnk.clientDisplayName} (scope=${lnk.clientScope}) | ${state}`);
      }
    }
    return;
  }

  if (sub === "create" || sub === "issue") {
    const clientScope = (values.client ?? positionals[2] ?? "").trim();
    if (!clientScope) {
      throw new Error("Usage: liftoff share-link create --client <scope> [--name \"...\"] [--ttl 7]");
    }
    const ttlDays = values.ttl ? Number.parseInt(values.ttl, 10) : 7;
    const baseUrl = values["base-url"]?.trim() || `http://127.0.0.1:${cfg.ui.port}`;
    const actorEmail = values.from?.trim() || `${process.env.USER || "operator"}@cli`;
    const issued = issueClientShareLink({
      dbPath,
      baseUrl,
      clientScope,
      clientDisplayName: values.name,
      ttlDays: Number.isFinite(ttlDays) ? ttlDays : 7,
      actorEmail,
    });
    if (values.json) {
      console.log(JSON.stringify(issued, null, 2));
    } else {
      console.log(`[SHARE LINK ISSUED] ${issued.record.clientDisplayName} (${issued.record.shareId})`);
      console.log(`  URL:     ${issued.shareUrl}`);
      console.log(`  Expires: ${issued.record.expiresAt}`);
    }
    return;
  }

  if (sub === "revoke" || sub === "delete") {
    const shareId = (positionals[2] ?? "").trim();
    if (!shareId) {
      throw new Error("Usage: liftoff share-link revoke <share-id>");
    }
    const actorEmail = values.from?.trim() || `${process.env.USER || "operator"}@cli`;
    const revoked = revokeClientShareLink({ dbPath, shareId, actorEmail });
    if (values.json) {
      console.log(JSON.stringify({ ok: revoked, shareId }, null, 2));
    } else if (revoked) {
      console.log(`[REVOKED] Client share link ${shareId} has been revoked.`);
    } else {
      console.error(`Client share link "${shareId}" not found or already revoked.`);
      process.exitCode = 2;
    }
    return;
  }

  throw new Error(`Unknown share-link subcommand "${sub}". Expected: list, create, or revoke.`);
}

async function handleRecommendCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      goal: { type: "string", short: "g" },
      copy: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      [
        'Usage: liftoff recommend "<workflow description>" [--copy] [--json]',
        "",
        "Maps what you want to automate into built-in connectors, schedules, hosting estimates,",
        "guardrails, Claude/Codex plugin commands, and connector request links when a tool is not built in yet.",
      ].join("\n"),
    );
    return;
  }
  const goalText = (values.goal ?? positionals.slice(1).join(" ")).trim();
  if (!goalText) {
    throw new Error('Usage: liftoff recommend "<workflow description>" [--copy] [--json]');
  }
  const plan = recommendAgentArchitecture(goalText);
  const clipRes = values.copy
    ? copyTextToSystemClipboard(plan.copyPastePluginPrompt)
    : { copied: false };

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          ...plan,
          copiedToClipboard: clipRes.copied,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(formatRecommendationCardText(plan));
  if (clipRes.copied) {
    console.log(`\nCopied plugin prompt to clipboard (${clipRes.tool}).`);
  }
}

async function handleRequestConnectorCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      "use-case": { type: "string" },
      from: { type: "string" },
      list: { type: "boolean", default: false },
      open: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(
      [
        'Usage: liftoff request-connector [<connector-name> | list] [--use-case "..."] [--from <email>] [--open] [--json]',
        "",
        "Flags a missing SaaS/database/API connector in .agent-data/connector-requests.json and prints",
        "a pre-filled GitHub Issue link plus an immediate http-json / webhook workaround.",
      ].join("\n"),
    );
    return;
  }
  const repoDir = process.cwd();
  const subOrName = (values.name ?? positionals.slice(1).join(" ")).trim();
  if (values.list || subOrName.toLowerCase() === "list") {
    const items = listMissingConnectorRequests(repoDir);
    if (values.json) {
      console.log(JSON.stringify({ count: items.length, requests: items }, null, 2));
    } else if (items.length === 0) {
      console.log("No missing connector requests recorded yet. Run `liftoff request-connector <ToolName>` to flag one.");
    } else {
      for (const req of items) {
        console.log(`${req.id} | ${req.displayName} (${req.connectorSlug}) | ${req.useCase} | ${req.flagIssueUrl}`);
      }
    }
    return;
  }
  if (!subOrName) {
    throw new Error('Usage: liftoff request-connector <connector-name> [--use-case "..."] [--open] [--json]');
  }
  const saved = recordMissingConnectorRequest({
    repoDir,
    connectorName: subOrName,
    useCase: values["use-case"],
    requestedBy: values.from ?? process.env.USER ?? "operator",
  });
  if (values.open) {
    tryOpenBrowser(saved.flagIssueUrl);
  }
  if (values.json) {
    console.log(JSON.stringify(saved, null, 2));
  } else {
    console.log(`[CONNECTOR FLAGGED] ${saved.displayName} (${saved.connectorSlug})`);
    console.log(`  Saved locally: .agent-data/connector-requests.json (${saved.id})`);
    console.log(`  1-click GitHub Issue: ${saved.flagIssueUrl}`);
    console.log(`  Workaround today:     liftoff connect http-json --target https://api.example.com --auth-env ${saved.connectorSlug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_TOKEN`);
  }
}

async function main(distribution?: { runtime: "node" | "python" | "go" | "rust"; version: string }): Promise<void> {
  const firstArg = process.argv[2];
  const upgradeArgs = process.argv.slice(3);
  const usesUpdateCheckerFlags =
    upgradeArgs.includes("--check") || upgradeArgs.includes("--dry-run");
  if (firstArg === "upgrade" && !usesUpdateCheckerFlags) {
    await manageEngine(upgradeArgs);
    return;
  }
  const selected = activeEngine();
  if (selected && import.meta.url !== selected.url) {
    const engine = await import(selected.url);
    await engine.main(distribution && { ...distribution, version: selected.version });
    return;
  }
  if (firstArg === "--version" || firstArg === "-v" || firstArg === "-V" || firstArg === "version") {
    const pkg: unknown = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (!pkg || typeof pkg !== "object" || !("version" in pkg) || typeof pkg.version !== "string") {
      throw new Error("Unable to read the LiftOff version. Reinstall the release.");
    }
    console.log("liftoff " + pkg.version);
    return;
  }
  if (firstArg === "capabilities") {
    const runtime = distribution?.runtime ?? "node";
    const mode = runtime === "node" ? "native" : "bundled";
    const capabilities = { bootstrap: mode, offboard: mode, pipeline: mode, deploy: mode, setup: mode, coding: mode };
    const details = distribution && { version: distribution.version, engine: "node", engineVersion: process.version };
    console.log(JSON.stringify({ runtime, ...details, capabilities }, null, 2));
    return;
  }
  if (
    process.stdout.isTTY &&
    !process.argv.includes("--json") &&
    firstArg !== "upgrade" &&
    firstArg !== "update" &&
    firstArg !== "self-update" &&
    firstArg !== "mcp"
  ) {
    const cachedAdv = readCachedUpdateAdvisory({ repoDir: process.cwd() });
    if (cachedAdv) {
      console.error(formatCliUpdateBanner(cachedAdv));
    }
  }

  if (firstArg === "upgrade" || firstArg === "update" || firstArg === "self-update") {
    const { values } = parseArgs({
      args: process.argv.slice(3),
      allowPositionals: true,
      options: {
        check: { type: "boolean", default: false },
        vm: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
    const res = await runLiftoffUpgrade({
      repoDir: process.cwd(),
      checkOnly: values.check,
      upgradeVm: values.vm,
      dryRun: values["dry-run"],
    });
    if (values.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (res.report.updateAvailable && res.report.latestVersion) {
      console.log(formatCliUpdateBanner(res.report));
    } else {
      console.log(
        `LiftOff ${res.report.currentVersion} is up to date${res.report.latestVersion ? ` (latest: ${res.report.latestVersion})` : ""}.`,
      );
    }
    if (res.executedCommands.length > 0) {
      const prefix = res.action === "dry_run" ? "[DRY RUN]" : "[EXECUTED]";
      for (const cmd of res.executedCommands) {
        console.log(`${prefix} ${cmd}`);
      }
    }
    return;
  }

  if (firstArg === "workflow" || firstArg === "workflows") {
    const { values, positionals } = parseArgs({
      args: process.argv.slice(3),
      allowPositionals: true,
      options: {
        template: { type: "string", short: "t" },
        file: { type: "string", short: "f" },
        "dry-run": { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
    const sub = (positionals[0] ?? "status").toLowerCase();
    const cfg = loadConfig();
    const wfPath = resolveWorkflowFilePath(cfg, values.file ?? positionals[1]);

    if (sub === "init") {
      const tpl = (values.template ?? "table-to-code") as WorkflowStarterTemplateId;
      const spec = createStarterWorkflowSpec(tpl);
      fs.mkdirSync(path.dirname(wfPath), { recursive: true });
      fs.writeFileSync(wfPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
      const out = {
        initialized: true,
        template: tpl,
        workflowPath: wfPath,
        name: spec.name,
        stepsCount: spec.steps.length,
      };
      if (values.json) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        console.log(
          `[INITIALIZED] ${wfPath} (${spec.name}, ${spec.steps.length} steps). Set AGENT_MODE="workflow" in agent.config.env to run on schedule.`,
        );
      }
      return;
    }

    if (sub === "validate") {
      const spec = loadWorkflowSpec(cfg, wfPath);
      const out = {
        valid: true,
        workflowPath: wfPath,
        name: spec.name,
        stepsCount: spec.steps.length,
        steps: spec.steps.map((s) => ({ id: s.id, kind: s.kind })),
      };
      if (values.json) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        console.log(`[VALID] ${spec.name} (${spec.steps.length} steps): ${spec.steps.map((s) => `${s.id}[${s.kind}]`).join(" -> ")}`);
      }
      return;
    }

    if (sub === "run") {
      const spec = loadWorkflowSpec(cfg, wfPath);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const runId = `wf-${new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15)}Z`;
      const runDir = path.join(cfg.runsDir, runId);
      fs.mkdirSync(runDir, { recursive: true });
      const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
      try {
        const baseExec =
          cfg.cli === "mock"
            ? new MockSubscriptionCliExecutor()
            : new ProcessSubscriptionCliExecutor();
        const executor = new FailoverSubscriptionCliExecutor({
          inner: baseExec,
          primaryCli: cfg.cli,
          primaryAccountProfile: cfg.accountProfile,
          fallbackClis: cfg.fallbackClis,
          fallbackTargets: cfg.fallbackTargets,
        });
        const res = await runComposableWorkflow({
          config: cfg,
          spec,
          runId,
          runDir,
          db,
          executor,
          dryRun: values["dry-run"],
          force: values.force,
        });
        if (values.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`[${res.status.toUpperCase()}] ${res.executiveSummary}`);
        }
      } finally {
        db.close();
      }
      return;
    }

    if (!fs.existsSync(wfPath)) {
      const out = { configured: false, workflowPath: wfPath };
      console.log(
        values.json
          ? JSON.stringify(out, null, 2)
          : `No workflow found at ${wfPath}. Run \`liftoff workflow init\` to scaffold one.`,
      );
      return;
    }
    const spec = loadWorkflowSpec(cfg, wfPath);
    const out = {
      configured: true,
      modeActive: cfg.mode === "workflow",
      workflowPath: wfPath,
      name: spec.name,
      stepsCount: spec.steps.length,
      steps: spec.steps.map((s) => ({ id: s.id, kind: s.kind })),
    };
    console.log(
      values.json
        ? JSON.stringify(out, null, 2)
        : `${spec.name} (${spec.steps.length} steps, AGENT_MODE=${cfg.mode}): ${spec.steps.map((s) => s.id).join(" -> ")}`,
    );
    return;
  }

  if (firstArg === "recovery") {
    const { values, positionals } = parseArgs({ args: process.argv.slice(3), allowPositionals: true,
      options: { json: { type: "boolean" } } });
    const [action = "status", window] = positionals;
    const settings = schedulerConfig({});
    const { live, calendar } = settings.schedule();
    if (positionals.length > 2 || (action === "enable" ? !window || !/^[1-9]\d*$/.test(window) :
      !["status", "disable"].includes(action) || window !== undefined)) {
      throw new Error("Use liftoff recovery status, enable MINUTES or disable.");
    }
    const state = action === "status" ? recoveryStatus(live.dataDir) :
      configureRecovery(live.dataDir, action === "disable" ? 0 : Number(window), live.paused ? "" : calendar);
    console.log(values.json ? JSON.stringify(state) : [
      state.minutes ? "Daemon recovery is on for the latest missed run within " + state.minutes + " minutes." :
        "Daemon recovery is off. Use liftoff recovery enable 60 for a one-hour window.",
      state.last ? state.last.slot + " · " + state.last.status + (state.last.recovered ? " · recovered" : "") : "No recorded schedule attempts.",
    ].join("\n"));
    return;
  }
  if (firstArg === "status") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: { json: { type: "boolean" } } });
    const dir = path.resolve(process.env.AGENT_REPO_DIR || process.cwd());
    const file = path.join(dir, "agent.config.env");
    const configured = fs.existsSync(file);
    const env = configured ? parseEnvFileContent(fs.readFileSync(file, "utf8")) : {};
    const { name, slug, platform, paused } = estimateAgentInfraCost(dir);
    const status = readRunStatus(dir, env, paused, !["local", "docker"].includes(platform));
    const action = configured || status.localCheck ? nextAction(status) : "Run liftoff setup to check your first source.";
    console.log(values.json ? JSON.stringify({ name, slug, platform, configured, ...status, action }, null, 2)
      : [name + " · " + platform + " · " + status.state, describeRunStatus(status), action].join("\n"));
    return;
  }
  if (firstArg === "code-task") {
    console.log(handleCodeTask(loadConfig(), process.argv.slice(3)));
    return;
  }
  if (firstArg === "deploy" || firstArg === "deply") {
    await handleUnifiedDeployCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "set-agent" || firstArg === "configure-agent") {
    await handleSetAgentCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "toolpacks" || firstArg === "toolpack" || firstArg === "vm-tools") {
    await handleToolpacksCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "handoff" || firstArg === "hand-off" || firstArg === "vm-info" || firstArg === "connection-info") {
    await handleHandoffCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "connect-subscription" || firstArg === "connect-sub" || firstArg === "auth-subscription") {
    await handleConnectSubscriptionCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "migrate-host" || firstArg === "migrate") {
    await handleMigrateHostCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "vault" || firstArg === "secrets") {
    await handleVaultCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "telemetry" || firstArg === "observability") {
    await handleTelemetryCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "context-slim" || firstArg === "slim-context") {
    await handleContextSlimCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "eval" || firstArg === "evals" || firstArg === "golden-eval") {
    await handleEvalCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "db-guard" || firstArg === "guard" || firstArg === "guards" || firstArg === "connector-guard") {
    await handleDbGuardCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "sandbox" || firstArg === "sandboxes" || firstArg === "os-sandbox") {
    await handleSandboxCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "plugin" || firstArg === "plugins") {
    await handlePluginCli(process.argv.slice(2));
    return;
  }
  if (
    firstArg === "staging" ||
    firstArg === "stagings" ||
    firstArg === "draft-twin" ||
    firstArg === "draft"
  ) {
    await handleStagingCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "pqc" || firstArg === "post-quantum" || firstArg === "quantum") {
    await handlePqcCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "trust" || firstArg === "trust-dial") {
    await handleTrustCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "outbox" || firstArg === "outbox-quarantine") {
    await handleOutboxCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "share-link" || firstArg === "share-links" || firstArg === "client-share") {
    await handleShareLinkCli(process.argv.slice(2));
    return;
  }
  if (firstArg === "recommend" || firstArg === "stitch" || firstArg === "advisor") {
    await handleRecommendCli(process.argv.slice(2));
    return;
  }
  if (
    firstArg === "request-connector" ||
    firstArg === "flag-connector" ||
    firstArg === "request-integration"
  ) {
    await handleRequestConnectorCli(process.argv.slice(2));
    return;
  }

  const { values, positionals: rawPositionals } = parseArgs({
    allowPositionals: true,
    options: {
      cli: { type: "string" },
      mode: { type: "string" },
      port: { type: "string" },
      schedule: { type: "string" },
      timezone: { type: "string" },
      rule: { type: "string" },
      target: { type: "string" },
      dest: { type: "string" },
      sandbox: { type: "string" },
      instructions: { type: "string" },
      mcp: { type: "boolean", default: false },
      fleet: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      resume: { type: "boolean", default: false },
      next: { type: "boolean", default: false },
      policy: { type: "string" },
      cloud: { type: "boolean", default: false },
      "share-host": { type: "boolean", default: false },
      "local-only": { type: "boolean", default: false },
      "keep-vm": { type: "boolean", default: false },
      "purge-local": { type: "boolean", default: false },
      system: { type: "boolean", default: false },
      platform: { type: "string" },
      ssh: { type: "string" },
      gcp: { type: "boolean", default: false },
      fix: { type: "boolean", default: false },
      "allow-paid": { type: "boolean", default: false },
      engine: { type: "string" },
      limit: { type: "string" },
      reason: { type: "string" },
      "auth-env": { type: "string" },
      "interval-secs": { type: "string" },
      install: { type: "boolean", default: false },
      login: { type: "boolean", default: false },
      recipe: { type: "string" },
      sample: { type: "boolean" },
      replace: { type: "boolean" },
      "source-url": { type: "string" },
      "source-auth": { type: "boolean" },
      from: { type: "string" },
      name: { type: "string" },
      token: { type: "string" },
      "client-id": { type: "string" },
      persistence: { type: "string" },
      tier: { type: "string" },
      url: { type: "string" },
      "api-key": { type: "string" },
      bucket: { type: "string" },
      collection: { type: "string" },
      region: { type: "string" },
      orchestrator: { type: "string" },
      researcher: { type: "string" },
      implementer: { type: "string" },
      reviewer: { type: "string" },
      threshold: { type: "string" },
      endpoint: { type: "string" },
      candidate: { type: "string" },
      concurrency: { type: "string" },
      items: { type: "string" },
      urls: { type: "string" },
      count: { type: "string" },
      judge: { type: "string" },
      vision: { type: "string" },
      goal: { type: "string" },
      "max-steps": { type: "string" },
      save: { type: "boolean", default: false },
      "terse-alerts": { type: "boolean", default: false },
      "install-skill": { type: "boolean", default: false },
      ttl: { type: "string" },
      profile: { type: "string" },
      now: { type: "boolean", default: false },
      days: { type: "string" },
      send: { type: "boolean", default: false },
      webhook: { type: "string" },
      out: { type: "string" },
      dir: { type: "string" },
      review: { type: "string" },
      "review-key": { type: "string" },
      id: { type: "string" },
      title: { type: "string" },
      category: { type: "string" },
      debounce: { type: "string" },
      confidence: { type: "string" },
      pattern: { type: "string" },
      patterns: { type: "string" },
      payload: { type: "string" },
      source: { type: "string" },
      enable: { type: "boolean" },
      disable: { type: "boolean" },
      "quiet-hours": { type: "string" },
      "tz-offset": { type: "string" },
      bypass: { type: "string" },
      status: { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
      "auto-sync": { type: "boolean", default: false },
      "max-bytes": { type: "string" },
      project: { type: "string" },
      dataset: { type: "string" },
      warehouse: { type: "string" },
      cursor: { type: "string" },
      once: { type: "boolean", default: false },
      "send-test-card": { type: "boolean", default: false },
      skill: { type: "string", short: "s" },
      ref: { type: "string" },
      harness: { type: "string" },
      strict: { type: "boolean", default: false },
      "sync-vm": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const normalizedInv = normalizeCliInvocation(rawPositionals);
  const positionals = normalizedInv.positionals;
  const command = normalizedInv.command;

  if (values.help) {
    console.log(HELP_TEXT);
    return;
  }

  if (!command || command === "wizard") {
    const explicitWizard = command === "wizard";
    if (shouldLaunchInteractiveWizard({ explicitWizardCommand: explicitWizard })) {
      await runInteractiveCliLauncher();
      return;
    }
    if (explicitWizard) {
      console.log(
        "Interactive wizard requires a live terminal (TTY). In scripts or AI coding harnesses, run commands directly (e.g. `liftoff deploy -c gcp --harness claude --tools github,devtools --always-on --no-sources --no-alerts --connect-subscription`) or `liftoff --help`.",
      );
      return;
    }
    console.log(HELP_TEXT);
    return;
  }

  const overrides: Partial<NodeJS.ProcessEnv> = {};
  if (values.cli) overrides.AGENT_CLI = values.cli as CliProvider;
  if (values.mode) overrides.AGENT_MODE = values.mode as AgentExecutionMode;
  if (values.port) overrides.PORT = values.port;

  switch (command) {
    case "init": {
      const hasCheckoutTemplate = fs.existsSync(path.join(process.cwd(), "agent.config.env.example"));
      if (hasCheckoutTemplate && positionals.length === 1 && !values.dest && !values.dir) {
        await cmdInit(process.cwd());
        break;
      }
      const nameRaw = positionals.slice(1).join(" ").trim() || "My Cloud Agent";
      const slug = slugifyAgentName(nameRaw);
      const dest = values.dest ?? values.dir;
      const destDir = dest ? path.resolve(dest) : path.join(os.homedir(), "CloudAgents", slug);
      const scaffoldRes = scaffoldAgentProject(destDir, { agent: { name: nameRaw, slug }, overwriteExisting: false });
      const saved = parseEnvFileContent(fs.readFileSync(path.join(destDir, "agent.config.env"), "utf8"));
      const skillsRes = installGlobalSkills({
        includeSystemCodex: values.system ?? false,
      });
      const persistenceConfigured = values.persistence
        ? configurePersistenceBackend({
            repoDir: scaffoldRes.destDir,
            backend: values.persistence,
            tier: values.tier === "paid" ? "paid" : "free",
            allowPaid: values["allow-paid"],
            url: values.url,
            apiKey: values["api-key"],
            bucket: values.bucket,
            collection: values.collection,
            region: values.region,
          }).backend
        : "sqlite";
      const mcpClients = installLiftoffMcpToLocalClients({ agentRepoDir: scaffoldRes.destDir });
      const initPayload = {
        status: "bootstrapped",
        agentName: saved.AGENT_NAME || nameRaw,
        agentSlug: saved.AGENT_SLUG || slug,
        projectDir: scaffoldRes.destDir,
        persistenceBackend: persistenceConfigured,
        installedSkillDirs: skillsRes.installedSkillDirs,
        connectedMcpClients: mcpClients.map((c) => c.client),
      };
      if (Boolean(process.stdout.isTTY) && !values.json && !process.env.CI) {
        console.log(formatHumanBootstrapCard(initPayload));
      } else {
        console.log(JSON.stringify(initPayload, null, 2));
      }
      break;
    }
    case "prepare": {
      const targetArg = positionals[1];
      if (!targetArg) {
        const summary = inspectComputerReadiness({ repoDir: process.cwd() });
        if (values.json) {
          console.log(JSON.stringify(summary, null, 2));
        } else {
          console.log(`${summary.plainEnglishOverview}\n`);
          for (const t of summary.targets) {
            const mark = t.authenticated ? "[READY]" : t.installed ? "[SIGN IN]" : "[AUTO-INSTALL]";
            console.log(`  ${mark.padEnd(15)} ${t.label}`);
          }
          console.log("\nAuto-install & open browser sign-in: liftoff prepare <cloudflare|gcp|azure|aws|...> --install --login");
        }
        break;
      }
      const action =
        values.install && values.login
          ? "install_and_sign_in"
          : values.install
            ? "install"
            : values.login
              ? "sign_in"
              : "check";
      const res = runGuidedSetupAction({
        targetRaw: targetArg,
        action,
        repoDir: process.cwd(),
        dryRun: values["dry-run"] ?? false,
      });
      if (values.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(res.plainEnglishMessage);
      }
      break;
    }
    case "recipes": {
      const arg1 = (positionals[1] ?? "list").trim().toLowerCase();
      if (arg1 === "list") {
        if (values.json) {
          console.log(JSON.stringify({ recipes: STARTER_RECIPES }, null, 2));
        } else {
          console.log("1-Click Starter Recipes (pick one to prefill schedule, rubric & connectors):\n");
          for (const r of STARTER_RECIPES) {
            console.log(`  - ${r.id.padEnd(20)} ${r.title}`);
            console.log(`    ${"".padEnd(20)} ${r.plainEnglishWhatItDoes}\n`);
          }
          console.log("Try an example first with liftoff preview ad-spend-guard --sample. Open liftoff setup for guided setup.");
        }
        break;
      }
      const recipeId = arg1 === "apply" ? (positionals[2] ?? "").trim() : arg1;
      if (!recipeId) {
        throw new Error("Usage: liftoff recipes [list | apply <recipe-id>] [--source-url <https-url>] [--source-auth] [--replace] [--name <agent-name>] [--json]");
      }
      if (values.sample) {
        throw new Error("Use liftoff preview <recipe-id> --sample to try an example without saving settings.");
      }
      const safeRecipeWs = resolveSafeAgentWorkspaceDir(process.cwd(), slugifyAgentName(recipeId));
      if (safeRecipeWs.redirectedFromHome && !fs.existsSync(path.join(safeRecipeWs.repoDir, "agent.config.env"))) {
        scaffoldAgentProject(safeRecipeWs.repoDir);
      }
      const applied = applyStarterRecipe(safeRecipeWs.repoDir, recipeId, {
        customAgentName: values.name,
        timezone: values.timezone,
        sourceUrl: values["source-url"],
        sourceAuth: values["source-auth"],
        replace: values.replace,
      });
      const preview = await runPracticePreview({
        repoDir: safeRecipeWs.repoDir,
        recipeId: applied.recipe.id,
      });
      if (values.json) {
        console.log(JSON.stringify({ applied, preview }, null, 2));
      } else {
        console.log(`Applied Starter Recipe "${applied.recipe.title}" (${applied.scheduleSummary})\n`);
        console.log("=== Practice Preview Card ===");
        console.log(preview.plainEnglishSummary);
        if (preview.itemsChecked) console.log(preview.digestPreviewText);
        const guide = getRecipeSourceGuide(applied.recipe.id);
        if (guide && !preview.itemsChecked) console.log(guide);
      }
      break;
    }
    case "preview": {
      const recipeId = values.recipe ?? positionals[1];
      const preview = await runPracticePreview({
        repoDir: recipeId
          ? resolveSafeAgentWorkspaceDir(process.cwd(), slugifyAgentName(recipeId)).repoDir
          : process.cwd(),
        recipeId,
        skipLiveFetch: values.sample,
      });
      if (values.json) {
        console.log(JSON.stringify(preview, null, 2));
      } else {
        console.log("=== Practice Preview Card (100% Read-Only) ===");
        console.log(preview.plainEnglishSummary);
        if (preview.itemsChecked) console.log(preview.digestPreviewText);
        if (!preview.itemsChecked && !values.sample && preview.recipeId) {
          console.log(`Try an offline example with liftoff preview ${preview.recipeId} --sample. Run liftoff setup to review connections.`);
        }
      }
      break;
    }
    case "reply": {
      const replyText = positionals.slice(1).join(" ").trim();
      if (!replyText) {
        throw new Error(
          'Usage: liftoff reply "<Approve [act-id] | Dismiss [act-id] | Undo [act-id] | Assign <id> to @owner | Learn: <rule>>" [--from <actor>]',
        );
      }
      const cfg = loadConfig(overrides);
      const storage = createStorageAdapter(cfg);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      if (storage.kind !== "none") {
        await syncDatabaseFromStorage(dbPath, storage);
      }
      const out = await executeInboundReply({
        config: cfg,
        dbPath,
        storage,
        replyText,
        actor: values.from ?? `${process.env.USER || "operator"}@cli`,
        channel: "chat",
        overrideActionTarget: values.target,
      });
      if (values.json) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        console.log(out.replyMessage);
      }
      if (!out.ok) {
        process.exitCode = 2;
      }
      break;
    }
    case "auth-link": {
      const cfg = loadConfig(overrides);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      const arg1 = (positionals[1] ?? "").trim();
      if (arg1.toLowerCase() === "list") {
        const links = listReauthLinks(dbPath);
        console.log(JSON.stringify({ links }, null, 2));
        break;
      }
      const provider = arg1 || values.cli || cfg.cli;
      const ttlMinutes = values.ttl ? Number.parseInt(values.ttl, 10) : 15;
      const accountProfile = values.profile ?? cfg.accountProfile;
      const baseUrl =
        values.url ?? process.env.LIFTOFF_PUBLIC_URL ?? `http://127.0.0.1:${cfg.ui.port}`;
      const issued = issueSignedReauthLink({
        dbPath,
        baseUrl,
        provider,
        accountProfile,
        ttlMinutes: Number.isFinite(ttlMinutes) ? ttlMinutes : 15,
        actor: process.env.USER ?? "cli",
      });
      if (values.json) {
        console.log(JSON.stringify(issued, null, 2));
      } else {
        console.log(issued.plainText);
      }
      break;
    }
    case "undo": {
      const cfg = loadConfig(overrides);
      const storage = createStorageAdapter(cfg);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      if (storage.kind !== "none") {
        await syncDatabaseFromStorage(dbPath, storage);
      }
      const actionId = positionals[1]?.trim() || values.id?.trim() || undefined;
      const undoRes = await undoExecutedAction({
        dbPath,
        repoDir: cfg.repoDir,
        actionId,
        actor: values.from ?? process.env.USER ?? "cli",
        dryRun: values["dry-run"] ?? false,
      });
      if (undoRes.ok && !(values["dry-run"] ?? false) && undoRes.record && storage.kind !== "none") {
        const db = new AgentDatabase(dbPath, { readOnly: true });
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
      if (values.json) {
        console.log(JSON.stringify(undoRes, null, 2));
      } else {
        console.log(undoRes.message);
      }
      if (!undoRes.ok) {
        process.exitCode = 2;
      }
      break;
    }
    case "verify-actions": {
      const cfg = loadConfig(overrides);
      const storage = createStorageAdapter(cfg);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      if (storage.kind !== "none") {
        await syncDatabaseFromStorage(dbPath, storage);
      }
      const forceNow = Boolean(values.now || positionals[1]?.toLowerCase() === "now");
      const verifyRes = runPostActionVerificationPass({
        dbPath,
        forceNow,
      });
      if (values.json) {
        console.log(JSON.stringify(verifyRes, null, 2));
      } else {
        console.log(
          `Checked ${verifyRes.checkedCount} action(s): ${verifyRes.verifiedCount} verified, ${verifyRes.degradedCount} degraded.`,
        );
        for (const r of verifyRes.receipts) {
          console.log(`  - [${r.status.toUpperCase()}] ${r.actionId} (${r.itemId}): ${r.message}`);
        }
      }
      if (verifyRes.degradedCount > 0) {
        process.exitCode = 2;
      }
      break;
    }
    case "replay": {
      const candidateRule = (values.rule ?? positionals.slice(1).join(" ")).trim();
      if (!candidateRule) {
        throw new Error(
          'Usage: liftoff replay --rule "<candidate playbook rule>" [--days 7] [--judge <id>] [--json]',
        );
      }
      const cfg = loadConfig(overrides);
      const storage = createStorageAdapter(cfg);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      if (storage.kind !== "none" && !fs.existsSync(dbPath)) {
        await syncDatabaseFromStorage(dbPath, storage);
      }
      const daysParsed = values.days ? Number.parseInt(values.days, 10) : 7;
      const limitParsed = values.limit ? Number.parseInt(values.limit, 10) : undefined;
      const report = backtestPlaybookRuleOnHistory({
        dbPath,
        candidateRule,
        days: Number.isFinite(daysParsed) ? daysParsed : 7,
        limit: limitParsed !== undefined && Number.isFinite(limitParsed) ? limitParsed : undefined,
        judgeId: values.judge ?? values.engine,
      });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(report.summaryText);
        if (report.safetyWarning) {
          console.log(`Warning: ${report.safetyWarning}`);
        }
      }
      break;
    }
    case "wakeup": {
      const cfg = loadConfig(overrides);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      const sub = (positionals[1] ?? "status").trim().toLowerCase();

      if (sub === "status") {
        const settings = loadWakeupSettings(dbPath);
        if (values.json) {
          console.log(JSON.stringify(settings, null, 2));
        } else {
          console.log(
            `Instant Wakeup: ${settings.enabled ? "ENABLED" : "DISABLED"} | debounce=${settings.debounceSeconds}s | judge=${settings.judgeId ?? "regex-only"} (minConfidence=${settings.minJudgeConfidence})`,
          );
          console.log(
            `Quiet Hours: ${settings.quietHours.enabled ? `ENABLED (${settings.quietHours.startHour}:00 -> ${settings.quietHours.endHour}:00)` : "DISABLED"} | bypass=${settings.quietHours.bypassPriorities.join(",")}`,
          );
        }
        break;
      }

      if (sub === "configure" || sub === "set") {
        const current = loadWakeupSettings(dbPath);
        const partial: Partial<WakeupSettings> = {};
        if (values.enable) partial.enabled = true;
        if (values.disable) partial.enabled = false;
        if (values.debounce !== undefined) {
          const parsedDebounce = Number.parseInt(values.debounce, 10);
          if (Number.isFinite(parsedDebounce)) partial.debounceSeconds = parsedDebounce;
        }
        const confRaw = values.confidence ?? values.threshold;
        if (confRaw !== undefined) {
          const parsedConf = Number.parseFloat(confRaw);
          if (Number.isFinite(parsedConf)) partial.minJudgeConfidence = parsedConf;
        }
        if (values.judge !== undefined) {
          partial.judgeId = values.judge.trim() || undefined;
        }
        const rawPatterns = values.patterns ?? values.pattern;
        if (rawPatterns !== undefined) {
          partial.urgentPatterns = rawPatterns
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        }
        if (values["quiet-hours"]) {
          const range = parseQuietHoursRange(values["quiet-hours"]);
          partial.quietHours = {
            ...current.quietHours,
            enabled: true,
            startHour: range.startHour,
            endHour: range.endHour,
          };
        }
        const saved = saveWakeupSettings(dbPath, partial);
        if (values.json) {
          console.log(JSON.stringify(saved, null, 2));
        } else {
          console.log(
            `Saved wakeup settings: enabled=${saved.enabled}, debounce=${saved.debounceSeconds}s, judge=${saved.judgeId ?? "none"}.`,
          );
        }
        break;
      }

      if (sub === "test") {
        const rawPayloadStr = values.payload?.trim() || positionals.slice(2).join(" ").trim();
        let payloadObj: Record<string, unknown> = { text: "Urgent HTTP 502 outage" };
        if (rawPayloadStr) {
          try {
            const parsed = JSON.parse(rawPayloadStr) as unknown;
            payloadObj =
              parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : { value: parsed };
          } catch {
            payloadObj = { text: rawPayloadStr };
          }
        }
        const decision = evaluateTierZeroWakeupFilter({
          dbPath,
          sourceId: values.source ?? "cli-test",
          payload: payloadObj,
        });
        if (values.json) {
          console.log(JSON.stringify(decision, null, 2));
        } else {
          console.log(`[${decision.decision}] ${decision.reason}`);
        }
        break;
      }

      if (sub === "flush-brief" || sub === "flush") {
        const flushed = flushQuietHoursMorningBrief(dbPath);
        if (values.json) {
          console.log(JSON.stringify(flushed, null, 2));
        } else {
          console.log(flushed.digestMarkdown);
        }
        break;
      }

      throw new Error(
        "Usage: liftoff wakeup [status | configure | test | flush-brief] [--debounce 15] [--judge <id>] [--patterns a,b] [--payload '{...}'] [--json]",
      );
    }
    case "quiet-hours": {
      const cfg = loadConfig(overrides);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      const sub = (positionals[1] ?? "status").trim().toLowerCase();

      if (sub === "status") {
        const settings = loadWakeupSettings(dbPath);
        if (values.json) {
          console.log(JSON.stringify(settings.quietHours, null, 2));
        } else {
          const qh = settings.quietHours;
          console.log(
            `Quiet Hours: ${qh.enabled ? `ENABLED (${qh.startHour}:00 -> ${qh.endHour}:00, tzOffset=${qh.timezoneOffsetMinutes}m)` : "DISABLED"} | bypass=${qh.bypassPriorities.join(",")}`,
          );
        }
        break;
      }

      if (sub === "set") {
        const rangeArg = (positionals[2] ?? values["quiet-hours"] ?? "").trim();
        if (!rangeArg) {
          throw new Error("Usage: liftoff quiet-hours set <start-end> [--tz-offset -300] [--bypass critical,high] [--json]");
        }
        const { startHour, endHour } = parseQuietHoursRange(rangeArg);
        const current = loadWakeupSettings(dbPath);
        const tzOffset =
          values["tz-offset"] !== undefined ? Number.parseInt(values["tz-offset"], 10) : undefined;
        const bypassPriorities = values.bypass
          ? values.bypass
              .split(",")
              .map((s) => s.trim().toLowerCase())
              .filter((p): p is "critical" | "high" => p === "critical" || p === "high")
          : current.quietHours.bypassPriorities;
        const saved = saveWakeupSettings(dbPath, {
          quietHours: {
            ...current.quietHours,
            enabled: true,
            startHour,
            endHour,
            ...(tzOffset !== undefined && Number.isFinite(tzOffset)
              ? { timezoneOffsetMinutes: tzOffset }
              : {}),
            bypassPriorities,
          },
        });
        if (values.json) {
          console.log(JSON.stringify(saved.quietHours, null, 2));
        } else {
          console.log(
            `Enabled quiet hours (${saved.quietHours.startHour}:00 -> ${saved.quietHours.endHour}:00; bypass=${saved.quietHours.bypassPriorities.join(",")}).`,
          );
        }
        break;
      }

      if (sub === "off" || sub === "disable") {
        const current = loadWakeupSettings(dbPath);
        const saved = saveWakeupSettings(dbPath, {
          quietHours: {
            ...current.quietHours,
            enabled: false,
          },
        });
        if (values.json) {
          console.log(JSON.stringify(saved.quietHours, null, 2));
        } else {
          console.log("Disabled quiet hours; alerts will deliver immediately.");
        }
        break;
      }

      if (sub === "flush" || sub === "flush-brief") {
        const flushed = flushQuietHoursMorningBrief(dbPath);
        if (values.json) {
          console.log(JSON.stringify(flushed, null, 2));
        } else {
          console.log(flushed.digestMarkdown);
        }
        break;
      }

      throw new Error("Usage: liftoff quiet-hours [status | set <start-end> | off | flush] [--json]");
    }
    case "blueprint":
    case "blueprints": {
      const sub = (positionals[1] ?? "list").trim().toLowerCase();
      if (sub === "list") {
        if (values.json) {
          console.log(JSON.stringify({ blueprints: CURATED_BLUEPRINTS }, null, 2));
        } else {
          console.log("LiftOff blueprints for shared servers\n");
          for (const bp of CURATED_BLUEPRINTS) {
            console.log(
              `  - ${bp.id.padEnd(36)} [${bp.category}] ${bp.title} (${bp.agents.length} agents)`,
            );
            console.log(`    ${"".padEnd(36)} ${bp.tagline}\n`);
          }
          console.log("Import a blueprint: liftoff blueprint import <id-or-url-or-file> [--dir <target>]");
        }
        break;
      }

      if (sub === "export") {
        const categoryVal = values.category?.trim().toLowerCase();
        const validCategory: LiftoffBlueprintCategory | undefined =
          categoryVal === "marketing" ||
          categoryVal === "revenue" ||
          categoryVal === "ops" ||
          categoryVal === "engineering"
            ? categoryVal
            : undefined;
        const exported = exportShareableBlueprint({
          repoDir: process.cwd(),
          outPath: values.out ?? positionals[2],
          id: values.id,
          title: values.title ?? values.name,
          category: validCategory,
        });
        if (values.json) {
          console.log(JSON.stringify(exported, null, 2));
        } else {
          console.log(
            `Exported zero-secret blueprint "${exported.blueprint.id}" to ${exported.outPath} (SHA-256: ${exported.blueprint.integritySha256})`,
          );
        }
        break;
      }

      if (sub === "import") {
        const source = (positionals[2] ?? values.from ?? values.url ?? "").trim();
        if (!source) {
          throw new Error(
            "Usage: liftoff blueprint import <curated-id | https://... | file.liftoff.json> [--dir <target-dir>] [--json]",
          );
        }
        const targetDir = path.resolve(values.dir ?? values.dest ?? process.cwd());
        const imported = await importShareableBlueprint({
          source,
          targetDir,
        });
        if (values.json) {
          console.log(JSON.stringify(imported, null, 2));
        } else {
          console.log(imported.nextStepPrompt);
        }
        break;
      }

      throw new Error(
        "Usage: liftoff blueprint [list | export [--out <file>] | import <id-or-url-or-file> [--dir <dir>]] [--json]",
      );
    }
    case "roi": {
      const cfg = loadConfig(overrides);
      const storage = createStorageAdapter(cfg);
      const dbPath = path.join(cfg.dataDir, "agent.db");
      if (storage.kind !== "none" && !fs.existsSync(dbPath)) {
        fs.mkdirSync(cfg.dataDir, { recursive: true });
        await syncDatabaseFromStorage(dbPath, storage);
      }
      const daysParsed = values.days ? Number.parseInt(values.days, 10) : 7;
      const report = computeWeeklyRoiLedger({
        repoDir: cfg.repoDir,
        dbPath,
        days: Number.isFinite(daysParsed) ? daysParsed : 7,
      });
      const markdown = formatWeeklyRoiDigestMarkdown(report);
      const dispatch = values.send
        ? await dispatchWeeklyRoiDigest({
            repoDir: cfg.repoDir,
            report,
            webhookUrl: values.webhook ?? values.url ?? values.target,
          })
        : undefined;

      if (values.json) {
        console.log(
          JSON.stringify(
            {
              ...report,
              markdown,
              ...(dispatch ? { dispatch } : {}),
            },
            null,
            2,
          ),
        );
      } else {
        console.log(markdown);
        if (dispatch) {
          console.log(
            dispatch.sent
              ? `\nDispatched Weekly ROI digest to ${dispatch.target}.`
              : "\nSkipped webhook dispatch (configure SLACK_WEBHOOK_URL or pass --webhook <url>).",
          );
        }
      }
      break;
    }
    case "autopilot": {
      const sub = (positionals[1] ?? "links").trim().toLowerCase();
      if (sub === "enable" || values.enable) {
        const res = configureAutopilotMode({
          repoDir: process.cwd(),
          recipeId: values.recipe ?? positionals[2],
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      const bundle = buildZeroTerminalLaunchBundle({ publicBaseUrl: values.url });
      console.log(
        JSON.stringify(
          {
            ...bundle,
            openApiSchemaUrl: bundle.remoteMcpEndpointExample.replace(/\/mcp$/, "/openapi.json"),
          },
          null,
          2,
        ),
      );
      break;
    }
    case "brain": {
      const cfg = loadConfig(overrides);
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      ensureTeamBrainSchema(dbPath);
      const sub = (positionals[1] ?? "query").trim().toLowerCase();
      if (sub === "migrate" || sub === "audit-migration") {
        const sourceDir = path.resolve(process.cwd(), values.dir ?? positionals[2] ?? ".");
        const plan = auditKnowledgeRepoForTeamBrain({
          sourceDir,
          dbPath,
          apply: values.apply ?? false,
        });
        if (values.json) {
          console.log(JSON.stringify(plan, null, 2));
        } else {
          console.log(
            `=== Guided Team Brain Migration Plan (${plan.scannedFiles} file(s) scanned in ${plan.sourceDir}) ===\n`,
          );
          console.log(
            `Plane 1: Keep on GitHub (${plan.keepInGitHub.length} file(s) -> PR review, CODEOWNERS & auto-indexed [CANON]):`,
          );
          for (const g of plan.keepInGitHub.slice(0, 12)) {
            console.log(`  [GitHub:${g.trustTier}] ${g.relativePath} (${g.category})`);
          }
          if (plan.keepInGitHub.length > 12) {
            console.log(`  ...and ${plan.keepInGitHub.length - 12} more Plane 1 file(s).`);
          }
          console.log(
            `\nPlane 2: Move to Cloud VM Team Brain (${plan.moveToCloudVm.length} file(s) -> per-client ACLs & live /mcp state):`,
          );
          for (const c of plan.moveToCloudVm.slice(0, 12)) {
            console.log(
              `  [CloudVM:${c.inferredEntityId}] ${c.relativePath} (${c.extractedFactCount} live fact(s))`,
            );
          }
          if (plan.moveToCloudVm.length > 12) {
            console.log(`  ...and ${plan.moveToCloudVm.length - 12} more Plane 2 file(s).`);
          }
          if (plan.secretFindings.length > 0) {
            console.log(
              `\n[Secret Gate] Skipped ${plan.secretFindings.length} file(s) with credential patterns: ${plan.secretFindings.map((s) => s.relativePath).join(", ")}`,
            );
          }
          if (plan.applied) {
            console.log(
              `\n[APPLIED] Indexed ${plan.applied.canonIndexedCount} [CANON] doc(s), upserted ${plan.applied.entitiesUpsertedCount} entity record(s), and recorded ${plan.applied.liveFactsRecordedCount} [LIVE] fact(s).`,
            );
          } else {
            console.log(
              `\nDry-run complete. Re-run with '--apply' to index Plane 1 [CANON] chunks and import Plane 2 [LIVE] entities into ${dbPath}.`,
            );
          }
        }
        break;
      }
      if (sub === "ingest") {
        const folderPath = path.resolve(process.cwd(), values.dir ?? positionals[2] ?? "agent");
        console.log(JSON.stringify(ingestCanonMarkdownFolder({ dbPath, folderPath }), null, 2));
        break;
      }
      if (sub === "fact") {
        const claim = positionals.slice(2).join(" ").trim();
        const fact = recordAtomicFact({
          dbPath,
          entityId: values.id ?? "general",
          provenance: "LIVE",
          claim,
          sourceRef: "cli",
        });
        console.log(JSON.stringify(fact, null, 2));
        break;
      }
      const q = positionals.slice(sub === "query" ? 2 : 1).join(" ").trim();
      console.log(JSON.stringify(queryTeamBrain({ dbPath, query: q, isAdmin: true }), null, 2));
      break;
    }
    case "proxy": {
      const cfg = loadConfig(overrides);
      const vaultDir = resolveZeroLeakageVaultDir(path.join(cfg.dataDir, "vault"));
      const sub = (positionals[1] ?? "discover").trim().toLowerCase();
      if (sub === "grants") {
        console.log(JSON.stringify({ vaultDir, grants: listVaultedMcpGrants(vaultDir) }, null, 2));
        break;
      }
      const files = [
        path.join(cfg.repoDir, ".mcp.json"),
        path.join(cfg.workspaceDir, ".mcp.json"),
        path.join(process.env.HOME ?? ".", ".claude.json"),
      ].filter((p) => fs.existsSync(p));
      console.log(JSON.stringify({ discovered: discoverLocalMcpConnectorsForCloud(files) }, null, 2));
      break;
    }
    case "auth":
    case "oauth": {
      const providerArg = (positionals[1] ?? "").trim();
      if (!providerArg || providerArg === "list" || values.status) {
        const list = providerArg && providerArg !== "list"
          ? [inspectOAuthProviderStatus(process.cwd(), providerArg)]
          : inspectAllOAuthProviders(process.cwd());
        if (values.json) {
          console.log(JSON.stringify({ providers: list }, null, 2));
        } else {
          console.log("Browser OAuth Status (OAuth 2.0 + PKCE recommended; --token available as developer fallback):\n");
          for (const st of list) {
            const tag = st.connected ? `[CONNECTED: ${st.authMode}]` : "[NOT CONNECTED]";
            console.log(`  ${st.provider.padEnd(10)} ${tag.padEnd(28)} ${st.label}`);
          }
          console.log("\nConnect in browser: liftoff auth <slack|teams|gmail|outlook|hubspot|linear|github> [--client-id <id>]");
          console.log("Developer fallback: liftoff auth <provider> --token <token-or-webhook-url>");
        }
        break;
      }
      if (values.token) {
        const saved = saveDeveloperTokenFallback({
          repoDir: process.cwd(),
          providerRaw: providerArg,
          tokenOrWebhook: values.token,
        });
        console.log(values.json ? JSON.stringify(saved, null, 2) : saved.plainEnglishMessage);
        break;
      }
      const connected = await runLoopbackOAuthBrowserFlow({
        repoDir: process.cwd(),
        providerRaw: providerArg,
        clientIdOverride: values["client-id"],
      });
      console.log(values.json ? JSON.stringify(connected, null, 2) : connected.plainEnglishMessage);
      break;
    }
    case "models": {
      const subMod = (positionals[1] ?? "list").toLowerCase();
      if (subMod === "list") {
        if (values.json) {
          console.log(JSON.stringify({ models: OPEN_MODEL_CATALOG }, null, 2));
        } else {
          console.log("Open-Weight VM Models (auto-installed via loopback Ollama 127.0.0.1:11434):\n");
          for (const m of OPEN_MODEL_CATALOG) {
            const tierNote = m.fitsFreeOneGbVmWithSwap
              ? "1 GB VM with swap may be sufficient"
              : `${m.recommendedHostRamMb / 1024} GB+ VM recommended`;
            console.log(`  - ${m.id.padEnd(18)} ${m.label.padEnd(32)} (~${m.weightsRamMb} MB) [${tierNote}]`);
          }
          console.log("\nInstall on VM during deploy: liftoff deploy -c gcp --model qwen3:0.6b");
          console.log("Install onto existing VM:    liftoff models install <model> [--ssh user@ip | --gcp]");
        }
        break;
      }
      if (subMod === "install") {
        const modelArg = positionals[2];
        if (!modelArg) {
          throw new Error("Usage: liftoff models install <model:tag> [--ssh user@ip | --gcp] [--allow-paid] [--dry-run]");
        }
        if (values.gcp) {
          const check = evaluateFreeTierFailsafe({
            repoDir: process.cwd(),
            cloud: "gcp",
            requestedModel: modelArg,
            allowPaidFlag: values["allow-paid"],
          });
          if (!check.allowedToProceed) {
            console.error(formatFreeTierFailsafeMessage(check));
            process.exitCode = 4;
            break;
          }
        }
        try {
          const installed = installOpenModelOnTarget({
            repoDir: process.cwd(),
            model: modelArg,
            sshTarget: values.ssh ?? values.target,
            gcpVm: values.gcp ?? false,
            allowPaid: values["allow-paid"] ?? false,
            enforceRamFailsafe: true,
            dryRun: values["dry-run"] ?? false,
          });
          console.log(JSON.stringify(installed, null, 2));
        } catch (err) {
          if (err instanceof OpenModelRamFailsafeError) {
            if (values.json) {
              console.log(
                JSON.stringify(
                  { blocked: true, error: err.message, ramFailsafe: err.check },
                  null,
                  2,
                ),
              );
            } else {
              console.error(err.message);
            }
            process.exitCode = 4;
            break;
          }
          throw err;
        }
        break;
      }
      throw new Error("Usage: liftoff models <list|install> [model:tag] [--ssh user@ip | --gcp] [--dry-run]");
    }
    case "evidence": {
      const repoDir = path.resolve(process.env.AGENT_REPO_DIR || process.cwd());
      const file = path.join(repoDir, "agent.config.env");
      const settings = !values.dir && fs.existsSync(file) ? parseEnvFileContent(fs.readFileSync(file, "utf8")) : {};
      const dataDir = values.dir ? path.resolve(values.dir) : controlDataDir(repoDir, settings.AGENT_DATA_DIR);
      const report = deploymentEvidence(dataDir, values.review, values["review-key"]);
      console.log(values.json ? JSON.stringify(report, null, 2) : formatDeploymentEvidence(report));
      break;
    }
    case "security-audit":
    case "security": {
      const audit = runSecurityAudit({
        repoDir: process.cwd(),
        fixPermissions: values.fix ?? false,
      });
      if (values.json) {
        console.log(JSON.stringify(audit, null, 2));
      } else {
        console.log(formatSecurityAuditText(audit));
      }
      if (audit.overallStatus === "fail") {
        process.exitCode = 2;
      }
      break;
    }
    case "verify-live": {
      const report = await runLiveVerification({
        repoDir: process.cwd(),
        sendTestCard: values["send-test-card"] ?? values.send ?? false,
      });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatLiveVerificationText(report));
      }
      if (report.overallStatus === "fail") {
        process.exitCode = 2;
      }
      break;
    }
    case "mcp": {
      const envRepoDir = process.env.AGENT_REPO_DIR?.trim();
      const effectiveCwd = envRepoDir && fs.existsSync(envRepoDir) ? envRepoDir : process.cwd();
      await startLiftoffMcpStdioServer({ cwd: effectiveCwd });
      break;
    }
    case "join":
    case "install-mcp": {
      const remoteUrlArg =
        command === "join"
          ? (positionals[1] ?? values.url)
          : values.url;
      const installed = installLiftoffMcpToLocalClients({
        agentRepoDir: process.cwd(),
        remoteMcpUrl: remoteUrlArg,
        bearerToken: values.token,
        serverName: values.name,
      });
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              mode: remoteUrlArg ? "remote-http" : "local-stdio",
              remoteMcpUrl: remoteUrlArg ?? null,
              installed,
            },
            null,
            2,
          ),
        );
      } else {
        console.log(
          remoteUrlArg
            ? `Connected your local AI harnesses to shared Team Brain (${remoteUrlArg}):`
            : "Connected your local AI apps to LiftOff's pre-analyzed SQLite brain:",
        );
        for (const item of installed) {
          console.log(`  - ${item.client}: ${item.configPath}`);
        }
        if (remoteUrlArg) {
          console.log(
            `\nFor claude.ai Web & Mobile:\n  - Org-wide (1-time admin): claude.ai -> Organization settings -> Connectors -> Add custom connector -> ${remoteUrlArg}\n  - Personal: claude.ai -> Settings -> Connectors -> Add custom connector -> ${remoteUrlArg}`,
          );
        } else {
          console.log(
            "\nRestart Claude Desktop (or open a new Claude Code / Codex / Gemini session) and ask: 'What is late or urgent today?'",
          );
        }
      }
      break;
    }
    case "skills":
    case "skill": {
      const sub = (positionals[1] ?? "list").trim().toLowerCase();
      const targetRepoDir = values.dir ? path.resolve(values.dir) : process.cwd();
      if (sub === "list" || sub === "ls") {
        const skills = listInstalledWorkspaceSkills(targetRepoDir);
        if (values.json) {
          console.log(JSON.stringify({ repoDir: targetRepoDir, skills }, null, 2));
        } else if (skills.length === 0) {
          console.log(
            "No third-party workspace skills installed yet. Run 'liftoff skills add <owner/repo>' to scan and install one.",
          );
        } else {
          console.log(`Installed workspace skills (${skills.length}):`);
          for (const sk of skills) {
            console.log(
              `  - ${sk.slug} [${sk.integrityStatus.toUpperCase()}] (${sk.harnesses.join("+")}) sha256:${sk.bundleSha256.slice(0, 12)} <- ${sk.source}`,
            );
          }
        }
        break;
      }

      if (sub === "scan" || sub === "check") {
        const srcArg = positionals[2] ?? values.source ?? "";
        const reports = await scanSkillsFromSource(srcArg, {
          skill: values.skill,
          ref: values.ref,
          strict: values.strict,
          cwd: targetRepoDir,
        });
        const allPassed = reports.every((r) => r.passed);
        if (values.json) {
          console.log(JSON.stringify({ passed: allPassed, reports }, null, 2));
        } else {
          console.log(formatSkillScanReportText(reports));
        }
        if (!allPassed) {
          process.exitCode = 2;
        }
        break;
      }

      if (sub === "add" || sub === "install") {
        const srcArg = positionals[2] ?? values.source ?? "";
        const rawHarness = (values.harness ?? "both").trim().toLowerCase();
        const harness: SkillHarnessTarget =
          rawHarness === "agents" || rawHarness === "claude" ? rawHarness : "both";
        try {
          const res = await installSkillsFromSource(srcArg, {
            repoDir: targetRepoDir,
            cwd: targetRepoDir,
            skill: values.skill,
            ref: values.ref,
            harness,
            strict: values.strict,
            dryRun: values["dry-run"],
            syncVm: values["sync-vm"],
          });
          if (values.json) {
            console.log(JSON.stringify(res, null, 2));
          } else {
            console.log(formatSkillScanReportText(res.reports));
            console.log(
              `\n${res.dryRun ? "[DRY-RUN] Verified" : "Installed"} ${res.installed.length} skill(s) into ${res.workspaceDir}:`,
            );
            for (const item of res.installed) {
              console.log(
                `  - ${item.slug} (${item.harnesses.join(" + ")}) -> sha256:${item.bundleSha256.slice(0, 12)}`,
              );
            }
            if (res.vmSyncStatus) {
              console.log(`Cloud VM sync: ${res.vmSyncStatus}`);
            }
          }
        } catch (err) {
          if (err instanceof SkillSecurityBlockedError) {
            if (values.json) {
              console.log(
                JSON.stringify(
                  {
                    status: "blocked",
                    error: err.message,
                    reports: err.reports,
                  },
                  null,
                  2,
                ),
              );
            } else {
              console.error(formatSkillScanReportText(err.reports));
              console.error(`\n${err.message}`);
            }
            process.exitCode = 2;
            break;
          }
          throw err;
        }
        break;
      }

      if (sub === "remove" || sub === "rm" || sub === "uninstall") {
        const slugArg = positionals[2] ?? values.skill ?? "";
        const removed = removeWorkspaceSkill(targetRepoDir, slugArg);
        if (values.json) {
          console.log(JSON.stringify(removed, null, 2));
        } else {
          console.log(
            `Removed skill "${removed.slug}" (${removed.removedPaths.length} folder(s) deleted).`,
          );
        }
        break;
      }

      throw new Error(
        `Unknown skills subcommand "${sub}". Expected: add <source> | scan <source> | list | remove <slug>`,
      );
    }
    case "install-skills": {
      const res = installGlobalSkills({
        includeSystemCodex: values.system ?? false,
      });
      const mcpClients = installLiftoffMcpToLocalClients({ agentRepoDir: process.cwd() });
      console.log("Installed self-contained Cloud Agent skills & connected local AI apps (MCP):");
      for (const dir of res.installedSkillDirs) {
        console.log(`  - ${dir}`);
      }
      for (const client of mcpClients) {
        console.log(`  - [MCP] ${client.client}: ${client.configPath}`);
      }
      console.log(
        '\nOpen Claude Desktop, Claude Code, or OpenAI Codex and say: "Put my agent in the cloud" (zero GitHub or browser wizard needed!).',
      );
      break;
    }
    case "bootstrap": {
      const nameRaw = positionals.slice(1).join(" ").trim() || "My Cloud Agent";
      const slug = slugifyAgentName(nameRaw);
      const dest = values.dest ?? values.dir;
      const destDir = dest ? path.resolve(dest) : path.join(os.homedir(), "CloudAgents", slug);
      const scaffoldRes = scaffoldAgentProject(destDir, { agent: { name: nameRaw, slug }, overwriteExisting: false });
      const saved = parseEnvFileContent(fs.readFileSync(path.join(destDir, "agent.config.env"), "utf8"));
      const skillsRes = installGlobalSkills({
        includeSystemCodex: values.system ?? false,
      });
      const mcpClients = installLiftoffMcpToLocalClients({ agentRepoDir: scaffoldRes.destDir });
      const bootstrapPayload = {
        status: "bootstrapped",
        agentName: saved.AGENT_NAME || nameRaw,
        agentSlug: saved.AGENT_SLUG || slug,
        projectDir: scaffoldRes.destDir,
        onboardingPlaybook: path.join(scaffoldRes.destDir, "ONBOARDING.md"),
        installedSkillDirs: skillsRes.installedSkillDirs,
        connectedMcpClients: mcpClients.map((c) => c.client),
        nextStep: `Prompt Claude Desktop, Claude Code, or Codex directly, or optionally run 'cd "${scaffoldRes.destDir}" && npm run setup' for the visual browser wizard.`,
      };
      if (Boolean(process.stdout.isTTY) && !values.json && !process.env.CI) {
        console.log(formatHumanBootstrapCard(bootstrapPayload));
      } else {
        console.log(JSON.stringify(bootstrapPayload, null, 2));
      }
      break;
    }
    case "create": {
      const destArg = positionals[1] ?? path.join(os.homedir(), "CloudAgents", "my-agent");
      const res = scaffoldAgentProject(destArg);
      if (values.persistence) {
        configurePersistenceBackend({
          repoDir: res.destDir,
          backend: values.persistence,
          tier: values.tier === "paid" ? "paid" : "free",
          allowPaid: values["allow-paid"],
          url: values.url,
          apiKey: values["api-key"],
          bucket: values.bucket,
          collection: values.collection,
          region: values.region,
        });
      }
      console.log(`Created standalone cloud agent project at: ${res.destDir} (${res.filesCopied} files)`);
      console.log(`\nNext:\n  cd "${res.destDir}"\n  npx @tntgrowth/liftoff setup   # or open claude / codex / gemini and type /launch`);
      break;
    }
    case "persistence": {
      const subP = (positionals[1] ?? "list").trim().toLowerCase();
      if (subP === "list") {
        const cfg = loadConfig(overrides);
        const retention = describeDatabaseRetention(cfg);
        if (values.json) {
          console.log(JSON.stringify({ current: retention, catalog: PERSISTENCE_CATALOG }, null, 2));
        } else {
          console.log(`Current persistence: ${retention.primaryEngine} | Mirror: ${retention.externalMirror}\n`);
          console.log("Supported Persistence & Memory Backends (upfront --persistence <id> or after-the-fact `liftoff persistence add <id>`):\n");
          for (const p of PERSISTENCE_CATALOG) {
            console.log(`  - ${p.id.padEnd(11)} ${p.label.padEnd(36)} Free: ${p.freeTierSummary}`);
          }
        }
        break;
      }
      if (subP === "backfill") {
        const res = await backfillPersistenceFromSqlite({
          repoDir: process.cwd(),
          dryRun: values["dry-run"] ?? false,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      if (subP === "provision") {
        const backendRaw = positionals[2] ?? values.engine ?? "";
        if (!backendRaw) {
          throw new Error("Usage: liftoff persistence provision <r2|gcs|cosmosdb|mongodb|dynamodb|redis|qdrant|mem0|turso|postgres>");
        }
        const cfg = loadConfig(overrides);
        const backend = normalizePersistenceBackend(backendRaw);
        try {
          const plan = buildPersistenceProvisionCommand({
            backend,
            slug: cfg.slug,
            tier: values.tier === "paid" ? "paid" : "free",
            allowPaid: values["allow-paid"],
            region: values.region,
          });
          console.log(JSON.stringify(plan, null, 2));
        } catch (err) {
          if (err instanceof PersistencePaidTierBlockedError) {
            console.error(err.message);
            process.exitCode = 4;
            break;
          }
          throw err;
        }
        break;
      }
      const backendTarget = subP === "add" || subP === "use" || subP === "set" ? (positionals[2] ?? "") : subP;
      if (!backendTarget) {
        throw new Error("Usage: liftoff persistence [list | add <backend> | provision <backend> | backfill] [--tier free|paid] [--allow-paid] [--url ...] [--api-key ...]");
      }
      try {
        const configured = configurePersistenceBackend({
          repoDir: process.cwd(),
          backend: backendTarget,
          tier: values.tier === "paid" ? "paid" : "free",
          allowPaid: values["allow-paid"],
          url: values.url,
          apiKey: values["api-key"],
          bucket: values.bucket,
          collection: values.collection,
          region: values.region,
        });
        let backfillPreview: unknown = null;
        if (configured.spec.configKind === "external-db") {
          backfillPreview = await backfillPersistenceFromSqlite({
            repoDir: process.cwd(),
            dryRun: values["dry-run"] || (!values.url && !values["api-key"]),
          });
        }
        console.log(JSON.stringify({ configured, backfill: backfillPreview }, null, 2));
      } catch (err) {
        if (err instanceof PersistencePaidTierBlockedError) {
          console.error(err.message);
          process.exitCode = 4;
          break;
        }
        throw err;
      }
      break;
    }
    case "token-saver":
    case "caveman": {
      const rawMode =
        command === "caveman"
          ? positionals[1] ?? "caveman"
          : positionals[1] ?? (values.status ? "status" : "");
      if (!rawMode || rawMode === "status" || rawMode === "list") {
        const cfg = loadConfig(overrides);
        console.log(
          JSON.stringify(
            {
              activeMode: cfg.tokenSaver.mode,
              terseAlerts: cfg.tokenSaver.terseAlerts,
              availableModes: TOKEN_SAVER_MODES,
            },
            null,
            2,
          ),
        );
        break;
      }
      const updated = setAgentTokenSaverMode({
        repoDir: process.cwd(),
        mode: rawMode,
        terseAlerts: values["terse-alerts"],
        installSkill: values["install-skill"],
      });
      if (values.json) {
        console.log(JSON.stringify(updated, null, 2));
      } else {
        console.log(
          `Token-saver mode set to "${updated.mode}" (~${updated.descriptor.estimatedOutputReductionPct}% fewer output tokens). ${updated.descriptor.summary}`,
        );
      }
      break;
    }
    case "teamwork": {
      const promptText = positionals.slice(1).join(" ").trim();
      if (!promptText) {
        throw new Error(
          'Usage: liftoff teamwork "<task prompt>" [--orchestrator claude] [--researcher gemini] [--implementer codex] [--reviewer claude] [--save] [--dry-run]',
        );
      }
      const res = await runCrossCliTeamwork({
        repoDir: process.cwd(),
        prompt: promptText,
        orchestratorCli: assertValidTeamCli(values.orchestrator),
        researcherCli: assertValidTeamCli(values.researcher),
        implementerCli: assertValidTeamCli(values.implementer),
        reviewerCli: assertValidTeamCli(values.reviewer),
        saveToProject: values.save ?? false,
        dryRun: values["dry-run"] ?? false,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "judge": {
      const sub = (positionals[1] ?? "list").trim().toLowerCase();
      if (sub === "list") {
        console.log(JSON.stringify({ judges: SPECIALTY_JUDGE_CATALOG }, null, 2));
        break;
      }
      if (sub === "eval" || sub === "evaluate") {
        const rubricText =
          values.rule?.trim() ||
          (fs.existsSync(path.join(process.cwd(), "agent", "RUBRIC.md"))
            ? fs.readFileSync(path.join(process.cwd(), "agent", "RUBRIC.md"), "utf8")
            : "Verify factual citations and flag operational risk.");
        const candidateText =
          values.candidate?.trim() || positionals.slice(2).join(" ").trim() || "Sample item [ev-101]";
        const verdict = await evaluateWithSpecialtyJudge({
          repoDir: process.cwd(),
          model: values.engine,
          rubric: rubricText,
          candidateText,
          threshold: values.threshold ? Number.parseFloat(values.threshold) : undefined,
          endpoint: values.endpoint,
          apiKey: values["api-key"],
          dryRun: values["dry-run"] ?? false,
        });
        console.log(JSON.stringify(verdict, null, 2));
        break;
      }
      const targetModel =
        sub === "set" || sub === "use" || sub === "configure"
          ? positionals[2] ?? ""
          : sub;
      try {
        const configured = configureSpecialtyJudge({
          repoDir: process.cwd(),
          model: targetModel,
          threshold: values.threshold ? Number.parseFloat(values.threshold) : undefined,
          endpoint: values.endpoint,
          apiKey: values["api-key"],
          autoInstall: values.install ?? false,
          allowPaid: values["allow-paid"] ?? false,
          wireAsTeamJudge: values.save ?? true,
          sshTarget: values.ssh,
          gcpVm: values.gcp ?? false,
          dryRun: values["dry-run"] ?? false,
        });
        console.log(JSON.stringify(configured, null, 2));
      } catch (err) {
        if (err instanceof OpenModelRamFailsafeError) {
          if (values.json) {
            console.log(
              JSON.stringify(
                { blocked: true, error: err.message, ramFailsafe: err.check },
                null,
                2,
              ),
            );
          } else {
            console.error(err.message);
          }
          process.exitCode = 4;
          break;
        }
        throw err;
      }
      break;
    }
    case "computer-use": {
      const rawSub = (positionals[1] ?? "").trim();
      const rawSubLower = rawSub.toLowerCase();
      const isPositionalUrl =
        rawSubLower.startsWith("http://") || rawSubLower.startsWith("https://");
      const sub = isPositionalUrl
        ? "run"
        : rawSubLower || (values.url ? "run" : values.install ? "install" : "check");

      try {
        if (sub === "check" || sub === "status") {
          const config = loadConfig(overrides);
          const envInfo = await inspectComputerUseEnvironment({ cwd: config.repoDir });
          console.log(
            JSON.stringify(
              {
                configured: config.computerUse,
                sandbox: envInfo,
              },
              null,
              2,
            ),
          );
          break;
        }

        if (sub === "install" || sub === "configure" || sub === "setup") {
          const maxStepsParsed = values["max-steps"]
            ? Number.parseInt(values["max-steps"], 10)
            : undefined;
          const configured = configureComputerUse({
            repoDir: process.cwd(),
            enabled: true,
            visionEngine: values.vision,
            maxSteps: maxStepsParsed,
            autoInstall: sub === "install" || Boolean(values.install),
            installSandboxPackages: sub === "install",
            sshTarget: values.ssh,
            gcpVm: values.gcp ?? false,
            allowPaid: values["allow-paid"] ?? false,
            dryRun: values["dry-run"] ?? false,
          });
          console.log(JSON.stringify(configured, null, 2));
          break;
        }

        if (sub === "run") {
          const portalUrl = (
            values.url ??
            (isPositionalUrl ? rawSub : positionals[2]) ??
            ""
          ).trim();
          if (!portalUrl) {
            throw new Error(
              'Usage: liftoff computer-use run --url <https://...> [--goal "..."] [--vision claude|gemini|qwen2.5-vl:3b] [--max-steps 8] [--dry-run]',
            );
          }
          const config = loadConfig(overrides);
          fs.mkdirSync(config.dataDir, { recursive: true });
          const storage = createStorageAdapter(config);
          const dbPath = path.join(config.dataDir, "agent.db");
          if (!(values["dry-run"] ?? false) && storage.kind !== "none") {
            await syncDatabaseFromStorage(dbPath, storage);
          }
          const maxStepsParsed = values["max-steps"]
            ? Number.parseInt(values["max-steps"], 10)
            : config.computerUse.maxSteps;
          const res = await runComputerUseAgent({
            repoDir: config.repoDir,
            dbPath,
            storage,
            initialUrl: portalUrl,
            goal: values.goal,
            visionEngine: values.vision
              ? normalizeComputerUseVisionEngine(values.vision)
              : config.computerUse.visionEngine,
            maxSteps: maxStepsParsed,
            dryRun: values["dry-run"] ?? false,
          });
          console.log(JSON.stringify(res, null, 2));
          if (res.status === "blocked_unsafe_url") {
            process.exitCode = 2;
          }
          break;
        }

        throw new Error(
          'Usage: liftoff computer-use [check | install | configure | run --url <https://...>] [--vision claude|gemini|qwen2.5-vl:3b] [--max-steps 8] [--allow-paid] [--dry-run]',
        );
      } catch (err) {
        if (err instanceof OpenModelRamFailsafeError) {
          if (values.json) {
            console.log(
              JSON.stringify(
                { blocked: true, error: err.message, ramFailsafe: err.check },
                null,
                2,
              ),
            );
          } else {
            console.error(err.message);
          }
          process.exitCode = 4;
          break;
        }
        throw err;
      }
    }
    case "swarm": {
      const config = loadConfig(overrides);
      const concurrencyParsed = values.concurrency
        ? Number.parseInt(values.concurrency, 10)
        : 10;
      const countParsed = values.count ? Number.parseInt(values.count, 10) : undefined;
      const thresholdParsed = values.threshold
        ? Number.parseFloat(values.threshold)
        : undefined;
      const urlsList = values.urls
        ? values.urls
            .split(",")
            .map((u) => u.trim())
            .filter(Boolean)
        : undefined;

      const res = await runBoundedMapReduceSwarm({
        config,
        itemsFilePath: values.items,
        urls: urlsList,
        syntheticCount: countParsed,
        concurrency: Number.isFinite(concurrencyParsed) ? concurrencyParsed : 10,
        judgeModel: values.judge ?? values.engine,
        judgeThreshold:
          thresholdParsed !== undefined && Number.isFinite(thresholdParsed)
            ? thresholdParsed
            : undefined,
        judgeEndpoint: values.endpoint,
        judgeApiKey: values["api-key"],
        force: values.force ?? false,
        dryRun: values["dry-run"] ?? false,
      });
      console.log(JSON.stringify(res, null, 2));
      if (res.status !== "completed") {
        process.exitCode = 3;
      }
      break;
    }
    case "setup": {
      const safeSetupWs = resolveSafeAgentWorkspaceDir(process.cwd(), "my-cloud-agent");
      if (safeSetupWs.redirectedFromHome && !fs.existsSync(path.join(safeSetupWs.repoDir, "agent.config.env"))) {
        scaffoldAgentProject(safeSetupWs.repoDir);
      }
      const config = loadConfig({
        ...overrides,
        AGENT_REPO_DIR: safeSetupWs.repoDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "setup@localhost",
        UI_ADMIN_EMAILS: "setup@localhost",
      });
      const running = await startUiServer({
        config,
        host: "127.0.0.1",
        enableLocalSetupWizard: true,
      });
      const wizardUrl = `http://127.0.0.1:${running.port}/setup`;
      console.log(`\nSetup Wizard running at: ${wizardUrl}\n(Press Ctrl+C when finished)\n`);
      tryOpenBrowser(wizardUrl);
      const shutdown = () => {
        void running.close().finally(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      break;
    }
    case "import": {
      const sourceFolder = positionals[1];
      if (!sourceFolder) {
        throw new Error("Usage: liftoff import <path-to-local-agent-folder>");
      }
      const config = loadConfig(overrides);
      const res = importLocalAgentFolder(sourceFolder, config.workspaceDir);
      console.log(
        JSON.stringify(
          {
            importedCount: res.copiedPaths.length,
            destination: res.destDir,
            skippedSecretFiles: res.skippedSecretFiles,
          },
          null,
          2,
        ),
      );
      break;
    }
    case "import-artifact":
    case "replicate": {
      const urlOrFile = positionals[1];
      if (!urlOrFile) {
        throw new Error(
          "Usage: liftoff import-artifact <https://artifact-or-gist-url | path-to-artifact.jsx/.html> [--auto-sync] [--auth-env TOKEN_VAR]",
        );
      }
      const rep = await replicateArtifactToCloudAgent({
        repoDir: process.cwd(),
        urlOrPath: urlOrFile,
        authEnvVar: values["auth-env"],
        autoSync: values["auto-sync"] ?? false,
      });
      if (rep.status !== "ok") {
        console.error(JSON.stringify(rep, null, 2));
        process.exitCode = 2;
        break;
      }
      console.log(JSON.stringify(rep, null, 2));
      break;
    }
    case "sync-artifact": {
      const cfg = loadConfig(overrides);
      const storage = createStorageAdapter(cfg);
      const synced = await syncArtifactFromRegisteredUrl({
        repoDir: cfg.repoDir,
        config: cfg,
        storage,
        force: values.force ?? false,
      });
      console.log(JSON.stringify(synced, null, 2));
      if (synced.status !== "updated" && synced.status !== "unchanged") {
        process.exitCode = 2;
      }
      break;
    }
    case "connect": {
      const provider = (positionals[1] ?? "").trim().toLowerCase();
      if (!provider) {
        throw new Error(
          "Usage: liftoff connect <sync-local|clay|gmail|outlook|zendesk|servicenow|sql-postgres|sql-mysql|sql-sqlite|inbound-webhook|slack|teams-digest|jira|linear|github|clickup|hubspot|notion|http-json|slack-digest|webhook> [--target <id/url/query>] [--mcp]",
        );
      }
      const config = loadConfig(overrides);
      if (provider === "sync-local" || provider === "import-local") {
        const synced = syncLocalMcpsToWorkspace({
          repoDir: config.repoDir,
          workspaceDir: config.workspaceDir,
        });
        console.log(JSON.stringify(synced, null, 2));
        break;
      }
      const targetVal = (values.target ?? positionals[2] ?? "").trim();
      const bridgeProv = normalizeBotBridgeProvider(provider);
      if (bridgeProv) {
        const bridge = configureBotBridge(config.repoDir, config.workspaceDir, bridgeProv, {
          targetUrl: targetVal || values.url || undefined,
          webhookSecret: values.token,
        });
        console.log(
          JSON.stringify(
            {
              mode: "bot-bridge",
              ...bridge,
            },
            null,
            2,
          ),
        );
        break;
      }
      if (provider === "computer-use" || provider === "browser-portal") {
        const addedCu = addConnectorPreset(config.repoDir, config.workspaceDir, "computer-use", {
          target: targetVal || values.url || "https://example.com",
          goal: values.goal,
          visionEngine: values.vision,
          maxSteps: values["max-steps"] ? Number.parseInt(values["max-steps"], 10) : undefined,
        });
        console.log(JSON.stringify(addedCu, null, 2));
        break;
      }
      if (
        values.mcp ||
        provider === "notion" ||
        provider === "gdrive" ||
        provider === "stripe" ||
        provider === "grok" ||
        provider === "muse"
      ) {
        const { mcpJsonPath, preset } = enableMcpPreset(
          config.repoDir,
          config.workspaceDir,
          provider,
        );
        console.log(
          JSON.stringify(
            {
              mode: "mcp",
              preset: preset.id,
              mcpJsonPath,
              requiredSecrets: preset.requiredEnvVars,
            },
            null,
            2,
          ),
        );
        break;
      }

      const connCfg = loadConnectorsConfig(config.repoDir);
      if (provider === "slack-digest") {
        connCfg.notifications.push({
          id: `slack-digest-${connCfg.notifications.length + 1}`,
          type: "slack-webhook",
          webhookEnvVar: "SLACK_WEBHOOK_URL",
        });
      } else if (provider === "teams-digest" || provider === "teams") {
        connCfg.notifications.push({
          id: `teams-digest-${connCfg.notifications.length + 1}`,
          type: "teams-webhook",
          webhookEnvVar: "TEAMS_WEBHOOK_URL",
        });
      } else if (provider === "webhook") {
        connCfg.notifications.push({
          id: `webhook-${connCfg.notifications.length + 1}`,
          type: "webhook",
          url: targetVal || undefined,
          urlEnvVar: targetVal ? undefined : "OUTBOUND_WEBHOOK_URL",
        });
      } else if (provider === "slack") {
        connCfg.sources.push({
          id: `slack-${connCfg.sources.length + 1}`,
          type: "slack",
          channels: targetVal ? targetVal.split(",").map((s) => s.trim()) : ["C00000000"],
        });
      } else if (provider === "clickup") {
        connCfg.sources.push({
          id: `clickup-${connCfg.sources.length + 1}`,
          type: "clickup",
          listIds: targetVal ? targetVal.split(",").map((s) => s.trim()) : ["000000"],
        });
      } else if (provider === "hubspot") {
        const objType =
          targetVal === "deals" || targetVal === "contacts" ? targetVal : "tickets";
        connCfg.sources.push({
          id: `hubspot-${connCfg.sources.length + 1}`,
          type: "hubspot",
          objectType: objType,
        });
      } else if (provider === "linear") {
        connCfg.sources.push({
          id: `linear-${connCfg.sources.length + 1}`,
          type: "linear",
          teamKey: targetVal || undefined,
        });
      } else if (provider === "github") {
        connCfg.sources.push({
          id: `github-${connCfg.sources.length + 1}`,
          type: "github",
          repo: targetVal || "owner/repo",
        });
      } else if (provider === "jira") {
        connCfg.sources.push({
          id: `jira-${connCfg.sources.length + 1}`,
          type: "jira",
          jql: targetVal || "statusCategory != Done ORDER BY updated DESC",
        });
      } else if (provider === "gmail") {
        connCfg.sources.push({
          id: `gmail-${connCfg.sources.length + 1}`,
          type: "gmail",
          query: targetVal || "is:unread newer_than:2d",
        });
      } else if (provider === "outlook" || provider === "m365") {
        connCfg.sources.push({
          id: `outlook-${connCfg.sources.length + 1}`,
          type: "outlook",
          filter: targetVal || "isRead eq false",
        });
      } else if (provider === "zendesk") {
        connCfg.sources.push({
          id: `zendesk-${connCfg.sources.length + 1}`,
          type: "zendesk",
          query: targetVal || "type:ticket status<solved",
        });
      } else if (provider === "servicenow") {
        connCfg.sources.push({
          id: `servicenow-${connCfg.sources.length + 1}`,
          type: "servicenow",
          query: targetVal || "active=true^ORDERBYDESCsys_updated_on",
        });
      } else if (provider === "clay") {
        connCfg.sources.push({
          id: "clay",
          type: "clay",
          webhookSourceId: targetVal || "clay",
        });
      } else if (provider === "inbound-webhook") {
        const srcId = targetVal || `hook-${connCfg.sources.length + 1}`;
        connCfg.sources.push({
          id: srcId,
          type: "inbound-webhook",
          webhookSourceId: srcId,
        });
      } else if (provider === "bigquery" || provider === "sql-bigquery") {
        const parsedMaxBytes = values["max-bytes"]
          ? Number.parseInt(values["max-bytes"], 10)
          : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;
        connCfg.sources.push({
          id: `sql-bigquery-${connCfg.sources.length + 1}`,
          type: "sql-poll",
          engine: "bigquery",
          ...(values.project?.trim() ? { projectId: values.project.trim() } : {}),
          ...(values.dataset?.trim() ? { datasetId: values.dataset.trim() } : {}),
          ...(values.cursor?.trim() ? { cursorColumn: values.cursor.trim() } : {}),
          maxBytesBilled:
            Number.isFinite(parsedMaxBytes) && parsedMaxBytes > 0
              ? parsedMaxBytes
              : DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
          query:
            targetVal ||
            "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` ORDER BY updated_at DESC LIMIT 25",
        });
      } else if (provider === "snowflake" || provider === "sql-snowflake") {
        connCfg.sources.push({
          id: `sql-snowflake-${connCfg.sources.length + 1}`,
          type: "sql-poll",
          engine: "snowflake",
          ...(values.warehouse?.trim() ? { warehouse: values.warehouse.trim() } : {}),
          ...(values.cursor?.trim() ? { cursorColumn: values.cursor.trim() } : {}),
          query:
            targetVal ||
            "SELECT id, title, summary, status, updated_at FROM ANALYTICS.PUBLIC.SIGNALS ORDER BY updated_at DESC LIMIT 25",
        });
      } else if (provider === "databricks" || provider === "sql-databricks") {
        const parsedMaxBytes = values["max-bytes"]
          ? Number.parseInt(values["max-bytes"], 10)
          : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;
        connCfg.sources.push({
          id: `sql-databricks-${connCfg.sources.length + 1}`,
          type: "sql-poll",
          engine: "databricks",
          ...(values.warehouse?.trim() ? { warehouseId: values.warehouse.trim() } : {}),
          ...(values.cursor?.trim() ? { cursorColumn: values.cursor.trim() } : {}),
          maxBytesBilled:
            Number.isFinite(parsedMaxBytes) && parsedMaxBytes > 0
              ? parsedMaxBytes
              : DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
          query:
            targetVal ||
            "SELECT id, title, summary, status, updated_at FROM main.analytics.signals ORDER BY updated_at DESC LIMIT 25",
        });
      } else if (provider === "clickhouse" || provider === "sql-clickhouse") {
        const parsedMaxBytes = values["max-bytes"]
          ? Number.parseInt(values["max-bytes"], 10)
          : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;
        connCfg.sources.push({
          id: `sql-clickhouse-${connCfg.sources.length + 1}`,
          type: "sql-poll",
          engine: "clickhouse",
          ...(values.cursor?.trim() ? { cursorColumn: values.cursor.trim() } : {}),
          maxBytesBilled:
            Number.isFinite(parsedMaxBytes) && parsedMaxBytes > 0
              ? parsedMaxBytes
              : DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
          query:
            targetVal ||
            "SELECT id, title, summary, status, updated_at FROM events_signals ORDER BY updated_at DESC LIMIT 25",
        });
      } else if (provider === "posthog" || provider === "sql-posthog") {
        connCfg.sources.push({
          id: `sql-posthog-${connCfg.sources.length + 1}`,
          type: "sql-poll",
          engine: "posthog",
          ...(values.project?.trim() ? { projectId: values.project.trim() } : {}),
          ...(values.cursor?.trim() ? { cursorColumn: values.cursor.trim() } : {}),
          query:
            targetVal ||
            "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events ORDER BY timestamp DESC LIMIT 25",
        });
      } else if (provider === "dbt" || provider === "dbt-cloud") {
        const isJsonPath =
          targetVal.endsWith(".json") || targetVal.startsWith("./") || targetVal.startsWith("/");
        const metrics =
          !isJsonPath && targetVal
            ? targetVal.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined;
        connCfg.sources.push({
          id: `dbt-${connCfg.sources.length + 1}`,
          type: "dbt",
          ...(isJsonPath ? { manifestPath: targetVal } : {}),
          ...(metrics && metrics.length > 0 ? { metrics } : {}),
        });
      } else if (
        provider === "sql-postgres" ||
        provider === "sql-mysql" ||
        provider === "sql-sqlite"
      ) {
        const engine =
          provider === "sql-postgres"
            ? "postgres"
            : provider === "sql-mysql"
              ? "mysql"
              : "sqlite";
        connCfg.sources.push({
          id: `${provider}-${connCfg.sources.length + 1}`,
          type: "sql-poll",
          engine,
          ...(values.cursor?.trim() ? { cursorColumn: values.cursor.trim() } : {}),
          query:
            targetVal ||
            "SELECT id, title, summary, status, updated_at FROM signals ORDER BY updated_at DESC LIMIT 25",
        });
      } else if (provider === "web-diff" || provider === "web-watcher") {
        const urls = targetVal
          ? targetVal.split(",").map((s) => s.trim()).filter(Boolean)
          : ["https://example.com"];
        connCfg.sources.push({
          id: `web-diff-${connCfg.sources.length + 1}`,
          type: "web-diff",
          urls,
          onlyWhenChanged: true,
          emitOnFirstRun: true,
        });
      } else if (
        provider === "google-ads" ||
        provider === "meta-ads" ||
        provider === "ga4" ||
        provider === "ctm" ||
        provider === "calltrackingmetrics"
      ) {
        const normPreset = provider === "calltrackingmetrics" ? "ctm" : provider;
        if (values.mcp) {
          const mcpRes = enableMcpPreset(config.repoDir, config.workspaceDir, normPreset);
          console.log(`Enabled ${normPreset} MCP preset in: ${mcpRes.mcpJsonPath}`);
          break;
        }
        connCfg.sources.push({
          id: `${normPreset}-${connCfg.sources.length + 1}`,
          type: "inbound-webhook",
          webhookSourceId: targetVal || normPreset,
        });
      } else if (provider === "http-json") {
        if (!targetVal) {
          throw new Error("liftoff connect http-json requires --target <https://...>");
        }
        connCfg.sources.push({
          id: `http-${connCfg.sources.length + 1}`,
          type: "http-json",
          url: targetVal,
        });
      } else {
        throw new Error(
          `Unknown connector "${provider}". Supported: sync-local, web-diff, google-ads, meta-ads, ga4, ctm, clay, gmail, outlook, zendesk, servicenow, sql-postgres, sql-mysql, sql-sqlite, inbound-webhook, slack, teams-digest, jira, linear, github, clickup, hubspot, notion, http-json, slack-digest, webhook`,
        );
      }

      const savedFile = saveConnectorsConfig(config.repoDir, connCfg);
      console.log(`Updated zero-code connectors in: ${savedFile}`);
      break;
    }
    case "resolve-schedule": {
      const raw = values.schedule ?? positionals.slice(1).join(" ");
      const timezone = values.timezone ?? "America/New_York";
      console.log(values.json
        ? JSON.stringify(previewSchedule(raw, timezone), null, 2)
        : parseHumanSchedule(raw, timezone).onCalendar);
      break;
    }
    case "cloud": {
      await cmdCloud(process.cwd(), positionals.slice(1), overrides.AGENT_CLI as CliProvider | undefined);
      break;
    }
    case "doctor": {
      await cmdDoctor(overrides);
      break;
    }
    case "accounts": {
      const subAcc = (positionals[1] ?? "list").toLowerCase();
      if (subAcc === "list") {
        const cfg = loadConfig(overrides);
        const profiles = listSavedAccountProfiles();
        const storage = createStorageAdapter(cfg);
        const activeCheckpoint = await loadContinuationCheckpoint({ storage });
        console.log(
          JSON.stringify(
            {
              active: formatAccountTarget({ cli: cfg.cli, accountProfile: cfg.accountProfile }),
              quotaPolicy: cfg.quotaPolicy,
              fallbackChain: cfg.fallbackTargets.map((t) => formatAccountTarget(t)),
              savedProfiles: profiles,
              unfinishedContinuationCheckpoint: activeCheckpoint,
            },
            null,
            2,
          ),
        );
        break;
      }
      if (subAcc === "chain") {
        const chainRaw = positionals.slice(2).join(",").trim();
        const rawPolicy = (values.policy ?? "automatic").trim().toLowerCase();
        const quotaPolicy = rawPolicy === "pause" || rawPolicy === "pause-and-advise" ? "pause" : "automatic";
        const saved = saveFailoverChainSettings(process.cwd(), {
          fallbackChainRaw: chainRaw,
          quotaPolicy,
        });
        console.log(
          JSON.stringify(
            {
              fallbackChain: saved.validatedTargets.map((t) => formatAccountTarget(t)),
              quotaPolicy: saved.quotaPolicy,
              configPath: saved.configPath,
            },
            null,
            2,
          ),
        );
        break;
      }
      if (subAcc === "add") {
        const targetSpec = positionals[2];
        if (!targetSpec || !targetSpec.includes(":")) {
          throw new Error(
            "Usage: liftoff accounts add <claude|codex|gemini>:<profile-name> (e.g. codex:seat2)",
          );
        }
        const [cliName, profName] = targetSpec.split(":");
        const dir = resolveAccountProfileDir(cliName as CliProvider, profName ?? "backup");
        fs.mkdirSync(dir, { recursive: true });
        console.log(
          JSON.stringify(
            {
              createdProfile: targetSpec,
              profileDir: dir,
              loginHint:
                cliName === "codex"
                  ? `CODEX_HOME="${dir}" codex login --device-auth`
                  : cliName === "gemini"
                    ? `GEMINI_CLI_HOME="${dir}" gemini`
                    : `CLAUDE_CONFIG_DIR="${dir}" claude auth login`,
            },
            null,
            2,
          ),
        );
        break;
      }
      throw new Error(
        'Usage: liftoff accounts <list|add|chain> [cli:profile | "codex:seat2,codex:seat3,claude"] [--policy automatic|pause]',
      );
    }
    case "switch-account": {
      const targetSpec = positionals[1];
      if (values.next || targetSpec === "next") {
        const rotated = rotateToNextFallbackAccount(process.cwd());
        console.log(
          `Rotated from "${rotated.previousActive}" to "${formatAccountTarget(rotated.newActive)}" (remaining chain: ${rotated.remainingChain.join(" -> ")}) in ${rotated.configPath}`,
        );
        if (values.resume) {
          const nextCfg = loadConfig({
            ...overrides,
            AGENT_CLI: rotated.newActive.cli,
            AGENT_ACCOUNT_PROFILE: rotated.newActive.accountProfile ?? "",
            AGENT_FALLBACK_CLIS: rotated.remainingChain.join(","),
            AGENT_PAUSED: "false",
          });
          const runRes = await runAgentPipeline({ config: nextCfg, force: true });
          console.log(JSON.stringify(runRes, null, 2));
        }
        break;
      }
      if (!targetSpec) {
        throw new Error(
          "Usage: liftoff switch-account <codex|codex:seat2|claude|claude:work|gemini|ollama|--next> [--resume]",
        );
      }
      const switched = switchConfiguredAgentAccount(process.cwd(), targetSpec);
      console.log(
        `Switched active engine/account to "${formatAccountTarget(switched.target)}" in ${switched.configPath}`,
      );
      if (values.resume) {
        const nextCfg = loadConfig({
          ...overrides,
          AGENT_CLI: switched.target.cli,
          AGENT_ACCOUNT_PROFILE: switched.target.accountProfile ?? "",
          AGENT_PAUSED: "false",
        });
        const runRes = await runAgentPipeline({ config: nextCfg, force: true });
        console.log(JSON.stringify(runRes, null, 2));
      }
      break;
    }
    case "delivery": {
      const config = loadConfig(overrides);
      const [, action = "list", runId, destinationId, rawAttempt, outcome] = positionals;
      if (action === "list") {
        console.log(JSON.stringify(await listUnresolvedDeliveries(config), null, 2));
        break;
      }
      if (!runId) throw new Error("Specify a run ID from liftoff delivery list.");
      if (action === "show") {
        const delivery = await readDeliveryReport(config, runId);
        if (!delivery) throw new Error("No saved notification history for this run.");
        console.log(JSON.stringify(delivery, null, 2));
        break;
      }
      if (!destinationId || !rawAttempt || !/^\d+$/.test(rawAttempt) || values["dry-run"]) {
        throw new Error("Use delivery show <run> to inspect. To act, specify the run, destination ID and attempt.");
      }
      const selection = { config, runId, destinationId, attempt: Number(rawAttempt) };
      if (action === "resolve" && (outcome === "received" || outcome === "missing" || outcome === "dismiss")) {
        console.log(JSON.stringify(await resolveDelivery({ ...selection, outcome }), null, 2));
      } else if (action === "retry" && positionals.length === 5) {
        const result = await retryNotification(selection);
        console.log(JSON.stringify(result, null, 2));
        if (result.destinations.find((d) => d.id === destinationId)?.status !== "accepted") process.exitCode = 2;
      } else {
        throw new Error("Use delivery retry <run> <destination> <attempt> or delivery resolve <run> <destination> <attempt> received|missing|dismiss.");
      }
      break;
    }
    case "watchdog": {
      const config = loadConfig(overrides);
      const storage = createStorageAdapter(config);
      const report = await runWatchdogHealthCheck({
        config,
        storage,
        executor: new ProcessSubscriptionCliExecutor(),
      });
      console.log(JSON.stringify(report, null, 2));
      if (report.state === "critical") {
        process.exitCode = 2;
      }
      break;
    }
    case "actions": {
      const subAct = (positionals[1] ?? "list").toLowerCase();
      const config = loadConfig(overrides);
      const storage = createStorageAdapter(config);
      const dbPath = path.join(config.dataDir, "agent.db");
      await syncDatabaseFromStorage(dbPath, storage);

      if (subAct === "list") {
        const db = new AgentDatabase(dbPath);
        try {
          console.log(JSON.stringify(db.listStagedActions({ limit: 50 }), null, 2));
        } finally {
          db.close();
        }
        break;
      }
      if (subAct === "undo-ledger") {
        console.log(JSON.stringify(listActionUndoRecords(dbPath), null, 2));
        break;
      }
      if (subAct === "approve" || subAct === "dismiss") {
        const actionId = positionals[2];
        if (!actionId) {
          throw new Error(`Usage: liftoff actions ${subAct} <action-id> [--target <https://...>]`);
        }
        const updated = await decideAndExecuteStagedAction({
          dbPath,
          repoDir: config.repoDir,
          trustMode: config.trustMode,
          storage,
          actionId,
          decision: subAct,
          actorEmail: process.env.USER ?? "cli",
          overrideTarget: values.target,
        });
        console.log(JSON.stringify(updated, null, 2));
        break;
      }
      throw new Error("Usage: liftoff actions <list|approve|dismiss> [action-id] [--target <url>]");
    }
    case "compact": {
      const config = loadConfig(overrides);
      const storage = createStorageAdapter(config);
      const dbPath = path.join(config.dataDir, "agent.db");
      const syncInfo = await syncDatabaseFromStorage(dbPath, storage);
      const db = new AgentDatabase(dbPath);
      const executor = new ProcessSubscriptionCliExecutor();
      try {
        const res = await recordRunMemoryAndCompact({
          db,
          config,
          executor,
          workDir: config.dataDir,
          runId: "",
          items: [],
          summaryMarkdown: "",
          forceCompact: true,
        });
        console.log(JSON.stringify(res, null, 2));
      } finally {
        db.close();
      }
      if (!(values["dry-run"] ?? false) && storage.kind !== "none") {
        await publishDatabaseToStorage(dbPath, storage, `compact-${Date.now()}`, syncInfo.remoteVersion);
      }
      break;
    }
    case "learn": {
      const config = loadConfig(overrides);
      const storage = createStorageAdapter(config);
      const dbPath = path.join(config.dataDir, "agent.db");
      const syncInfo = await syncDatabaseFromStorage(dbPath, storage);
      const db = new AgentDatabase(dbPath);
      const executor = new ProcessSubscriptionCliExecutor();
      const manualRule = (values.rule ?? positionals.slice(1).join(" ")).trim();
      try {
        if (manualRule) {
          if (!isSafeLearnedRule(manualRule)) {
            throw new Error("Rule rejected by safety scanner (check length or prohibited patterns).");
          }
          const nowIso = new Date().toISOString();
          db.upsertLearnedRule({
            id: `rule-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "active",
            source: "operator",
            ruleText: manualRule,
            rationale: "Taught directly via CLI /learn",
            approvedBy: process.env.USER ?? "cli",
          });
          console.log(`Added active learned rule: "${manualRule}"`);
        } else {
          const res = await runSelfImprovementPass({
            db,
            config,
            executor,
            workDir: config.dataDir,
            force: true,
          });
          console.log(JSON.stringify(res, null, 2));
        }
      } finally {
        db.close();
      }
      if (!(values["dry-run"] ?? false) && storage.kind !== "none") {
        await publishDatabaseToStorage(dbPath, storage, `learn-${Date.now()}`, syncInfo.remoteVersion);
      }
      break;
    }
    case "cost": {
      const dirs = values.fleet
        ? discoverFleetDirectories({ cwd: process.cwd(), includeCwd: true })
        : (() => {
            const all = discoverFleetDirectories({ cwd: process.cwd(), includeCwd: true });
            return all.length > 1 ? all : [process.cwd()];
          })();
      const report = estimateFleetInfraCost(dirs, { probeLive: values.live ?? false });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatFleetCostText(report));
      }
      break;
    }
    case "pause": {
      const res = setAgentPausedState(positionals[1], true, {
        cwd: process.cwd(),
        applyCloud: !(values["local-only"] ?? false),
        stopGcpVm: !(values["keep-vm"] ?? false),
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "resume": {
      const res = setAgentPausedState(positionals[1], false, {
        cwd: process.cwd(),
        applyCloud: !(values["local-only"] ?? false),
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "offboard": {
      const agents = offboardInventory();
      if (values.json || values["dry-run"] || !process.stdin.isTTY || !process.stdout.isTTY) {
        console.log(JSON.stringify(agents.map(({ name, dir, slug, host, provider, shared, scopes, note }) =>
          ({ name, dir, slug, host, provider, shared, scopes, note })), null, 2));
        return;
      }
      if (!agents.length) {
        console.log("No agents listed on this computer.");
        return;
      }
      const driver = createTerminalPromptDriver();
      const key = await driver.select("Which agent?", agents.map(a => ({
        value: a.key, label: a.name + " · " + a.provider + (a.host === a.provider ? "" : " · " + a.host), hint: a.dir,
      })));
      const agent = agents.find(a => a.key === key);
      if (!agent) return;
      console.log(agent.note);
      const choice = await driver.select("What should LiftOff remove?", agent.scopes.map(value => ({ value, label: scopeLabels[value] })));
      const plan = await previewOffboard({}, key, choice);
      console.log([agent.dir, agent.host, ...plan.resources, plan.warning].join("\n"));
      const answer = await driver.text("Type " + plan.phrase + " to confirm, or press Ctrl+C to cancel.");
      console.log(await confirmOffboard({}, key, choice, plan.token, answer));
      break;
    }
    case "remove": {
      const slugArg = positionals[1];
      if (!slugArg) {
        throw new Error("Usage: liftoff remove <agent-slug> [--purge-local]. Use liftoff offboard to review servers.");
      }
      const res = removeFleetAgent(slugArg, {
        cwd: process.cwd(),
        decommissionCloud: values.cloud ?? false,
        purgeLocal: values["purge-local"] ?? false,
      });
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case "agents": {
      const sub = (positionals[1] ?? "list").toLowerCase();
      if (sub === "list") {
        const fleet = listFleetAgents({
          cwd: process.cwd(),
          includeCwd: true,
          probeLive: values.live ?? false,
        });
        const team = loadTeamSpec(process.cwd());
        if (values.json) {
          console.log(JSON.stringify({ ...fleet, teamRoles: team.implementers }, null, 2));
        } else {
          console.log("=== LiftOff Agent Fleet ===\n");
          for (const ag of fleet.agents) {
            const state = ag.runtime.state.toUpperCase();
            console.log(
              `• [${state}] ${ag.name} (${ag.slug}) - ${ag.cli}/${ag.mode} • ${ag.schedule} • $${ag.effectiveMonthlyUsd.toFixed(2)}/mo (${ag.hostSummary})\n  ${ag.repoDir}\n  ${describeRunStatus(ag.runtime)}`,
            );
          }
          console.log(
            `\nEstimated fleet hosting: $${fleet.costReport.totalMonthlyUsd.toFixed(2)}/mo plus usage and model fees`,
          );
          console.log("\nSpecialist Team Sub-Agents (in current agent/team.json):");
          for (const [role, rSpec] of Object.entries(team.implementers)) {
            console.log(
              `  - [${rSpec.enabled === false ? "PAUSED" : "ACTIVE"}] ${role} (cli=${rSpec.cli}, sandbox=${rSpec.sandbox ?? "read-only"})`,
            );
          }
        }
        break;
      }
      if (sub === "add") {
        const nameArg = positionals.slice(2).join(" ").trim();
        if (!nameArg) {
          throw new Error(
            'Usage: liftoff agents add "<Agent Name>" [--cli claude|codex|gemini] [--schedule "..."] [--share-host]',
          );
        }
        const added = addFleetAgent({
          name: nameArg,
          destDir: values.dest,
          cli: values.cli as CliProvider | undefined,
          mode: values.mode as AgentExecutionMode | undefined,
          schedule: values.schedule,
          timezone: values.timezone,
          shareHostFromDir: values["share-host"] ? process.cwd() : undefined,
        });
        const updatedFleet = listFleetAgents({ cwd: process.cwd(), includeCwd: true });
        const capacityAlerts = updatedFleet.costReport.hostCapacityAssessments.filter(
          (h) => h.status !== "healthy",
        );
        console.log(
          JSON.stringify(
            {
              ...added,
              capacitySafetyAlerts: capacityAlerts,
            },
            null,
            2,
          ),
        );
        break;
      }
      if (sub === "link-peer") {
        const peerSlug = positionals[2];
        const peerUrl = positionals[3] ?? values.target;
        if (!peerSlug || !peerUrl) {
          throw new Error(
            "Usage: liftoff agents link-peer <peer-slug> <https://peer-host> [--platform render|railway|digitalocean|fly|gcp]",
          );
        }
        const peer = upsertPeerAgent(process.cwd(), {
          slug: peerSlug,
          name: peerSlug,
          url: peerUrl,
          platform: values.platform ?? "remote",
        });
        const connCfg = loadConnectorsConfig(process.cwd());
        if (!connCfg.sources.some((s) => s.type === "agent-peer" && s.peerUrl === peer.url)) {
          connCfg.sources.push({
            id: `peer-${peer.slug}`,
            type: "agent-peer",
            peerUrl: peer.url,
          });
          saveConnectorsConfig(process.cwd(), connCfg);
        }
        console.log(JSON.stringify({ linkedPeer: peer }, null, 2));
        break;
      }
      if (sub === "unlink-peer") {
        const peerSlug = positionals[2];
        if (!peerSlug) {
          throw new Error("Usage: liftoff agents unlink-peer <peer-slug>");
        }
        const removed = removePeerAgent(process.cwd(), peerSlug);
        const connCfg = loadConnectorsConfig(process.cwd());
        connCfg.sources = connCfg.sources.filter((s) => s.id !== `peer-${peerSlug}`);
        saveConnectorsConfig(process.cwd(), connCfg);
        console.log(JSON.stringify({ unlinked: peerSlug, removed }, null, 2));
        break;
      }
      if (sub === "peers") {
        console.log(JSON.stringify(loadPeersConfig(process.cwd()), null, 2));
        break;
      }
      if (sub === "dispatch-peer") {
        const peerUrl = positionals[2];
        const subject = positionals[3] ?? "Cross-agent handoff";
        const summary = positionals.slice(4).join(" ").trim() || subject;
        if (!peerUrl) {
          throw new Error(
            'Usage: liftoff agents dispatch-peer <https://peer-host> "<Subject>" "<Summary>" [--force]',
          );
        }
        const config = loadConfig(overrides);
        const secret = resolveMeshSecret(values["auth-env"]);
        if (!secret) {
          throw new Error("Set AGENT_MESH_SECRET before dispatching to a remote peer.");
        }
        const ack = await dispatchToPeerAgent({
          fromSlug: config.slug,
          peerUrl,
          secret,
          subject,
          summary,
          triggerImmediateRun: values.force ?? false,
        });
        console.log(JSON.stringify(ack, null, 2));
        break;
      }
      if (sub === "pause" || sub === "resume") {
        const res = setAgentPausedState(positionals[2], sub === "pause", {
          cwd: process.cwd(),
          applyCloud: !(values["local-only"] ?? false),
          stopGcpVm: !(values["keep-vm"] ?? false),
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      if (sub === "remove") {
        const targetSlug = positionals[2];
        if (!targetSlug) {
          throw new Error("Usage: liftoff agents remove <agent-slug> [--purge-local]. Use liftoff offboard to review servers.");
        }
        const res = removeFleetAgent(targetSlug, {
          cwd: process.cwd(),
          decommissionCloud: values.cloud ?? false,
          purgeLocal: values["purge-local"] ?? false,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      if (sub === "add-role") {
        const roleName = positionals[2];
        if (!roleName) {
          throw new Error(
            "Usage: liftoff agents add-role <role-name> [--cli claude|codex|gemini|inherit] [--sandbox read-only|workspace-write] [--instructions '...']",
          );
        }
        const res = addTeamRole(process.cwd(), {
          roleName,
          cli: (values.cli as RoleCliSetting | undefined) ?? "inherit",
          sandbox: (values.sandbox as SandboxMode | undefined) ?? "read-only",
          instructions: values.instructions,
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      if (sub === "pause-role" || sub === "resume-role") {
        const roleName = positionals[2];
        if (!roleName) {
          throw new Error(`Usage: liftoff agents ${sub} <role-name>`);
        }
        const updatedSpec = setTeamRolePaused(process.cwd(), roleName, sub === "pause-role");
        console.log(
          JSON.stringify(
            { role: roleName, enabled: updatedSpec.implementers[roleName.toLowerCase()]?.enabled },
            null,
            2,
          ),
        );
        break;
      }
      if (sub === "remove-role") {
        const roleName = positionals[2];
        if (!roleName) {
          throw new Error("Usage: liftoff agents remove-role <role-name>");
        }
        const updatedSpec = removeTeamRole(process.cwd(), roleName);
        console.log(
          JSON.stringify({ removed: roleName, remainingRoles: Object.keys(updatedSpec.implementers) }, null, 2),
        );
        break;
      }
      throw new Error(
        `Unknown agents subcommand "${sub}". Expected: list | add | pause | resume | remove | add-role | pause-role | resume-role | remove-role`,
      );
    }
    case "lockdown":
    case "unlock": {
      const engaged = command === "lockdown";
      const res = setEmergencyLockdownState({
        repoDir: process.cwd(),
        engaged,
        actor: process.env.USER ?? "cli",
        reason: values.reason,
      });
      if (values.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          engaged
            ? `[LOCKDOWN ENGAGED] Scheduled runs and outbound staged actions are frozen (${res.configPath}). Run 'liftoff unlock' to resume.`
            : `[UNLOCKED] Cleared AGENT_LOCKDOWN in ${res.configPath}. Run 'liftoff resume' when ready to restart scheduled runs.`,
        );
      }
      break;
    }
    case "db-sync": {
      if (values.engine) {
        overrides.EXTERNAL_DB_ENGINE = values.engine;
      }
      const config = loadConfig(overrides);
      if (config.database.externalEngine === "none") {
        throw new Error(
          "Set EXTERNAL_DB_ENGINE (or pass --engine postgres|turso|mysql|cosmosdb|mongodb|dynamodb|redis|qdrant|mem0) to mirror agent.db into an external persistence store.",
        );
      }
      const dbPath = path.join(config.dataDir, "agent.db");
      const db = new AgentDatabase(dbPath);
      try {
        const runLimit = Math.max(1, Number.parseInt(values.limit ?? "100", 10) || 100);
        const runs = db.listRuns(runLimit);
        const allItems: AgentItemRecord[] = [];
        for (const r of runs) {
          allItems.push(...db.queryItems({ runId: r.runId }));
        }
        const annotations = db.listAnnotations(undefined, undefined, 500);
        const learnedRules = db.listLearnedRules(undefined, 500);
        const result = await syncSnapshotToExternalDb({
          config,
          runs,
          items: allItems,
          annotations,
          learnedRules,
          dryRun: values["dry-run"] ?? false,
        });
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(
            `[${result.dryRun ? "DRY RUN" : "SYNCED"}] ${result.engine} (${result.endpointSummary ?? "external"}): ${result.runsSynced} run(s), ${result.itemsSynced} item(s), ${result.annotationsSynced} annotation(s), ${result.rulesSynced} rule(s) across ${result.statementCount} statements.`,
          );
          if (result.sqlPreview) {
            console.log(result.sqlPreview);
          }
        }
      } finally {
        db.close();
      }
      break;
    }
    case "run": {
      const config = loadConfig(overrides);
      const res = await runAgentPipeline({
        config,
        dryRun: values["dry-run"] ?? false,
        force: values.force ?? false,
      });
      console.log(
        JSON.stringify(
          {
            runId: res.runId,
            status: values["dry-run"] && res.status === "completed" ? "dry_run" : res.status,
            dryRun: values["dry-run"] ?? false,
            itemsTotal: res.itemsTotal,
            itemsActionRequired: res.itemsActionRequired,
            cacheHits: res.cacheHits,
            evaluatedCount: res.evaluatedCount,
            retriedCount: res.retriedCount,
            publishedDbVersion: res.publishedDbVersion ?? null,
            delivery: res.delivery ?? null,
            runDir: res.runDir,
          },
          null,
          2,
        ),
      );
      if (res.status !== "completed") {
        process.exitCode = 3;
      }
      break;
    }
    case "serve": {
      const config = loadConfig(overrides);
      const running = await startUiServer({ config });
      console.log(
        `${config.name} UI & API listening on http://127.0.0.1:${running.port} (storage=${config.storage.backend}, auth=${config.ui.authMode})`,
      );
      const shutdown = () => {
        void running.close().finally(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      break;
    }
    case "trigger": {
      const config = loadConfig(overrides);
      await queueRun(config);
      break;
    }
    case "watch-trigger": {
      const intervalSecs = Number.parseInt(values["interval-secs"] ?? "10", 10) || 10;
      await cmdWatchTrigger(overrides, intervalSecs, { once: values.once ?? false });
      break;
    }
    case "daemon": {
      const intervalSecs = Number.parseInt(values["interval-secs"] ?? "10", 10) || 10;
      await cmdDaemon(overrides, {
        intervalSecs,
        once: values.once ?? false,
        json: values.json ?? false,
      });
      break;
    }
    default: {
      console.error(formatUnknownCommandMessage(rawPositionals[0] ?? command));
      process.exitCode = 1;
    }
  }
}

export { main };

const invokedScript = process.argv[1];
const isDirectEntry =
  Boolean(invokedScript) &&
  fs.existsSync(invokedScript!) &&
  pathToFileURL(fs.realpathSync(invokedScript!)).href === import.meta.url;

if (isDirectEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
