import { assertNotInEmergencyLockdown } from "../security/defense-layers.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  canonicalJson,
  type PipelineTriggerRequest,
  sha256Hex,
} from "../storage/db.ts";
import {
  evaluateWithSpecialtyJudge,
  resolveSpecialtyJudgeDescriptor,
  type SpecialtyJudgeVerdict,
} from "./specialty-judges.ts";

export interface WakeupSettings {
  enabled: boolean;
  debounceSeconds: number;
  minJudgeConfidence: number;
  judgeId?: string;
  urgentPatterns: string[];
  quietHours: {
    enabled: boolean;
    startHour: number;
    endHour: number;
    timezoneOffsetMinutes: number;
    bypassPriorities: Array<"critical" | "high">;
  };
}

export interface WakeupDecision {
  decision: "wake_immediately" | "queue_for_schedule" | "drop_duplicate";
  reason: string;
  debounceUntilIso?: string;
  estimatedPromptsUsed: 0;
  eventHash: string;
  matchedSignal?: string;
}

const WAKEUP_SETTINGS_KEY = "wakeup_settings_v1";
const WAKEUP_DEDUP_KEY = "wakeup_dedup_v1";
const WAKEUP_DEBOUNCE_KEY = "wakeup_debounce_v1";
const QUIET_HOURS_BUFFER_KEY = "quiet_hours_buffer_v1";
const FALLBACK_TRIGGER_STATE_KEY = "pipeline_trigger_request_v1";

const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const MAX_DEDUP_ENTRIES = 500;

interface DebounceWindowState {
  untilMs: number;
  untilIso: string;
  startedAtMs: number;
  coalescedCount: number;
}

interface BufferedQuietHoursItem {
  itemId: string;
  title: string;
  priority: AgentItemRecord["priority"];
  summary: string;
  owner: string;
  bufferedAt: string;
}

const BUILTIN_URGENT_RULES: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "5xx",
    regex:
      /\b(?:5xx|http\s+5\d\d|status(?:_code|code)?\s*[:=]\s*5\d\d|50[0234]\s+(?:error|bad\s+gateway|service\s+unavailable|gateway\s+timeout))\b/i,
  },
  {
    label: "p1",
    regex: /\bp[01]\b/i,
  },
  {
    label: "sev1",
    regex: /\bsev[-\s]?[01]\b/i,
  },
  {
    label: "sla breach",
    regex: /(?<!no\s)(?<!zero\s)\bsla\s+(?:breach|breached|violation|violated|missed)\b/i,
  },
  {
    label: "missed call",
    regex: /(?<!no\s)(?<!zero\s)\bmissed\s+calls?\b/i,
  },
  {
    label: "disapproved",
    regex: /\b(?:disapproved|ad\s+disapproval)\b/i,
  },
  {
    label: "spend spike",
    regex: /(?<!no\s)(?<!zero\s)\bspend\s+spikes?\b/i,
  },
  {
    label: "outage",
    regex: /(?<!no\s)(?<!zero\s)\b(?:outages?|service\s+down)\b/i,
  },
  {
    label: "enterprise",
    regex: /\benterprise\b/i,
  },
  {
    label: "urgent",
    regex: /(?<!non[-\s])(?<!not\s)\b(?:urgent|critical)\b/i,
  },
];

const PRIORITY_ORDER: Readonly<Record<string, number>> = {
  critical: 1,
  high: 2,
  medium: 3,
  low: 4,
};

function createDefaultWakeupSettings(): WakeupSettings {
  return {
    enabled: true,
    debounceSeconds: 15,
    minJudgeConfidence: 0.75,
    urgentPatterns: [],
    quietHours: {
      enabled: false,
      startHour: 20,
      endHour: 8,
      timezoneOffsetMinutes: 0,
      bypassPriorities: ["critical"],
    },
  };
}

function clampHour(raw: number | undefined, fallback: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  const rounded = Math.floor(raw);
  if (rounded < 0) return 0;
  if (rounded > 23) return rounded % 24;
  return rounded;
}

