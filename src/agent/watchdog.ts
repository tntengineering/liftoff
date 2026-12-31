import fs from "node:fs";
import path from "node:path";
import { formatAccountTarget } from "../cli-runner/accounts.ts";
import type { SubscriptionCliExecutor } from "../cli-runner/executor.ts";
import type { CliFailoverEvent } from "../cli-runner/failover.ts";
import type { AgentConfig, CliProvider } from "../config.ts";
import { scrubSecrets } from "../security/redact.ts";
import { estimateAgentInfraCost } from "../onboarding/cost.ts";
import { issueSignedReauthLink } from "../onboarding/reauth-links.ts";
import {
  type CheckLiftoffUpdateOptions,
  checkHeadlessRuntimeUpdate,
  type LiftoffUpdateReport,
} from "../onboarding/update-checker.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";
import { AgentDatabase, type NotificationDeliveryReport } from "../storage/db.ts";
import { loadConnectorsConfig } from "./connectors.ts";
import { listUnresolvedDeliveries } from "./delivery.ts";
import { shouldHoldOutbound } from "./trust-dial.ts";

export type WatchdogIssueKind =
  | "notification_failed"
  | "subscription_auth_expired"
  | "connector_auth_failed"
  | "quota_exhausted"
  | "quota_paused_advisory"
  | "free_tier_upgrade_needed"
  | "runtime_update_available"
  | "stale_heartbeat"
  | "pipeline_exception";

export interface WatchdogIssue {
  kind: WatchdogIssueKind;
  severity: "info" | "warning" | "critical";
  summary: string;
  remediation: string;
  dedupeKey?: string;
  reauthUrl?: string;
  reauthSessionId?: string;
  reauthExpiresAt?: string;
}

function inferConnectorProviderFromSummary(summary: string, fallbackCli: CliProvider): string {
  const lower = summary.toLowerCase();
  for (const candidate of ["slack", "teams", "gmail", "outlook", "hubspot", "linear", "github"]) {
    if (lower.includes(candidate)) {
      return candidate;
    }
  }
  return fallbackCli;
}

/**
 * Enriches `subscription_auth_expired` and `connector_auth_failed` watchdog issues with a
 * 15-minute single-use browser renewal link alongside the CLI fallback remediation.
 */
export function attachReauthLinkToWatchdogIssue(
  issue: WatchdogIssue,
  dbPath: string,
  config: AgentConfig,
): WatchdogIssue {
  if (
    issue.kind !== "subscription_auth_expired" &&
    issue.kind !== "connector_auth_failed"
  ) {
    return issue;
  }
  if (issue.reauthUrl) {
    return issue;
  }

  try {
    const resolvedDbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
    const provider =
      issue.kind === "subscription_auth_expired"
        ? config.cli
        : inferConnectorProviderFromSummary(issue.summary, config.cli);
    const accountProfile =
      issue.kind === "subscription_auth_expired" ? config.accountProfile : undefined;
    const baseUrl =
      process.env.LIFTOFF_PUBLIC_URL?.trim() ||
      `http://127.0.0.1:${config.ui.port || 8080}`;
    const issued = issueSignedReauthLink({
      dbPath: resolvedDbPath,
      baseUrl,
      provider,
      accountProfile,
      ttlMinutes: 15,
      actor: "watchdog",
    });
    const scrubbedSummary = scrubSecrets(issue.summary);
    const scrubbedRemediation = scrubSecrets(issue.remediation);
    return {
      ...issue,
      summary: scrubbedSummary,
      remediation: `${scrubbedRemediation} | 1-tap browser renewal (valid 15m, no SSH): ${issued.url}`,
      reauthUrl: issued.url,
      reauthSessionId: issued.sessionId,
      reauthExpiresAt: issued.expiresAt,
    };
  } catch {
    return issue;
  }
}

