import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { observeRunnerControl } from "../security/control-evidence.ts";
import { scrubSecrets } from "../security/redact.ts";
import { AgentDatabase, openReadOnlySqlite } from "../storage/db.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";

export type TrustDialStage = "shadow" | "approval" | "autopilot";

export type TrustReviewVerdict = "match" | "mismatch";

export type TrustActionDisposition =
  | "hold_silent_shadow"
  | "stage_for_approval"
  | "auto_execute_within_caps";

export interface TrustItemReviewRecord {
  id: string;
  runId: string;
  itemId: string;
  verdict: TrustReviewVerdict;
  reviewerEmail: string;
  note?: string;
  reviewedAt: string;
}

export interface TrustGraduationReadiness {
  stage: TrustDialStage;
  stageLabel: string;
  totalReviewedItems: number;
  matchedItems: number;
  mismatchedItems: number;
  distinctRunsReviewed: number;
  agreementRate: number;
  minRequiredReviews: number;
  minRequiredRuns: number;
  minAgreementRate: number;
  readyForNextStage: boolean;
  recommendedNextStage: TrustDialStage | null;
  plainEnglishStatus: string;
  updatedAt: string;
  updatedBy: string;
  recentReviews: TrustItemReviewRecord[];
}

export interface SetTrustDialStageOptions {
  repoDir: string;
  dbPath?: string;
  stage: TrustDialStage;
  actorEmail: string;
  persistConfigEnv?: boolean;
}

export interface RecordTrustItemReviewOptions {
  repoDir: string;
  dbPath?: string;
  runId: string;
  itemId: string;
  verdict: TrustReviewVerdict;
  reviewerEmail: string;
  note?: string;
}

export interface EvaluateTrustModeExecutionGateOptions {
  stage: TrustDialStage;
  isExternalClientTarget?: boolean;
  isLiveCmsPublish?: boolean;
  exceedsSpendOrBulkCap?: boolean;
}

export interface TrustModeExecutionGateResult {
  allowOutboundDigest: boolean;
  actionDisposition: TrustActionDisposition;
  reason: string;
}

export const TRUST_DIAL_KV_KEY = "trust_graduation_dial_v1";

const DEFAULT_MIN_REQUIRED_REVIEWS = 10;
const DEFAULT_MIN_REQUIRED_RUNS = 3;
const DEFAULT_MIN_AGREEMENT_RATE = 0.9;
const MAX_STORED_REVIEWS = 2_000;
const MAX_RECENT_REVIEWS = 50;

interface PersistedTrustDialPayload extends TrustGraduationReadiness {
  version: 1;
  reviews: TrustItemReviewRecord[];
}

export function isValidTrustDialStage(value: unknown): value is TrustDialStage {
  return value === "shadow" || value === "approval" || value === "autopilot";
}

export function isValidTrustReviewVerdict(value: unknown): value is TrustReviewVerdict {
  return value === "match" || value === "mismatch";
}

export function getTrustDialStageLabel(
  stage: TrustDialStage,
): "Shadow Mode (Silent)" | "Approval Required" | "Guardrailed Autopilot" {
  switch (stage) {
    case "shadow":
      return "Shadow Mode (Silent)";
    case "approval":
      return "Approval Required";
    case "autopilot":
      return "Guardrailed Autopilot";
  }
}

function readConfigEnvMap(repoDir: string): Record<string, string> {
  const resolvedRepo = path.resolve(repoDir);
  const out: Record<string, string> = {};
  for (const fileName of ["agent.config.env.example", "agent.config.env"]) {
    const filePath = path.join(resolvedRepo, fileName);
    if (fs.existsSync(filePath)) {
      try {
        Object.assign(out, parseEnvFileContent(fs.readFileSync(filePath, "utf8")));
      } catch {
        // Ignore unreadable config file and rely on defaults
      }
    }
  }
  return out;
}

function resolveDefaultDbPath(repoDir: string, dbPathOverride?: string): string {
  if (dbPathOverride?.trim()) {
    return path.resolve(dbPathOverride.trim());
  }
  const resolvedRepo = path.resolve(repoDir);
  const envMap = readConfigEnvMap(resolvedRepo);
  const configuredDataDir = envMap.AGENT_DATA_DIR?.trim();
  const dataDir = configuredDataDir
    ? path.resolve(resolvedRepo, configuredDataDir)
    : path.join(resolvedRepo, ".agent-data");
  return path.join(dataDir, "agent.db");
}

