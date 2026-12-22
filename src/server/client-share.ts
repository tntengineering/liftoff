import crypto from "node:crypto";
import fs from "node:fs";
import { escapeHtml } from "../agent/report.ts";
import { scrubSecrets } from "../security/redact.ts";
import { AgentDatabase, type AgentItemRecord, sha256Hex } from "../storage/db.ts";

export const CLIENT_SHARE_LINKS_STATE_KEY = "client_share_links_v1";

const DEFAULT_SHARE_TTL_DAYS = 7;
const MIN_SHARE_TTL_DAYS = 1;
const MAX_SHARE_TTL_DAYS = 90;

export interface ClientShareLinkRecord {
  shareId: string;
  clientScope: string;
  clientDisplayName: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  tokenHmacSha256: string;
}

function cleanClientText(input: string): string {
  return scrubSecrets(input)
    .replace(/\u2014/g, " - ")
    .replace(/\u2013/g, "-");
}

function normalizeScopeSlug(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function fieldMatchesScope(fieldValue: string, lowerScope: string, slugScope: string): boolean {
  const trimmed = fieldValue.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase().includes(lowerScope)) {
    return true;
  }
  if (!slugScope) return false;
  const fieldSlug = normalizeScopeSlug(trimmed);
  if (!fieldSlug) return false;
  return (
    fieldSlug === slugScope ||
    fieldSlug.startsWith(`${slugScope}-`) ||
    fieldSlug.endsWith(`-${slugScope}`) ||
    fieldSlug.includes(`-${slugScope}-`)
  );
}

/**
 * Issues a scoped, time-bounded read-only client share link (`GET /share/:token`).
 * Stores only `sha256(rawToken)` in SQLite `kv_state` (`"client_share_links_v1"`) so raw bearer
 * tokens never rest in database snapshots or cloud backups.
 */
export function issueClientShareLink(opts: {
  dbPath: string;
  baseUrl: string;
  clientScope: string;
  clientDisplayName?: string;
  ttlDays?: number;
  actorEmail: string;
  signingSecret?: string;
}): { record: ClientShareLinkRecord; rawToken: string; shareUrl: string } {
  const clientScope = cleanClientText(opts.clientScope.trim());
  if (!clientScope) {
    throw new Error("clientScope is required to issue a client share link.");
  }

  const clientDisplayName = cleanClientText(
    opts.clientDisplayName?.trim() || clientScope,
  );
  const createdBy = cleanClientText(opts.actorEmail.trim() || "operator@local");

  const rawTtl = opts.ttlDays ?? DEFAULT_SHARE_TTL_DAYS;
  const ttlDays = Number.isFinite(rawTtl)
    ? Math.min(MAX_SHARE_TTL_DAYS, Math.max(MIN_SHARE_TTL_DAYS, Math.round(rawTtl)))
    : DEFAULT_SHARE_TTL_DAYS;

  const shareId = crypto.randomBytes(6).toString("hex");
  const baseRandom = crypto.randomBytes(24);
  const secretBytes = opts.signingSecret?.trim()
    ? crypto
        .createHmac("sha256", opts.signingSecret.trim())
        .update(baseRandom)
        .digest()
        .subarray(0, 24)
    : baseRandom;
  const randomSecret = secretBytes.toString("base64url");
  const rawToken = `shr_${shareId}.${randomSecret}`;
  const tokenHmacSha256 = sha256Hex(rawToken);

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlDays * 86_400_000).toISOString();

  const record: ClientShareLinkRecord = {
    shareId,
    clientScope,
    clientDisplayName,
    createdBy,
    createdAt,
    expiresAt,
    tokenHmacSha256,
  };

  const db = new AgentDatabase(opts.dbPath);
  try {
    const existing = db.getState<ClientShareLinkRecord[]>(CLIENT_SHARE_LINKS_STATE_KEY) ?? [];
    const list = Array.isArray(existing) ? existing : [];
    const updated = [record, ...list.filter((r) => r.shareId !== shareId)];
    db.setState(CLIENT_SHARE_LINKS_STATE_KEY, updated);
    db.appendSecurityAuditEvent({
      eventType: "client_share_link_issued",
      actor: createdBy,
      summary: `Issued ${ttlDays}d scoped client share link (${shareId}) for "${clientDisplayName}"`,
      metadata: {
        shareId,
        clientScope,
        clientDisplayName,
        expiresAt,
        ttlDays,
      },
    });
  } finally {
    db.close();
  }

  const cleanBaseUrl = (opts.baseUrl.trim() || "http://127.0.0.1:8080").replace(/\/+$/, "");
  const shareUrl = `${cleanBaseUrl}/share/${rawToken}`;

  return { record, rawToken, shareUrl };
}

