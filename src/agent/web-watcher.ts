import crypto from "node:crypto";
import { assertSafeExternalUrl, safeExternalFetch } from "../security/network-guard.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import type { AgentDatabase } from "../storage/db.ts";
import type { RawSignalItem } from "./collector.ts";

export interface WebDiffSourceSpec {
  id: string;
  type: "web-diff";
  enabled?: boolean;
  urls: string[];
  onlyWhenChanged?: boolean;
  emitOnFirstRun?: boolean;
  maxChars?: number;
  monitorLandingPage?: boolean;
}

interface LandingPageMarkers {
  forms: number;
  tags: string[];
}

export interface LandingPageInspection {
  previous?: LandingPageMarkers;
  current: LandingPageMarkers;
}

export interface WebPageSnapshotState {
  url: string;
  title: string;
  sha256: string;
  normalizedText: string;
  checkedAt: string;
  markers?: LandingPageMarkers;
}

const ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

/**
 * Extracts readable, deterministic plain text and `<title>` from raw HTML with zero external
 * dependencies so LiftOff can hash and diff public web pages on schedule.
 */
export function extractReadablePageContent(
  rawHtml: string,
  maxChars = 4_000,
): { title: string; text: string; sha256: string } {
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = (titleMatch?.[1] ?? "")
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/gi, (m) => ENTITY_MAP[m.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();

  const stripped = rawHtml
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|hr|p|div|li|tr|h[1-6]|section|article|header|footer)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/gi, (m) => ENTITY_MAP[m.toLowerCase()] ?? m);

  const lines = stripped
    .split(/\r?\n/)
    .map((ln) => ln.replace(/[ \t]+/g, " ").trim())
    .filter((ln) => ln.length > 0);

  const normalized = scrubSecrets(lines.join("\n")).slice(0, Math.max(256, maxChars));
  const sha256 = crypto.createHash("sha256").update(normalized, "utf8").digest("hex");

  return {
    title: scrubSecrets(rawTitle).slice(0, 160),
    text: normalized,
    sha256,
  };
}

/**
 * Computes a compact, human-readable summary of added and removed lines between two page snapshots.
 */
export function computeReadableTextDiff(
  beforeText: string,
  afterText: string,
  maxLinesPerSide = 6,
): { added: string[]; removed: string[]; summary: string } {
  const beforeLines = beforeText.split("\n").map((s) => s.trim()).filter(Boolean);
  const afterLines = afterText.split("\n").map((s) => s.trim()).filter(Boolean);

  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);

  const added = afterLines.filter((ln) => !beforeSet.has(ln)).slice(0, maxLinesPerSide);
  const removed = beforeLines.filter((ln) => !afterSet.has(ln)).slice(0, maxLinesPerSide);

  const parts: string[] = [];
  if (added.length > 0) {
    parts.push(`Added (${added.length}): ${added.map((l) => `+ ${l.slice(0, 140)}`).join(" | ")}`);
  }
  if (removed.length > 0) {
    parts.push(`Removed (${removed.length}): ${removed.map((l) => `- ${l.slice(0, 140)}`).join(" | ")}`);
  }
  const summary = parts.length > 0 ? parts.join("\n") : "Page text structure updated.";
  return { added, removed, summary: scrubSecrets(summary) };
}

function stateKeyForUrl(sourceId: string, url: string): string {
  const urlHash = crypto.createHash("sha256").update(url, "utf8").digest("hex").slice(0, 16);
  return `web_diff:${sourceId}:${urlHash}`;
}

const TAG_NAMES = ["GTM", "GA4", "Meta Pixel"] as const;