function resolveFallbackStageFromConfig(repoDir: string): TrustDialStage {
  const resolvedRepo = path.resolve(repoDir);
  const cfgPath = path.join(resolvedRepo, "agent.config.env");
  if (!fs.existsSync(cfgPath)) {
    return "approval";
  }
  try {
    const parsed = parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"));
    const raw = parsed.AGENT_TRUST_MODE?.trim().toLowerCase();
    if (raw === "shadow") {
      return "shadow";
    }
    if (raw === "autopilot") {
      return "autopilot";
    }
    if (raw === "approval") {
      return "approval";
    }
  } catch {
    // Fall back to safe approval default
  }
  return "approval";
}

function normalizeReviewRecord(raw: unknown): TrustItemReviewRecord | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const runId = typeof obj.runId === "string" ? scrubSecrets(obj.runId.trim()) : "";
  const itemId = typeof obj.itemId === "string" ? scrubSecrets(obj.itemId.trim()) : "";
  const verdict = obj.verdict;
  if (!runId || !itemId || !isValidTrustReviewVerdict(verdict)) {
    return undefined;
  }
  const id =
    typeof obj.id === "string" && obj.id.trim()
      ? scrubSecrets(obj.id.trim())
      : `review-${crypto.randomBytes(6).toString("hex")}`;
  const reviewerEmail =
    typeof obj.reviewerEmail === "string" && obj.reviewerEmail.trim()
      ? scrubSecrets(obj.reviewerEmail.trim().toLowerCase())
      : "operator";
  const reviewedAt =
    typeof obj.reviewedAt === "string" && obj.reviewedAt.trim()
      ? obj.reviewedAt.trim()
      : new Date().toISOString();
  const rawNote = typeof obj.note === "string" ? scrubSecrets(obj.note.trim()) : "";
  return {
    id,
    runId,
    itemId,
    verdict,
    reviewerEmail,
    ...(rawNote ? { note: rawNote } : {}),
    reviewedAt,
  };
}