export function listClientShareLinks(dbPath: string): ClientShareLinkRecord[] {
  if (!fs.existsSync(dbPath)) {
    return [];
  }
  const db = new AgentDatabase(dbPath);
  try {
    const stored = db.getState<ClientShareLinkRecord[]>(CLIENT_SHARE_LINKS_STATE_KEY);
    return Array.isArray(stored) ? stored : [];
  } finally {
    db.close();
  }
}

export function revokeClientShareLink(opts: {
  dbPath: string;
  shareId: string;
  actorEmail: string;
}): boolean {
  const targetId = opts.shareId.trim();
  if (!targetId || !fs.existsSync(opts.dbPath)) {
    return false;
  }

  const actor = cleanClientText(opts.actorEmail.trim() || "operator@local");
  const nowIso = new Date().toISOString();

  const db = new AgentDatabase(opts.dbPath);
  try {
    const existing = db.getState<ClientShareLinkRecord[]>(CLIENT_SHARE_LINKS_STATE_KEY) ?? [];
    if (!Array.isArray(existing) || existing.length === 0) {
      return false;
    }

    let revokedRecord: ClientShareLinkRecord | undefined;
    const updated = existing.map((rec) => {
      if (rec.shareId === targetId && !rec.revokedAt) {
        revokedRecord = { ...rec, revokedAt: nowIso };
        return revokedRecord;
      }
      return rec;
    });

    if (!revokedRecord) {
      return false;
    }

    db.setState(CLIENT_SHARE_LINKS_STATE_KEY, updated);
    db.appendSecurityAuditEvent({
      eventType: "client_share_link_revoked",
      actor,
      summary: `Revoked client share link (${targetId}) for "${revokedRecord.clientDisplayName}"`,
      metadata: {
        shareId: targetId,
        clientScope: revokedRecord.clientScope,
        revokedAt: nowIso,
      },
    });
    return true;
  } finally {
    db.close();
  }
}

export function verifyClientShareToken(opts: {
  dbPath: string;
  rawToken: string;
  nowMs?: number;
}): { valid: boolean; reason?: string; record?: ClientShareLinkRecord } {
  const trimmed = opts.rawToken.trim();
  if (!/^shr_[a-f0-9]{6,32}\.[A-Za-z0-9_-]{16,128}$/.test(trimmed)) {
    return { valid: false, reason: "malformed_token" };
  }

  const records = listClientShareLinks(opts.dbPath);
  if (records.length === 0) {
    return { valid: false, reason: "invalid_token" };
  }

  const candidateDigest = crypto.createHash("sha256").update(trimmed, "utf8").digest();
  let matched: ClientShareLinkRecord | undefined;

  for (const rec of records) {
    if (!/^[a-f0-9]{64}$/i.test(rec.tokenHmacSha256)) continue;
    const storedDigest = Buffer.from(rec.tokenHmacSha256, "hex");
    if (
      storedDigest.length === candidateDigest.length &&
      crypto.timingSafeEqual(storedDigest, candidateDigest)
    ) {
      matched = rec;
    }
  }

  if (!matched) {
    return { valid: false, reason: "invalid_token" };
  }
  if (matched.revokedAt) {
    return { valid: false, reason: "revoked", record: matched };
  }

  const nowMs = opts.nowMs ?? Date.now();
  const expiresMs = Date.parse(matched.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    return { valid: false, reason: "expired", record: matched };
  }

  return { valid: true, record: matched };
}

/**
 * Filters run items strictly to `clientScope` (matching `item.itemId`/`id`, `item.title`,
 * `item.source`, or `item.owner` case-insensitively) and returns sanitized copies stripped
 * of internal `raw` payloads, team annotations, cost metadata, and system prompts.
 */