function landingPageMarkers(html: string): LandingPageMarkers {
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  const scripts = markup.match(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi)?.join("\n") ?? "";
  const forms = markup.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "").match(/<form\b/gi);
  const tags: string[] = [];
  if (/googletagmanager\.com\/gtm\.js|\bGTM-[A-Z0-9]+\b/i.test(scripts)) tags.push("GTM");
  if (/\bG-[A-Z0-9]{5,}\b/.test(scripts)) tags.push("GA4");
  if (/connect\.facebook\.net\/[^"']{0,50}fbevents\.js|\bfbq\s*\(/i.test(scripts)) tags.push("Meta Pixel");
  return { forms: forms?.length ?? 0, tags };
}

export async function collectWebDiffSignals(
  src: WebDiffSourceSpec,
  db: AgentDatabase,
  customFetcher?: (url: string) => Promise<{ status: number; body: string }>,
): Promise<RawSignalItem[]> {
  const onlyWhenChanged = src.onlyWhenChanged !== false;
  const emitOnFirstRun = src.emitOnFirstRun !== false;
  const maxChars = src.maxChars ?? 4_000;
  const items: RawSignalItem[] = [];

  for (const rawUrl of src.urls) {
    const trimmed = rawUrl.trim();
    if (!trimmed) continue;
    const safeUrl = assertSafeExternalUrl(trimmed);
    const canonicalUrl = safeUrl.toString();

    let htmlBody = "";
    if (customFetcher) {
      const res = await customFetcher(canonicalUrl);
      if (res.status < 200 || res.status >= 400) {
        throw new Error(`Web page watcher "${src.id}" received HTTP ${res.status} for ${canonicalUrl}`);
      }
      htmlBody = res.body;
    } else {
      const resp = await safeExternalFetch(canonicalUrl, {
        headers: {
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
          "User-Agent": "LiftOff-WebWatcher/0.3 (+https://github.com/tntengineering/liftoff)",
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (!resp.ok) {
        throw new Error(`Web page watcher "${src.id}" received HTTP ${resp.status} for ${canonicalUrl}`);
      }
      htmlBody = await resp.text();
    }

    const extracted = extractReadablePageContent(htmlBody, maxChars);
    const current = src.monitorLandingPage ? landingPageMarkers(htmlBody) : undefined;
    const markers = current && [
      `HTML forms: ${current.forms}`,
      ...TAG_NAMES.map((name) => `${name} marker: ${current.tags.includes(name)}`),
    ].join("\n");
    if (markers) {
      extracted.text = `${markers}\n${extracted.text}`;
      extracted.sha256 = crypto.createHash("sha256").update(extracted.text, "utf8").digest("hex");
    }
    const stateKey = stateKeyForUrl(src.id, canonicalUrl);
    const prev = db.getState<WebPageSnapshotState>(stateKey);
    const landingPage = current && { current, previous: prev?.markers };
    const nowIso = new Date().toISOString();
    const urlSlug = `${safeUrl.hostname}${safeUrl.pathname}`
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42);
    const pageTitle = extracted.title || safeUrl.hostname;

    if (!prev) {
      db.setState(stateKey, {
        url: canonicalUrl,
        title: pageTitle,
        sha256: extracted.sha256,
        normalizedText: extracted.text,
        checkedAt: nowIso,
        markers: current,
      } satisfies WebPageSnapshotState);

      if (emitOnFirstRun) {
        items.push(
          scrubJsonValue({
            id: `web-${urlSlug || "page"}-baseline`,
            title: markers
              ? `[Baseline] ${pageTitle} · ${markers.replaceAll("\n", " · ").replaceAll(": true", " found").replaceAll(": false", " absent")}`
              : `[Baseline] Watching ${pageTitle}`,
            source: `web-diff:${src.id}`,
            status: "baseline",
            landingPage,
            updatedAt: nowIso,
            url: canonicalUrl,
            evidence: [
              {
                id: `ev-web-${extracted.sha256.slice(0, 10)}`,
                timestamp: nowIso,
                author: safeUrl.hostname,
                text: `Initial snapshot recorded (${extracted.text.slice(0, 600)})`,
              },
            ],
          }),
        );
      }
      continue;
    }

    if (prev.sha256 === extracted.sha256) {
      if (!onlyWhenChanged) {
        items.push(
          scrubJsonValue({
            id: `web-${urlSlug || "page"}-${extracted.sha256.slice(0, 8)}`,
            title: `[Unchanged] ${pageTitle}`,
            source: `web-diff:${src.id}`,
            status: "unchanged",
            landingPage,
            updatedAt: nowIso,
            url: canonicalUrl,
            evidence: [
              {
                id: `ev-web-${extracted.sha256.slice(0, 10)}`,
                timestamp: nowIso,
                author: safeUrl.hostname,
                text: extracted.text.slice(0, 600),
              },
            ],
          }),
        );
      }
      continue;
    }

    const diff = computeReadableTextDiff(prev.normalizedText, extracted.text);
    db.setState(stateKey, {
      url: canonicalUrl,
      title: pageTitle,
      sha256: extracted.sha256,
      normalizedText: extracted.text,
      checkedAt: nowIso,
      markers: current,
    } satisfies WebPageSnapshotState);

    items.push(
      scrubJsonValue({
        id: `web-${urlSlug || "page"}-${extracted.sha256.slice(0, 8)}`,
        title: `Page changed: ${pageTitle}`,
        source: `web-diff:${src.id}`,
        status: "changed",
        landingPage,
        updatedAt: nowIso,
        url: canonicalUrl,
        evidence: [
          {
            id: `ev-web-diff-${extracted.sha256.slice(0, 10)}`,
            timestamp: nowIso,
            author: safeUrl.hostname,
            text: `${diff.summary}\nCurrent excerpt: ${extracted.text.slice(0, 500)}`,
          },
        ],
      }),
    );
  }

  return items;
}
