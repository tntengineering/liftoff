import type { ContextSlimmerMode } from "../config.ts";
import { scrubSecrets } from "../security/redact.ts";
import { type EvidenceEntry, type RawSignalItem, renderSignalPacket } from "./collector.ts";

export interface ContextSlimOptions {
  mode: ContextSlimmerMode;
  maxFieldChars?: number;
}

export interface ContextSlimStats {
  mode: ContextSlimmerMode;
  originalChars: number;
  slimmedChars: number;
  savedChars: number;
  savedPct: number;
  prunedJsonFields: number;
  collapsedQuoteBlocks: number;
  dedupedLogLines: number;
  maskedOversizedFields: number;
}

const NOISY_JSON_KEYS = new Set([
  "avatar_url",
  "gravatar_id",
  "followers_url",
  "following_url",
  "gists_url",
  "starred_url",
  "subscriptions_url",
  "organizations_url",
  "repos_url",
  "events_url",
  "received_events_url",
  "node_id",
  "profile_image_url",
  "profile_image_url_https",
  "icon_url",
  "service_icon",
  "thumb_64",
  "thumb_80",
  "thumb_160",
  "thumb_360",
  "thumb_480",
  "thumb_720",
  "image_24",
  "image_32",
  "image_48",
  "image_72",
  "image_192",
  "image_512",
  "__typename",
  "_links",
  "blocks",
]);

function pruneJsonNode(
  value: unknown,
  aggressive: boolean,
  counter: { pruned: number },
): unknown {
  if (value === null || value === undefined || value === "") {
    counter.pruned += 1;
    return undefined;
  }
  if (Array.isArray(value)) {
    const maxItems = aggressive ? 15 : 40;
    const cleaned: unknown[] = [];
    for (const entry of value.slice(0, maxItems)) {
      const next = pruneJsonNode(entry, aggressive, counter);
      if (next !== undefined) {
        cleaned.push(next);
      }
    }
    if (value.length > maxItems) {
      counter.pruned += value.length - maxItems;
      cleaned.push(`...(${value.length - maxItems} additional array items in SQLite)`);
    }
    if (cleaned.length === 0) {
      counter.pruned += 1;
      return undefined;
    }
    return cleaned;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, rawVal] of Object.entries(obj)) {
      const lower = key.toLowerCase();
      if (
        NOISY_JSON_KEYS.has(lower) ||
        (aggressive && (lower.endsWith("_avatar") || lower.endsWith("_thumbnail")))
      ) {
        counter.pruned += 1;
        continue;
      }
      const next = pruneJsonNode(rawVal, aggressive, counter);
      if (next !== undefined) {
        out[key] = next;
      }
    }
    if (Object.keys(out).length === 0) {
      counter.pruned += 1;
      return undefined;
    }
    return out;
  }
  return value;
}