export function filterItemsForClientScope(
  items: AgentItemRecord[],
  clientScope: string,
): AgentItemRecord[] {
  const trimmedScope = clientScope.trim();
  if (!trimmedScope) {
    return [];
  }

  const lowerScope = trimmedScope.toLowerCase();
  const slugScope = normalizeScopeSlug(trimmedScope);
  const scoped: AgentItemRecord[] = [];

  for (const item of items) {
    const legacyId =
      typeof (item as unknown as { id?: unknown }).id === "string"
        ? String((item as unknown as { id?: string }).id)
        : "";

    const matches =
      fieldMatchesScope(item.itemId, lowerScope, slugScope) ||
      fieldMatchesScope(legacyId, lowerScope, slugScope) ||
      fieldMatchesScope(item.title, lowerScope, slugScope) ||
      fieldMatchesScope(item.source, lowerScope, slugScope) ||
      fieldMatchesScope(item.owner, lowerScope, slugScope);

    if (!matches) continue;

    scoped.push({
      runId: cleanClientText(item.runId),
      itemId: cleanClientText(item.itemId),
      title: cleanClientText(item.title),
      source: cleanClientText(item.source),
      status: cleanClientText(item.status),
      priority: item.priority,
      actionRequired: Boolean(item.actionRequired),
      nextStep: cleanClientText(item.nextStep),
      owner: cleanClientText(item.owner),
      summary: cleanClientText(item.summary),
      citations: (Array.isArray(item.citations) ? item.citations : []).map((c) =>
        cleanClientText(String(c)),
      ),
      raw: {},
      updatedAt: cleanClientText(item.updatedAt),
    });
  }

  return scoped;
}

function renderClientPriorityTag(priority: AgentItemRecord["priority"]): string {
  switch (priority) {
    case "critical":
      return `<span class="prio-tag prio-critical">Critical</span>`;
    case "high":
      return `<span class="prio-tag prio-high">High</span>`;
    case "low":
      return `<span class="prio-tag prio-low">Low</span>`;
    case "medium":
    default:
      return `<span class="prio-tag prio-medium">Medium</span>`;
  }
}

/**
 * Renders a self-contained, zero-JavaScript HTML briefing scoped strictly to a single client.
 * Conforms to `DESIGN.md` (`#F8F8F6` ground, `#FFFFFF` grid cells, `#111110` ink, `#444440`
 * secondary copy, `#E32A01` primary accent, `1px` `#E2E1DC` hairlines, `IBM Plex Sans`).
 */
