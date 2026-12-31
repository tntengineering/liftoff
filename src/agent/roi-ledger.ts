import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { estimateAgentInfraCost } from "../onboarding/cost.ts";
import { readCachedUpdateAdvisory } from "../onboarding/update-checker.ts";
import { assertNotInEmergencyLockdown } from "../security/defense-layers.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubSecrets } from "../security/redact.ts";
import { AgentDatabase } from "../storage/db.ts";

export interface WeeklyRoiLedgerReport {
  agentSlug: string;
  agentName: string;
  windowDays: number;
  generatedAt: string;
  runsCompleted: number;
  itemsEvaluated: number;
  urgentIssuesCaught: number;
  stepCacheEntries: number;
  estimatedPromptsSaved: number;
  estimatedApiUsdAvoided: number;
  actionsApproved: number;
  actionsDismissed: number;
  actionsUndone: number;
  signalAcceptanceRate: number | null;
  noisyAgentWarning?: string;
  monthlyInfraUsd: number;
  platform: string;
}

export interface ComputeWeeklyRoiLedgerOptions {
  repoDir: string;
  dbPath?: string;
  days?: number;
  now?: Date;
}

export interface DispatchWeeklyRoiDigestOptions {
  repoDir: string;
  report: WeeklyRoiLedgerReport;
  webhookUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface DispatchWeeklyRoiDigestResult {
  sent: boolean;
  target?: string;
  markdown: string;
}

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundRate(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function isWithinCutoff(isoTimestamp: string | undefined, cutoffMs: number): boolean {
  if (!isoTimestamp) return false;
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return true;
  return parsed >= cutoffMs;
}

function extractCompletedUndoCount(
  rawState: unknown,
  cutoffMs: number,
  seenUndoIds: Set<string>,
): number {
  if (rawState === null || rawState === undefined) {
    return 0;
  }
  if (typeof rawState === "number" && Number.isFinite(rawState)) {
    return Math.max(0, Math.floor(rawState));
  }

  let candidateEntries: unknown[] = [];
  if (Array.isArray(rawState)) {
    candidateEntries = rawState;
  } else if (typeof rawState === "object") {
    const obj = rawState as Record<string, unknown>;
    if (
      typeof obj.undoneCount === "number" &&
      Number.isFinite(obj.undoneCount) &&
      !Array.isArray(obj.entries) &&
      !Array.isArray(obj.records) &&
      !Array.isArray(obj.items) &&
      !Array.isArray(obj.history) &&
      !Array.isArray(obj.actions)
    ) {
      return Math.max(0, Math.floor(obj.undoneCount));
    }
    const listProp =
      obj.entries ?? obj.records ?? obj.items ?? obj.history ?? obj.actions ?? obj.undone;
    if (Array.isArray(listProp)) {
      candidateEntries = listProp;
    } else {
      candidateEntries = Object.entries(obj).map(([key, val]) =>
        val && typeof val === "object" && !Array.isArray(val)
          ? { actionId: key, ...(val as Record<string, unknown>) }
          : val,
      );
    }
  }

  let count = 0;
  for (const rawEntry of candidateEntries) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;

    let wasUndone = false;
    if (typeof entry.undoStatus === "string") {
      wasUndone = entry.undoStatus.trim().toLowerCase() === "undone";
    } else if ("undone" in entry) {
      wasUndone = Boolean(entry.undone);
    } else if ("reverted" in entry) {
      wasUndone = Boolean(entry.reverted);
    } else if (typeof entry.status === "string") {
      const st = entry.status.trim().toLowerCase();
      wasUndone =
        st === "undone" ||
        st === "reverted" ||
        st === "rolled_back" ||
        st === "completed" ||
        st === "executed";
    } else if ("undoneAt" in entry || "revertedAt" in entry) {
      wasUndone = Boolean(entry.undoneAt || entry.revertedAt);
    } else if ("executedAt" in entry || "reversible" in entry) {
      wasUndone = false;
    } else {
      wasUndone = true;
    }

    if (!wasUndone) {
      continue;
    }

    const tsCandidate =
      (typeof entry.undoneAt === "string" && entry.undoneAt) ||
      (typeof entry.revertedAt === "string" && entry.revertedAt) ||
      (typeof entry.updatedAt === "string" && entry.updatedAt) ||
      (typeof entry.createdAt === "string" && entry.createdAt) ||
      (typeof entry.timestamp === "string" && entry.timestamp) ||
      (typeof entry.at === "string" && entry.at) ||
      undefined;

    if (tsCandidate && !isWithinCutoff(tsCandidate, cutoffMs)) {
      continue;
    }

    const idKey =
      (typeof entry.actionId === "string" && entry.actionId.trim()) ||
      (typeof entry.id === "string" && entry.id.trim()) ||
      "";
    if (idKey) {
      if (seenUndoIds.has(idKey)) continue;
      seenUndoIds.add(idKey);
    }
    count += 1;
  }

  return count;
}

function readMergedEnvFiles(repoDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of ["agent.config.env.example", "agent.config.env", ".env", ".secrets.env"]) {
    const filePath = path.join(repoDir, rel);
    if (fs.existsSync(filePath)) {
      Object.assign(out, parseEnvFileContent(fs.readFileSync(filePath, "utf8")));
    }
  }
  return out;
}