export interface WatchdogStatusReport {
  agentSlug: string;
  agentName: string;
  state: "healthy" | "degraded" | "critical" | "paused";
  checkedAt: string;
  lastRunId?: string;
  lastRunFinishedAt?: string;
  hoursSinceLastRun?: number;
  cliChecks: Array<{
    cli: CliProvider;
    role: "primary" | "fallback";
    authenticated: boolean;
    detail: string;
    loginHint: string;
  }>;
  issues: WatchdogIssue[];
  runtimeUpdate?: {
    currentVersion: string;
    latestVersion: string;
    checkedAt: string;
    upgradeCommand: string;
  };
  lastAlertSentAt?: Record<string, string>;
}

function buildRuntimeUpdateWatchdogIssue(report: LiftoffUpdateReport): {
  issue: WatchdogIssue;
  metadata: NonNullable<WatchdogStatusReport["runtimeUpdate"]>;
} | null {
  if (!report.updateAvailable || !report.latestVersion) return null;
  const upgradeCommand = report.vmUpgradeCommand ? "liftoff upgrade --vm" : report.localUpgradeCommand;
  return {
    issue: {
      kind: "runtime_update_available",
      severity: "info",
      dedupeKey: `runtime_update_available:${report.latestVersion}`,
      summary: `LiftOff ${report.latestVersion} is available (currently running ${report.currentVersion}).`,
      remediation: `Upgrade when ready via '${upgradeCommand}' (release notes: ${report.releaseNotesUrl}).`,
    },
    metadata: {
      currentVersion: report.currentVersion,
      latestVersion: report.latestVersion,
      checkedAt: report.checkedAt,
      upgradeCommand,
    },
  };
}

export function classifyPipelineErrorToIssue(
  err: unknown,
  config: AgentConfig,
): WatchdogIssue {
  const rawMsg = scrubSecrets(err instanceof Error ? err.message : String(err));
  const lower = rawMsg.toLowerCase();

  if (
    lower.includes("subscription cli") ||
    lower.includes("not authenticated") ||
    lower.includes("not logged in") ||
    lower.includes("oauth")
  ) {
    return {
      kind: "subscription_auth_expired",
      severity: "critical",
      summary: `AI subscription login expired or missing for "${config.cli}": ${rawMsg.slice(0, 180)}`,
      remediation: `Run './deploy/connect-subscription.sh --switch --cli ${config.cli}' (or type /switch-account) to refresh your browser session.`,
    };
  }

  if (lower.includes("http 401") || lower.includes("http 403") || lower.includes("requires ")) {
    return {
      kind: "connector_auth_failed",
      severity: "critical",
      summary: `External connector authentication failed: ${rawMsg.slice(0, 180)}`,
      remediation: "Rotate or add the expired API token via '/secrets' (or 'npm run agent:cloud -- add-secret <ENV_NAME>').",
    };
  }

  if (
    lower.includes("rate limit") ||
    lower.includes("quota") ||
    lower.includes("usage limit") ||
    lower.includes("limit reached") ||
    lower.includes("out of credits") ||
    lower.includes("insufficient credits") ||
    lower.includes("429")
  ) {
    const activeLabel = formatAccountTarget({
      cli: config.cli,
      accountProfile: config.accountProfile,
    });
    const configuredChain = config.fallbackTargets.map((t) => formatAccountTarget(t));
    if (config.quotaPolicy === "pause") {
      const nextAccount = configuredChain[0];
      return {
        kind: "quota_paused_advisory",
        severity: "warning",
        summary: nextAccount
          ? `Account "${activeLabel}" ran out of usage/credits. Agent paused with mid-task checkpoint saved; next configured backup is "${nextAccount}"${configuredChain.length > 1 ? ` (then ${configuredChain.slice(1).join(" -> ")})` : ""}.`
          : `Account "${activeLabel}" ran out of usage/credits. Agent paused with mid-task checkpoint saved so zero work is lost.`,
        remediation: nextAccount
          ? `Click "Switch to ${nextAccount} & Resume" in /agents, or run 'liftoff switch-account --next --resume' (set AGENT_QUOTA_POLICY="automatic" to cascade without pausing).`
          : `Switch to another account or model and resume: 'liftoff switch-account <codex:seat2|claude|gemini|ollama> --resume'.`,
      };
    }
    return {
      kind: "quota_exhausted",
      severity: "critical",
      summary:
        configuredChain.length > 0
          ? `All configured accounts (${[activeLabel, ...configuredChain].join(" -> ")}) exhausted their usage/credits: ${rawMsg.slice(0, 140)}`
          : `Subscription usage/credit limit hit on "${activeLabel}" with no backup accounts configured: ${rawMsg.slice(0, 140)}`,
      remediation:
        configuredChain.length > 0
          ? "Mid-task checkpoint is saved in CONTINUATION.md. Add or switch to a fresh account via 'liftoff switch-account <target> --resume'."
          : 'Add 2-4 backup accounts in AGENT_FALLBACK_CLIS="codex:seat2,codex:seat3,claude,ollama" or switch now via \'liftoff switch-account <target> --resume\'.',
    };
  }

  return {
    kind: "pipeline_exception",
    severity: "critical",
    summary: `Scheduled run failed: ${rawMsg.slice(0, 200)}`,
    remediation: "Inspect logs with '/status' or 'npm run agent:cloud -- logs'.",
  };
}