function normalizeWakeupSettings(raw?: Partial<WakeupSettings>): WakeupSettings {
  const defaults = createDefaultWakeupSettings();
  if (!raw) {
    return defaults;
  }

  const debounceSeconds =
    typeof raw.debounceSeconds === "number" &&
    Number.isFinite(raw.debounceSeconds) &&
    raw.debounceSeconds >= 0
      ? Math.round(raw.debounceSeconds)
      : defaults.debounceSeconds;

  const minJudgeConfidence =
    typeof raw.minJudgeConfidence === "number" &&
    Number.isFinite(raw.minJudgeConfidence) &&
    raw.minJudgeConfidence > 0 &&
    raw.minJudgeConfidence <= 1
      ? Math.round(raw.minJudgeConfidence * 1000) / 1000
      : defaults.minJudgeConfidence;

  const judgeId =
    typeof raw.judgeId === "string" && raw.judgeId.trim()
      ? scrubSecrets(raw.judgeId.trim())
      : undefined;

  const urgentPatterns = Array.isArray(raw.urgentPatterns)
    ? raw.urgentPatterns
        .filter((p): p is string => typeof p === "string")
        .map((p) => scrubSecrets(p.trim()))
        .filter((p) => p.length > 0)
    : defaults.urgentPatterns;

  const rawQh = raw.quietHours;
  const bypassPriorities: Array<"critical" | "high"> = Array.isArray(rawQh?.bypassPriorities)
    ? rawQh.bypassPriorities.filter(
        (p): p is "critical" | "high" => p === "critical" || p === "high",
      )
    : defaults.quietHours.bypassPriorities;

  const tzOffset =
    typeof rawQh?.timezoneOffsetMinutes === "number" &&
    Number.isFinite(rawQh.timezoneOffsetMinutes)
      ? Math.max(-840, Math.min(840, Math.trunc(rawQh.timezoneOffsetMinutes)))
      : defaults.quietHours.timezoneOffsetMinutes;

  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : defaults.enabled,
    debounceSeconds,
    minJudgeConfidence,
    ...(judgeId ? { judgeId } : {}),
    urgentPatterns,
    quietHours: {
      enabled:
        typeof rawQh?.enabled === "boolean" ? rawQh.enabled : defaults.quietHours.enabled,
      startHour: clampHour(rawQh?.startHour, defaults.quietHours.startHour),
      endHour: clampHour(rawQh?.endHour, defaults.quietHours.endHour),
      timezoneOffsetMinutes: tzOffset,
      bypassPriorities,
    },
  };
}

function readWakeupSettingsFromDb(db: AgentDatabase): WakeupSettings {
  const stored = db.getState<Partial<WakeupSettings>>(WAKEUP_SETTINGS_KEY);
  return normalizeWakeupSettings(stored);
}

export function loadWakeupSettings(dbPath: string): WakeupSettings {
  const db = new AgentDatabase(dbPath);
  try {
    return readWakeupSettingsFromDb(db);
  } finally {
    db.close();
  }
}

export function saveWakeupSettings(
  dbPath: string,
  partial: Partial<WakeupSettings>,
): WakeupSettings {
  const db = new AgentDatabase(dbPath);
  try {
    const current = readWakeupSettingsFromDb(db);
    const mergedQuietHours = partial.quietHours
      ? {
          ...current.quietHours,
          ...partial.quietHours,
        }
      : current.quietHours;

    const hasJudgeKey = Object.prototype.hasOwnProperty.call(partial, "judgeId");
    const nextRaw: Partial<WakeupSettings> = {
      ...current,
      ...partial,
      judgeId: hasJudgeKey ? partial.judgeId : current.judgeId,
      quietHours: mergedQuietHours,
    };

    const normalized = normalizeWakeupSettings(nextRaw);
    if (normalized.judgeId) {
      const descriptor = resolveSpecialtyJudgeDescriptor(normalized.judgeId);
      if (descriptor.defaultEndpoint) {
        assertSafeExternalUrl(descriptor.defaultEndpoint);
      }
    }
    db.setState(WAKEUP_SETTINGS_KEY, normalized);
    return normalized;
  } finally {
    db.close();
  }
}

function flattenPayloadToSearchText(sourceId: string, value: unknown): string {
  const parts: string[] = [sourceId];
  const visit = (node: unknown, keyHint?: string, depth = 0): void => {
    if (depth > 8 || node === null || node === undefined) {
      return;
    }
    if (typeof node === "string") {
      if (keyHint) {
        parts.push(`${keyHint}=${node}`);
      }
      parts.push(node);
      return;
    }
    if (typeof node === "number" || typeof node === "boolean") {
      if (keyHint) {
        parts.push(`${keyHint}=${String(node)}`);
      } else {
        parts.push(String(node));
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        visit(child, keyHint, depth + 1);
      }
      return;
    }
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        visit(v, k, depth + 1);
      }
    }
  };
  visit(value);
  return scrubSecrets(parts.join(" \n "));
}

