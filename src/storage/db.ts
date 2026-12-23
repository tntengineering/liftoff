import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scanForLeakedSecrets, scrubJsonValue, scrubSecrets, type SecretFinding } from "../security/redact.ts";
import { STORAGE_KEYS, type StorageAdapter } from "./adapter.ts";

export interface RunRecord {
  runId: string;
  startedAt: string;
  finishedAt: string;
  status: "completed" | "held" | "failed";
  cli: string;
  mode: string;
  itemsTotal: number;
  itemsActionRequired: number;
  summaryMarkdown: string;
  metrics: Record<string, number | string | boolean>;
  data: Record<string, unknown>;
}

export interface AgentItemRecord {
  runId: string;
  itemId: string;
  title: string;
  source: string;
  status: string;
  priority: "critical" | "high" | "medium" | "low";
  actionRequired: boolean;
  nextStep: string;
  owner: string;
  summary: string;
  citations: string[];
  raw: Record<string, unknown>;
  updatedAt: string;
}

export interface AnnotationRecord {
  id: string;
  createdAt: string;
  authorEmail: string;
  targetKind: "run" | "item" | "config" | "rule";
  targetId: string;
  formKind: string;
  note: string;
  payload: Record<string, unknown>;
}

export interface MemoryEntryRecord {
  id: string;
  runId: string;
  createdAt: string;
  summary: string;
  keyChanges: string[];
  compacted: boolean;
}

export interface LearnedRuleRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: "proposed" | "active" | "dismissed";
  source: "human-override" | "agent-reflection" | "operator";
  ruleText: string;
  rationale: string;
  approvedBy?: string;
}

export type StagedActionKind =
  | "slack_message"
  | "teams_message"
  | "webhook_post"
  | "http_request"
  | "computer_use_action";

export type StagedActionStatus = "pending" | "executed" | "failed" | "dismissed";

export interface StagedActionRecord {
  id: string;
  runId: string;
  itemId: string;
  createdAt: string;
  updatedAt: string;
  status: StagedActionStatus;
  kind: StagedActionKind;
  title: string;
  rationale: string;
  target: string;
  payload: Record<string, unknown>;
  decidedBy?: string;
  executionResult?: string;
}

export interface SecurityAuditRecord {
  seq: number;
  eventId: string;
  createdAt: string;
  eventType: string;
  actor: string;
  summary: string;
  metadata: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
}

export interface NotificationDestination {
  id: string;
  type: string;
  status: "accepted" | "failed" | "unknown" | "suppressed" | "skipped";
  attempt?: number;
  reason: string;
}

export interface NotificationDeliveryReport {
  status: NotificationDestination["status"] | "partial" | "not_configured";
  accepted: number;
  failed: number;
  unknown: number;
  destinations: NotificationDestination[];
  summary: string;
}

export interface PipelineStatus {
  preview?: boolean;
  delivery?: NotificationDeliveryReport;
  state: "idle" | "running" | "completed" | "held" | "failed";
  stage: string;
  runId: string;
  startedAt: string;
  updatedAt: string;
  finishedAt: string;
}

export interface PipelineTriggerRequest {
  requestId: string;
  requestedAt: string;
  requestedBy: string;
  reason?: string;
  handled: boolean;
  handledAt?: string;
}

export type GoldenEvalCaptureSource =
  | "action-dismissed"
  | "action-undone"
  | "item-override"
  | "manual";

export interface GoldenEvalCaseRecord {
  id: string;
  itemId: string;
  title: string;
  source: string;
  signalJson: string;
  expectedActionRequired: boolean;
  expectedPriority?: "critical" | "high" | "medium" | "low";
  expectedOwner?: string;
  capturedFrom: GoldenEvalCaptureSource;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  status TEXT NOT NULL,
  cli TEXT NOT NULL,
  mode TEXT NOT NULL,
  items_total INTEGER NOT NULL DEFAULT 0,
  items_action_required INTEGER NOT NULL DEFAULT 0,
  summary_markdown TEXT NOT NULL DEFAULT '',
  metrics_json TEXT NOT NULL DEFAULT '{}',
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at DESC);