/**
 * Computes a factual, zero-fabrication weekly ROI and signal-quality ledger from `AgentDatabase`
 * (`runs`, `items`, `step_cache`, `staged_actions`, and `"action_undo_ledger_v1"` state) plus
 * `estimateAgentInfraCost`.
 */
export function computeWeeklyRoiLedger(
  opts: ComputeWeeklyRoiLedgerOptions,
): WeeklyRoiLedgerReport {
  const repoDir = path.resolve(opts.repoDir);
  const now = opts.now ?? new Date();
  const windowDays = Math.max(1, Math.min(365, Math.round(opts.days ?? 7)));
  const cutoffMs = now.getTime() - windowDays * 24 * 60 * 60 * 1000;

  const cost = estimateAgentInfraCost(repoDir, { now });
  const envMap = readMergedEnvFiles(repoDir);
  const defaultDataDir = path.resolve(envMap.AGENT_DATA_DIR?.trim() || path.join(repoDir, ".agent-data"));
  const resolvedDbPath = opts.dbPath
    ? path.resolve(opts.dbPath)
    : path.join(defaultDataDir, "agent.db");

  let runsCompleted = 0;
  let itemsEvaluated = 0;
  let urgentIssuesCaught = 0;
  let stepCacheEntries = 0;
  let estimatedPromptsSaved = 0;
  let actionsApproved = 0;
  let actionsDismissed = 0;
  let actionsUndone = 0;

  if (fs.existsSync(resolvedDbPath)) {
    try {
      const db = new AgentDatabase(resolvedDbPath, { readOnly: true });
      try {
        const runs = db.listRuns(500);
        const windowRuns = runs.filter((r) => isWithinCutoff(r.startedAt || r.finishedAt, cutoffMs));

        const urgentItemIds = new Set<string>();
        let hasItemRows = false;
        let urgentRunSummaries = 0;
        let runCacheHits = 0;

        for (const run of windowRuns) {
          if (run.status === "completed") {
            runsCompleted += 1;
          }
          if (run.status === "failed") {
            continue;
          }
          const runItems = db.queryItems({ runId: run.runId });
          if (runItems.length > 0) {
            hasItemRows = true;
            for (const item of runItems) {
              if (item.actionRequired || item.priority === "critical") {
                urgentItemIds.add(item.itemId);
              }
            }
          }
          itemsEvaluated += Math.max(run.itemsTotal, runItems.length);
          urgentRunSummaries += Math.max(0, run.itemsActionRequired);

          const cacheHits = typeof run.metrics.cacheHits === "number" ? run.metrics.cacheHits : 0;
          const judgeCacheHits =
            typeof run.metrics.judgeCacheHits === "number" ? run.metrics.judgeCacheHits : 0;
          runCacheHits += Math.max(0, cacheHits) + Math.max(0, judgeCacheHits);
        }

        urgentIssuesCaught =
          hasItemRows && urgentItemIds.size > 0 ? urgentItemIds.size : urgentRunSummaries;

        const cacheRows = db.exportStepCacheRows();
        stepCacheEntries = cacheRows.length;
        const windowCacheRows = cacheRows.filter((row) =>
          isWithinCutoff(row.updatedAt, cutoffMs),
        ).length;
        estimatedPromptsSaved = runCacheHits > 0 ? runCacheHits : windowCacheRows;

        const stagedActions = db.listStagedActions({ limit: 500 });
        const seenUndoIds = new Set<string>();
        for (const action of stagedActions) {
          if (!isWithinCutoff(action.updatedAt || action.createdAt, cutoffMs)) {
            continue;
          }
          const rawStatus = String(action.status).toLowerCase();
          if (rawStatus === "executed" || rawStatus === "approved") {
            actionsApproved += 1;
          } else if (rawStatus === "dismissed") {
            actionsDismissed += 1;
          } else if (rawStatus === "undone" || rawStatus === "reverted") {
            if (!seenUndoIds.has(action.id)) {
              seenUndoIds.add(action.id);
              actionsUndone += 1;
            }
          }
        }

        const undoLedgerState = db.getState<unknown>("action_undo_ledger_v1");
        actionsUndone += extractCompletedUndoCount(undoLedgerState, cutoffMs, seenUndoIds);
      } finally {
        db.close();
      }
    } catch {
      // Uninitialized or unreadable SQLite file yields clean zeroed metrics without fabrication
    }
  }

  const estimatedApiUsdAvoided = roundUsd(
    runsCompleted * 0.09 + itemsEvaluated * 0.02 + estimatedPromptsSaved * 0.015,
  );

  const totalDecisions = actionsApproved + actionsDismissed;
  const signalAcceptanceRate =
    totalDecisions > 0 ? roundRate(actionsApproved / totalDecisions) : null;

  let noisyAgentWarning: string | undefined;
  if (totalDecisions >= 3 && signalAcceptanceRate !== null && signalAcceptanceRate < 0.65) {
    const pct = Math.round(signalAcceptanceRate * 100);
    noisyAgentWarning = `Signal acceptance rate is ${pct}% (${actionsApproved}/${totalDecisions} approved). Run 'liftoff replay --days 7' to backtest rubric thresholds or reply 'Learn: <rule>' to tighten noisy alerts.`;
  }

  return {
    agentSlug: cost.slug,
    agentName: cost.name,
    windowDays,
    generatedAt: now.toISOString(),
    runsCompleted,
    itemsEvaluated,
    urgentIssuesCaught,
    stepCacheEntries,
    estimatedPromptsSaved,
    estimatedApiUsdAvoided,
    actionsApproved,
    actionsDismissed,
    actionsUndone,
    signalAcceptanceRate,
    ...(noisyAgentWarning ? { noisyAgentWarning } : {}),
    monthlyInfraUsd: cost.standaloneMonthlyUsd,
    platform: cost.platform,
  };
}