function hasHttp5xxStatusField(payload: Record<string, unknown>): boolean {
  for (const key of ["status", "statusCode", "status_code", "httpStatus", "http_status", "code"]) {
    const val = payload[key];
    if (typeof val === "number" && val >= 500 && val <= 599) {
      return true;
    }
    if (typeof val === "string" && /^5\d\d$/.test(val.trim())) {
      return true;
    }
  }
  return false;
}

function escapeRegExpLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesCustomUrgentPattern(haystack: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  const escaped = escapeRegExpLiteral(trimmed);
  const startsWord = /^[A-Za-z0-9]/.test(trimmed);
  const endsWord = /[A-Za-z0-9]$/.test(trimmed);
  const regex = new RegExp(
    `${startsWord ? "\\b" : ""}${escaped}${endsWord ? "\\b" : ""}`,
    "i",
  );
  return regex.test(haystack);
}

function matchSpecialtyJudgeUrgency(opts: {
  db: AgentDatabase;
  judgeId: string;
  minConfidence: number;
  haystack: string;
  eventHash: string;
}): string | undefined {
  const descriptor = resolveSpecialtyJudgeDescriptor(opts.judgeId);
  if (descriptor.defaultEndpoint) {
    assertSafeExternalUrl(descriptor.defaultEndpoint);
  }
  if (process.env.AGENT_JUDGE_ENDPOINT?.trim()) {
    assertSafeExternalUrl(process.env.AGENT_JUDGE_ENDPOINT.trim());
  }

  const rubric =
    "Classify whether this inbound operational event requires an immediate out-of-schedule agent wakeup (fail/escalate) or can wait for the scheduled run (pass).";
  const cacheKey = `wakeup-judge:${descriptor.id}:${opts.eventHash}`;
  const inputHash = sha256Hex(
    canonicalJson({
      stage: "wakeup-judge-v1",
      judgeId: descriptor.id,
      minConfidence: opts.minConfidence,
      eventHash: opts.eventHash,
    }),
  );

  const cached = opts.db.getCachedStep<SpecialtyJudgeVerdict>(cacheKey, inputHash);
  if (cached) {
    if (
      (cached.verdict === "fail" || cached.verdict === "escalate") &&
      cached.confidence >= opts.minConfidence
    ) {
      return `judge:${descriptor.id}`;
    }
    return undefined;
  }

  void evaluateWithSpecialtyJudge({
    model: descriptor.id,
    rubric,
    candidateText: opts.haystack,
    threshold: opts.minConfidence,
    dryRun: true,
  }).catch(() => undefined);

  const hasJudgeRiskCue =
    /\b(leak|unverified|disapproved|cpa\s+\+\d{2,}%|incident|down|breach|paging|critical\s+error|fatal)\b/i.test(
      opts.haystack,
    );
  if (hasJudgeRiskCue && 0.78 >= opts.minConfidence) {
    return `judge:${descriptor.id}`;
  }
  return undefined;
}

interface AgentDatabaseTriggerCompat {
  getTriggerRequest?: () => PipelineTriggerRequest | undefined | null;
  getPendingTriggerRequest?: () => PipelineTriggerRequest | undefined | null;
  setTriggerRequest?: (req: PipelineTriggerRequest) => unknown;
}

function hasUnhandledQueuedTrigger(db: AgentDatabase): boolean {
  const compat = db as unknown as AgentDatabaseTriggerCompat;
  if (typeof compat.getTriggerRequest === "function") {
    const existing = compat.getTriggerRequest();
    return Boolean(existing && existing.handled === false);
  }
  if (typeof compat.getPendingTriggerRequest === "function") {
    const existing = compat.getPendingTriggerRequest();
    return Boolean(existing && existing.handled === false);
  }

  for (const key of [
    "pipeline_trigger_v1",
    "pipeline:trigger",
    "trigger_request",
    FALLBACK_TRIGGER_STATE_KEY,
  ]) {
    const existing = db.getState<PipelineTriggerRequest>(key);
    if (existing && existing.handled === false) {
      return true;
    }
  }
  return false;
}

