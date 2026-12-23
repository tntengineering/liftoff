import fs from "node:fs";
import path from "node:path";
import { pendingPatches } from "../agent/code-task.ts";
import { loadContinuationCheckpoint, type ContinuationCheckpoint } from "../agent/continuation.ts";
import { LocalChecks } from "../onboarding/local-checks.ts";
import { history, usageLimit, type Attempt } from "../agent/run-ledger.ts";
import type { AgentConfig } from "../config.ts";
import { listFleetAgents } from "../onboarding/fleet.ts";
import { recoveryStatus } from "../onboarding/recovery.ts";
import { readRunStatus, nextAction, type RunStatus } from "../onboarding/run-status.ts";
import { AgentDatabase, type PipelineStatus, type RunRecord, type StagedActionRecord } from "../storage/db.ts";
import { LocalStorageAdapter, STORAGE_KEYS, type StorageAdapter } from "../storage/index.ts";

function usageByModel(attempts: Attempt[]) {
  const rows = new Map<string, { label: string; runs: number; evaluated: number; cached: number; switches: number; limits: number; measured: number }>();
  for (const run of attempts) {
    const label = [run.cli || "Unrecorded", run.model].filter(Boolean).join(" / ");
    const entry = rows.get(label) ?? { label, runs: 0, evaluated: 0, cached: 0, switches: 0, limits: 0, measured: 0 };
    entry.runs++;
    if (run.evaluated !== undefined && run.cached !== undefined && run.failovers !== undefined) {
      entry.measured++;
      entry.evaluated += run.evaluated;
      entry.cached += run.cached;
      entry.switches += run.failovers;
      entry.limits += run.limitSwitches ?? 0;
    }
    rows.set(label, entry);
  }
  return [...rows.values()];
}

function health(name: string, status: RunStatus, pending: number, quota: boolean, current = false) {
  if (status.localCheck?.failed && status.state !== "Paused") status.state = "Local check failed";
  else if (status.localCheck?.next && ["Schedule saved", "Never run", "Status unknown"].includes(status.state)) {
    status.state = "Local check scheduled";
  }
  const delivery = ["unknown", "failed", "partial"].includes(status.delivery ?? "");
  const issue = delivery || status.localCheck?.failed || status.localCheck?.stale || status.interrupted || ["Failed", "Held", "Overdue", "Stale"].includes(status.state);
  const next = quota ? "Check the subscription limit and choose an available account before resuming." :
    status.interrupted ? "Check the interrupted run before resuming from its saved progress." :
    !current && status.pendingAction ? "Open this agent’s dashboard to review its pending actions." :
    !current && status.state === "Paused" ? "Run liftoff resume in this agent’s folder to continue." :
    !issue && pending ? "" : nextAction(status);
  const waiting = !issue && !quota && (pending || status.pendingAction) && !["Running", "Paused"].includes(status.state);
  return { name, ...status, state: waiting ? "Awaiting review" : status.state,
    nextAction: next, pending, quota, deliveryIssue: delivery,
    rank: issue || quota ? 0 : pending || status.pendingAction ? 1 : status.state === "Paused" ? 3 : 2 };
}