function trySlimJsonString(
  raw: string,
  aggressive: boolean,
  counter: { pruned: number },
): string | undefined {
  const trimmed = raw.trim();
  if (
    !(trimmed.startsWith("{") && trimmed.endsWith("}")) &&
    !(trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const pruned = pruneJsonNode(parsed, aggressive, counter);
    if (pruned === undefined) return "{}";
    return JSON.stringify(pruned);
  } catch {
    return undefined;
  }
}

function stripMarkupAndDataUris(input: string): string {
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
    .replace(/data:[A-Za-z0-9/+.-]+;base64,[A-Za-z0-9+/=]{80,}/g, "(inline-base64-asset-omitted)")
    .replace(/<\/?(?:div|span|table|tbody|thead|tr|td|th|p|br|hr|font|meta|link)\b[^>]*>/gi, " ");
}

function collapseQuotedReplies(
  input: string,
  evidenceId: string,
  counter: { quotes: number },
): string {
  let out = input;

  // Collapse classic email reply trailers ("On Mon, ... wrote:" or "-----Original Message-----")
  const headerRe =
    /\r?\n(?:On\s+[^\r\n]{6,160}\s+wrote:\s*\r?\n|-{3,}\s*(?:Original Message|Forwarded message)\s*-{3,}[\s\S]*$)/i;
  const headerMatch = headerRe.exec(out);
  if (headerMatch && headerMatch.index > 24) {
    const head = out.slice(0, headerMatch.index).trimEnd();
    const tailLen = out.length - headerMatch.index;
    if (tailLen >= 80) {
      counter.quotes += 1;
      out = `${head}\n(quoted thread history omitted; full thread in SQLite ref #${evidenceId})`;
    }
  }

  // Collapse runs of >= 3 consecutive `>` quoted lines
  const lines = out.split(/\r?\n/);
  const rebuilt: string[] = [];
  let quoteRun: string[] = [];
  const flushQuotes = (): void => {
    if (quoteRun.length >= 3) {
      counter.quotes += 1;
      rebuilt.push(
        `(${quoteRun.length} quoted lines omitted; full quote in SQLite ref #${evidenceId})`,
      );
    } else {
      rebuilt.push(...quoteRun);
    }
    quoteRun = [];
  };

  for (const line of lines) {
    if (/^\s*>/.test(line)) {
      quoteRun.push(line);
    } else {
      if (quoteRun.length > 0) flushQuotes();
      rebuilt.push(line);
    }
  }
  if (quoteRun.length > 0) flushQuotes();

  return rebuilt.join("\n");
}

function normalizeLogLineForDedup(line: string): string {
  return line
    .trim()
    .replace(/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*/, "")
    .replace(/^\[?\d{2}:\d{2}:\d{2}(?:\.\d+)?\]?\s*/, "");
}

function dedupeRepeatedLines(input: string, counter: { deduped: number }): string {
  const lines = input.split(/\r?\n/);
  if (lines.length < 3) return input;

  const out: string[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const current = lines[idx] ?? "";
    const normCurrent = normalizeLogLineForDedup(current);
    if (!normCurrent) {
      if (out.length === 0 || out[out.length - 1] !== "") {
        out.push("");
      }
      idx += 1;
      continue;
    }
    let repeatCount = 1;
    while (
      idx + repeatCount < lines.length &&
      normalizeLogLineForDedup(lines[idx + repeatCount] ?? "") === normCurrent
    ) {
      repeatCount += 1;
    }
    if (repeatCount >= 3) {
      counter.deduped += repeatCount - 1;
      out.push(`${current.trimEnd()} (repeated ${repeatCount}x)`);
    } else {
      for (let k = 0; k < repeatCount; k++) {
        out.push(lines[idx + k] ?? "");
      }
    }
    idx += repeatCount;
  }
  return out.join("\n");
}

export function slimEvidenceText(
  rawText: string,
  evidenceId: string,
  opts: ContextSlimOptions,
): {
  text: string;
  prunedJsonFields: number;
  collapsedQuoteBlocks: number;
  dedupedLogLines: number;
  maskedOversizedFields: number;
} {
  if (opts.mode === "off") {
    return {
      text: rawText,
      prunedJsonFields: 0,
      collapsedQuoteBlocks: 0,
      dedupedLogLines: 0,
      maskedOversizedFields: 0,
    };
  }

  const aggressive = opts.mode === "aggressive";
  const maxChars = Math.max(120, opts.maxFieldChars ?? (aggressive ? 500 : 1200));
  const jsonCounter = { pruned: 0 };
  const quoteCounter = { quotes: 0 };
  const dedupeCounter = { deduped: 0 };
  let maskedOversizedFields = 0;

  let working = rawText;

  // 1. Whole-payload JSON compaction & boilerplate pruning
  const wholeJson = trySlimJsonString(working, aggressive, jsonCounter);
  if (wholeJson !== undefined) {
    working = wholeJson;
  } else {
    // Slim fenced ```json ... ``` blocks inside markdown/chat messages
    working = working.replace(/```(?:json)?\s*\r?\n([\s\S]*?)```/gi, (full, inner: string) => {
      const slimmedInner = trySlimJsonString(inner, aggressive, jsonCounter);
      return slimmedInner !== undefined ? `\`\`\`json\n${slimmedInner}\n\`\`\`` : full;
    });
    working = stripMarkupAndDataUris(working);
    working = collapseQuotedReplies(working, evidenceId, quoteCounter);
    working = dedupeRepeatedLines(working, dedupeCounter);
    working = working.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }

  // 2. Observation masking for oversized single evidence blobs (keeps head + tail + SQLite ref)
  if (working.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.68);
    const tailLen = Math.floor(maxChars * 0.2);
    const omitted = working.length - headLen - tailLen;
    if (omitted > 60) {
      maskedOversizedFields = 1;
      const head = working.slice(0, headLen).trimEnd();
      const tail = working.slice(working.length - tailLen).trimStart();
      working = `${head} ... (masked ${omitted} chars; full evidence in SQLite ref #${evidenceId}) ... ${tail}`;
    }
  }

  const clean = scrubSecrets(working);
  if (clean.length >= rawText.length) {
    return {
      text: rawText,
      prunedJsonFields: 0,
      collapsedQuoteBlocks: 0,
      dedupedLogLines: 0,
      maskedOversizedFields: 0,
    };
  }

  return {
    text: clean,
    prunedJsonFields: jsonCounter.pruned,
    collapsedQuoteBlocks: quoteCounter.quotes,
    dedupedLogLines: dedupeCounter.deduped,
    maskedOversizedFields,
  };
}