function deduplicateReviews(records: readonly TrustItemReviewRecord[]): TrustItemReviewRecord[] {
  const seen = new Set<string>();
  const deduped: TrustItemReviewRecord[] = [];
  for (const rec of records) {
    const key = `${rec.runId}\u0000${rec.itemId}\u0000${rec.reviewerEmail.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(rec);
    if (deduped.length >= MAX_STORED_REVIEWS) {
      break;
    }
  }
  return deduped;
}

function roundAgreementRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) {
    return 0;
  }
  if (rate >= 1) {
    return 1;
  }
  return Math.round(rate * 10_000) / 10_000;
}

function formatPlainEnglishStatus(params: {
  stage: TrustDialStage;
  totalReviewedItems: number;
  matchedItems: number;
  distinctRunsReviewed: number;
  agreementRate: number;
  minRequiredReviews: number;
  minRequiredRuns: number;
  minAgreementRate: number;
  readyForNextStage: boolean;
  recommendedNextStage: TrustDialStage | null;
}): string {
  const pct = Math.round(params.agreementRate * 100);
  const requiredPct = Math.round(params.minAgreementRate * 100);

  if (params.stage === "autopilot") {
    if (params.totalReviewedItems === 0) {
      return "Guardrailed Autopilot active: routine actions auto-execute within caps while live CMS, external client, and high-spend actions stage for approval.";
    }
    const runLabel = params.distinctRunsReviewed === 1 ? "run" : "runs";
    return `Guardrailed Autopilot active (${params.matchedItems}/${params.totalReviewedItems} items matched human review across ${params.distinctRunsReviewed} ${runLabel}, ${pct}%).`;
  }

  const nextStage: TrustDialStage = params.stage === "shadow" ? "approval" : "autopilot";
  const nextLabel = getTrustDialStageLabel(nextStage);
  const runNoun =
    params.stage === "shadow"
      ? params.distinctRunsReviewed === 1
        ? "shadow run"
        : "shadow runs"
      : params.distinctRunsReviewed === 1
        ? "run"
        : "runs";

  if (params.readyForNextStage && params.recommendedNextStage) {
    return `${params.matchedItems}/${params.totalReviewedItems} items matched human review across ${params.distinctRunsReviewed} ${runNoun} (${pct}%): ready to graduate to ${getTrustDialStageLabel(params.recommendedNextStage)}.`;
  }

  if (params.totalReviewedItems === 0) {
    const pluralRunNoun = params.stage === "shadow" ? "shadow runs" : "runs";
    return `${getTrustDialStageLabel(params.stage)} active: review at least ${params.minRequiredReviews} items across ${params.minRequiredRuns} ${pluralRunNoun} (${requiredPct}%+ agreement) to graduate to ${nextLabel}.`;
  }

  const neededParts: string[] = [];
  const missingItems = Math.max(0, params.minRequiredReviews - params.totalReviewedItems);
  const missingRuns = Math.max(0, params.minRequiredRuns - params.distinctRunsReviewed);
  if (missingItems > 0) {
    neededParts.push(`${missingItems} more reviewed ${missingItems === 1 ? "item" : "items"}`);
  }
  if (missingRuns > 0) {
    neededParts.push(`${missingRuns} more distinct ${missingRuns === 1 ? "run" : "runs"}`);
  }
  if (params.agreementRate < params.minAgreementRate) {
    neededParts.push(`${requiredPct}%+ agreement`);
  }

  return `${params.matchedItems}/${params.totalReviewedItems} items matched human review across ${params.distinctRunsReviewed} ${runNoun} (${pct}%): need ${neededParts.join(" and ")} to graduate to ${nextLabel}.`;
}

function buildPersistedState(input: {
  stage: TrustDialStage;
  reviews: readonly TrustItemReviewRecord[];
  updatedAt: string;
  updatedBy: string;
  minRequiredReviews?: number;
  minRequiredRuns?: number;
  minAgreementRate?: number;
}): PersistedTrustDialPayload {
  const deduped = deduplicateReviews(input.reviews);
  const totalReviewedItems = deduped.length;
  let matchedItems = 0;
  let mismatchedItems = 0;
  const distinctRuns = new Set<string>();

  for (const rev of deduped) {
    if (rev.verdict === "match") {
      matchedItems += 1;
    } else {
      mismatchedItems += 1;
    }
    if (rev.runId) {
      distinctRuns.add(rev.runId);
    }
  }

  const distinctRunsReviewed = distinctRuns.size;
  const agreementRate =
    totalReviewedItems > 0 ? roundAgreementRate(matchedItems / totalReviewedItems) : 0;

  const minRequiredReviews =
    typeof input.minRequiredReviews === "number" &&
    Number.isFinite(input.minRequiredReviews) &&
    input.minRequiredReviews >= 1
      ? Math.floor(input.minRequiredReviews)
      : DEFAULT_MIN_REQUIRED_REVIEWS;
  const minRequiredRuns =
    typeof input.minRequiredRuns === "number" &&
    Number.isFinite(input.minRequiredRuns) &&
    input.minRequiredRuns >= 1
      ? Math.floor(input.minRequiredRuns)
      : DEFAULT_MIN_REQUIRED_RUNS;
  const minAgreementRate =
    typeof input.minAgreementRate === "number" &&
    Number.isFinite(input.minAgreementRate) &&
    input.minAgreementRate > 0 &&
    input.minAgreementRate <= 1
      ? input.minAgreementRate
      : DEFAULT_MIN_AGREEMENT_RATE;

  const meetsGraduationThresholds =
    totalReviewedItems >= minRequiredReviews &&
    distinctRunsReviewed >= minRequiredRuns &&
    agreementRate >= minAgreementRate;

  const nextStageCandidate: TrustDialStage | null =
    input.stage === "shadow" ? "approval" : input.stage === "approval" ? "autopilot" : null;

  const readyForNextStage = nextStageCandidate !== null && meetsGraduationThresholds;
  const recommendedNextStage: TrustDialStage | null = readyForNextStage
    ? nextStageCandidate
    : null;

  const plainEnglishStatus = formatPlainEnglishStatus({
    stage: input.stage,
    totalReviewedItems,
    matchedItems,
    distinctRunsReviewed,
    agreementRate,
    minRequiredReviews,
    minRequiredRuns,
    minAgreementRate,
    readyForNextStage,
    recommendedNextStage,
  });

  return {
    version: 1,
    stage: input.stage,
    stageLabel: getTrustDialStageLabel(input.stage),
    totalReviewedItems,
    matchedItems,
    mismatchedItems,
    distinctRunsReviewed,
    agreementRate,
    minRequiredReviews,
    minRequiredRuns,
    minAgreementRate,
    readyForNextStage,
    recommendedNextStage,
    plainEnglishStatus,
    updatedAt: input.updatedAt,
    updatedBy: scrubSecrets(input.updatedBy.trim()) || "system",
    recentReviews: deduped.slice(0, MAX_RECENT_REVIEWS),
    reviews: deduped,
  };
}

function toPublicReadiness(payload: PersistedTrustDialPayload): TrustGraduationReadiness {
  return {
    stage: payload.stage,
    stageLabel: payload.stageLabel,
    totalReviewedItems: payload.totalReviewedItems,
    matchedItems: payload.matchedItems,
    mismatchedItems: payload.mismatchedItems,
    distinctRunsReviewed: payload.distinctRunsReviewed,
    agreementRate: payload.agreementRate,
    minRequiredReviews: payload.minRequiredReviews,
    minRequiredRuns: payload.minRequiredRuns,
    minAgreementRate: payload.minAgreementRate,
    readyForNextStage: payload.readyForNextStage,
    recommendedNextStage: payload.recommendedNextStage,
    plainEnglishStatus: payload.plainEnglishStatus,
    updatedAt: payload.updatedAt,
    updatedBy: payload.updatedBy,
    recentReviews: payload.recentReviews,
  };
}

function parseRawStoredState(
  raw: unknown,
  fallbackStage: TrustDialStage,
  fallbackUpdatedAt?: string,
): PersistedTrustDialPayload | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const stage: TrustDialStage = isValidTrustDialStage(obj.stage) ? obj.stage : fallbackStage;
  const rawReviewsList = Array.isArray(obj.reviews)
    ? obj.reviews
    : Array.isArray(obj.recentReviews)
      ? obj.recentReviews
      : [];
  const normalizedReviews: TrustItemReviewRecord[] = [];
  for (const item of rawReviewsList) {
    const norm = normalizeReviewRecord(item);
    if (norm) {
      normalizedReviews.push(norm);
    }
  }
  const updatedAt =
    typeof obj.updatedAt === "string" && obj.updatedAt.trim()
      ? obj.updatedAt.trim()
      : fallbackUpdatedAt || new Date().toISOString();
  const updatedBy =
    typeof obj.updatedBy === "string" && obj.updatedBy.trim()
      ? scrubSecrets(obj.updatedBy.trim())
      : "system";

  return buildPersistedState({
    stage,
    reviews: normalizedReviews,
    updatedAt,
    updatedBy,
    minRequiredReviews:
      typeof obj.minRequiredReviews === "number" ? obj.minRequiredReviews : undefined,
    minRequiredRuns: typeof obj.minRequiredRuns === "number" ? obj.minRequiredRuns : undefined,
    minAgreementRate: typeof obj.minAgreementRate === "number" ? obj.minAgreementRate : undefined,
  });
}

function readPersistedStateReadOnly(
  dbPath: string,
  fallbackStage: TrustDialStage,
  strict = false,
): PersistedTrustDialPayload | undefined {
  if (!fs.existsSync(dbPath)) {
    return undefined;
  }
  try {
    const ro = openReadOnlySqlite(dbPath);
    try {
      const hasKv = ro
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'kv_state'")
        .get() as { ok?: number } | undefined;
      if (!hasKv?.ok) {
        return undefined;
      }
      const row = ro
        .prepare("SELECT value_json, updated_at FROM kv_state WHERE key = ?")
        .get(TRUST_DIAL_KV_KEY) as { value_json?: string; updated_at?: string } | undefined;
      if (!row?.value_json) {
        return undefined;
      }
      const parsed: unknown = JSON.parse(row.value_json);
      if (strict && !isValidTrustDialStage((parsed as { stage?: unknown })?.stage)) {
        throw new Error("Invalid saved trust stage.");
      }
      return parseRawStoredState(parsed, fallbackStage, row.updated_at);
    } finally {
      ro.close();
    }
  } catch (err) {
    if (strict) throw err;
    return undefined;
  }
}

interface TrustContext {
  repoDir: string;
  dbPath: string;
  storage: StorageAdapter;
  trustMode?: TrustDialStage;
}

// The dashboard and runner can have separate SQLite snapshots between scheduled runs.
export async function loadSharedTrustDialState(ctx: TrustContext): Promise<TrustGraduationReadiness> {
  const fallback = ctx.trustMode ?? resolveFallbackStageFromConfig(ctx.repoDir);
  let stored: PersistedTrustDialPayload | undefined;
  let stage: TrustDialStage;
  try {
    stored = readPersistedStateReadOnly(ctx.dbPath, fallback, true);
    const object = ctx.storage.kind === "none" ? null : await ctx.storage.getObject(STORAGE_KEYS.trustStage);
    const shared: unknown = object ? JSON.parse(object.data.toString("utf8"))?.stage : undefined;
    if (object && !isValidTrustDialStage(shared)) throw new Error();
    stage = isValidTrustDialStage(shared) ? shared : stored?.stage ?? fallback;
  } catch {
    throw new Error("Cannot verify the shared trust stage. Outbound actions are on hold.");
  }
  return toPublicReadiness(buildPersistedState({
    stage,
    reviews: stored?.reviews ?? [],
    updatedAt: stored?.updatedAt ?? new Date().toISOString(),
    updatedBy: stored?.updatedBy ?? "system",
    minRequiredReviews: stored?.minRequiredReviews,
    minRequiredRuns: stored?.minRequiredRuns,
    minAgreementRate: stored?.minAgreementRate,
  }));
}

export async function setSharedTrustDialStage(
  storage: StorageAdapter,
  opts: SetTrustDialStageOptions,
): Promise<TrustGraduationReadiness> {
  const previous = storage.kind === "none" ? null : await storage.statObject(STORAGE_KEYS.trustStage);
  const updated = setTrustDialStage(opts);
  if (storage.kind !== "none") {
    await storage.putObject(STORAGE_KEYS.trustStage, JSON.stringify({ stage: updated.stage }), {
      contentType: "application/json",
      ifVersionMatch: previous?.version ?? "0",
    });
  }
  return updated;
}

export async function shouldHoldOutbound(ctx: TrustContext): Promise<boolean> {
  const { stage } = await loadSharedTrustDialState(ctx);
  observeRunnerControl("trust", stage);
  return !evaluateTrustModeExecutionGate({ stage }).allowOutboundDigest;
}

function updateConfigEnvTrustMode(repoDir: string, stage: TrustDialStage): void {
  const cfgPath = path.join(path.resolve(repoDir), "agent.config.env");
  if (!fs.existsSync(cfgPath)) {
    return;
  }
  const existingContent = fs.readFileSync(cfgPath, "utf8");
  const activeKeyPattern = /^(?:export\s+)?AGENT_TRUST_MODE\s*=.*$/m;
  let updatedContent: string;
  if (activeKeyPattern.test(existingContent)) {
    updatedContent = existingContent.replace(activeKeyPattern, `AGENT_TRUST_MODE="${stage}"`);
  } else {
    const prefix =
      existingContent.length > 0 && !existingContent.endsWith("\n")
        ? `${existingContent}\n`
        : existingContent;
    updatedContent = `${prefix}AGENT_TRUST_MODE="${stage}"\n`;
  }
  fs.writeFileSync(cfgPath, updatedContent, "utf8");
}

/**
 * Loads the current 3-Stage Trust Graduation Dial state and readiness metrics.
 * Safely inspects SQLite `kv_state` via `openReadOnlySqlite` (checking `sqlite_master`
 * first so fresh or empty databases never throw), falling back to `AGENT_TRUST_MODE`
 * in `agent.config.env` (default `"approval"`, or `"shadow"` when `AGENT_TRUST_MODE="shadow"`).
 */
export function loadTrustDialState(
  repoDir: string,
  dbPathOverride?: string,
): TrustGraduationReadiness {
  const resolvedRepo = path.resolve(repoDir);
  const resolvedDbPath = resolveDefaultDbPath(resolvedRepo, dbPathOverride);
  const fallbackStage = resolveFallbackStageFromConfig(resolvedRepo);

  const stored = readPersistedStateReadOnly(resolvedDbPath, fallbackStage);
  if (stored) {
    return toPublicReadiness(stored);
  }

  return toPublicReadiness(
    buildPersistedState({
      stage: fallbackStage,
      reviews: [],
      updatedAt: new Date().toISOString(),
      updatedBy: "system",
    }),
  );
}

/**
 * Transitions the Trust Graduation Dial to `shadow`, `approval`, or `autopilot`,
 * persists to SQLite `kv_state` (`"trust_graduation_dial_v1"`), appends a hash-chained
 * `security_audit_log` event (`trust_dial_stage_changed`), and updates `AGENT_TRUST_MODE`
 * in `agent.config.env` when present unless `persistConfigEnv === false`.
 */
export function setTrustDialStage(opts: SetTrustDialStageOptions): TrustGraduationReadiness {
  if (!isValidTrustDialStage(opts.stage)) {
    throw new Error(
      `Invalid trust dial stage "${String(opts.stage)}". Expected "shadow", "approval", or "autopilot".`,
    );
  }

  const resolvedRepo = path.resolve(opts.repoDir);
  const resolvedDbPath = resolveDefaultDbPath(resolvedRepo, opts.dbPath);
  const fallbackStage = resolveFallbackStageFromConfig(resolvedRepo);
  const actorEmail = scrubSecrets(opts.actorEmail.trim()) || "operator";
  const nowIso = new Date().toISOString();

  const db = new AgentDatabase(resolvedDbPath);
  let nextPersisted: PersistedTrustDialPayload;
  try {
    const rawExisting = db.getState<unknown>(TRUST_DIAL_KV_KEY);
    const existing = parseRawStoredState(rawExisting, fallbackStage, nowIso);
    const previousStage = existing?.stage ?? fallbackStage;

    nextPersisted = buildPersistedState({
      stage: opts.stage,
      reviews: existing?.reviews ?? [],
      updatedAt: nowIso,
      updatedBy: actorEmail,
      minRequiredReviews: existing?.minRequiredReviews,
      minRequiredRuns: existing?.minRequiredRuns,
      minAgreementRate: existing?.minAgreementRate,
    });

    db.setState(TRUST_DIAL_KV_KEY, nextPersisted);
    db.appendSecurityAuditEvent({
      eventType: "trust_dial_stage_changed",
      actor: actorEmail,
      summary: `Trust dial stage changed from ${previousStage} to ${opts.stage} (${nextPersisted.stageLabel}) by ${actorEmail}`,
      metadata: {
        previousStage,
        stage: opts.stage,
        stageLabel: nextPersisted.stageLabel,
        totalReviewedItems: nextPersisted.totalReviewedItems,
        matchedItems: nextPersisted.matchedItems,
        distinctRunsReviewed: nextPersisted.distinctRunsReviewed,
        agreementRate: nextPersisted.agreementRate,
        readyForNextStage: nextPersisted.readyForNextStage,
      },
      createdAt: nowIso,
    });
  } finally {
    db.close();
  }

  if (opts.persistConfigEnv !== false) {
    updateConfigEnvTrustMode(resolvedRepo, opts.stage);
  }

  return toPublicReadiness(nextPersisted);
}

/**
 * Records a human `"match"` or `"mismatch"` comparison review for a specific run item.
 * Deduplicates by `runId + itemId + reviewerEmail` so updating a verdict replaces the
 * reviewer's prior entry, recomputes `agreementRate` and `distinctRunsReviewed`, and
 * writes an item annotation into `AgentDatabase` whenever a `"mismatch"` includes a note.
 */
export function recordTrustItemReview(
  opts: RecordTrustItemReviewOptions,
): TrustGraduationReadiness {
  const cleanRunId = scrubSecrets(opts.runId.trim());
  const cleanItemId = scrubSecrets(opts.itemId.trim());
  if (!cleanRunId) {
    throw new Error("recordTrustItemReview requires a non-empty runId.");
  }
  if (!cleanItemId) {
    throw new Error("recordTrustItemReview requires a non-empty itemId.");
  }
  if (!isValidTrustReviewVerdict(opts.verdict)) {
    throw new Error(
      `Invalid trust review verdict "${String(opts.verdict)}". Expected "match" or "mismatch".`,
    );
  }

  const cleanReviewerEmail = scrubSecrets(opts.reviewerEmail.trim().toLowerCase()) || "operator";
  const cleanNote = opts.note !== undefined ? scrubSecrets(opts.note.trim()) : "";
  const nowIso = new Date().toISOString();

  const resolvedRepo = path.resolve(opts.repoDir);
  const resolvedDbPath = resolveDefaultDbPath(resolvedRepo, opts.dbPath);
  const fallbackStage = resolveFallbackStageFromConfig(resolvedRepo);

  const db = new AgentDatabase(resolvedDbPath);
  let nextPersisted: PersistedTrustDialPayload;
  try {
    const rawExisting = db.getState<unknown>(TRUST_DIAL_KV_KEY);
    const existing = parseRawStoredState(rawExisting, fallbackStage, nowIso);
    const priorReviews = existing?.reviews ?? [];

    const existingMatch = priorReviews.find(
      (r) =>
        r.runId === cleanRunId &&
        r.itemId === cleanItemId &&
        r.reviewerEmail.toLowerCase() === cleanReviewerEmail,
    );

    const reviewRecord: TrustItemReviewRecord = {
      id:
        existingMatch?.id ??
        `review-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
      runId: cleanRunId,
      itemId: cleanItemId,
      verdict: opts.verdict,
      reviewerEmail: cleanReviewerEmail,
      ...(cleanNote ? { note: cleanNote } : {}),
      reviewedAt: nowIso,
    };

    const remainingReviews = priorReviews.filter(
      (r) =>
        !(
          r.runId === cleanRunId &&
          r.itemId === cleanItemId &&
          r.reviewerEmail.toLowerCase() === cleanReviewerEmail
        ),
    );

    const activeStage = existing?.stage ?? fallbackStage;
    nextPersisted = buildPersistedState({
      stage: activeStage,
      reviews: [reviewRecord, ...remainingReviews],
      updatedAt: nowIso,
      updatedBy: cleanReviewerEmail,
      minRequiredReviews: existing?.minRequiredReviews,
      minRequiredRuns: existing?.minRequiredRuns,
      minAgreementRate: existing?.minAgreementRate,
    });

    db.setState(TRUST_DIAL_KV_KEY, nextPersisted);

    if (opts.verdict === "mismatch" && cleanNote) {
      db.upsertAnnotation({
        id: `ann-trust-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
        createdAt: nowIso,
        authorEmail: cleanReviewerEmail,
        targetKind: "item",
        targetId: cleanItemId,
        formKind: "trust_review_mismatch",
        note: cleanNote,
        payload: {
          runId: cleanRunId,
          itemId: cleanItemId,
          verdict: "mismatch",
          stage: activeStage,
          reviewId: reviewRecord.id,
        },
      });
    }
  } finally {
    db.close();
  }

  return toPublicReadiness(nextPersisted);
}

/**
 * Evaluates outbound notification and action execution boundaries for the active Trust Dial stage:
 * - `"shadow"`: suppresses outbound digests and holds all actions silently while collecting metrics.
 * - `"approval"`: allows outbound digests and stages all proposed actions for human approval.
 * - `"autopilot"`: allows outbound digests and auto-executes routine actions within caps, while still
 *   staging external client targets, live CMS publishes, and cap-exceeding spend/bulk actions.
 */
export function evaluateTrustModeExecutionGate(
  opts: EvaluateTrustModeExecutionGateOptions,
): TrustModeExecutionGateResult {
  if (!isValidTrustDialStage(opts.stage)) {
    throw new Error(
      `Invalid trust dial stage "${String(opts.stage)}". Expected "shadow", "approval", or "autopilot".`,
    );
  }

  switch (opts.stage) {
    case "shadow":
      return {
        allowOutboundDigest: false,
        actionDisposition: "hold_silent_shadow",
        reason:
          "Shadow Mode (Silent) holds all outbound digests and external actions while recording shadow comparison metrics.",
      };
    case "approval":
      return {
        allowOutboundDigest: true,
        actionDisposition: "stage_for_approval",
        reason:
          "Approval Required allows internal outbound digests while staging all proposed actions for human approval.",
      };
    case "autopilot": {
      const triggeredBoundaries: string[] = [];
      if (opts.isExternalClientTarget) {
        triggeredBoundaries.push("external client target");
      }
      if (opts.isLiveCmsPublish) {
        triggeredBoundaries.push("live CMS publish");
      }
      if (opts.exceedsSpendOrBulkCap) {
        triggeredBoundaries.push("spend or bulk cap exceeded");
      }
      if (triggeredBoundaries.length > 0) {
        return {
          allowOutboundDigest: true,
          actionDisposition: "stage_for_approval",
          reason: `Guardrailed Autopilot staged action for human approval due to guardrail boundary: ${triggeredBoundaries.join(", ")}.`,
        };
      }
      return {
        allowOutboundDigest: true,
        actionDisposition: "auto_execute_within_caps",
        reason:
          "Guardrailed Autopilot approved automatic execution within configured spend, bulk, CMS, and target caps.",
      };
    }
  }
}
