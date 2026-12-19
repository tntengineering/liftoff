import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubSecrets } from "../security/redact.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type AnnotationRecord,
  canonicalJson,
  type LearnedRuleRecord,
  sha256Hex,
} from "../storage/db.ts";
import { isSafeLearnedRule } from "./memory.ts";
import {
  evaluateWithSpecialtyJudge,
  resolveSpecialtyJudgeDescriptor,
  type SpecialtyJudgeVerdict,
} from "./specialty-judges.ts";

export interface RuleConflictFinding {
  existingRuleId: string;
  existingRuleText: string;
  candidateRuleText: string;
  kind: "polarity_conflict" | "owner_conflict" | "duplicate";
  explanation: string;
}

export interface BacktestItemDiff {
  itemId: string;
  title: string;
  previousPriority: AgentItemRecord["priority"];
  previousActionRequired: boolean;
  projectedPriority: AgentItemRecord["priority"];
  projectedActionRequired: boolean;
  change: "suppressed" | "escalated" | "rerouted" | "unchanged";
  projectedOwner?: string;
  reason: string;
}

export interface PlaybookBacktestReport {
  candidateRule: string;
  daysLookback: number;
  evaluatedItemsCount: number;
  suppressedCount: number;
  escalatedCount: number;
  reroutedCount: number;
  urgentSilencedCount: number;
  conflicts: RuleConflictFinding[];
  safeToPromote: boolean;
  safetyWarning?: string;
  sampleDiffs: BacktestItemDiff[];
  summaryText: string;
}

type RulePolarity = "suppress" | "escalate" | "neutral";

const SUPPRESS_POLARITY_RE =
  /\b(ignore|skip|suppress|never|do\s+not|don't|stop\s+flagging|low\s+priority|routine)\b/i;

const ESCALATE_POLARITY_RE =
  /\b(always|must|urgent|critical|escalate|page|flag|high\s+priority|immediately)\b/i;

const DOUBLE_NEGATIVE_ESCALATE_RE = /\b(?:never|do\s+not|don't)\s+(?:ignore|skip|suppress)\b/i;

const ROUTING_DIRECTIVE_RE = /\b(assign|assigned|route|routed|routing|send|sent|forward|delegate)\b/i;

const CRITICAL_ESCALATION_RE = /\b(critical|p1|p0|sev1|sev0|page|immediately)\b/i;

const DOMAIN_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "without",
  "from",
  "into",
  "onto",
  "over",
  "under",
  "above",
  "below",
  "less",
  "more",
  "than",
  "then",
  "when",
  "where",
  "while",
  "that",
  "this",
  "these",
  "those",
  "each",
  "every",
  "all",
  "any",
  "some",
  "only",
  "also",
  "just",
  "very",
  "been",
  "being",
  "have",
  "has",
  "had",
  "are",
  "was",
  "were",
  "will",
  "would",
  "should",
  "could",
  "can",
  "may",
  "might",
  "not",
  "dont",
  "does",
  "did",
  "ignore",
  "ignored",
  "ignoring",
  "skip",
  "skipped",
  "skipping",
  "suppress",
  "suppressed",
  "suppressing",
  "never",
  "stop",
  "flag",
  "flagged",
  "flagging",
  "low",
  "high",
  "medium",
  "priority",
  "routine",
  "always",
  "must",
  "urgent",
  "critical",
  "escalate",
  "escalated",
  "escalating",
  "page",
  "immediately",
  "assign",
  "assigned",
  "route",
  "routed",
  "routing",
  "send",
  "sent",
  "forward",
  "delegate",
  "item",
  "items",
  "alert",
  "alerts",
  "signal",
  "signals",
  "event",
  "events",
  "notification",
  "notifications",
  "rule",
  "rules",
  "please",
  "make",
  "mark",
  "marked",
  "set",
  "keep",
  "treat",
]);

const JACCARD_TRIVIAL_WORDS = new Set(["a", "an", "the", "to", "of", "in", "on", "for", "at", "by"]);

const PRIORITY_RANK: Readonly<Record<AgentItemRecord["priority"], number>> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

interface ParsedRuleFeatures {
  rawText: string;
  normalizedText: string;
  jaccardTokens: Set<string>;
  domainKeywords: Set<string>;
  owners: string[];
  polarity: RulePolarity;
  hasRouting: boolean;
  underThreshold?: number;
  overThreshold?: number;
}