export function slimSignalItemForPrompt(
  item: RawSignalItem,
  opts: ContextSlimOptions,
): { item: RawSignalItem; stats: ContextSlimStats } {
  const originalPacket = renderSignalPacket(item);
  if (opts.mode === "off") {
    return {
      item,
      stats: {
        mode: "off",
        originalChars: originalPacket.length,
        slimmedChars: originalPacket.length,
        savedChars: 0,
        savedPct: 0,
        prunedJsonFields: 0,
        collapsedQuoteBlocks: 0,
        dedupedLogLines: 0,
        maskedOversizedFields: 0,
      },
    };
  }

  let prunedJsonFields = 0;
  let collapsedQuoteBlocks = 0;
  let dedupedLogLines = 0;
  let maskedOversizedFields = 0;

  const slimmedEvidence: EvidenceEntry[] = item.evidence.map((ev) => {
    const res = slimEvidenceText(ev.text, ev.id, opts);
    prunedJsonFields += res.prunedJsonFields;
    collapsedQuoteBlocks += res.collapsedQuoteBlocks;
    dedupedLogLines += res.dedupedLogLines;
    maskedOversizedFields += res.maskedOversizedFields;
    return {
      ...ev,
      text: res.text,
    };
  });

  const slimmedItem: RawSignalItem = {
    ...item,
    evidence: slimmedEvidence,
  };
  const slimmedPacket = renderSignalPacket(slimmedItem);
  const originalChars = originalPacket.length;
  const slimmedChars = Math.min(originalChars, slimmedPacket.length);
  const savedChars = Math.max(0, originalChars - slimmedChars);
  const savedPct =
    originalChars > 0 ? Math.round((savedChars / originalChars) * 1000) / 10 : 0;

  return {
    item: slimmedPacket.length <= originalChars ? slimmedItem : item,
    stats: {
      mode: opts.mode,
      originalChars,
      slimmedChars,
      savedChars,
      savedPct,
      prunedJsonFields,
      collapsedQuoteBlocks,
      dedupedLogLines,
      maskedOversizedFields,
    },
  };
}

export function slimSignalBatchForPrompt(
  items: RawSignalItem[],
  opts: ContextSlimOptions,
): { items: RawSignalItem[]; stats: ContextSlimStats } {
  let originalChars = 0;
  let slimmedChars = 0;
  let prunedJsonFields = 0;
  let collapsedQuoteBlocks = 0;
  let dedupedLogLines = 0;
  let maskedOversizedFields = 0;

  const outItems: RawSignalItem[] = [];
  for (const item of items) {
    const res = slimSignalItemForPrompt(item, opts);
    outItems.push(res.item);
    originalChars += res.stats.originalChars;
    slimmedChars += res.stats.slimmedChars;
    prunedJsonFields += res.stats.prunedJsonFields;
    collapsedQuoteBlocks += res.stats.collapsedQuoteBlocks;
    dedupedLogLines += res.stats.dedupedLogLines;
    maskedOversizedFields += res.stats.maskedOversizedFields;
  }

  const savedChars = Math.max(0, originalChars - slimmedChars);
  const savedPct =
    originalChars > 0 ? Math.round((savedChars / originalChars) * 1000) / 10 : 0;

  return {
    items: outItems,
    stats: {
      mode: opts.mode,
      originalChars,
      slimmedChars,
      savedChars,
      savedPct,
      prunedJsonFields,
      collapsedQuoteBlocks,
      dedupedLogLines,
      maskedOversizedFields,
    },
  };
}