async function readPreviousWatchdogStatus(
  storage: StorageAdapter,
): Promise<WatchdogStatusReport | null> {
  if (storage.kind === "none") return null;
  try {
    const obj = await storage.getObject(STORAGE_KEYS.watchdogStatus);
    if (!obj) return null;
    return JSON.parse(obj.data.toString("utf8")) as WatchdogStatusReport;
  } catch {
    return null;
  }
}

function isVerifiedSignedReauthUrl(candidate: string | undefined): candidate is string {
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (!/\/reauth\/reauth-[0-9a-f]{8,64}$/i.test(parsed.pathname)) return false;
    const nonce = parsed.searchParams.get("nonce") ?? "";
    const sig = parsed.searchParams.get("sig") ?? "";
    const paramKeys = [...parsed.searchParams.keys()];
    return (
      paramKeys.every((k) => k === "nonce" || k === "sig") &&
      /^[0-9a-f]{16,128}$/i.test(nonce) &&
      /^[0-9a-f]{64}$/i.test(sig)
    );
  } catch {
    return false;
  }
}

function scrubIssuePreservingSignedReauthUrl(issue: WatchdogIssue): WatchdogIssue {
  const validReauthUrl = isVerifiedSignedReauthUrl(issue.reauthUrl) ? issue.reauthUrl : undefined;
  const placeholder = "__LIFTOFF_SIGNED_REAUTH_LINK_PLACEHOLDER__";
  const rawRemediation = validReauthUrl
    ? issue.remediation.split(validReauthUrl).join(placeholder)
    : issue.remediation;
  const scrubbedRemediation = validReauthUrl
    ? scrubSecrets(rawRemediation).split(placeholder).join(validReauthUrl)
    : scrubSecrets(issue.remediation);
  return {
    ...issue,
    summary: scrubSecrets(issue.summary),
    remediation: scrubbedRemediation,
    ...(validReauthUrl ? { reauthUrl: validReauthUrl } : {}),
  };
}