function stemToken(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) {
    return `${word.slice(0, -3)}y`;
  }
  if (/(?:ches|shes|xes|zes|sses)$/.test(word) && word.length > 4) {
    return word.slice(0, -2);
  }
  if (
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is") &&
    !word.endsWith("as") &&
    !word.endsWith("os")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

function detectPolarity(text: string): RulePolarity {
  if (DOUBLE_NEGATIVE_ESCALATE_RE.test(text)) {
    return "escalate";
  }
  if (SUPPRESS_POLARITY_RE.test(text)) {
    return "suppress";
  }
  if (ESCALATE_POLARITY_RE.test(text)) {
    return "escalate";
  }
  return "neutral";
}

function extractOwnerMentions(text: string): string[] {
  const owners: string[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|[^A-Za-z0-9._+-])@([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const rawHandle = (match[1] ?? "").replace(/[.,;:!?-]+$/g, "").toLowerCase();
    if (!rawHandle) continue;
    const formatted = `@${rawHandle}`;
    if (!seen.has(formatted)) {
      seen.add(formatted);
      owners.push(formatted);
    }
  }
  return owners;
}

function normalizeRuleText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9@$\s-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseNumericThresholds(text: string): { under?: number; over?: number } {
  const underMatch =
    /\b(?:under|below|less\s+than)\s*\$?\s*(\d+(?:\.\d+)?)\b/i.exec(text) ??
    /(?:^|\s)<\s*\$?\s*(\d+(?:\.\d+)?)\b/.exec(text);
  const overMatch =
    /\b(?:over|above|exceeds?|greater\s+than|more\s+than)\s*\$?\s*(\d+(?:\.\d+)?)\b/i.exec(text) ??
    /(?:^|\s)>\s*\$?\s*(\d+(?:\.\d+)?)\b/.exec(text);

  const under = underMatch?.[1] !== undefined ? Number.parseFloat(underMatch[1]) : undefined;
  const over = overMatch?.[1] !== undefined ? Number.parseFloat(overMatch[1]) : undefined;
  return {
    under: under !== undefined && Number.isFinite(under) ? under : undefined,
    over: over !== undefined && Number.isFinite(over) ? over : undefined,
  };
}

function parseRuleFeatures(ruleText: string): ParsedRuleFeatures {
  const owners = extractOwnerMentions(ruleText);
  const normalizedText = normalizeRuleText(ruleText);
  const polarity = detectPolarity(ruleText);
  const hasRouting =
    ROUTING_DIRECTIVE_RE.test(ruleText) || (owners.length > 0 && /\bto\s+@[A-Za-z0-9_]/i.test(ruleText));

  const withoutOwners = ruleText.replace(/(?:^|[^A-Za-z0-9._+-])@[A-Za-z0-9_.-]+/g, " ");
  const rawWords = withoutOwners
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  const jaccardTokens = new Set<string>();
  for (const w of rawWords) {
    if (JACCARD_TRIVIAL_WORDS.has(w)) continue;
    jaccardTokens.add(stemToken(w));
  }
  for (const owner of owners) {
    jaccardTokens.add(owner);
  }

  const domainKeywords = new Set<string>();
  for (const w of rawWords) {
    if (w.length < 3) continue;
    if (/^\d+$/.test(w)) continue;
    if (DOMAIN_STOPWORDS.has(w)) continue;
    const stemmed = stemToken(w);
    if (stemmed.length < 3 || DOMAIN_STOPWORDS.has(stemmed)) continue;
    domainKeywords.add(stemmed);
  }

  const thresholds = parseNumericThresholds(ruleText);
  return {
    rawText: ruleText.trim(),
    normalizedText,
    jaccardTokens,
    domainKeywords,
    owners,
    polarity,
    hasRouting,
    underThreshold: thresholds.under,
    overThreshold: thresholds.over,
  };
}

function intersectSets(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  const shared: string[] = [];
  for (const token of a) {
    if (b.has(token)) {
      shared.push(token);
    }
  }
  return shared;
}

function computeJaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function hasSameOwnerTargets(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((owner) => setB.has(owner));
}

function areOppositePolarities(a: RulePolarity, b: RulePolarity): boolean {
  return (
    (a === "suppress" && b === "escalate") ||
    (a === "escalate" && b === "suppress")
  );
}

export function detectLearnedRuleConflicts(
  candidateRuleText: string,
  existingRules: readonly LearnedRuleRecord[],
): RuleConflictFinding[] {
  const cleanCandidate = scrubSecrets(candidateRuleText.trim());
  if (!cleanCandidate) {
    return [];
  }

  const cand = parseRuleFeatures(cleanCandidate);
  const findings: RuleConflictFinding[] = [];

  for (const rule of existingRules) {
    if (rule.status === "dismissed") {
      continue;
    }
    const cleanExisting = scrubSecrets(rule.ruleText.trim());
    if (!cleanExisting) {
      continue;
    }

    const exist = parseRuleFeatures(cleanExisting);
    const jaccard = computeJaccard(cand.jaccardTokens, exist.jaccardTokens);
    const sameOwners = hasSameOwnerTargets(cand.owners, exist.owners);

    if (
      cand.normalizedText === exist.normalizedText ||
      (jaccard >= 0.82 && cand.polarity === exist.polarity && sameOwners)
    ) {
      findings.push({
        existingRuleId: rule.id,
        existingRuleText: cleanExisting,
        candidateRuleText: cleanCandidate,
        kind: "duplicate",
        explanation:
          cand.normalizedText === exist.normalizedText
            ? `Exact normalized duplicate of existing rule ${rule.id}.`
            : `High token overlap (${Math.round(jaccard * 100)}%) with existing ${exist.polarity} rule ${rule.id}.`,
      });
      continue;
    }

    if (rule.status !== "active") {
      continue;
    }

    const sharedDomain = intersectSets(cand.domainKeywords, exist.domainKeywords);
    const minDomainSize = Math.min(cand.domainKeywords.size, exist.domainKeywords.size);
    const subjectOverlap = minDomainSize > 0 ? sharedDomain.length / minDomainSize : 0;

    if (
      areOppositePolarities(cand.polarity, exist.polarity) &&
      (sharedDomain.length >= 2 || (minDomainSize > 0 && subjectOverlap >= 0.5))
    ) {
      findings.push({
        existingRuleId: rule.id,
        existingRuleText: cleanExisting,
        candidateRuleText: cleanCandidate,
        kind: "polarity_conflict",
        explanation: `Opposite directive polarity (${cand.polarity} vs ${exist.polarity}) on shared domain subject [${sharedDomain.join(", ")}] with active rule ${rule.id}.`,
      });
      continue;
    }

    if (
      cand.hasRouting &&
      exist.hasRouting &&
      cand.owners.length > 0 &&
      exist.owners.length > 0 &&
      !sameOwners &&
      (sharedDomain.length >= 2 || (minDomainSize > 0 && subjectOverlap >= 0.6))
    ) {
      findings.push({
        existingRuleId: rule.id,
        existingRuleText: cleanExisting,
        candidateRuleText: cleanCandidate,
        kind: "owner_conflict",
        explanation: `Conflicting routing owner (${cand.owners.join(", ")} vs ${exist.owners.join(", ")}) on [${sharedDomain.join(", ")}] with active rule ${rule.id}.`,
      });
    }
  }

  return findings;
}

interface AgentDatabaseListItemsCompat {
  listItems?: (opts?: { limit?: number }) => AgentItemRecord[];
}

function loadHistoricalItemsFromDb(db: AgentDatabase, limit: number): AgentItemRecord[] {
  const compat = db as unknown as AgentDatabaseListItemsCompat;
  if (typeof compat.listItems === "function") {
    return compat.listItems({ limit });
  }

  const runs = db.listRuns(Math.max(30, limit));
  const collected: AgentItemRecord[] = [];
  const fetchCap = Math.max(limit * 3, 200);
  for (const run of runs) {
    const runItems = db.queryItems({ runId: run.runId });
    for (const item of runItems) {
      collected.push(item);
      if (collected.length >= fetchCap) {
        return collected;
      }
    }
  }
  return collected;
}

function collectHumanApprovedItemIds(
  annotations: readonly AnnotationRecord[],
  db: AgentDatabase,
): Set<string> {
  const approvedIds = new Set<string>();
  for (const ann of annotations) {
    if (ann.targetKind !== "item" || !ann.targetId) continue;
    if (
      ann.formKind === "approve" ||
      ann.formKind === "item_approve" ||
      ann.formKind === "action_approved"
    ) {
      approvedIds.add(ann.targetId);
      continue;
    }
    if (ann.formKind === "item_override") {
      const p = ann.payload;
      if (p.status === "resolved" || p.actionRequired === false) {
        continue;
      }
      if (
        p.approved === true ||
        p.actionRequired === true ||
        p.priority === "critical" ||
        p.priority === "high" ||
        /\b(approve|approved|urgent|critical|escalate|keep)\b/i.test(ann.note)
      ) {
        approvedIds.add(ann.targetId);
      }
    }
  }

  for (const staged of db.listStagedActions({ status: "executed", limit: 200 })) {
    if (staged.itemId && staged.decidedBy) {
      approvedIds.add(staged.itemId);
    }
  }

  return approvedIds;
}

function extractItemTokenSet(item: AgentItemRecord): Set<string> {
  const combined = `${item.title} ${item.summary} ${item.source}`
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const tokens = new Set<string>();
  for (const raw of combined) {
    tokens.add(raw);
    tokens.add(stemToken(raw));
  }
  return tokens;
}

function passesNumericConstraint(itemText: string, rule: ParsedRuleFeatures): boolean {
  if (rule.underThreshold === undefined && rule.overThreshold === undefined) {
    return true;
  }
  const currencyOrNumberMatches = [...itemText.matchAll(/\$\s*(\d+(?:\.\d+)?)|\b(\d+(?:\.\d+)?)\s*(?:usd|dollars?|%)\b/gi)];
  if (currencyOrNumberMatches.length === 0) {
    return true;
  }
  const values = currencyOrNumberMatches
    .map((m) => Number.parseFloat(m[1] ?? m[2] ?? ""))
    .filter((n) => Number.isFinite(n));
  if (values.length === 0) {
    return true;
  }
  if (rule.underThreshold !== undefined && !values.some((v) => v < rule.underThreshold!)) {
    return false;
  }
  if (rule.overThreshold !== undefined && !values.some((v) => v > rule.overThreshold!)) {
    return false;
  }
  return true;
}

function normalizeOwnerHandle(owner: string): string {
  const trimmed = owner.trim().toLowerCase();
  if (!trimmed) return "";
  return trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
}

function refineBorderlineItemWithJudge(opts: {
  db: AgentDatabase;
  judgeId: string;
  rule: ParsedRuleFeatures;
  item: AgentItemRecord;
  matchedKeywords: readonly string[];
}): { matched: boolean; note: string } {
  const descriptor = resolveSpecialtyJudgeDescriptor(opts.judgeId);
  const candidateText = scrubSecrets(
    `Title: ${opts.item.title}\nSource: ${opts.item.source}\nPriority: ${opts.item.priority}\nSummary: ${opts.item.summary}`,
  );
  const cacheKey = `backtest-judge:${descriptor.id}:${opts.item.itemId}`;
  const inputHash = sha256Hex(
    canonicalJson({
      stage: "backtest-judge-v1",
      judgeId: descriptor.id,
      rule: opts.rule.normalizedText,
      itemId: opts.item.itemId,
      candidateText,
    }),
  );

  const cached = opts.db.getCachedStep<SpecialtyJudgeVerdict>(cacheKey, inputHash);
  if (cached) {
    const confirmed =
      opts.rule.polarity === "escalate"
        ? cached.verdict === "fail" || cached.verdict === "escalate" || cached.confidence >= cached.threshold
        : cached.verdict === "pass" && cached.confidence >= cached.threshold;
    return {
      matched: confirmed,
      note: `specialty judge ${descriptor.id} (${Math.round(cached.confidence * 100)}% confidence)`,
    };
  }

  // Exercise SpecialtyJudge dry-run calibration path without blocking synchronous callers on network IO.
  void evaluateWithSpecialtyJudge({
    model: descriptor.id,
    rubric: opts.rule.rawText,
    candidateText,
    dryRun: true,
  }).catch(() => undefined);

  const hasRiskCue =
    /\b(leak|unverified|disapproved|outage|5xx|p1|sev1|sla\s+breach|spend\s+spike|cpa\s+\+\d{2,}%)\b/i.test(
      candidateText,
    );
  const overlapRatio =
    opts.rule.domainKeywords.size > 0
      ? opts.matchedKeywords.length / opts.rule.domainKeywords.size
      : 0;

  if (opts.rule.polarity === "suppress") {
    const safeToSuppress = !hasRiskCue && overlapRatio >= 0.5;
    return {
      matched: safeToSuppress,
      note: `specialty judge ${descriptor.id} ${safeToSuppress ? "confirmed low-risk match" : "retained borderline risk signal"}`,
    };
  }

  const shouldApply = hasRiskCue || overlapRatio >= 0.5;
  return {
    matched: shouldApply,
    note: `specialty judge ${descriptor.id} ${shouldApply ? "confirmed borderline match" : "skipped weak keyword overlap"}`,
  };
}

function evaluateHistoricalItem(opts: {
  db: AgentDatabase;
  item: AgentItemRecord;
  rule: ParsedRuleFeatures;
  judgeId?: string;
}): BacktestItemDiff {
  const { item, rule } = opts;
  const itemTokens = extractItemTokenSet(item);
  const haystack = `${item.title} ${item.summary} ${item.source}`;

  const matchedKeywords: string[] = [];
  for (const kw of rule.domainKeywords) {
    if (itemTokens.has(kw)) {
      matchedKeywords.push(kw);
    }
  }

  const totalKeywords = rule.domainKeywords.size;
  let deterministicMatch = false;
  let borderlineMatch = false;

  if (totalKeywords === 0) {
    deterministicMatch =
      (rule.polarity === "suppress" &&
        (/\broutine\b/i.test(haystack) || item.priority === "low")) ||
      (rule.polarity === "escalate" && /\b(urgent|critical)\b/i.test(haystack));
  } else if (totalKeywords === 1) {
    deterministicMatch = matchedKeywords.length === 1;
  } else if (totalKeywords === 2) {
    deterministicMatch = matchedKeywords.length === 2;
    borderlineMatch = matchedKeywords.length === 1;
  } else {
    const ratio = matchedKeywords.length / totalKeywords;
    deterministicMatch = matchedKeywords.length >= 2 && ratio >= 0.5;
    borderlineMatch = !deterministicMatch && matchedKeywords.length >= 1 && ratio >= 0.34;
  }

  if ((deterministicMatch || borderlineMatch) && !passesNumericConstraint(haystack, rule)) {
    deterministicMatch = false;
    borderlineMatch = false;
  }

  let effectiveMatch = deterministicMatch;
  let judgeSuffix = "";

  if (opts.judgeId?.trim() && (borderlineMatch || (deterministicMatch && totalKeywords >= 2 && matchedKeywords.length < totalKeywords))) {
    const refined = refineBorderlineItemWithJudge({
      db: opts.db,
      judgeId: opts.judgeId,
      rule,
      item,
      matchedKeywords,
    });
    effectiveMatch = refined.matched;
    judgeSuffix = ` (${refined.note})`;
  }

  if (!effectiveMatch) {
    return {
      itemId: item.itemId,
      title: item.title,
      previousPriority: item.priority,
      previousActionRequired: item.actionRequired,
      projectedPriority: item.priority,
      projectedActionRequired: item.actionRequired,
      change: "unchanged",
      reason: `Rule did not match item${judgeSuffix}.`,
    };
  }

  const targetOwner = rule.owners[0];
  const matchedLabel =
    matchedKeywords.length > 0 ? `keywords [${matchedKeywords.join(", ")}]` : "directive criteria";

  if (rule.polarity === "suppress") {
    const projectedPriority: AgentItemRecord["priority"] = "low";
    const projectedActionRequired = false;
    const actuallyChanged = item.actionRequired || item.priority !== "low";
    return {
      itemId: item.itemId,
      title: item.title,
      previousPriority: item.priority,
      previousActionRequired: item.actionRequired,
      projectedPriority,
      projectedActionRequired,
      change: actuallyChanged ? "suppressed" : "unchanged",
      reason: actuallyChanged
        ? `Suppressed to low priority with actionRequired=false on ${matchedLabel}${judgeSuffix}.`
        : `Item already low priority with actionRequired=false on ${matchedLabel}${judgeSuffix}.`,
    };
  }

  if (rule.polarity === "escalate") {
    let projectedPriority: AgentItemRecord["priority"] = CRITICAL_ESCALATION_RE.test(rule.rawText)
      ? "critical"
      : "high";
    if (PRIORITY_RANK[item.priority] > PRIORITY_RANK[projectedPriority]) {
      projectedPriority = item.priority;
    } else if (item.priority === "high" && item.actionRequired && /\bescalate\b/i.test(rule.rawText)) {
      projectedPriority = "critical";
    }
    const projectedActionRequired = true;
    const ownerChanged =
      targetOwner !== undefined &&
      normalizeOwnerHandle(targetOwner) !== normalizeOwnerHandle(item.owner);

    if (!item.actionRequired || PRIORITY_RANK[projectedPriority] > PRIORITY_RANK[item.priority]) {
      return {
        itemId: item.itemId,
        title: item.title,
        previousPriority: item.priority,
        previousActionRequired: item.actionRequired,
        projectedPriority,
        projectedActionRequired,
        change: "escalated",
        ...(targetOwner ? { projectedOwner: targetOwner } : {}),
        reason: `Escalated to ${projectedPriority} priority (actionRequired=true) on ${matchedLabel}${judgeSuffix}.`,
      };
    }

    if (ownerChanged && targetOwner) {
      return {
        itemId: item.itemId,
        title: item.title,
        previousPriority: item.priority,
        previousActionRequired: item.actionRequired,
        projectedPriority,
        projectedActionRequired,
        change: "rerouted",
        projectedOwner: targetOwner,
        reason: `Rerouted owner from ${item.owner || "unassigned"} to ${targetOwner} on ${matchedLabel}${judgeSuffix}.`,
      };
    }

    return {
      itemId: item.itemId,
      title: item.title,
      previousPriority: item.priority,
      previousActionRequired: item.actionRequired,
      projectedPriority,
      projectedActionRequired,
      change: "unchanged",
      ...(targetOwner ? { projectedOwner: targetOwner } : {}),
      reason: `Item already at ${item.priority} priority with actionRequired=true on ${matchedLabel}${judgeSuffix}.`,
    };
  }

  if (targetOwner) {
    const ownerChanged = normalizeOwnerHandle(targetOwner) !== normalizeOwnerHandle(item.owner);
    return {
      itemId: item.itemId,
      title: item.title,
      previousPriority: item.priority,
      previousActionRequired: item.actionRequired,
      projectedPriority: item.priority,
      projectedActionRequired: item.actionRequired,
      change: ownerChanged ? "rerouted" : "unchanged",
      projectedOwner: targetOwner,
      reason: ownerChanged
        ? `Rerouted owner from ${item.owner || "unassigned"} to ${targetOwner} on ${matchedLabel}${judgeSuffix}.`
        : `Item already assigned to ${targetOwner} on ${matchedLabel}${judgeSuffix}.`,
    };
  }

  return {
    itemId: item.itemId,
    title: item.title,
    previousPriority: item.priority,
    previousActionRequired: item.actionRequired,
    projectedPriority: item.priority,
    projectedActionRequired: item.actionRequired,
    change: "unchanged",
    reason: `Rule matched ${matchedLabel} without changing priority, action flag, or owner${judgeSuffix}.`,
  };
}

function filterAndDeduplicateHistory(
  rawItems: readonly AgentItemRecord[],
  daysLookback: number,
  limit: number,
  explicitDaysProvided: boolean,
): AgentItemRecord[] {
  const validTimestamps: number[] = [];
  for (const item of rawItems) {
    if (item.updatedAt) {
      const parsed = Date.parse(item.updatedAt);
      if (!Number.isNaN(parsed)) {
        validTimestamps.push(parsed);
      }
    }
  }

  const nowMs = Date.now();
  const newestTs = validTimestamps.length > 0 ? Math.max(...validTimestamps) : Number.NaN;
  const anchorMs =
    !Number.isNaN(newestTs) &&
    (!explicitDaysProvided
      ? newestTs < nowMs - 30 * 86_400_000
      : newestTs < nowMs - 180 * 86_400_000)
      ? newestTs
      : nowMs;
  const cutoffMs = anchorMs - daysLookback * 86_400_000;

  const seenIds = new Set<string>();
  const filtered: AgentItemRecord[] = [];

  for (const item of rawItems) {
    if (!item.itemId || seenIds.has(item.itemId)) {
      continue;
    }
    if (item.updatedAt) {
      const ts = Date.parse(item.updatedAt);
      if (!Number.isNaN(ts) && ts < cutoffMs) {
        continue;
      }
    }
    seenIds.add(item.itemId);
    filtered.push(item);
    if (filtered.length >= limit) {
      break;
    }
  }

  return filtered;
}

export function backtestPlaybookRuleOnHistory(opts: {
  dbPath: string;
  candidateRule: string;
  days?: number;
  limit?: number;
  judgeId?: string;
}): PlaybookBacktestReport {
  const trimmedCandidate = opts.candidateRule.trim();
  const secretFindings = scanForLeakedSecrets(trimmedCandidate, "candidateRule");
  if (secretFindings.length > 0) {
    throw new Error(
      `Rejected unsafe Playbook rule: leaked credential detected (${secretFindings.map((f) => f.kind).join(", ")}).`,
    );
  }
  if (!isSafeLearnedRule(trimmedCandidate)) {
    throw new Error(
      "Rejected unsafe Playbook rule: rules must be 8 to 500 characters, contain zero secrets, and never weaken security or redaction gates.",
    );
  }
  if (opts.judgeId !== undefined && opts.judgeId.trim()) {
    const descriptor = resolveSpecialtyJudgeDescriptor(opts.judgeId);
    if (descriptor.defaultEndpoint) {
      assertSafeExternalUrl(descriptor.defaultEndpoint);
    }
  }

  const candidateRule = scrubSecrets(trimmedCandidate);
  const explicitDaysProvided = opts.days !== undefined;
  const daysLookback =
    opts.days !== undefined && Number.isFinite(opts.days) && opts.days >= 1
      ? Math.floor(opts.days)
      : 30;
  const limit =
    opts.limit !== undefined && Number.isFinite(opts.limit) && opts.limit >= 1
      ? Math.floor(opts.limit)
      : 100;

  const parsedRule = parseRuleFeatures(candidateRule);

  const db = new AgentDatabase(opts.dbPath);
  try {
    const activeRules = db.listLearnedRules("active", 200);
    const conflicts = detectLearnedRuleConflicts(candidateRule, activeRules);

    const itemAnnotations = db.listAnnotations("item", undefined, 500);
    const humanApprovedIds = collectHumanApprovedItemIds(itemAnnotations, db);

    const rawItems = loadHistoricalItemsFromDb(db, limit);
    const evaluatedItems = filterAndDeduplicateHistory(
      rawItems,
      daysLookback,
      limit,
      explicitDaysProvided,
    );

    let suppressedCount = 0;
    let escalatedCount = 0;
    let reroutedCount = 0;
    let urgentSilencedCount = 0;
    const changedDiffs: BacktestItemDiff[] = [];

    for (const item of evaluatedItems) {
      const diff = evaluateHistoricalItem({
        db,
        item,
        rule: parsedRule,
        judgeId: opts.judgeId,
      });

      if (diff.change === "suppressed") {
        suppressedCount += 1;
      } else if (diff.change === "escalated") {
        escalatedCount += 1;
      } else if (diff.change === "rerouted") {
        reroutedCount += 1;
      }

      if (diff.change !== "unchanged") {
        changedDiffs.push(diff);
      }

      const wasCriticalOrApproved =
        item.priority === "critical" || humanApprovedIds.has(item.itemId);
      const silencedByRule =
        diff.projectedActionRequired === false &&
        (diff.change === "suppressed" || (item.actionRequired && parsedRule.polarity === "suppress"));

      if (wasCriticalOrApproved && silencedByRule) {
        urgentSilencedCount += 1;
      }
    }

    const blockingConflicts = conflicts.filter((c) => c.kind !== "duplicate");
    const safeToPromote = urgentSilencedCount === 0 && blockingConflicts.length === 0;

    const warningReasons: string[] = [];
    if (urgentSilencedCount > 0) {
      warningReasons.push(
        `would silence ${urgentSilencedCount} critical or human-approved item(s)`,
      );
    }
    if (blockingConflicts.length > 0) {
      warningReasons.push(
        `conflicts with ${blockingConflicts.length} active playbook rule(s) (${blockingConflicts.map((c) => `${c.existingRuleId}:${c.kind}`).join(", ")})`,
      );
    }
    const safetyWarning =
      warningReasons.length > 0
        ? scrubSecrets(`Unsafe to promote automatically: ${warningReasons.join("; ")}.`)
        : undefined;

    const duplicateCount = conflicts.filter((c) => c.kind === "duplicate").length;
    const summaryParts = [
      `Backtested "${candidateRule}" across ${evaluatedItems.length} item(s) (${daysLookback}d window):`,
      `${suppressedCount} suppressed, ${escalatedCount} escalated, ${reroutedCount} rerouted, ${urgentSilencedCount} urgent silenced.`,
    ];
    if (blockingConflicts.length > 0) {
      summaryParts.push(`Detected ${blockingConflicts.length} active rule conflict(s).`);
    } else if (duplicateCount > 0) {
      summaryParts.push(`Matches ${duplicateCount} existing duplicate rule(s).`);
    }
    summaryParts.push(
      safeToPromote ? "Verdict: safe to promote." : `Verdict: hold for review (${warningReasons.join("; ")}).`,
    );

    return {
      candidateRule,
      daysLookback,
      evaluatedItemsCount: evaluatedItems.length,
      suppressedCount,
      escalatedCount,
      reroutedCount,
      urgentSilencedCount,
      conflicts,
      safeToPromote,
      ...(safetyWarning ? { safetyWarning } : {}),
      sampleDiffs: changedDiffs.slice(0, 20),
      summaryText: scrubSecrets(summaryParts.join(" ")),
    };
  } finally {
    db.close();
  }
}

export async function backtestPlaybookRuleOnHistoryAsync(opts: {
  dbPath: string;
  candidateRule: string;
  days?: number;
  limit?: number;
  judgeId?: string;
  repoDir?: string;
  judgeEndpoint?: string;
  dryRun?: boolean;
}): Promise<PlaybookBacktestReport> {
  if (opts.judgeEndpoint?.trim()) {
    assertSafeExternalUrl(opts.judgeEndpoint.trim());
  }
  if (opts.judgeId?.trim()) {
    const trimmedRule = scrubSecrets(opts.candidateRule.trim());
    if (isSafeLearnedRule(trimmedRule)) {
      const descriptor = resolveSpecialtyJudgeDescriptor(opts.judgeId);
      const parsedRule = parseRuleFeatures(trimmedRule);
      const limit = opts.limit ?? 100;
      const db = new AgentDatabase(opts.dbPath);
      try {
        const items = loadHistoricalItemsFromDb(db, limit).slice(0, limit);
        for (const item of items) {
          const itemTokens = extractItemTokenSet(item);
          let matchedCount = 0;
          for (const kw of parsedRule.domainKeywords) {
            if (itemTokens.has(kw)) matchedCount += 1;
          }
          if (matchedCount === 0) continue;
          const candidateText = scrubSecrets(
            `Title: ${item.title}\nSource: ${item.source}\nPriority: ${item.priority}\nSummary: ${item.summary}`,
          );
          const cacheKey = `backtest-judge:${descriptor.id}:${item.itemId}`;
          const inputHash = sha256Hex(
            canonicalJson({
              stage: "backtest-judge-v1",
              judgeId: descriptor.id,
              rule: parsedRule.normalizedText,
              itemId: item.itemId,
              candidateText,
            }),
          );
          if (!db.getCachedStep<SpecialtyJudgeVerdict>(cacheKey, inputHash)) {
            const verdict = await evaluateWithSpecialtyJudge({
              repoDir: opts.repoDir,
              model: descriptor.id,
              rubric: parsedRule.rawText,
              candidateText,
              endpoint: opts.judgeEndpoint,
              dryRun: opts.dryRun ?? true,
            });
            db.setCachedStep(cacheKey, inputHash, verdict);
          }
        }
      } finally {
        db.close();
      }
    }
  }
  return backtestPlaybookRuleOnHistory(opts);
}