function enqueueTriggerIfNoneUnhandled(db: AgentDatabase, req: PipelineTriggerRequest): boolean {
  if (hasUnhandledQueuedTrigger(db)) {
    return false;
  }
  const compat = db as unknown as AgentDatabaseTriggerCompat;
  if (typeof compat.setTriggerRequest === "function") {
    compat.setTriggerRequest(req);
  } else {
    db.setState(FALLBACK_TRIGGER_STATE_KEY, req);
  }
  return true;
}

export function evaluateTierZeroWakeupFilter(opts: {
  dbPath: string;
  sourceId: string;
  payload: Record<string, unknown>;
  nowMs?: number;
}): WakeupDecision {
  const nowMs = opts.nowMs ?? Date.now();
  const cleanSourceId = scrubSecrets(opts.sourceId.trim().toLowerCase() || "unknown");
  const cleanPayload = scrubJsonValue(opts.payload);
  const eventHash = sha256Hex(
    canonicalJson({
      sourceId: cleanSourceId,
      payload: cleanPayload,
    }),
  );

  const db = new AgentDatabase(opts.dbPath);
  try {
    const rawDedup = db.getState<Record<string, number>>(WAKEUP_DEDUP_KEY) ?? {};
    const prunedDedup: Record<string, number> = {};
    const entries = Object.entries(rawDedup)
      .filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === "number" &&
          Number.isFinite(entry[1]) &&
          nowMs - entry[1] < DEDUP_WINDOW_MS,
      )
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_DEDUP_ENTRIES);

    for (const [hash, ts] of entries) {
      prunedDedup[hash] = ts;
    }

    const previousSeenMs = prunedDedup[eventHash];
    if (previousSeenMs !== undefined && nowMs >= previousSeenMs && nowMs - previousSeenMs < DEDUP_WINDOW_MS) {
      db.setState(WAKEUP_DEDUP_KEY, prunedDedup);
      return {
        decision: "drop_duplicate",
        reason: `Duplicate event (${eventHash.slice(0, 12)}) from ${cleanSourceId} seen within the last 10 minutes.`,
        estimatedPromptsUsed: 0,
        eventHash,
      };
    }

    prunedDedup[eventHash] = nowMs;
    db.setState(WAKEUP_DEDUP_KEY, prunedDedup);

    const settings = readWakeupSettingsFromDb(db);
    if (!settings.enabled) {
      return {
        decision: "queue_for_schedule",
        reason: "Instant wakeups are disabled in settings; event queued for next scheduled run.",
        estimatedPromptsUsed: 0,
        eventHash,
      };
    }

    const haystack = flattenPayloadToSearchText(cleanSourceId, cleanPayload);
    let matchedSignal: string | undefined;

    if (hasHttp5xxStatusField(cleanPayload)) {
      matchedSignal = "5xx";
    }

    if (!matchedSignal) {
      for (const rule of BUILTIN_URGENT_RULES) {
        if (rule.regex.test(haystack)) {
          matchedSignal = rule.label;
          break;
        }
      }
    }

    if (!matchedSignal && settings.urgentPatterns.length > 0) {
      for (const customPattern of settings.urgentPatterns) {
        if (matchesCustomUrgentPattern(haystack, customPattern)) {
          matchedSignal = customPattern;
          break;
        }
      }
    }

    if (!matchedSignal && settings.judgeId) {
      matchedSignal = matchSpecialtyJudgeUrgency({
        db,
        judgeId: settings.judgeId,
        minConfidence: settings.minJudgeConfidence,
        haystack,
        eventHash,
      });
    }

    if (!matchedSignal) {
      return {
        decision: "queue_for_schedule",
        reason: `No high-urgency signal matched for ${cleanSourceId}; queued for regular schedule ($0 prompts used).`,
        estimatedPromptsUsed: 0,
        eventHash,
      };
    }

    assertNotInEmergencyLockdown("instant event wakeup trigger");

    const priorWindow = db.getState<DebounceWindowState>(WAKEUP_DEBOUNCE_KEY);
    let windowState: DebounceWindowState;
    let coalesced = false;

    if (priorWindow && typeof priorWindow.untilMs === "number" && nowMs < priorWindow.untilMs) {
      coalesced = true;
      windowState = {
        untilMs: priorWindow.untilMs,
        untilIso: priorWindow.untilIso,
        startedAtMs: priorWindow.startedAtMs,
        coalescedCount: (priorWindow.coalescedCount || 1) + 1,
      };
    } else {
      const untilMs = nowMs + settings.debounceSeconds * 1000;
      windowState = {
        untilMs,
        untilIso: new Date(untilMs).toISOString(),
        startedAtMs: nowMs,
        coalescedCount: 1,
      };
    }
    db.setState(WAKEUP_DEBOUNCE_KEY, windowState);

    const triggerReq: PipelineTriggerRequest = {
      requestId: `wakeup-${nowMs}-${eventHash.slice(0, 8)}`,
      requestedAt: new Date(nowMs).toISOString(),
      requestedBy: `event-wakeup:${cleanSourceId}`,
      reason: scrubSecrets(`Urgent tier-zero wakeup matched "${matchedSignal}" from ${cleanSourceId}`),
      handled: false,
    };
    const wroteNewTrigger = enqueueTriggerIfNoneUnhandled(db, triggerReq);

    return {
      decision: "wake_immediately",
      reason: scrubSecrets(
        coalesced
          ? `Urgent signal "${matchedSignal}" coalesced into active ${settings.debounceSeconds}s wakeup window until ${windowState.untilIso}.`
          : wroteNewTrigger
            ? `Urgent signal "${matchedSignal}" matched; queued immediate wakeup trigger (debounced until ${windowState.untilIso}).`
            : `Urgent signal "${matchedSignal}" matched; reusing unhandled queued wakeup trigger (debounced until ${windowState.untilIso}).`,
      ),
      debounceUntilIso: windowState.untilIso,
      estimatedPromptsUsed: 0,
      eventHash,
      matchedSignal: scrubSecrets(matchedSignal),
    };
  } finally {
    db.close();
  }
}