async function dispatchWatchdogAlert(opts: {
  config: AgentConfig;
  storage: StorageAdapter;
  issues: WatchdogIssue[];
  prevAlertMap?: Record<string, string>;
}): Promise<Record<string, string>> {
  const { config, issues } = opts;
  const alertMap: Record<string, string> = { ...opts.prevAlertMap };
  if (!config.watchdog.enabled || issues.length === 0) {
    return alertMap;
  }
  if (await shouldHoldOutbound({
    repoDir: config.repoDir, dbPath: path.join(config.dataDir, "agent.db"), storage: opts.storage, trustMode: config.trustMode,
  })) return alertMap;

  const nowMs = Date.now();
  const cooldownMs = config.watchdog.alertCooldownMinutes * 60_000;
  const unsentIssues = issues.filter((iss) => {
    const mapKey = iss.dedupeKey ?? iss.kind;
    const prevIso = alertMap[mapKey];
    if (iss.kind === "runtime_update_available") {
      return !prevIso;
    }
    if (!prevIso || cooldownMs <= 0) return true;
    const elapsed = nowMs - Date.parse(prevIso);
    return !Number.isFinite(elapsed) || elapsed >= cooldownMs;
  });

  if (unsentIssues.length === 0) {
    return alertMap;
  }

  const sanitizedIssues = unsentIssues.map((iss) => scrubIssuePreservingSignedReauthUrl(iss));
  const infoOnly = sanitizedIssues.every((iss) => iss.severity === "info");
  const headerLabel = infoOnly ? "Runtime Update" : "Watchdog Alert";
  const safeAgentHeader = scrubSecrets(`*[${headerLabel}] ${config.name} (${config.slug})*`);
  const textLines = [
    safeAgentHeader,
    ...sanitizedIssues.map(
      (i) => `• *[${i.severity.toUpperCase()}]* ${i.summary}\n  _Fix:_ ${i.remediation}`,
    ),
  ];
  const alertText = textLines.join("\n");

  const targets: Array<{ kind: "slack" | "teams" | "webhook"; url: string }> = [];
  if (config.watchdog.alertWebhookUrl) {
    targets.push({ kind: "webhook", url: config.watchdog.alertWebhookUrl });
  }

  const connCfg = loadConnectorsConfig(config.repoDir);
  for (const sink of connCfg.notifications) {
    if (sink.enabled === false) continue;
    if (sink.type === "slack-webhook") {
      const u = (process.env[sink.webhookEnvVar ?? "SLACK_WEBHOOK_URL"] ?? "").trim();
      if (u) targets.push({ kind: "slack", url: u });
    } else if (sink.type === "teams-webhook") {
      const u = (process.env[sink.webhookEnvVar ?? "TEAMS_WEBHOOK_URL"] ?? "").trim();
      if (u) targets.push({ kind: "teams", url: u });
    } else if (sink.type === "webhook") {
      const u = (sink.url ?? (sink.urlEnvVar ? process.env[sink.urlEnvVar] : "") ?? "").trim();
      if (u) targets.push({ kind: "webhook", url: u });
    }
  }

  let deliveredAny = false;
  for (const tgt of targets) {
    try {
      const body =
        tgt.kind === "slack"
          ? { text: alertText }
          : tgt.kind === "teams"
            ? {
                "@type": "MessageCard",
                "@context": "http://schema.org/extensions",
                themeColor: infoOnly ? "2563EB" : "E11D48",
                title: `${headerLabel}: ${config.name}`,
                text: alertText.replace(/\n/g, "<br/>"),
              }
            : {
                event: "liftoff.watchdog_alert",
                agent: { slug: config.slug, name: config.name },
                checkedAt: new Date(nowMs).toISOString(),
                text: alertText,
                issues: sanitizedIssues,
              };
      const resp = await fetch(tgt.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000),
      });
      if (resp.ok) deliveredAny = true;
    } catch {
      // Best-effort alert delivery
    }
  }

  if (deliveredAny) {
    const nowIso = new Date(nowMs).toISOString();
    for (const iss of unsentIssues) {
      alertMap[iss.dedupeKey ?? iss.kind] = nowIso;
    }
  }

  return alertMap;
}

/**
 * Records a successful (or fallback-rescued) pipeline run in Watchdog telemetry and pings any
 * configured external dead-man's-switch URL (`HEARTBEAT_PING_URL`).
 */