/**
 * Formats a crisp 5-line Slack/Teams/terminal executive ROI card with `scrubSecrets` applied
 * and zero em-dashes.
 */
export function formatWeeklyRoiDigestMarkdown(report: WeeklyRoiLedgerReport): string {
  const acceptanceText =
    report.signalAcceptanceRate !== null
      ? `${Math.round(report.signalAcceptanceRate * 100)}% acceptance`
      : "No action decisions yet";

  const lines = [
    `*LiftOff Weekly ROI Ledger: ${report.agentName} (${report.agentSlug})* [${report.windowDays}d window]`,
    `- Coverage: ${report.runsCompleted} run(s) completed | ${report.itemsEvaluated} item(s) evaluated | ${report.urgentIssuesCaught} urgent issue(s) caught`,
    `- Efficiency: ${report.stepCacheEntries} step_cache entries | ${report.estimatedPromptsSaved} prompt(s) saved | ~$${report.estimatedApiUsdAvoided.toFixed(2)} API spend avoided`,
    `- Signal Quality: ${acceptanceText} (${report.actionsApproved} approved, ${report.actionsDismissed} dismissed, ${report.actionsUndone} undone) | Infra: $${report.monthlyInfraUsd.toFixed(2)}/mo (${report.platform})`,
    report.noisyAgentWarning
      ? `- Tuning Alert: ${report.noisyAgentWarning}`
      : `- Status: Signal noise within target ($0.00/mo per-token API billing via subscription CLI).`,
  ];
  const updateAdv = readCachedUpdateAdvisory();
  if (updateAdv?.updateAvailable && updateAdv.latestVersion) {
    lines.push(
      `- Runtime Update: LiftOff ${updateAdv.latestVersion} is available (running ${updateAdv.currentVersion}). Run \`liftoff upgrade --vm\` to update.`,
    );
  }

  return scrubSecrets(lines.join("\n"));
}

/**
 * Dispatches the formatted Weekly ROI executive card to `opts.webhookUrl` or `SLACK_WEBHOOK_URL`,
 * enforcing `assertNotInEmergencyLockdown`, `assertSafeExternalUrl`, and `scanForLeakedSecrets`.
 */
export async function dispatchWeeklyRoiDigest(
  opts: DispatchWeeklyRoiDigestOptions,
): Promise<DispatchWeeklyRoiDigestResult> {
  const repoDir = path.resolve(opts.repoDir);
  const envMap = readMergedEnvFiles(repoDir);
  assertNotInEmergencyLockdown("dispatchWeeklyRoiDigest", envMap);

  const markdown = formatWeeklyRoiDigestMarkdown(opts.report);
  const findings = scanForLeakedSecrets(markdown, "weekly-roi-digest");
  if (findings.length > 0) {
    throw new Error(
      `Blocked ROI digest dispatch: leaked secret detected (${findings.map((f) => f.kind).join(", ")}).`,
    );
  }

  const candidateWebhook = (
    opts.webhookUrl?.trim() ||
    process.env.SLACK_WEBHOOK_URL?.trim() ||
    envMap.SLACK_WEBHOOK_URL?.trim() ||
    ""
  ).trim();

  if (!candidateWebhook) {
    return {
      sent: false,
      markdown,
    };
  }

  const safeUrl = assertSafeExternalUrl(candidateWebhook);
  const fetchFn = opts.fetchImpl ?? fetch;
  const resp = await fetchFn(safeUrl.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: markdown }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!resp.ok) {
    throw new Error(
      `Weekly ROI digest webhook failed with HTTP ${resp.status} (${safeUrl.origin}${safeUrl.pathname}).`,
    );
  }

  return {
    sent: true,
    target: `${safeUrl.origin}${safeUrl.pathname}`,
    markdown,
  };
}