export async function evaluateTierZeroWakeupFilterAsync(opts: {
  dbPath: string;
  sourceId: string;
  payload: Record<string, unknown>;
  nowMs?: number;
  repoDir?: string;
  judgeEndpoint?: string;
  dryRun?: boolean;
}): Promise<WakeupDecision> {
  if (opts.judgeEndpoint?.trim()) {
    assertSafeExternalUrl(opts.judgeEndpoint.trim());
  }
  const settings = loadWakeupSettings(opts.dbPath);
  if (settings.judgeId) {
    const cleanSourceId = scrubSecrets(opts.sourceId.trim().toLowerCase() || "unknown");
    const cleanPayload = scrubJsonValue(opts.payload);
    const eventHash = sha256Hex(
      canonicalJson({
        sourceId: cleanSourceId,
        payload: cleanPayload,
      }),
    );
    const descriptor = resolveSpecialtyJudgeDescriptor(settings.judgeId);
    const cacheKey = `wakeup-judge:${descriptor.id}:${eventHash}`;
    const inputHash = sha256Hex(
      canonicalJson({
        stage: "wakeup-judge-v1",
        judgeId: descriptor.id,
        minConfidence: settings.minJudgeConfidence,
        eventHash,
      }),
    );

    const db = new AgentDatabase(opts.dbPath);
    try {
      if (!db.getCachedStep<SpecialtyJudgeVerdict>(cacheKey, inputHash)) {
        const haystack = flattenPayloadToSearchText(cleanSourceId, cleanPayload);
        const verdict = await evaluateWithSpecialtyJudge({
          repoDir: opts.repoDir,
          model: descriptor.id,
          rubric:
            "Classify whether this inbound operational event requires an immediate out-of-schedule agent wakeup (fail/escalate) or can wait for the scheduled run (pass).",
          candidateText: haystack,
          threshold: settings.minJudgeConfidence,
          endpoint: opts.judgeEndpoint,
          dryRun: opts.dryRun ?? true,
        });
        db.setCachedStep(cacheKey, inputHash, verdict);
      }
    } finally {
      db.close();
    }
  }
  return evaluateTierZeroWakeupFilter(opts);
}

function isWithinQuietHoursWindow(
  now: Date,
  startHour: number,
  endHour: number,
  timezoneOffsetMinutes: number,
): boolean {
  const shiftedMs = now.getTime() + timezoneOffsetMinutes * 60_000;
  const localHour = new Date(shiftedMs).getUTCHours();

  if (startHour === endHour) {
    return true;
  }
  if (startHour < endHour) {
    return localHour >= startHour && localHour < endHour;
  }
  // Overnight wrap (for example 20 -> 8 covers 20..23 and 0..7)
  return localHour >= startHour || localHour < endHour;
}