export async function recordWatchdogRunSuccess(opts: {
  delivery?: NotificationDeliveryReport;
  shadowRun?: boolean;
  config: AgentConfig;
  storage: StorageAdapter;
  runId: string;
  finishedAt: string;
  failoverEvents?: readonly CliFailoverEvent[];
  runtimeUpdateReport?: LiftoffUpdateReport;
  updateCheckOptions?: CheckLiftoffUpdateOptions;
}): Promise<void> {
  const { config, storage, runId, finishedAt, failoverEvents = [] } = opts;
  const prev = await readPreviousWatchdogStatus(storage);
  const issues: WatchdogIssue[] = [];
  let runtimeUpdate: WatchdogStatusReport["runtimeUpdate"];

  if (config.watchdog.updateAlerts !== false) {
    const resolvedUpdate =
      opts.runtimeUpdateReport ??
      (await checkHeadlessRuntimeUpdate({
        repoDir: config.repoDir,
        ...opts.updateCheckOptions,
      }));
    const builtUpdate = resolvedUpdate ? buildRuntimeUpdateWatchdogIssue(resolvedUpdate) : null;
    if (builtUpdate) {
      issues.push(builtUpdate.issue);
      runtimeUpdate = builtUpdate.metadata;
    }
  }

  if (failoverEvents.length > 0) {
    const hopLabels: string[] = [];
    for (let i = 0; i < failoverEvents.length; i++) {
      const ev = failoverEvents[i]!;
      const fromLbl = formatAccountTarget({
        cli: ev.fromCli,
        accountProfile: ev.fromAccountProfile,
      });
      const toLbl = formatAccountTarget({
        cli: ev.toCli,
        accountProfile: ev.toAccountProfile,
      });
      if (i === 0) hopLabels.push(fromLbl);
      hopLabels.push(toLbl);
    }
    const finalTarget = hopLabels[hopLabels.length - 1] ?? config.cli;
    issues.push({
      kind: "quota_exhausted",
      severity: "warning",
      summary: `Usage limit reached: automatically cascaded (${hopLabels.join(" -> ")}) across ${failoverEvents.length} hop(s) and completed run ${runId} on "${finalTarget}" without losing context.`,
      remediation: `Optional: refresh exhausted primary account or rotate order in /agents (AGENT_FALLBACK_CLIS).`,
    });
  }

  const lastAlertSentAt =
    issues.length > 0 && !opts.shadowRun
      ? await dispatchWatchdogAlert({
          config,
          storage,
          issues,
          prevAlertMap: prev?.lastAlertSentAt,
        })
      : prev?.lastAlertSentAt;

  if (opts.delivery?.failed || opts.delivery?.unknown) {
    issues.push({
      kind: "notification_failed",
      severity: "warning",
      summary: opts.delivery.summary,
      remediation: "Run liftoff delivery list. Verify unconfirmed requests with the destination before retrying.",
    });
  }
  const hasOperationalIssue = issues.some(
    (iss) => iss.severity === "critical" || iss.severity === "warning",
  );
  const status: WatchdogStatusReport = {
    agentSlug: config.slug,
    agentName: config.name,
    state: hasOperationalIssue ? "degraded" : "healthy",
    checkedAt: finishedAt,
    lastRunId: runId,
    lastRunFinishedAt: finishedAt,
    hoursSinceLastRun: 0,
    cliChecks: [],
    issues,
    ...(runtimeUpdate ? { runtimeUpdate } : {}),
    lastAlertSentAt,
  };

  if (storage.kind !== "none") {
    await storage.putObject(STORAGE_KEYS.watchdogStatus, JSON.stringify(status, null, 2), {
      contentType: "application/json",
    });
  }

  if (config.watchdog.heartbeatPingUrl && !opts.shadowRun && !await shouldHoldOutbound({
    repoDir: config.repoDir, dbPath: path.join(config.dataDir, "agent.db"), storage, trustMode: config.trustMode,
  })) {
    try {
      await fetch(config.watchdog.heartbeatPingUrl, {
        method: "GET",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Non-fatal external heartbeat ping
    }
  }
}

/**
 * Records an immediate pipeline failure in Watchdog telemetry and dispatches alerts.
 */
export async function recordWatchdogRunFailure(opts: {
  shadowRun?: boolean;
  config: AgentConfig;
  storage: StorageAdapter;
  err: unknown;
}): Promise<WatchdogStatusReport> {
  const { config, storage, err } = opts;
  const prev = await readPreviousWatchdogStatus(storage);
  const rawIssue = classifyPipelineErrorToIssue(err, config);
  const issue = attachReauthLinkToWatchdogIssue(
    rawIssue,
    path.join(config.dataDir, "agent.db"),
    config,
  );
  const lastAlertSentAt = opts.shadowRun ? prev?.lastAlertSentAt : await dispatchWatchdogAlert({
    config,
    storage,
    issues: [issue],
    prevAlertMap: prev?.lastAlertSentAt,
  });

  const report: WatchdogStatusReport = {
    agentSlug: config.slug,
    agentName: config.name,
    state: issue.severity === "critical" ? "critical" : "degraded",
    checkedAt: new Date().toISOString(),
    lastRunId: prev?.lastRunId,
    lastRunFinishedAt: prev?.lastRunFinishedAt,
    cliChecks: [],
    issues: [issue],
    lastAlertSentAt,
  };

  if (storage.kind !== "none") {
    await storage.putObject(STORAGE_KEYS.watchdogStatus, JSON.stringify(report, null, 2), {
      contentType: "application/json",
    });
  }

  return report;
}

/**
 * Standalone Silent-Failure Heartbeat & Token-Expiry Watchdog check (`liftoff watchdog` / `/api/watchdog`):
 * 1. Verifies primary + fallback CLI OAuth tokens haven't silently expired.
 * 2. Verifies the most recent scheduled run completed within `WATCHDOG_MAX_STALE_HOURS`.
 * 3. Sends deduplicated Slack/Teams/Webhook alerts if any check is unhealthy.
 */
export async function runWatchdogHealthCheck(opts: {
  config: AgentConfig;
  storage: StorageAdapter;
  executor: SubscriptionCliExecutor;
  now?: Date;
  updateCheckOptions?: CheckLiftoffUpdateOptions;
}): Promise<WatchdogStatusReport> {
  const { config, storage, executor } = opts;
  const now = opts.now ?? new Date();
  const prev = await readPreviousWatchdogStatus(storage);

  if (config.paused) {
    return {
      agentSlug: config.slug,
      agentName: config.name,
      state: "paused",
      checkedAt: now.toISOString(),
      cliChecks: [],
      issues: [],
      lastAlertSentAt: prev?.lastAlertSentAt,
    };
  }

  const cliChecks: WatchdogStatusReport["cliChecks"] = [];
  const primaryAuth = await executor.checkAuthStatus(config.cli);
  cliChecks.push({
    cli: config.cli,
    role: "primary",
    authenticated: primaryAuth.authenticated,
    detail: primaryAuth.detail,
    loginHint: primaryAuth.loginHint,
  });

  for (const fb of config.fallbackClis) {
    const fbAuth = await executor.checkAuthStatus(fb);
    cliChecks.push({
      cli: fb,
      role: "fallback",
      authenticated: fbAuth.authenticated,
      detail: fbAuth.detail,
      loginHint: fbAuth.loginHint,
    });
  }

  const issues: WatchdogIssue[] = [];
  const anyFallbackReady = cliChecks.some((c) => c.role === "fallback" && c.authenticated);

  if (!primaryAuth.authenticated) {
    issues.push({
      kind: "subscription_auth_expired",
      severity: anyFallbackReady ? "warning" : "critical",
      summary: anyFallbackReady
        ? `Primary CLI "${config.cli}" token is unauthenticated (${primaryAuth.detail}), though fallback CLI is ready.`
        : `Primary CLI "${config.cli}" token is unauthenticated (${primaryAuth.detail}) and no fallback CLI is ready.`,
      remediation: primaryAuth.loginHint,
    });
  }

  // Inspect latest completed run timestamp in local SQLite or remote pipeline status
  let lastRunId: string | undefined = prev?.lastRunId;
  let lastRunFinishedAt: string | undefined = prev?.lastRunFinishedAt;

  const dbPath = path.join(config.dataDir, "agent.db");
  for (let idx = 0; idx < issues.length; idx += 1) {
    issues[idx] = attachReauthLinkToWatchdogIssue(issues[idx]!, dbPath, config);
  }
  if (fs.existsSync(dbPath)) {
    const db = new AgentDatabase(dbPath, { readOnly: true });
    try {
      const latest = db.getRun();
      if (latest?.finishedAt) {
        lastRunId = latest.runId;
        lastRunFinishedAt = latest.finishedAt;
      }
    } finally {
      db.close();
    }
  }

  let hoursSinceLastRun: number | undefined;
  if (lastRunFinishedAt) {
    const elapsedMs = now.getTime() - Date.parse(lastRunFinishedAt);
    if (Number.isFinite(elapsedMs) && elapsedMs >= 0) {
      hoursSinceLastRun = Math.round((elapsedMs / 3_600_000) * 100) / 100;
      if (hoursSinceLastRun > config.watchdog.maxStaleHours) {
        issues.push({
          kind: "stale_heartbeat",
          severity: "critical",
          summary: `Silent schedule miss detected: last run (${lastRunId ?? "unknown"}) finished ${hoursSinceLastRun}h ago (threshold: ${config.watchdog.maxStaleHours}h).`,
          remediation:
            "Check runner VM status with '/status' or restart the timer via 'liftoff cloud run-now'.",
        });
      }
    }
  }

  // Alert (without silently auto-scaling into paid compute) when a $0.00/mo free container/VM hits memory ceiling.
  try {
    const costRep = estimateAgentInfraCost(config.repoDir);
    if (costRep.capacity.freeTierUpgradeRequired && costRep.capacity.recommendedUpgrade) {
      const up = costRep.capacity.recommendedUpgrade;
      issues.push({
        kind: "free_tier_upgrade_needed",
        severity: costRep.capacity.status === "upgrade_recommended" ? "critical" : "warning",
        summary: `Host (${costRep.hostSummary}) reached ${costRep.capacity.utilizationPercent}% estimated RAM (${costRep.capacity.estimatedPeakRamMb} MB / ${costRep.capacity.totalRamMb} MB). Paid auto-resize is blocked until you approve.`,
        remediation: `Approve resize to ${up.nextTierLabel} (+$${up.monthlyDeltaUsd.toFixed(2)}/mo): liftoff deploy -c ${costRep.platform === "lightsail" ? "aws" : costRep.platform} --machine ${up.nextTierId} --allow-paid`,
      });
    }
  } catch {
    // Capacity probe is advisory during watchdog run
  }

  let runtimeUpdate: WatchdogStatusReport["runtimeUpdate"];
  if (config.watchdog.updateAlerts !== false) {
    const resolvedUpdate = await checkHeadlessRuntimeUpdate({
      repoDir: config.repoDir,
      ...opts.updateCheckOptions,
    });
    const builtUpdate = resolvedUpdate ? buildRuntimeUpdateWatchdogIssue(resolvedUpdate) : null;
    if (builtUpdate) {
      issues.push(builtUpdate.issue);
      runtimeUpdate = builtUpdate.metadata;
    }
  }

  const lastAlertSentAt = await dispatchWatchdogAlert({
    config,
    storage,
    issues,
    prevAlertMap: prev?.lastAlertSentAt,
  });

  try {
    const unresolved = await listUnresolvedDeliveries(config, storage);
    if (unresolved.length) {
      issues.push({
        kind: "notification_failed",
        severity: "warning",
        summary: `Notification delivery needs review for ${unresolved.length} run(s).`,
        remediation: "Run liftoff delivery list. Verify unconfirmed requests with the destination before retrying.",
      });
    }
  } catch {
    issues.push({
      kind: "notification_failed",
      severity: "warning",
      summary: "Cannot read the notification history.",
      remediation: "Verify access to the agent storage before retrying.",
    });
  }
  const hasCritical = issues.some((i) => i.severity === "critical");
  const hasWarning = issues.some((i) => i.severity === "warning");
  const state: WatchdogStatusReport["state"] = hasCritical
    ? "critical"
    : hasWarning
      ? "degraded"
      : "healthy";

  const report: WatchdogStatusReport = {
    agentSlug: config.slug,
    agentName: config.name,
    state,
    checkedAt: now.toISOString(),
    lastRunId,
    lastRunFinishedAt,
    hoursSinceLastRun,
    cliChecks,
    issues,
    ...(runtimeUpdate ? { runtimeUpdate } : {}),
    lastAlertSentAt,
  };

  if (storage.kind !== "none") {
    await storage.putObject(STORAGE_KEYS.watchdogStatus, JSON.stringify(report, null, 2), {
      contentType: "application/json",
    });
  }

  return report;
}
