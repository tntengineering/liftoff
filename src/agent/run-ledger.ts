import type { StorageAdapter } from "../storage/adapter.ts";
import type { PipelineStatus, RunRecord } from "../storage/db.ts";

const prefix = "status/attempts/";
const idPattern = /^[\w.-]{1,160}$/;
const safeLabel = (raw: unknown) => typeof raw === "string" && /^[\w./:@+ -]{1,120}$/.test(raw) ? raw : undefined;
const count = (value: unknown) => typeof value === "number" && value >= 0 && Number.isSafeInteger(value) ? value : undefined;

export interface Attempt {
  id: string;
  start: string;
  end: string;
  outcome: string;
  cli?: string;
  model?: string;
  reason?: string;
  delivery?: string;
  items?: number;
  attention?: number;
  evaluated?: number;
  cached?: number;
  failovers?: number;
  resumed?: boolean;
  proposed?: number;
  retries?: number;
  limitSwitches?: number;
  changes?: { added: number; changed: number; removed: number };
  change?: number;
}

export function usageLimit(message: string) {
  return /quota|usage[ _-]limit|rate[ _-]limit|429|out of credits|insufficient credits|billing hard limit/i.test(message);
}

export function describeAttempt(status: PipelineStatus, cli?: string, model?: string): Attempt | undefined {
  if (!idPattern.test(status.runId) || status.preview || status.state === "idle") return;
  const reason = status.state === "held" ? "Review the publication checks" :
    status.state !== "failed" ? undefined :
    usageLimit(status.stage) ? "Usage limit" :
    /login|sign in|authenticat/i.test(status.stage) ? "Check sign-in" : "Review the run log";
  return { id: status.runId, start: status.startedAt, end: status.finishedAt, outcome: status.state,
    cli: safeLabel(cli), model: safeLabel(model), reason, delivery: status.delivery?.status };
}

export async function recordAttempt(store: StorageAdapter, status: PipelineStatus, cli: string, model?: string) {
  const row = describeAttempt(status, cli, model);
  if (!row?.end) return;
  const key = prefix + row.start.slice(0, 10) + "/" + row.id + ".json";
  await store.putObject(key, JSON.stringify(row), { contentType: "application/json" });
}

function readAttempt(value: unknown): Attempt | undefined {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" ||
    !idPattern.test(value.id) || !("start" in value) || typeof value.start !== "string" || !Number.isFinite(Date.parse(value.start)) ||
    !("end" in value) || typeof value.end !== "string" || !Number.isFinite(Date.parse(value.end)) ||
    !("outcome" in value) || typeof value.outcome !== "string" || !["completed", "failed", "held"].includes(value.outcome)) return;
  return { id: value.id, start: value.start, end: value.end, outcome: value.outcome,
    cli: safeLabel("cli" in value && value.cli), model: safeLabel("model" in value && value.model),
    reason: safeLabel("reason" in value && value.reason), delivery: safeLabel("delivery" in value && value.delivery) };
}

export async function history(store: StorageAdapter, runs: RunRecord[], latest?: PipelineStatus | null, journalLimit = 50) {
  const rows = new Map<string, Attempt>();
  let incomplete = false;
  try {
    const keys = (await store.listObjects(prefix)).filter(key => key.endsWith(".json")).sort().slice(-journalLimit);
    for (let n = 0; n < keys.length; n += 5) {
      await Promise.all(keys.slice(n, n + 5).map(async key => {
        try {
          const obj = await store.getObject(key);
          const row = obj && readAttempt(JSON.parse(obj.data.toString("utf8")));
          if (row) rows.set(row.id, row);
          else incomplete = true;
        } catch { incomplete = true; }
      }));
    }
  } catch { incomplete = true; }
  const current = latest && describeAttempt(latest);
  if (current && current.end) {
    const saved = rows.get(current.id);
    rows.set(current.id, { ...current, cli: saved?.cli, model: saved?.model });
  }
  for (const run of runs) {
    if (run.metrics.dryRun || run.cli === "mock" || run.mode === "python") {
      rows.delete(run.runId);
      continue;
    }
    const saved = rows.get(run.runId);
    rows.set(run.runId, {
      id: run.runId, start: run.startedAt, end: saved?.end || run.finishedAt, outcome: saved?.outcome ?? run.status,
      cli: run.cli, model: safeLabel(run.metrics.configuredModel) ?? saved?.model,
      reason: saved?.reason, delivery: saved?.delivery, items: run.itemsTotal, attention: run.itemsActionRequired,
      limitSwitches: count(run.metrics.limitSwitches), retries: count(run.metrics.retriedCount),
      evaluated: count(run.metrics.evaluatedCount), cached: count(run.metrics.cacheHits),
      failovers: count(run.metrics.failoverCount), resumed: run.metrics.resumedFromCheckpoint === true,
      proposed: count(run.metrics.stagedActionsProposed),
    });
  }
  const attempts = [...rows.values()].sort((a, b) => Date.parse(b.start) - Date.parse(a.start)).slice(0, 50);
  let prior: number | undefined;
  for (const attempt of [...attempts].reverse()) {
    if (attempt.outcome !== "completed") continue;
    if (prior !== undefined && attempt.attention !== undefined) attempt.change = attempt.attention - prior;
    prior = attempt.attention;
  }
  return { attempts, incomplete };
}