export function renderClientScopedShareHtml(opts: {
  agentName: string;
  share: ClientShareLinkRecord;
  items: AgentItemRecord[];
  runCompletedAt?: string;
}): string {
  const safeAgentName = cleanClientText(opts.agentName.trim() || "LiftOff Briefing");
  const safeClientName = cleanClientText(
    opts.share.clientDisplayName.trim() || opts.share.clientScope,
  );
  const safeShareId = cleanClientText(opts.share.shareId);
  const safeExpiresAt = cleanClientText(opts.share.expiresAt);
  const safeRunCompletedAt = opts.runCompletedAt?.trim()
    ? cleanClientText(opts.runCompletedAt.trim())
    : "Pending initial run";

  const scopedItems = filterItemsForClientScope(opts.items, opts.share.clientScope);
  const actionCount = scopedItems.filter((it) => it.actionRequired).length;
  const monitorCount = scopedItems.length - actionCount;

  const itemsContentHtml =
    scopedItems.length === 0
      ? `<div class="empty-state" role="status">
          <p class="empty-lead">No items currently match ${escapeHtml(safeClientName)} in the latest run.</p>
          <p class="empty-sub">Check this page again after the next scheduled check or request an updated scope from ${escapeHtml(safeAgentName)}.</p>
        </div>`
      : `<div class="items-list">
          ${scopedItems
            .map(
              (item) => `<article class="item-cell">
              <div class="item-top">
                <div class="item-badges">
                  ${renderClientPriorityTag(item.priority)}
                  <span class="state-label ${item.actionRequired ? "state-action" : "state-monitor"}">${
                    item.actionRequired ? "Action required" : "Monitoring"
                  }</span>
                </div>
                <span class="mono-meta">${escapeHtml(item.itemId)}${
                  item.updatedAt ? ` | ${escapeHtml(item.updatedAt)}` : ""
                }</span>
              </div>
              <h3 class="item-title">${escapeHtml(item.title)}</h3>
              <p class="item-summary">${escapeHtml(item.summary || "No summary recorded.")}</p>
              ${
                item.nextStep
                  ? `<div class="next-step-row">
                      <span class="next-step-label">Recommended next step:</span>
                      <span class="next-step-text">${escapeHtml(item.nextStep)}</span>
                    </div>`
                  : ""
              }
            </article>`,
            )
            .join("\n")}
        </div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(safeClientName)} Briefing | ${escapeHtml(safeAgentName)}</title>
  <style>
    :root {
      --surface: #F8F8F6;
      --surface-container: #FFFFFF;
      --surface-low: #EFEFEC;
      --ink: #111110;
      --muted: #444440;
      --accent: #E32A01;
      --accent-text: #C22500;
      --error: #B91C1C;
      --outline: #E2E1DC;
      --outline-strong: #73726D;
      --font-sans: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "Commit Mono", ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      background-color: var(--surface);
      color: var(--ink);
      font-family: var(--font-sans);
      font-size: 0.9375rem;
      line-height: 1.55;
    }
    a[href] {
      color: var(--accent-text);
      cursor: pointer;
    }
    a[href]:hover {
      color: var(--ink);
    }
    :focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .skip-link {
      position: absolute;
      left: -9999px;
      top: 8px;
      z-index: 20;
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      padding: 10px 16px;
      background-color: var(--accent);
      color: #FFFFFF;
      border-radius: 2px;
      font-weight: 600;
      text-decoration: none;
    }
    .skip-link:focus {
      left: 16px;
    }
    .shell {
      max-width: 1240px;
      margin: 0 auto;
      padding: 16px;
    }
    .frame {
      border: 1px solid var(--outline);
      background-color: var(--outline);
      display: grid;
      gap: 1px;
    }
    header, nav, main, footer {
      background-color: var(--surface-container);
    }
    header {
      padding: 24px 20px;
    }
    h1 {
      margin: 0;
      font-family: var(--font-sans);
      font-size: clamp(1.5rem, 3.2vw, 2.25rem);
      font-weight: 700;
      line-height: 1.08;
      letter-spacing: -0.024em;
      text-transform: uppercase;
      color: var(--ink);
    }
    .header-sub {
      margin: 8px 0 0;
      color: var(--muted);
      font-size: 0.9375rem;
    }
    nav {
      padding: 12px 20px;
      background-color: var(--surface-low);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .meta-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 20px;
      margin: 0;
      padding: 0;
      list-style: none;
      font-family: var(--font-mono);
      font-size: 0.75rem;
      color: var(--muted);
    }
    .nav-anchors {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .nav-anchor {
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      padding: 8px 14px;
      border: 1px solid var(--outline-strong);
      border-radius: 2px;
      background-color: var(--surface-container);
      color: var(--ink);
      font-size: 0.875rem;
      font-weight: 500;
      text-decoration: none;
    }
    .nav-anchor:hover {
      border-color: var(--ink);
      background-color: var(--surface);
    }
    .nav-anchor:active {
      transform: scale(0.98);
    }
    .metrics-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 1px;
      background-color: var(--outline);
      border-bottom: 1px solid var(--outline);
    }
    .metric-cell {
      background-color: var(--surface-container);
      padding: 20px;
    }
    .metric-label {
      display: block;
      font-size: 0.8125rem;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .metric-value {
      font-family: var(--font-mono);
      font-size: 1.5rem;
      font-weight: 600;
      color: var(--ink);
      line-height: 1.2;
    }
    .metric-value-accent {
      color: var(--accent-text);
    }
    .section-block {
      padding: 24px 20px;
    }
    h2 {
      margin: 0 0 16px;
      font-family: var(--font-sans);
      font-size: clamp(1.25rem, 2.2vw, 1.625rem);
      font-weight: 300;
      line-height: 1.2;
      letter-spacing: -0.022em;
      color: var(--ink);
    }
    .items-list {
      display: grid;
      grid-template-columns: 1fr;
      gap: 1px;
      background-color: var(--outline);
      border: 1px solid var(--outline);
    }
    .item-cell {
      background-color: var(--surface-container);
      padding: 20px;
      min-width: 0;
    }
    .item-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      margin-bottom: 10px;
    }
    .item-badges {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .prio-tag {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 2px;
      font-family: var(--font-mono);
      font-size: 0.75rem;
      font-weight: 600;
      line-height: 1.3;
    }
    .prio-critical {
      background-color: var(--error);
      color: #FFFFFF;
      border: 1px solid var(--error);
    }
    .prio-high {
      background-color: var(--accent);
      color: #FFFFFF;
      border: 1px solid var(--accent);
    }
    .prio-medium {
      background-color: var(--surface-low);
      color: var(--ink);
      border: 1px solid var(--outline-strong);
    }
    .prio-low {
      background-color: var(--surface);
      color: var(--muted);
      border: 1px solid var(--outline-strong);
    }
    .state-label {
      font-family: var(--font-mono);
      font-size: 0.75rem;
      color: var(--muted);
    }
    .state-action {
      color: var(--accent-text);
      font-weight: 600;
    }
    .mono-meta {
      font-family: var(--font-mono);
      font-size: 0.75rem;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .item-title {
      margin: 0 0 8px;
      font-size: 1.0625rem;
      font-weight: 500;
      line-height: 1.35;
      color: var(--ink);
    }
    .item-summary {
      margin: 0;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .next-step-row {
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid var(--outline);
      font-size: 0.875rem;
    }
    .next-step-label {
      font-weight: 600;
      color: var(--ink);
      margin-right: 6px;
    }
    .next-step-text {
      color: var(--muted);
    }
    .empty-state {
      border: 1px solid var(--outline);
      background-color: var(--surface);
      padding: 24px 20px;
    }
    .empty-lead {
      margin: 0 0 6px;
      font-weight: 500;
      color: var(--ink);
    }
    .empty-sub {
      margin: 0;
      color: var(--muted);
      font-size: 0.875rem;
    }
    footer {
      padding: 16px 20px;
      background-color: var(--surface-low);
      color: var(--muted);
      font-size: 0.8125rem;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px 16px;
    }
    @media (min-width: 600px) {
      .shell {
        padding: 24px;
      }
      header, .section-block {
        padding: 28px;
      }
      .metrics-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (min-width: 960px) {
      header, .section-block {
        padding: 32px 36px;
      }
      .metrics-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition: none !important;
        animation: none !important;
      }
      .nav-anchor:active {
        transform: none;
      }
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to briefing items</a>
  <div class="shell">
    <div class="frame">
      <header>
        <h1>${escapeHtml(safeClientName)} Status Briefing</h1>
        <p class="header-sub">Prepared by ${escapeHtml(safeAgentName)}. Scoped read-only client snapshot.</p>
      </header>
      <nav aria-label="Share metadata">
        <ul class="meta-strip">
          <li>Client scope: ${escapeHtml(safeClientName)}</li>
          <li>Last check: ${escapeHtml(safeRunCompletedAt)}</li>
          <li>Expires: ${escapeHtml(safeExpiresAt)}</li>
        </ul>
        <div class="nav-anchors">
          <a class="nav-anchor" href="#summary-metrics">Summary</a>
          <a class="nav-anchor" href="#scoped-items">Briefing items (${scopedItems.length})</a>
        </div>
      </nav>
      <main id="main-content">
        <section id="summary-metrics" aria-label="Briefing summary counts" class="metrics-grid">
          <div class="metric-cell">
            <span class="metric-label">Scoped items</span>
            <span class="metric-value">${scopedItems.length}</span>
          </div>
          <div class="metric-cell">
            <span class="metric-label">Action required</span>
            <span class="metric-value ${actionCount > 0 ? "metric-value-accent" : ""}">${actionCount}</span>
          </div>
          <div class="metric-cell">
            <span class="metric-label">Monitoring</span>
            <span class="metric-value">${monitorCount}</span>
          </div>
        </section>
        <section id="scoped-items" aria-labelledby="items-heading" class="section-block">
          <h2 id="items-heading">Scoped updates for ${escapeHtml(safeClientName)}</h2>
          ${itemsContentHtml}
        </section>
      </main>
      <footer>
        <span>Read-only client snapshot (${escapeHtml(safeShareId)}).</span>
        <span>Valid through ${escapeHtml(safeExpiresAt)}.</span>
      </footer>
    </div>
  </div>
</body>
</html>
`;
}