CREATE TABLE IF NOT EXISTS items (
  run_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  action_required INTEGER NOT NULL DEFAULT 0,
  next_step TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  citations_json TEXT NOT NULL DEFAULT '[]',
  raw_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (run_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_items_item_id ON items(item_id, run_id DESC);
CREATE INDEX IF NOT EXISTS idx_items_priority ON items(run_id, action_required DESC, priority);

CREATE TABLE IF NOT EXISTS step_cache (
  cache_key TEXT PRIMARY KEY,
  input_sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  output_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_step_cache_sha ON step_cache(input_sha256);

CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  author_email TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  form_kind TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_annotations_target ON annotations(target_kind, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS kv_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  summary TEXT NOT NULL,
  key_changes_json TEXT NOT NULL DEFAULT '[]',
  compacted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_memory_entries_created ON memory_entries(compacted, created_at DESC);

CREATE TABLE IF NOT EXISTS learned_rules (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  source TEXT NOT NULL DEFAULT 'agent-reflection',
  rule_text TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  approved_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_learned_rules_status ON learned_rules(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS staged_actions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  item_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  action_kind TEXT NOT NULL,
  title TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  decided_by TEXT NOT NULL DEFAULT '',
  execution_result TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_staged_actions_status ON staged_actions(status, created_at DESC);

CREATE TABLE IF NOT EXISTS security_audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'runtime',
  summary TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_audit_seq ON security_audit_log(seq DESC);

CREATE TABLE IF NOT EXISTS eval_cases (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  signal_json TEXT NOT NULL,
  expected_action_required INTEGER NOT NULL DEFAULT 0,
  expected_priority TEXT NOT NULL DEFAULT '',
  expected_owner TEXT NOT NULL DEFAULT '',
  captured_from TEXT NOT NULL DEFAULT 'manual',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eval_cases_item ON eval_cases(item_id, updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS learned_rules_fts USING fts5(
  rule_id UNINDEXED,
  rule_text,
  rationale
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_entries_fts USING fts5(
  entry_id UNINDEXED,
  summary,
  key_changes_text
);
`;

/**
 * Deterministic key-sorted JSON serialization so SHA-256 cache keys stay stable across runs
 * and platforms.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${entries.join(",")}}`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Opens a read-only SQLite connection with a 5s busy_timeout and query_only pragma
 * so concurrent readers wait cleanly during WAL commits instead of failing with SQLITE_BUSY.
 */
export function openReadOnlySqlite(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(path.resolve(dbPath), {
    open: true,
    readOnly: true,
  });
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;");
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

export interface SingleWriterLockMetadata {
  pid: number;
  bootId: string;
  startedAt: string;
  hostname: string;
  procStartTime?: string;
}

export interface SingleWriterLockOptions {
  lockFileName?: string;
  bootId?: string;
  hostname?: string;
}

export interface SingleWriterLockHandle {
  acquired: boolean;
  reentrant: boolean;
  lockPath: string;
  metadata?: SingleWriterLockMetadata;
  holder?: Partial<SingleWriterLockMetadata>;
  release: () => void;
}

const singleWriterReentrancyStore = new AsyncLocalStorage<ReadonlySet<string>>();
const inProcessHeldLockPaths = new Set<string>();

export function readHostBootId(procBootIdPath = "/proc/sys/kernel/random/boot_id"): string {
  try {
    if (fs.existsSync(procBootIdPath)) {
      const raw = fs.readFileSync(procBootIdPath, "utf8").trim();
      if (raw) return raw;
    }
  } catch {
    // Non-Linux host or restricted /proc
  }
  return "";
}

function readLinuxProcStartTime(pid: number): string {
  if (process.platform !== "linux" || !Number.isInteger(pid) || pid <= 0) {
    return "";
  }
  try {
    const statPath = `/proc/${pid}/stat`;
    if (!fs.existsSync(statPath)) return "";
    const raw = fs.readFileSync(statPath, "utf8");
    const closeParen = raw.lastIndexOf(")");
    if (closeParen < 0) return "";
    const fields = raw
      .slice(closeParen + 2)
      .trim()
      .split(/\s+/);
    return fields[19] ?? "";
  } catch {
    return "";
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

/**
 * Acquires a boot-ID, hostname, and process-start-time-aware single-writer lockfile
 * (`.liftoff-runner.lock`). Safely reclaims locks orphaned by VM reboots, Docker `PID 1`
 * container restarts, or exited PIDs without ever stealing an active live writer's lock.
 */
export function acquireSingleWriterLock(
  dataDir: string,
  options?: SingleWriterLockOptions,
): SingleWriterLockHandle {
  const resolvedDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDir, { recursive: true });
  const lockFileName = options?.lockFileName ?? ".liftoff-runner.lock";
  const lockPath = path.join(resolvedDir, lockFileName);
  const currentBootId = options?.bootId ?? readHostBootId();
  const currentHostname = options?.hostname ?? os.hostname();
  const currentProcStartTime = readLinuxProcStartTime(process.pid);
  const processBootedAtMs = Date.now() - Math.round(process.uptime() * 1000);

  const asyncHeld = singleWriterReentrancyStore.getStore();
  if (asyncHeld?.has(lockPath)) {
    return {
      acquired: true,
      reentrant: true,
      lockPath,
      release: () => {},
    };
  }
  if (inProcessHeldLockPaths.has(lockPath)) {
    return {
      acquired: false,
      reentrant: false,
      lockPath,
      holder: { pid: process.pid, bootId: currentBootId, hostname: currentHostname },
      release: () => {},
    };
  }

  const buildMetadata = (): SingleWriterLockMetadata => ({
    pid: process.pid,
    bootId: currentBootId,
    startedAt: new Date().toISOString(),
    hostname: currentHostname,
    ...(currentProcStartTime ? { procStartTime: currentProcStartTime } : {}),
  });

  const tryCreateExclusive = (): SingleWriterLockMetadata | undefined => {
    try {
      const meta = buildMetadata();
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(meta), "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return meta;
    } catch {
      return undefined;
    }
  };

  const makeOwnedHandle = (meta: SingleWriterLockMetadata): SingleWriterLockHandle => {
    let released = false;
    return {
      acquired: true,
      reentrant: false,
      lockPath,
      metadata: meta,
      release: () => {
        if (released) return;
        released = true;
        try {
          if (fs.existsSync(lockPath)) {
            const rawOnDisk = JSON.parse(
              fs.readFileSync(lockPath, "utf8"),
            ) as Partial<SingleWriterLockMetadata>;
            if (rawOnDisk.pid === meta.pid && rawOnDisk.startedAt === meta.startedAt) {
              fs.unlinkSync(lockPath);
            }
          }
        } catch {
          // Ignore cleanup race or already-removed lockfile
        }
      },
    };
  };

  const freshMeta = tryCreateExclusive();
  if (freshMeta) {
    return makeOwnedHandle(freshMeta);
  }

  let existing: Partial<SingleWriterLockMetadata> | undefined;
  let lockMtimeMs = 0;
  try {
    const stat = fs.statSync(lockPath);
    lockMtimeMs = stat.mtimeMs;
    existing = JSON.parse(
      fs.readFileSync(lockPath, "utf8"),
    ) as Partial<SingleWriterLockMetadata>;
  } catch {
    if (!fs.existsSync(lockPath)) {
      const retryMeta = tryCreateExclusive();
      if (retryMeta) return makeOwnedHandle(retryMeta);
    } else if (lockMtimeMs > 0 && Date.now() - lockMtimeMs > 5_000) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore unlink race
      }
      const retryMeta = tryCreateExclusive();
      if (retryMeta) return makeOwnedHandle(retryMeta);
    }
    return {
      acquired: false,
      reentrant: false,
      lockPath,
      release: () => {},
    };
  }

  const holderPid = typeof existing.pid === "number" ? existing.pid : -1;
  const bootIdMismatch =
    typeof existing.bootId === "string" &&
    existing.bootId.length > 0 &&
    existing.bootId !== currentBootId;
  const hostnameMismatch =
    typeof existing.hostname === "string" &&
    existing.hostname.length > 0 &&
    existing.hostname !== currentHostname;

  const liveProcStart = holderPid > 0 ? readLinuxProcStartTime(holderPid) : "";
  const procStartMismatch =
    Boolean(existing.procStartTime) &&
    Boolean(liveProcStart) &&
    existing.procStartTime !== liveProcStart;

  if (!bootIdMismatch && !hostnameMismatch && !procStartMismatch && holderPid === process.pid) {
    const existingStartMs = existing.startedAt ? Date.parse(existing.startedAt) : Number.NaN;
    const predatesCurrentProcess =
      Number.isFinite(existingStartMs) && existingStartMs < processBootedAtMs - 5_000;
    if (!predatesCurrentProcess) {
      return {
        acquired: true,
        reentrant: true,
        lockPath,
        holder: existing,
        release: () => {},
      };
    }
  }

  const reclaimable =
    bootIdMismatch ||
    hostnameMismatch ||
    procStartMismatch ||
    holderPid <= 0 ||
    !isPidAlive(holderPid) ||
    holderPid === process.pid;

  if (reclaimable) {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Another process may have unlinked simultaneously
    }
    const reclaimedMeta = tryCreateExclusive();
    if (reclaimedMeta) {
      return makeOwnedHandle(reclaimedMeta);
    }
  }

  return {
    acquired: false,
    reentrant: false,
    lockPath,
    holder: existing,
    release: () => {},
  };
}

/**
 * Executes `fn` while holding the single-writer `.liftoff-runner.lock` in `dataDir`.
 * Re-entrant within the same async execution chain.
 */
export async function withSingleWriterLock<T>(
  dataDir: string,
  fn: () => Promise<T> | T,
  options?: SingleWriterLockOptions,
): Promise<{ executed: boolean; result?: T; holder?: Partial<SingleWriterLockMetadata> }> {
  const handle = acquireSingleWriterLock(dataDir, options);
  if (!handle.acquired) {
    return { executed: false, holder: handle.holder };
  }
  if (handle.reentrant) {
    const result = await fn();
    return { executed: true, result };
  }

  inProcessHeldLockPaths.add(handle.lockPath);
  const parentHeld = singleWriterReentrancyStore.getStore();
  const nextHeld = new Set<string>(parentHeld);
  nextHeld.add(handle.lockPath);
  try {
    const result = await singleWriterReentrancyStore.run(nextHeld, () => fn());
    return { executed: true, result };
  } finally {
    inProcessHeldLockPaths.delete(handle.lockPath);
    handle.release();
  }
}

export class AgentDatabase {
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;

  constructor(dbPath: string, options?: { readOnly?: boolean }) {
    this.dbPath = path.resolve(dbPath);
    this.readOnly = options?.readOnly ?? false;
    if (!this.readOnly) {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath, {
      open: true,
      readOnly: this.readOnly,
    });
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (!this.readOnly) {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
      this.db.exec(SCHEMA_SQL);
    } else {
      this.db.exec("PRAGMA query_only = ON;");
    }
  }

  close(): void {
    this.db.close();
  }

  // --- Deterministic Step Cache (skips re-evaluating unchanged items) ---

  getCachedStep<T = unknown>(cacheKey: string, inputSha256: string): T | undefined {
    const row = this.db
      .prepare("SELECT output_json FROM step_cache WHERE cache_key = ? AND input_sha256 = ?")
      .get(cacheKey, inputSha256) as { output_json?: string } | undefined;
    if (!row?.output_json) return undefined;
    try {
      return JSON.parse(row.output_json) as T;
    } catch {
      return undefined;
    }
  }

  setCachedStep(cacheKey: string, inputSha256: string, output: unknown, updatedAt?: string): void {
    const clean = scrubJsonValue(output);
    this.db
      .prepare(
        `INSERT INTO step_cache (cache_key, input_sha256, updated_at, output_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           input_sha256 = excluded.input_sha256,
           updated_at = excluded.updated_at,
           output_json = excluded.output_json`,
      )
      .run(cacheKey, inputSha256, updatedAt ?? new Date().toISOString(), JSON.stringify(clean));
  }

  exportStepCacheRows(): Array<{
    cacheKey: string;
    inputSha256: string;
    updatedAt: string;
    outputJson: string;
  }> {
    const rows = this.db
      .prepare("SELECT cache_key, input_sha256, updated_at, output_json FROM step_cache")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      cacheKey: String(r.cache_key ?? ""),
      inputSha256: String(r.input_sha256 ?? ""),
      updatedAt: String(r.updated_at ?? ""),
      outputJson: String(r.output_json ?? "{}"),
    }));
  }

  mergeStepCacheRows(
    rows: Array<{ cacheKey: string; inputSha256: string; updatedAt: string; outputJson: string }>,
  ): number {
    if (rows.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO step_cache (cache_key, input_sha256, updated_at, output_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         input_sha256 = excluded.input_sha256,
         updated_at = excluded.updated_at,
         output_json = excluded.output_json
       WHERE excluded.updated_at >= step_cache.updated_at`,
    );
    let merged = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const r of rows) {
        if (!r.cacheKey) continue;
        const res = stmt.run(r.cacheKey, r.inputSha256, r.updatedAt, scrubSecrets(r.outputJson));
        merged += Number(res.changes ?? 0);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return merged;
  }

  // --- KV State (watermarks, cursors, checkpoints across runs) ---

  getState<T = unknown>(key: string): T | undefined {
    const row = this.db.prepare("SELECT value_json FROM kv_state WHERE key = ?").get(key) as
      | { value_json?: string }
      | undefined;
    if (!row?.value_json) return undefined;
    return JSON.parse(row.value_json) as T;
  }

  setState(key: string, value: unknown): void {
    const clean = scrubJsonValue(value);
    this.db
      .prepare(
        `INSERT INTO kv_state (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(clean), new Date().toISOString());
  }

  // --- Runs & Evaluated Items ---

  recordRun(run: RunRecord, items: AgentItemRecord[]): void {
    const insertRun = this.db.prepare(
      `INSERT INTO runs (
        run_id, started_at, finished_at, status, cli, mode,
        items_total, items_action_required, summary_markdown, metrics_json, data_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        started_at = excluded.started_at,
        finished_at = excluded.finished_at,
        status = excluded.status,
        cli = excluded.cli,
        mode = excluded.mode,
        items_total = excluded.items_total,
        items_action_required = excluded.items_action_required,
        summary_markdown = excluded.summary_markdown,
        metrics_json = excluded.metrics_json,
        data_json = excluded.data_json`,
    );

    const deleteItems = this.db.prepare("DELETE FROM items WHERE run_id = ?");
    const insertItem = this.db.prepare(
      `INSERT INTO items (
        run_id, item_id, title, source, status, priority, action_required,
        next_step, owner, summary, citations_json, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    this.db.exec("BEGIN IMMEDIATE");
    try {
      insertRun.run(
        run.runId,
        run.startedAt,
        run.finishedAt,
        run.status,
        run.cli,
        run.mode,
        run.itemsTotal,
        run.itemsActionRequired,
        scrubSecrets(run.summaryMarkdown),
        JSON.stringify(scrubJsonValue(run.metrics)),
        JSON.stringify(scrubJsonValue(run.data)),
      );
      deleteItems.run(run.runId);
      for (const item of items) {
        insertItem.run(
          run.runId,
          item.itemId,
          scrubSecrets(item.title),
          scrubSecrets(item.source),
          scrubSecrets(item.status),
          item.priority,
          item.actionRequired ? 1 : 0,
          scrubSecrets(item.nextStep),
          scrubSecrets(item.owner),
          scrubSecrets(item.summary),
          JSON.stringify(scrubJsonValue(item.citations)),
          JSON.stringify(scrubJsonValue(item.raw)),
          item.updatedAt,
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  lastCompletedAt(): string | undefined {
    const row = this.db.prepare(`SELECT finished_at FROM runs
      WHERE status = 'completed' AND cli != 'mock' AND mode != 'python' AND json_extract(metrics_json, '$.dryRun') = 0
      ORDER BY finished_at DESC LIMIT 1`).get();
    return typeof row?.finished_at === "string" ? row.finished_at : undefined;
  }

  listRuns(limit = 30): RunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runs ORDER BY started_at DESC, run_id DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRunRow(r));
  }

  getRun(runId?: string): RunRecord | undefined {
    const row = (
      runId
        ? this.db.prepare("SELECT * FROM runs WHERE run_id = ?").get(runId)
        : this.db.prepare("SELECT * FROM runs ORDER BY started_at DESC, run_id DESC LIMIT 1").get()
    ) as Record<string, unknown> | undefined;
    return row ? this.mapRunRow(row) : undefined;
  }

  private mapRunRow(row: Record<string, unknown>): RunRecord {
    return {
      runId: String(row.run_id ?? ""),
      startedAt: String(row.started_at ?? ""),
      finishedAt: String(row.finished_at ?? ""),
      status: (row.status as RunRecord["status"]) ?? "completed",
      cli: String(row.cli ?? ""),
      mode: String(row.mode ?? ""),
      itemsTotal: Number(row.items_total ?? 0),
      itemsActionRequired: Number(row.items_action_required ?? 0),
      summaryMarkdown: String(row.summary_markdown ?? ""),
      metrics: JSON.parse(String(row.metrics_json ?? "{}")) as Record<
        string,
        number | string | boolean
      >,
      data: JSON.parse(String(row.data_json ?? "{}")) as Record<string, unknown>,
    };
  }

  queryItems(filter: {
    runId: string;
    query?: string;
    priority?: string;
    actionOnly?: boolean;
    source?: string;
  }): AgentItemRecord[] {
    const clauses: string[] = ["run_id = ?"];
    const params: Array<string | number> = [filter.runId];

    if (filter.priority) {
      clauses.push("priority = ?");
      params.push(filter.priority);
    }
    if (filter.actionOnly) {
      clauses.push("action_required = 1");
    }
    if (filter.source) {
      clauses.push("source = ?");
      params.push(filter.source);
    }
    if (filter.query?.trim()) {
      const like = `%${filter.query.trim()}%`;
      clauses.push("(title LIKE ? OR summary LIKE ? OR next_step LIKE ? OR item_id LIKE ? OR owner LIKE ?)");
      params.push(like, like, like, like, like);
    }

    const sql = `
      SELECT * FROM items
      WHERE ${clauses.join(" AND ")}
      ORDER BY action_required DESC,
        CASE priority
          WHEN 'critical' THEN 1
          WHEN 'high' THEN 2
          WHEN 'medium' THEN 3
          ELSE 4
        END ASC,
        item_id ASC
    `;
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapItemRow(r));
  }

  compareItems(current: RunRecord, previous: RunRecord) {
    const row = this.db.prepare(`
      SELECT count(*) AS total, count(prior.item_id) AS retained,
        sum(CASE WHEN prior.item_id IS NOT NULL AND (
          item.priority != prior.priority OR item.action_required != prior.action_required OR
          item.status != prior.status OR item.owner != prior.owner OR item.next_step != prior.next_step
        ) THEN 1 ELSE 0 END) AS changed,
        (SELECT count(*) FROM items WHERE run_id = ?) AS previous_total
      FROM items AS item LEFT JOIN items AS prior
        ON prior.run_id = ? AND prior.item_id = item.item_id
      WHERE item.run_id = ?`).get(previous.runId, previous.runId, current.runId);
    if (!row || row.total !== current.itemsTotal || row.previous_total !== previous.itemsTotal) return;
    return { added: current.itemsTotal - Number(row.retained), removed: previous.itemsTotal - Number(row.retained),
      changed: Number(row.changed ?? 0) };
  }

  getItemHistory(itemId: string, limit = 15): AgentItemRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM items WHERE item_id = ? ORDER BY run_id DESC LIMIT ?")
      .all(itemId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapItemRow(r));
  }

  getLatestItem(itemId: string): AgentItemRecord | undefined {
    return this.getItemHistory(itemId, 1)[0];
  }

  private mapItemRow(row: Record<string, unknown>): AgentItemRecord {
    return {
      runId: String(row.run_id ?? ""),
      itemId: String(row.item_id ?? ""),
      title: String(row.title ?? ""),
      source: String(row.source ?? ""),
      status: String(row.status ?? ""),
      priority: (row.priority as AgentItemRecord["priority"]) ?? "medium",
      actionRequired: Number(row.action_required ?? 0) === 1,
      nextStep: String(row.next_step ?? ""),
      owner: String(row.owner ?? ""),
      summary: String(row.summary ?? ""),
      citations: JSON.parse(String(row.citations_json ?? "[]")) as string[],
      raw: JSON.parse(String(row.raw_json ?? "{}")) as Record<string, unknown>,
      updatedAt: String(row.updated_at ?? ""),
    };
  }

  // --- Concurrency-Safe UI Annotations ---

  upsertAnnotation(ann: AnnotationRecord): void {
    this.db
      .prepare(
        `INSERT INTO annotations (
          id, created_at, author_email, target_kind, target_id, form_kind, note, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        ann.id,
        ann.createdAt,
        scrubSecrets(ann.authorEmail),
        ann.targetKind,
        ann.targetId,
        ann.formKind,
        scrubSecrets(ann.note),
        JSON.stringify(scrubJsonValue(ann.payload)),
      );

    // Apply rule decision or manual rule annotations automatically when ingested
    if (ann.targetKind === "rule" && ann.formKind === "rule_decision") {
      const nextStatus = ann.payload.status;
      if (nextStatus === "active" || nextStatus === "dismissed") {
        this.updateLearnedRuleStatus(ann.targetId, nextStatus, ann.authorEmail);
      }
    }
    if (ann.targetKind === "rule" && ann.formKind === "manual_rule" && ann.note.trim()) {
      this.upsertLearnedRule({
        id: ann.targetId || `rule-${ann.id}`,
        createdAt: ann.createdAt,
        updatedAt: ann.createdAt,
        status: "active",
        source: "operator",
        ruleText: ann.note.trim(),
        rationale: "Added directly by operator",
        approvedBy: ann.authorEmail,
      });
    }
    if (ann.targetKind === "item" && ann.formKind === "item_override" && ann.targetId) {
      const hasExpectation =
        typeof ann.payload.actionRequired === "boolean" ||
        typeof ann.payload.priority === "string" ||
        typeof ann.payload.owner === "string";
      if (hasExpectation) {
        const latestItem = this.getLatestItem(ann.targetId);
        const rawCandidate =
          latestItem?.raw && typeof latestItem.raw === "object" ? latestItem.raw : {};
        const signalObj =
          typeof rawCandidate.id === "string" && Array.isArray(rawCandidate.evidence)
            ? rawCandidate
            : {
                id: ann.targetId,
                title: latestItem?.title || ann.targetId,
                source: latestItem?.source || "operator-override",
                status: latestItem?.status || "open",
                updatedAt: latestItem?.updatedAt || ann.createdAt,
                evidence: [
                  {
                    id: "ev-override-1",
                    timestamp: latestItem?.updatedAt || ann.createdAt,
                    author: "system",
                    text: latestItem?.summary || ann.note || ann.targetId,
                  },
                ],
              };
        const expectedPriorityRaw =
          typeof ann.payload.priority === "string" ? ann.payload.priority : latestItem?.priority;
        const expectedPriority =
          expectedPriorityRaw === "critical" ||
          expectedPriorityRaw === "high" ||
          expectedPriorityRaw === "medium" ||
          expectedPriorityRaw === "low"
            ? expectedPriorityRaw
            : undefined;
        const expectedActionRequired =
          typeof ann.payload.actionRequired === "boolean"
            ? ann.payload.actionRequired
            : expectedPriority === "critical" || expectedPriority === "high"
              ? true
              : latestItem?.actionRequired ?? false;
        const expectedOwner =
          typeof ann.payload.owner === "string" && ann.payload.owner.trim()
            ? ann.payload.owner.trim()
            : undefined;
        this.upsertEvalCase({
          id: `eval-override-${ann.targetId}`,
          itemId: ann.targetId,
          title: latestItem?.title || ann.targetId,
          source: latestItem?.source || "operator-override",
          signalJson: JSON.stringify(scrubJsonValue(signalObj)),
          expectedActionRequired,
          expectedPriority,
          expectedOwner,
          capturedFrom: "item-override",
          notes: ann.note.trim() || `Captured from item_override by ${ann.authorEmail}`,
          createdAt: ann.createdAt,
          updatedAt: ann.createdAt,
        });
      }
    }
  }

  listAnnotations(targetKind?: string, targetId?: string, limit = 50): AnnotationRecord[] {
    let sql = "SELECT * FROM annotations";
    const params: Array<string | number> = [];
    if (targetKind && targetId) {
      sql += " WHERE target_kind = ? AND target_id = ?";
      params.push(targetKind, targetId);
    } else if (targetKind) {
      sql += " WHERE target_kind = ?";
      params.push(targetKind);
    }
    sql += " ORDER BY created_at DESC LIMIT ?";
    params.push(limit);

    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id ?? ""),
      createdAt: String(r.created_at ?? ""),
      authorEmail: String(r.author_email ?? ""),
      targetKind: (r.target_kind as AnnotationRecord["targetKind"]) ?? "item",
      targetId: String(r.target_id ?? ""),
      formKind: String(r.form_kind ?? ""),
      note: String(r.note ?? ""),
      payload: JSON.parse(String(r.payload_json ?? "{}")) as Record<string, unknown>,
    }));
  }

  // --- Persistent Cross-Run Memory & Learned Self-Improvement Rules ---

  recordMemoryEntry(entry: MemoryEntryRecord): void {
    const cleanSummary = scrubSecrets(entry.summary);
    const cleanChanges = scrubJsonValue(entry.keyChanges);
    this.db
      .prepare(
        `INSERT INTO memory_entries (id, run_id, created_at, summary, key_changes_json, compacted)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           summary = excluded.summary,
           key_changes_json = excluded.key_changes_json,
           compacted = excluded.compacted`,
      )
      .run(
        entry.id,
        entry.runId,
        entry.createdAt,
        cleanSummary,
        JSON.stringify(cleanChanges),
        entry.compacted ? 1 : 0,
      );
    if (!this.readOnly) {
      this.db.prepare("DELETE FROM memory_entries_fts WHERE entry_id = ?").run(entry.id);
      if (!entry.compacted) {
        this.db
          .prepare(
            "INSERT INTO memory_entries_fts (entry_id, summary, key_changes_text) VALUES (?, ?, ?)",
          )
          .run(
            entry.id,
            cleanSummary,
            Array.isArray(cleanChanges) ? cleanChanges.join(" ") : "",
          );
      }
    }
  }

  listMemoryEntries(opts?: { includeCompacted?: boolean; limit?: number }): MemoryEntryRecord[] {
    const includeCompacted = opts?.includeCompacted ?? false;
    const limit = opts?.limit ?? 20;
    const sql = includeCompacted
      ? "SELECT * FROM memory_entries ORDER BY created_at DESC LIMIT ?"
      : "SELECT * FROM memory_entries WHERE compacted = 0 ORDER BY created_at DESC LIMIT ?";
    const rows = this.db.prepare(sql).all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id ?? ""),
      runId: String(r.run_id ?? ""),
      createdAt: String(r.created_at ?? ""),
      summary: String(r.summary ?? ""),
      keyChanges: JSON.parse(String(r.key_changes_json ?? "[]")) as string[],
      compacted: Number(r.compacted ?? 0) === 1,
    }));
  }

  markMemoryEntriesCompacted(ids: string[]): void {
    if (ids.length === 0) return;
    const stmt = this.db.prepare("UPDATE memory_entries SET compacted = 1 WHERE id = ?");
    const delFts = this.db.prepare("DELETE FROM memory_entries_fts WHERE entry_id = ?");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const id of ids) {
        stmt.run(id);
        if (!this.readOnly) {
          delFts.run(id);
        }
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  getCompactedMemorySummary(): string {
    return this.getState<{ summary?: string }>("memory:compacted_summary")?.summary ?? "";
  }

  setCompactedMemorySummary(summary: string): void {
    this.setState("memory:compacted_summary", {
      summary: scrubSecrets(summary),
      updatedAt: new Date().toISOString(),
    });
  }

  upsertLearnedRule(rule: LearnedRuleRecord): void {
    const cleanText = scrubSecrets(rule.ruleText);
    const cleanRationale = scrubSecrets(rule.rationale);
    this.db
      .prepare(
        `INSERT INTO learned_rules (
          id, created_at, updated_at, status, source, rule_text, rationale, approved_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          updated_at = excluded.updated_at,
          status = excluded.status,
          rule_text = excluded.rule_text,
          rationale = excluded.rationale,
          approved_by = excluded.approved_by`,
      )
      .run(
        rule.id,
        rule.createdAt,
        rule.updatedAt,
        rule.status,
        rule.source,
        cleanText,
        cleanRationale,
        scrubSecrets(rule.approvedBy ?? ""),
      );
    if (!this.readOnly) {
      this.db.prepare("DELETE FROM learned_rules_fts WHERE rule_id = ?").run(rule.id);
      if (rule.status === "active") {
        this.db
          .prepare(
            "INSERT INTO learned_rules_fts (rule_id, rule_text, rationale) VALUES (?, ?, ?)",
          )
          .run(rule.id, cleanText, cleanRationale);
      }
    }
  }

  updateLearnedRuleStatus(
    ruleId: string,
    status: LearnedRuleRecord["status"],
    approvedBy = "",
  ): boolean {
    const res = this.db
      .prepare(
        `UPDATE learned_rules
         SET status = ?, updated_at = ?, approved_by = CASE WHEN ? != '' THEN ? ELSE approved_by END
         WHERE id = ?`,
      )
      .run(status, new Date().toISOString(), approvedBy, approvedBy, ruleId);
    const changed = Number(res.changes ?? 0) > 0;
    if (changed && !this.readOnly) {
      this.db.prepare("DELETE FROM learned_rules_fts WHERE rule_id = ?").run(ruleId);
      if (status === "active") {
        const row = this.db
          .prepare("SELECT rule_text, rationale FROM learned_rules WHERE id = ?")
          .get(ruleId) as { rule_text?: string; rationale?: string } | undefined;
        if (row?.rule_text) {
          this.db
            .prepare(
              "INSERT INTO learned_rules_fts (rule_id, rule_text, rationale) VALUES (?, ?, ?)",
            )
            .run(ruleId, String(row.rule_text), String(row.rationale ?? ""));
        }
      }
    }
    return changed;
  }

  listLearnedRules(status?: LearnedRuleRecord["status"], limit = 50): LearnedRuleRecord[] {
    const rows = (
      status
        ? this.db
            .prepare("SELECT * FROM learned_rules WHERE status = ? ORDER BY updated_at DESC LIMIT ?")
            .all(status, limit)
        : this.db
            .prepare("SELECT * FROM learned_rules ORDER BY updated_at DESC LIMIT ?")
            .all(limit)
    ) as Array<Record<string, unknown>>;

      return rows.map((r) => ({
      id: String(r.id ?? ""),
      createdAt: String(r.created_at ?? ""),
      updatedAt: String(r.updated_at ?? ""),
      status: (r.status as LearnedRuleRecord["status"]) ?? "proposed",
      source: (r.source as LearnedRuleRecord["source"]) ?? "agent-reflection",
      ruleText: String(r.rule_text ?? ""),
      rationale: String(r.rationale ?? ""),
      approvedBy: String(r.approved_by ?? "") || undefined,
    }));
  }

  private ensureFtsIndexesPopulated(): boolean {
    const ftsTables = new Set(
      (
        this.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('learned_rules_fts', 'memory_entries_fts')",
          )
          .all() as Array<{ name?: string }>
      ).map((r) => String(r.name ?? "")),
    );
    if (!ftsTables.has("learned_rules_fts") || !ftsTables.has("memory_entries_fts")) {
      return false;
    }
    if (this.readOnly) {
      return true;
    }
    const activeCount = Number(
      (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM learned_rules WHERE status = 'active'")
          .get() as { cnt?: number } | undefined
      )?.cnt ?? 0,
    );
    const ftsRuleCount = Number(
      (
        this.db.prepare("SELECT COUNT(*) AS cnt FROM learned_rules_fts").get() as
          | { cnt?: number }
          | undefined
      )?.cnt ?? 0,
    );
    if (activeCount > 0 && ftsRuleCount !== activeCount) {
      this.db.exec("DELETE FROM learned_rules_fts;");
      const activeRows = this.listLearnedRules("active", 1000);
      const ins = this.db.prepare(
        "INSERT INTO learned_rules_fts (rule_id, rule_text, rationale) VALUES (?, ?, ?)",
      );
      for (const r of activeRows) {
        ins.run(r.id, r.ruleText, r.rationale);
      }
    }

    const memCount = Number(
      (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM memory_entries WHERE compacted = 0")
          .get() as { cnt?: number } | undefined
      )?.cnt ?? 0,
    );
    const ftsMemCount = Number(
      (
        this.db.prepare("SELECT COUNT(*) AS cnt FROM memory_entries_fts").get() as
          | { cnt?: number }
          | undefined
      )?.cnt ?? 0,
    );
    if (memCount > 0 && ftsMemCount !== memCount) {
      this.db.exec("DELETE FROM memory_entries_fts;");
      const memRows = this.listMemoryEntries({ includeCompacted: false, limit: 500 });
      const insMem = this.db.prepare(
        "INSERT INTO memory_entries_fts (entry_id, summary, key_changes_text) VALUES (?, ?, ?)",
      );
      for (const m of memRows) {
        insMem.run(m.id, m.summary, m.keyChanges.join(" "));
      }
    }
    return true;
  }

  searchLearnedRulesFts(
    ftsMatchQuery: string,
    limit = 20,
  ): Array<{ rule: LearnedRuleRecord; bm25Score: number }> {
    const trimmed = ftsMatchQuery.trim();
    if (!trimmed || !this.ensureFtsIndexesPopulated()) return [];
    try {
      const rows = this.db
        .prepare(
          `SELECT lr.*, bm25(learned_rules_fts, 0.0, 2.0, 1.0) AS raw_bm25
           FROM learned_rules_fts
           JOIN learned_rules lr ON lr.id = learned_rules_fts.rule_id
           WHERE learned_rules_fts MATCH ? AND lr.status = 'active'
           ORDER BY raw_bm25 ASC, lr.updated_at DESC
           LIMIT ?`,
        )
        .all(trimmed, Math.max(1, limit)) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        rule: {
          id: String(r.id ?? ""),
          createdAt: String(r.created_at ?? ""),
          updatedAt: String(r.updated_at ?? ""),
          status: (r.status as LearnedRuleRecord["status"]) ?? "active",
          source: (r.source as LearnedRuleRecord["source"]) ?? "agent-reflection",
          ruleText: String(r.rule_text ?? ""),
          rationale: String(r.rationale ?? ""),
          approvedBy: String(r.approved_by ?? "") || undefined,
        },
        bm25Score: Math.max(0, -Number(r.raw_bm25 ?? 0)),
      }));
    } catch {
      return [];
    }
  }

  searchMemoryEntriesFts(
    ftsMatchQuery: string,
    limit = 10,
  ): Array<{ entry: MemoryEntryRecord; bm25Score: number }> {
    const trimmed = ftsMatchQuery.trim();
    if (!trimmed || !this.ensureFtsIndexesPopulated()) return [];
    try {
      const rows = this.db
        .prepare(
          `SELECT me.*, bm25(memory_entries_fts, 0.0, 2.0, 1.2) AS raw_bm25
           FROM memory_entries_fts
           JOIN memory_entries me ON me.id = memory_entries_fts.entry_id
           WHERE memory_entries_fts MATCH ? AND me.compacted = 0
           ORDER BY raw_bm25 ASC, me.created_at DESC
           LIMIT ?`,
        )
        .all(trimmed, Math.max(1, limit)) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        entry: {
          id: String(r.id ?? ""),
          runId: String(r.run_id ?? ""),
          createdAt: String(r.created_at ?? ""),
          summary: String(r.summary ?? ""),
          keyChanges: JSON.parse(String(r.key_changes_json ?? "[]")) as string[],
          compacted: Number(r.compacted ?? 0) === 1,
        },
        bm25Score: Math.max(0, -Number(r.raw_bm25 ?? 0)),
      }));
    } catch {
      return [];
    }
  }

  // --- Golden Regression Eval Suite Cases ---

  upsertEvalCase(record: GoldenEvalCaseRecord): void {
    const cleanSignalJson = (() => {
      try {
        return JSON.stringify(scrubJsonValue(JSON.parse(record.signalJson)));
      } catch {
        return scrubSecrets(record.signalJson);
      }
    })();
    this.db
      .prepare(
        `INSERT INTO eval_cases (
          id, item_id, title, source, signal_json, expected_action_required,
          expected_priority, expected_owner, captured_from, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          item_id = excluded.item_id,
          title = excluded.title,
          source = excluded.source,
          signal_json = excluded.signal_json,
          expected_action_required = excluded.expected_action_required,
          expected_priority = excluded.expected_priority,
          expected_owner = excluded.expected_owner,
          captured_from = excluded.captured_from,
          notes = excluded.notes,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        scrubSecrets(record.itemId),
        scrubSecrets(record.title),
        scrubSecrets(record.source),
        cleanSignalJson,
        record.expectedActionRequired ? 1 : 0,
        record.expectedPriority ?? "",
        scrubSecrets(record.expectedOwner ?? ""),
        record.capturedFrom,
        scrubSecrets(record.notes),
        record.createdAt,
        record.updatedAt,
      );
  }

  getEvalCase(id: string): GoldenEvalCaseRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM eval_cases WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapEvalCaseRow(row) : undefined;
  }

  listEvalCases(limit = 100): GoldenEvalCaseRecord[] {
    const existing = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'eval_cases'")
      .get() as { name?: string } | undefined;
    if (!existing?.name) return [];
    const rows = this.db
      .prepare("SELECT * FROM eval_cases ORDER BY updated_at DESC, id ASC LIMIT ?")
      .all(Math.max(1, limit)) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEvalCaseRow(r));
  }

  removeEvalCase(id: string): boolean {
    const res = this.db.prepare("DELETE FROM eval_cases WHERE id = ?").run(id);
    return Number(res.changes ?? 0) > 0;
  }

  private mapEvalCaseRow(r: Record<string, unknown>): GoldenEvalCaseRecord {
    const prio = String(r.expected_priority ?? "");
    const expectedPriority =
      prio === "critical" || prio === "high" || prio === "medium" || prio === "low"
        ? prio
        : undefined;
    const rawCap = String(r.captured_from ?? "manual");
    const capturedFrom: GoldenEvalCaptureSource =
      rawCap === "action-dismissed" ||
      rawCap === "action-undone" ||
      rawCap === "item-override" ||
      rawCap === "manual"
        ? rawCap
        : "manual";
    return {
      id: String(r.id ?? ""),
      itemId: String(r.item_id ?? ""),
      title: String(r.title ?? ""),
      source: String(r.source ?? ""),
      signalJson: String(r.signal_json ?? "{}"),
      expectedActionRequired: Number(r.expected_action_required ?? 0) === 1,
      expectedPriority,
      expectedOwner: String(r.expected_owner ?? "") || undefined,
      capturedFrom,
      notes: String(r.notes ?? ""),
      createdAt: String(r.created_at ?? ""),
      updatedAt: String(r.updated_at ?? ""),
    };
  }

  // --- Optional Human-in-the-Loop Staged Action Queue ---

  upsertStagedAction(action: StagedActionRecord): void {
    this.db
      .prepare(
        `INSERT INTO staged_actions (
          id, run_id, item_id, created_at, updated_at, status, action_kind,
          title, rationale, target, payload_json, decided_by, execution_result
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          updated_at = excluded.updated_at,
          status = excluded.status,
          title = excluded.title,
          rationale = excluded.rationale,
          target = excluded.target,
          payload_json = excluded.payload_json,
          decided_by = excluded.decided_by,
          execution_result = excluded.execution_result`,
      )
      .run(
        action.id,
        action.runId,
        action.itemId,
        action.createdAt,
        action.updatedAt,
        action.status,
        action.kind,
        scrubSecrets(action.title),
        scrubSecrets(action.rationale),
        scrubSecrets(action.target),
        JSON.stringify(scrubJsonValue(action.payload)),
        scrubSecrets(action.decidedBy ?? ""),
        scrubSecrets(action.executionResult ?? ""),
      );
  }

  getStagedAction(id: string): StagedActionRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM staged_actions WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapStagedActionRow(row) : undefined;
  }

  listStagedActions(opts?: { status?: StagedActionStatus; limit?: number }): StagedActionRecord[] {
    const limit = opts?.limit ?? 50;
    const rows = (
      opts?.status
        ? this.db
            .prepare(
              "SELECT * FROM staged_actions WHERE status = ? ORDER BY created_at DESC LIMIT ?",
            )
            .all(opts.status, limit)
        : this.db
            .prepare("SELECT * FROM staged_actions ORDER BY created_at DESC LIMIT ?")
            .all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapStagedActionRow(r));
  }

  private mapStagedActionRow(r: Record<string, unknown>): StagedActionRecord {
    return {
      id: String(r.id ?? ""),
      runId: String(r.run_id ?? ""),
      itemId: String(r.item_id ?? ""),
      createdAt: String(r.created_at ?? ""),
      updatedAt: String(r.updated_at ?? ""),
      status: (r.status as StagedActionStatus) ?? "pending",
      kind: (r.action_kind as StagedActionKind) ?? "webhook_post",
      title: String(r.title ?? ""),
      rationale: String(r.rationale ?? ""),
      target: String(r.target ?? ""),
      payload: JSON.parse(String(r.payload_json ?? "{}")) as Record<string, unknown>,
      decidedBy: String(r.decided_by ?? "") || undefined,
      executionResult: String(r.execution_result ?? "") || undefined,
    };
  }

  appendSecurityAuditEvent(input: {
    eventType: string;
    actor?: string;
    summary: string;
    metadata?: Record<string, unknown>;
    createdAt?: string;
  }): SecurityAuditRecord {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const eventId = `sec-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const actor = scrubSecrets((input.actor ?? "runtime").trim() || "runtime");
    const eventType = input.eventType.trim() || "security_event";
    const summary = scrubSecrets(input.summary);
    const metadata = scrubJsonValue(input.metadata ?? {});
    const metadataJson = canonicalJson(metadata);

    let startedTx = false;
    const inTx = Boolean((this.db as unknown as { isTransaction?: boolean }).isTransaction);
    if (!inTx) {
      try {
        this.db.exec("BEGIN IMMEDIATE");
        startedTx = true;
      } catch (txErr) {
        const msg = txErr instanceof Error ? txErr.message : String(txErr);
        if (!/within a transaction/i.test(msg)) {
          throw txErr;
        }
      }
    }

    try {
      const lastRow = this.db
        .prepare("SELECT entry_hash FROM security_audit_log ORDER BY seq DESC LIMIT 1")
        .get() as { entry_hash?: string } | undefined;
      const prevHash = lastRow?.entry_hash ?? "0".repeat(64);
      const entryHash = sha256Hex(
        `${prevHash}|${eventId}|${createdAt}|${eventType}|${actor}|${summary}|${metadataJson}`,
      );

      const res = this.db
        .prepare(
          `INSERT INTO security_audit_log (
             event_id, created_at, event_type, actor, summary, metadata_json, prev_hash, entry_hash
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(eventId, createdAt, eventType, actor, summary, metadataJson, prevHash, entryHash);

      if (startedTx) {
        this.db.exec("COMMIT");
      }

      return {
        seq: Number(res.lastInsertRowid),
        eventId,
        createdAt,
        eventType,
        actor,
        summary,
        metadata,
        prevHash,
        entryHash,
      };
    } catch (err) {
      if (startedTx) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // ignore rollback error if SQLite already rolled back
        }
      }
      throw err;
    }
  }

  listSecurityAuditEvents(limit = 50): SecurityAuditRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM security_audit_log ORDER BY seq DESC LIMIT ?")
      .all(Math.max(1, Math.min(500, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      seq: Number(r.seq),
      eventId: String(r.event_id),
      createdAt: String(r.created_at),
      eventType: String(r.event_type),
      actor: String(r.actor),
      summary: String(r.summary),
      metadata: JSON.parse(String(r.metadata_json || "{}")) as Record<string, unknown>,
      prevHash: String(r.prev_hash),
      entryHash: String(r.entry_hash),
    }));
  }

  verifySecurityAuditChain(): {
    valid: boolean;
    totalEntries: number;
    headHash: string;
    brokenAtSeq?: number;
  } {
    const rows = this.db
      .prepare("SELECT * FROM security_audit_log ORDER BY seq ASC")
      .all() as Array<Record<string, unknown>>;
    let expectedPrev = "0".repeat(64);
    for (const r of rows) {
      const seq = Number(r.seq);
      const prevHash = String(r.prev_hash);
      const entryHash = String(r.entry_hash);
      const recomputed = sha256Hex(
        `${expectedPrev}|${String(r.event_id)}|${String(r.created_at)}|${String(r.event_type)}|${String(r.actor)}|${String(r.summary)}|${String(r.metadata_json)}`,
      );
      if (prevHash !== expectedPrev || entryHash !== recomputed) {
        return {
          valid: false,
          totalEntries: rows.length,
          headHash: entryHash,
          brokenAtSeq: seq,
        };
      }
      expectedPrev = entryHash;
    }
    return {
      valid: true,
      totalEntries: rows.length,
      headHash: expectedPrev,
    };
  }

  // --- Publication Gate Scanner & VACUUM INTO Compaction ---

  scanForSecrets(): SecretFinding[] {
    const findings: SecretFinding[] = [];
    const existingTables = new Set(
      (
        this.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name?: string }>
      )
        .map((r) => r.name ?? "")
        .filter(Boolean),
    );
    const checks: Array<{ label: string; sql: string }> = [
      { label: "runs", sql: "SELECT summary_markdown, metrics_json, data_json FROM runs" },
      { label: "items", sql: "SELECT title, next_step, summary, raw_json FROM items" },
      { label: "annotations", sql: "SELECT note, payload_json FROM annotations" },
      { label: "step_cache", sql: "SELECT output_json FROM step_cache" },
      { label: "kv_state", sql: "SELECT value_json FROM kv_state" },
      { label: "memory_entries", sql: "SELECT summary, key_changes_json FROM memory_entries" },
      { label: "learned_rules", sql: "SELECT rule_text, rationale FROM learned_rules" },
      { label: "staged_actions", sql: "SELECT title, rationale, target, payload_json, execution_result FROM staged_actions" },
      { label: "security_audit_log", sql: "SELECT summary, metadata_json FROM security_audit_log" },
      ...(existingTables.has("eval_cases")
        ? [{ label: "eval_cases", sql: "SELECT title, signal_json, notes FROM eval_cases" }]
        : []),
      ...(existingTables.has("canon_chunks")
        ? [{ label: "canon_chunks", sql: "SELECT title, body_markdown FROM canon_chunks" }]
        : []),
      ...(existingTables.has("brain_entities")
        ? [{ label: "brain_entities", sql: "SELECT name, metadata_json FROM brain_entities" }]
        : []),
      ...(existingTables.has("atomic_facts")
        ? [{ label: "atomic_facts", sql: "SELECT claim, source_ref FROM atomic_facts" }]
        : []),
      ...(existingTables.has("decisions_and_verdicts")
        ? [
            {
              label: "decisions_and_verdicts",
              sql: "SELECT title, verdict FROM decisions_and_verdicts",
            },
          ]
        : []),
    ];
    for (const check of checks) {
      const stmt = this.db.prepare(check.sql) as unknown as {
        iterate?: () => Iterable<Record<string, unknown>>;
      };
      if (typeof stmt.iterate === "function") {
        for (const row of stmt.iterate()) {
          for (const [col, val] of Object.entries(row)) {
            if (typeof val === "string" && val) {
              findings.push(...scanForLeakedSecrets(val, `sqlite:${check.label}.${col}`));
            }
          }
        }
      } else {
        const pageSize = 500;
        const pagedStmt = this.db.prepare(`${check.sql} LIMIT ? OFFSET ?`);
        let offset = 0;
        while (true) {
          const rows = pagedStmt.all(pageSize, offset) as Array<Record<string, unknown>>;
          for (const row of rows) {
            for (const [col, val] of Object.entries(row)) {
              if (typeof val === "string" && val) {
                findings.push(...scanForLeakedSecrets(val, `sqlite:${check.label}.${col}`));
              }
            }
          }
          if (rows.length < pageSize) break;
          offset += pageSize;
        }
      }
    }
    return findings;
  }

  compactSnapshot(destPath: string): void {
    const abs = path.resolve(destPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
    const escaped = abs.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
  }
}

// --- Remote Object-Storage Synchronization Helpers ---

function versionFileFor(dbPath: string): string {
  return `${path.resolve(dbPath)}.version`;
}

export function readLocalDbVersion(dbPath: string): string | undefined {
  const vf = versionFileFor(dbPath);
  if (!fs.existsSync(vf)) return undefined;
  const raw = fs.readFileSync(vf, "utf8").trim();
  return raw || undefined;
}

export function writeLocalDbVersion(dbPath: string, version: string): void {
  fs.writeFileSync(versionFileFor(dbPath), `${version}\n`, "utf8");
}

/**
 * Pulls `db/agent.db` from object storage if the remote version/generation advanced, and
 * idempotently merges all append-only `annotations/*.json` events written by the UI.
 */
export async function syncDatabaseFromStorage(
  dbPath: string,
  storage: StorageAdapter,
): Promise<{ pulledRemoteDb: boolean; remoteVersion: string; mergedAnnotations: number }> {
  if (storage.kind === "none") {
    return { pulledRemoteDb: false, remoteVersion: "0", mergedAnnotations: 0 };
  }

  let pulledRemoteDb = false;
  let remoteVersion = "0";
  const remoteMeta = await storage.statObject(STORAGE_KEYS.db);
  const localVersion = readLocalDbVersion(dbPath);

  if (remoteMeta) {
    remoteVersion = remoteMeta.version;
    if (!fs.existsSync(dbPath) || localVersion !== remoteMeta.version) {
      // Preserve any mid-run local step_cache checkpoints in case the VM crashed mid-run before uploading!
      let rescuedCacheRows: ReturnType<AgentDatabase["exportStepCacheRows"]> = [];
      if (fs.existsSync(dbPath)) {
        try {
          const prevLocalDb = new AgentDatabase(dbPath);
          try {
            rescuedCacheRows = prevLocalDb.exportStepCacheRows();
          } finally {
            prevLocalDb.close();
          }
        } catch {
          rescuedCacheRows = [];
        }
      }

      const obj = await storage.getObject(STORAGE_KEYS.db);
      if (obj) {
        fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
        for (const suffix of ["-wal", "-shm"]) {
          const walFile = `${path.resolve(dbPath)}${suffix}`;
          if (fs.existsSync(walFile)) fs.unlinkSync(walFile);
        }
        const tmp = `${path.resolve(dbPath)}.download.${process.pid}`;
        fs.writeFileSync(tmp, obj.data);
        fs.renameSync(tmp, path.resolve(dbPath));
        remoteVersion = obj.meta.version;
        writeLocalDbVersion(dbPath, remoteVersion);
        pulledRemoteDb = true;

        if (rescuedCacheRows.length > 0) {
          const mergedDb = new AgentDatabase(dbPath);
          try {
            mergedDb.mergeStepCacheRows(rescuedCacheRows);
          } finally {
            mergedDb.close();
          }
        }
      }
    }
  }

  // Merge append-only UI annotations so zero edits are lost across concurrent UI/runner writes
  const annotationKeys = await storage.listObjects(`${STORAGE_KEYS.annotationsPrefix}/`);
  let mergedAnnotations = 0;
  if (annotationKeys.length > 0) {
    const db = new AgentDatabase(dbPath);
    try {
      for (const key of annotationKeys) {
        if (!key.endsWith(".json")) continue;
        const rawObj = await storage.getObject(key);
        if (!rawObj) continue;
        try {
          const parsed = JSON.parse(rawObj.data.toString("utf8")) as AnnotationRecord;
          if (parsed.id && parsed.createdAt && parsed.targetKind) {
            db.upsertAnnotation(parsed);
            mergedAnnotations += 1;
          }
        } catch {
          // Ignore malformed annotation object
        }
      }
    } finally {
      db.close();
    }
  }

  // Merge append-only staged action decisions/executions written from stateless UI servers
  const actionKeys = await storage.listObjects(`${STORAGE_KEYS.actionDecisionsPrefix}/`);
  if (actionKeys.length > 0) {
    const db = new AgentDatabase(dbPath);
    try {
      for (const key of actionKeys) {
        if (!key.endsWith(".json")) continue;
        const rawObj = await storage.getObject(key);
        if (!rawObj) continue;
        try {
          const parsed = JSON.parse(rawObj.data.toString("utf8")) as StagedActionRecord;
          if (parsed.id && parsed.runId && parsed.status) {
            db.upsertStagedAction(parsed);
          }
        } catch {
          // Ignore malformed action record
        }
      }
    } finally {
      db.close();
    }
  }

  // Merge append-only Playbook rules taught via stateless chat/webhook replies
  const ruleKeys = await storage.listObjects(`${STORAGE_KEYS.learnedRulesPrefix}/`);
  if (ruleKeys.length > 0) {
    const db = new AgentDatabase(dbPath);
    try {
      for (const key of ruleKeys) {
        if (!key.endsWith(".json")) continue;
        const rawObj = await storage.getObject(key);
        if (!rawObj) continue;
        try {
          const parsed = JSON.parse(rawObj.data.toString("utf8")) as LearnedRuleRecord;
          if (parsed.id && parsed.ruleText && parsed.status) {
            db.upsertLearnedRule(parsed);
          }
        } catch {
          // Ignore malformed rule record
        }
      }
    } finally {
      db.close();
    }
  }

  return { pulledRemoteDb, remoteVersion, mergedAnnotations };
}

export interface PublishDatabaseOptions {
  skipRedundantPreScan?: boolean;
  maxBackupsToKeep?: number;
}

/**
 * Compacts `dbPath` via `VACUUM INTO`, scans the compacted snapshot once for leaked secrets
 * (unless `skipRedundantPreScan` is set because the caller already scanned immediately before),
 * conditionally uploads `db/agent.db` with optimistic locking (`ifVersionMatch`), and writes
 * a point-in-time backup with automatic retention pruning.
 */
export async function publishDatabaseToStorage(
  dbPath: string,
  storage: StorageAdapter,
  runId: string,
  expectedRemoteVersion?: string,
  options?: PublishDatabaseOptions,
): Promise<{
  uploadedVersion: string;
  backupKey?: string;
  prunedSidecars?: number;
  prunedBackups?: number;
}> {
  const snapshotPath = `${path.resolve(dbPath)}.snapshot.${process.pid}.db`;
  const compactedAnnotationIds = new Set<string>();
  const compactedActionStatusById = new Map<string, { status: string; updatedAt: string }>();
  const compactedRuleStatusById = new Map<string, string>();

  try {
    const db = new AgentDatabase(dbPath);
    try {
      for (const ann of db.listAnnotations(undefined, undefined, 2_000)) {
        compactedAnnotationIds.add(ann.id);
      }
      for (const act of db.listStagedActions({ limit: 2_000 })) {
        compactedActionStatusById.set(act.id, { status: act.status, updatedAt: act.updatedAt });
      }
      for (const rule of db.listLearnedRules(undefined, 2_000)) {
        compactedRuleStatusById.set(rule.id, rule.status);
      }
      db.compactSnapshot(snapshotPath);

      if (!options?.skipRedundantPreScan) {
        const snapshotDb = new AgentDatabase(snapshotPath, { readOnly: true });
        let findings: SecretFinding[] = [];
        try {
          findings = snapshotDb.scanForSecrets();
        } finally {
          snapshotDb.close();
        }
        if (findings.length > 0) {
          const detail = findings.map((f) => `${f.kind} in ${f.context}`).join("; ");
          db.appendSecurityAuditEvent({
            eventType: "publication_gate_blocked",
            actor: "publication-gate",
            summary: `Blocked cloud SQLite upload on run ${runId} due to ${findings.length} secret finding(s)`,
            metadata: { runId, findings },
          });
          throw new Error(
            `Publication gate blocked database upload - leaked secret detected: ${detail}`,
          );
        }
      }
    } finally {
      db.close();
    }

    if (storage.kind === "none") {
      return { uploadedVersion: "0", prunedSidecars: 0, prunedBackups: 0 };
    }

    const bytes = fs.readFileSync(snapshotPath);
    const precondition =
      expectedRemoteVersion !== undefined ? expectedRemoteVersion : readLocalDbVersion(dbPath) ?? "0";

    const meta = await storage.putObject(STORAGE_KEYS.db, bytes, {
      contentType: "application/vnd.sqlite3",
      ifVersionMatch: precondition,
    });
    writeLocalDbVersion(dbPath, meta.version);

    let backupKey: string | undefined;
    let prunedBackups = 0;
    const targetBackupKey = `${STORAGE_KEYS.backupPrefix}/agent-${runId}.db`;
    const maxBackupsToKeep = Math.max(1, options?.maxBackupsToKeep ?? 25);
    try {
      await storage.putObject(targetBackupKey, bytes, {
        contentType: "application/vnd.sqlite3",
      });
      backupKey = targetBackupKey;

      const backupObjects = (await storage.listObjects(`${STORAGE_KEYS.backupPrefix}/`)).filter(
        (k) => k.endsWith(".db"),
      );
      if (backupObjects.length > maxBackupsToKeep) {
        const sorted = [...backupObjects].sort();
        const excessCount = sorted.length - maxBackupsToKeep;
        const oldestToDelete = sorted
          .filter((k) => k !== targetBackupKey)
          .slice(0, excessCount);
        for (const oldKey of oldestToDelete) {
          await storage.deleteObject(oldKey);
          prunedBackups += 1;
        }
      }
    } catch (backupErr) {
      console.warn(
        `[warn] Non-fatal backup/retention warning after primary database publish: ${
          backupErr instanceof Error ? backupErr.message : String(backupErr)
        }`,
      );
    }

    // Garbage-collect append-only sidecar objects whose state is now durably inside db/agent.db
    let prunedSidecars = 0;
    try {
      const annKeys = await storage.listObjects(`${STORAGE_KEYS.annotationsPrefix}/`);
      for (const key of annKeys) {
        if (!key.endsWith(".json")) continue;
        const baseId = path.posix.basename(key, ".json");
        if (compactedAnnotationIds.has(baseId)) {
          await storage.deleteObject(key);
          prunedSidecars += 1;
        }
      }
      const actKeys = await storage.listObjects(`${STORAGE_KEYS.actionDecisionsPrefix}/`);
      for (const key of actKeys) {
        if (!key.endsWith(".json")) continue;
        const rawObj = await storage.getObject(key);
        if (!rawObj) continue;
        try {
          const parsed = JSON.parse(rawObj.data.toString("utf8")) as StagedActionRecord;
          const inDb = parsed.id ? compactedActionStatusById.get(parsed.id) : undefined;
          if (inDb && inDb.status === parsed.status && inDb.updatedAt >= parsed.updatedAt) {
            await storage.deleteObject(key);
            prunedSidecars += 1;
          }
        } catch {
          // leave unreadable sidecar untouched
        }
      }
      const ruleKeys = await storage.listObjects(`${STORAGE_KEYS.learnedRulesPrefix}/`);
      for (const key of ruleKeys) {
        if (!key.endsWith(".json")) continue;
        const rawObj = await storage.getObject(key);
        if (!rawObj) continue;
        try {
          const parsed = JSON.parse(rawObj.data.toString("utf8")) as LearnedRuleRecord;
          const inDbStatus = parsed.id ? compactedRuleStatusById.get(parsed.id) : undefined;
          if (inDbStatus && inDbStatus === parsed.status) {
            await storage.deleteObject(key);
            prunedSidecars += 1;
          }
        } catch {
          // leave unreadable sidecar untouched
        }
      }
    } catch {
      // Non-fatal if storage adapter lacks delete permissions
    }

    return { uploadedVersion: meta.version, backupKey, prunedSidecars, prunedBackups };
  } finally {
    if (fs.existsSync(snapshotPath)) {
      fs.unlinkSync(snapshotPath);
    }
  }
}