export async function readOperations(config: AgentConfig, storage: StorageAdapter, files: string[],
  latest: PipelineStatus | null, options: { admin: boolean; fullHistory: boolean; paused?: boolean }) {
  const { admin, fullHistory } = options;
  const daemon = options.paused !== undefined;
  const runs = new Map<string, RunRecord>();
  const comparisons = new Map<string, { prior: string; changes: Attempt["changes"] }>();
  const actions = new Map<string, StagedActionRecord>();
  const warnings: string[] = [];
  let checkpoint: ContinuationCheckpoint | null = null;
  for (const file of new Set(files)) {
    if (!fs.existsSync(file)) continue;
    try {
      const db = new AgentDatabase(file, { readOnly: true });
      try {
        let newer: RunRecord | undefined;
        for (const run of db.listRuns(fullHistory ? 51 : 3)) {
          runs.set(run.runId, run);
          if (run.status !== "completed" || run.metrics.dryRun || run.cli === "mock" || run.mode === "python") continue;
          if (fullHistory && newer && (run.itemsTotal || newer.itemsTotal)) {
            comparisons.set(newer.runId, { prior: run.runId, changes: db.compareItems(newer, run) });
          }
          newer = run;
        }
        checkpoint = await loadContinuationCheckpoint({ db }) ?? checkpoint;
        const records = db.listStagedActions({ status: "pending", limit: 101 });
        if (records.length > 100) warnings.push("Showing the first 100 pending actions from this database.");
        for (const action of records.slice(0, 100)) actions.set(action.id, action);
      } finally { db.close(); }
    } catch { warnings.push("Some local records could not be read. Check the agent database."); }
  }
  if (storage.kind !== "none") {
    checkpoint = await loadContinuationCheckpoint({ storage }) ?? checkpoint;
    if (actions.size) {
      try {
        const decided = new Set(await storage.listObjects(STORAGE_KEYS.actionDecisionsPrefix + "/"));
        for (const id of actions.keys()) {
          if (decided.has(STORAGE_KEYS.actionDecisionsPrefix + "/" + id + ".json")) actions.delete(id);
        }
      } catch {
        actions.clear();
        warnings.push("Could not confirm prior decisions. Refresh before reviewing actions.");
      }
    }
  }
  const journal = storage.kind === "none" ? new LocalStorageAdapter(config.dataDir) : storage;
  const { attempts, incomplete } = await history(journal, [...runs.values()], latest, fullHistory ? 50 : 1);
  const completed = attempts.filter(run => run.outcome === "completed");
  for (const [i, run] of completed.entries()) {
    const comparison = comparisons.get(run.id);
    if (comparison && comparison.prior === completed[i + 1]?.id) run.changes = comparison.changes;
  }
  if (incomplete) warnings.push("Some run reports could not be read. History and usage may be incomplete.");
  const patches = admin ? pendingPatches(config) : undefined;
  if (patches?.incomplete) warnings.push("Some patches are missing or beyond the 20 review limit. Check the agent’s run folder.");
  const pending = actions.size + (patches?.rows.length ?? 0);
  let fleet: ReturnType<typeof listFleetAgents> | undefined;
  if (admin) {
    try { fleet = listFleetAgents({ cwd: config.repoDir, includeCwd: true, probeLive: false }); }
    catch { warnings.push("The fleet registry could not be read. Only this agent is shown."); }
  }
  const here = (dir: string) => path.resolve(dir) === path.resolve(config.repoDir);
  const registered = fleet?.agents.find(agent => here(agent.repoDir));
  const remote = storage.kind === "s3" || storage.kind === "gcs";
  const current = registered?.runtime ?? readRunStatus(config.repoDir, {
    AGENT_DATA_DIR: config.dataDir, STORAGE_BACKEND: storage.kind,
  }, config.paused, remote);
  const last = attempts[0];
  const success = attempts.find(row => row.outcome === "completed");
  if (success) current.lastSuccess = success.end;
  if (last?.delivery) current.delivery = last.delivery;
  if (options.paused ?? (config.paused || registered?.paused)) current.state = "Paused";
  else if (latest?.state === "running" && !latest.preview && remote) {
    current.state = Date.now() - Date.parse(latest.updatedAt) < 900_000 ? "Running" : "Stale";
    current.location = "Shared run report";
  } else if (current.state !== "Running" && current.state !== "Stale") {
    if (last?.outcome === "failed") current.state = "Failed";
    else if (last?.outcome === "held") current.state = "Held";
    else if (success && !current.next && current.state !== "Overdue") current.state = "Last run completed";
  }
  const quota = usageLimit(checkpoint?.failureReason ?? "") || last?.reason === "Usage limit" && last.outcome === "failed";
  current.interrupted = Boolean(checkpoint);
  current.pendingAction = actions.size > 0;
  const agents = [health(config.name, current, pending, quota, true)];
  const checks = [];
  if (admin) {
    try {
      for (const row of new LocalChecks(config.repoDir).status()?.results ?? []) {
        checks.push({ at: row.at, durationMs: row.durationMs, trigger: row.trigger, count: row.count, attention: row.attention,
          failed: Boolean(row.error), changes: row.comparedTo ? row.findings.filter(f => f.change === "New").length : undefined });
      }
    } catch { warnings.push("Setup Studio history is unavailable."); }
  }
  for (const agent of fleet?.agents ?? []) {
    if (!here(agent.repoDir)) agents.push(health(agent.name, agent.runtime, 0, false));
  }
  let recovery: ReturnType<typeof recoveryStatus> | undefined;
  if (admin && (daemon || !remote)) {
    try { recovery = recoveryStatus(config.dataDir); }
    catch { warnings.push("Could not read the local scheduler. Run liftoff recovery status."); }
  }
  return { agents: agents.sort((a, b) => a.rank - b.rank), attempts, checks, warnings, pending,
    actions: [...actions.values()], patches: patches?.rows ?? [], recovery, daemon, fleet,
    usage: usageByModel(attempts), quota, checkpoint: checkpoint && { cli: checkpoint.fromCli, at: checkpoint.interruptedAt } };
}

export type Operations = Awaited<ReturnType<typeof readOperations>>;