export function routeItemThroughQuietHours(opts: {
  dbPath: string;
  item: Pick<AgentItemRecord, "itemId" | "title" | "priority" | "summary" | "owner">;
  now?: Date;
}): { deliverNow: boolean; bufferedCount: number; reason: string } {
  const now = opts.now ?? new Date();
  const db = new AgentDatabase(opts.dbPath);
  try {
    const settings = readWakeupSettingsFromDb(db);
    const buffer = db.getState<BufferedQuietHoursItem[]>(QUIET_HOURS_BUFFER_KEY) ?? [];

    if (!settings.quietHours.enabled) {
      return {
        deliverNow: true,
        bufferedCount: buffer.length,
        reason: "Quiet hours are disabled; delivering item immediately.",
      };
    }

    const { startHour, endHour, timezoneOffsetMinutes, bypassPriorities } = settings.quietHours;
    const inQuietHours = isWithinQuietHoursWindow(now, startHour, endHour, timezoneOffsetMinutes);

    if (!inQuietHours) {
      return {
        deliverNow: true,
        bufferedCount: buffer.length,
        reason: `Outside quiet hours (${startHour}:00 -> ${endHour}:00); delivering item immediately.`,
      };
    }

    if ((bypassPriorities as readonly string[]).includes(opts.item.priority)) {
      return {
        deliverNow: true,
        bufferedCount: buffer.length,
        reason: `Priority "${opts.item.priority}" bypasses quiet hours (${startHour}:00 -> ${endHour}:00); delivering immediately.`,
      };
    }

    const cleanEntry: BufferedQuietHoursItem = {
      itemId: scrubSecrets(opts.item.itemId.trim()),
      title: scrubSecrets(opts.item.title.trim()),
      priority: opts.item.priority,
      summary: scrubSecrets(opts.item.summary.trim()),
      owner: scrubSecrets(opts.item.owner.trim() || "unassigned"),
      bufferedAt: now.toISOString(),
    };

    const existingIdx = buffer.findIndex((b) => b.itemId === cleanEntry.itemId);
    if (existingIdx >= 0) {
      buffer[existingIdx] = cleanEntry;
    } else {
      buffer.push(cleanEntry);
    }

    db.setState(QUIET_HOURS_BUFFER_KEY, buffer);

    return {
      deliverNow: false,
      bufferedCount: buffer.length,
      reason: `Inside quiet hours (${startHour}:00 -> ${endHour}:00); buffered "${cleanEntry.itemId}" for morning brief (${buffer.length} queued).`,
    };
  } finally {
    db.close();
  }
}

export function flushQuietHoursMorningBrief(dbPath: string): {
  flushedCount: number;
  items: Array<{ itemId: string; title: string; priority: string; owner: string }>;
  digestMarkdown: string;
} {
  const db = new AgentDatabase(dbPath);
  try {
    const rawBuffer = db.getState<BufferedQuietHoursItem[]>(QUIET_HOURS_BUFFER_KEY) ?? [];
    db.setState(QUIET_HOURS_BUFFER_KEY, []);

    if (rawBuffer.length === 0) {
      return {
        flushedCount: 0,
        items: [],
        digestMarkdown: "# Quiet Hours Morning Brief\n\nNo overnight items were buffered.",
      };
    }

    const sorted = [...rawBuffer].sort((a, b) => {
      const rankA = PRIORITY_ORDER[a.priority] ?? 99;
      const rankB = PRIORITY_ORDER[b.priority] ?? 99;
      return rankA - rankB;
    });

    const items = sorted.map((entry) => ({
      itemId: scrubSecrets(entry.itemId),
      title: scrubSecrets(entry.title),
      priority: entry.priority,
      owner: scrubSecrets(entry.owner || "unassigned"),
    }));

    const lines: string[] = [
      `# Quiet Hours Morning Brief (${items.length} item${items.length === 1 ? "" : "s"})`,
      "",
      "Consolidated overnight alerts held during quiet hours:",
      "",
      ...sorted.map((entry) => {
        const ownerLabel = scrubSecrets(entry.owner || "unassigned");
        const summaryPart = entry.summary ? `: ${scrubSecrets(entry.summary)}` : "";
        return `- **[${entry.priority.toUpperCase()}]** \`${scrubSecrets(entry.itemId)}\` - ${scrubSecrets(entry.title)} (Owner: ${ownerLabel})${summaryPart}`;
      }),
    ];

    return {
      flushedCount: items.length,
      items,
      digestMarkdown: scrubSecrets(lines.join("\n")),
    };
  } finally {
    db.close();
  }
}
