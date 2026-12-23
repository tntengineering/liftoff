import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertSafeExternalUrl, safeExternalFetch } from "./network-guard.ts";
import { scanForLeakedSecrets, scrubJsonValue, scrubSecrets } from "./redact.ts";
import { withScopedVaultSecrets } from "./vault.ts";
import { AgentDatabase, openReadOnlySqlite, sha256Hex, type StagedActionRecord } from "../storage/db.ts";

/**
 * Platform-Agnostic Draft-First Staging Twin Engine (`src/security/draft-staging.ts`)
 *
 * Gives non-GitHub business surfaces (CMSs, storefronts, landing-page builders, spreadsheets,
 * knowledge bases, and any custom REST/GraphQL/MCP endpoint) the exact equivalent of an isolated
 * Git worktree before changes reach production:
 *   1. Captures the live production baseline into SQLite for 1-click / 1-reply `Undo` rollback.
 *   2. Intercepts direct live-publish mutations (`status: "publish"`, `published: true`, `isDraft: false`,
 *      `/publish` endpoints, or formula-cell overwrites) and rewrites them into isolated drafts.
 *   3. Runs automated Pre-Publish QA (catches `[TODO]`/`Lorem ipsum` slop, broken `href=""` links,
 *      unsafe `<script>` injections, formula-cell overwrites, and leaked secrets).
 *   4. Renders a Plain-English Human Impact Receipt (normalizing `budget_micros`, cents, and HTML)
 *      plus a Side-by-Side Visual Before vs. After Preview (`GET /actions/:id/preview`).
 */

export type StagingProviderId =
  | "wordpress"
  | "webflow"
  | "shopify"
  | "hubspot-cms"
  | "ghost"
  | "contentful"
  | "strapi"
  | "notion"
  | "sheets"
  | "generic-cms";

export interface ContentQaFinding {
  severity: "critical" | "warning";
  code:
    | "placeholder_text"
    | "broken_or_empty_link"
    | "insecure_http_asset"
    | "unsafe_inline_script"
    | "missing_img_alt"
    | "multiple_h1"
    | "formula_cell_overwrite"
    | "leaked_secret";
  message: string;
}

export interface VisualDiffBlock {
  kind: "unchanged" | "added" | "removed";
  text: string;
}

export interface HumanImpactReceipt {
  surfaceLabel: string;
  provider: StagingProviderId;
  headlineSummary: string;
  beforeAfterLines: string[];
  addedBlocksCount: number;
  removedBlocksCount: number;
  wordsDelta: number;
  qaPassed: boolean;
  qaCriticalCount: number;
  qaWarningCount: number;
  reversibleNote: string;
}

export interface DraftStagingTwinRecord {
  twinId: string;
  actionId: string;
  provider: StagingProviderId;
  createdAt: string;
  actorEmail: string;
  resourceTitle: string;
  liveTargetUrl: string;
  isolatedDraftUrl?: string;
  authEnvVar?: string;
  beforeTitle: string;
  afterTitle: string;
  beforeBody: string;
  afterBody: string;
  beforeRawSnapshot: Record<string, unknown>;
  draftOnlyPayload: Record<string, unknown>;
  promoteLiveMethod: "POST" | "PUT" | "PATCH";
  promoteLivePayload: Record<string, unknown>;
  undoMethod: "POST" | "PUT" | "PATCH";
  undoPayload: Record<string, unknown>;
  payloadSha256: string;
  qaFindings: ContentQaFinding[];
  diffBlocks: VisualDiffBlock[];
  impactReceipt: HumanImpactReceipt;
}

const DRAFT_TWINS_KV_KEY = "draft_staging_twins_v1";
const MAX_STORED_TWINS = 150;

export const CMS_CONNECTOR_CATALOG: Readonly<
  Record<
    Exclude<StagingProviderId, "generic-cms" | "notion" | "sheets">,
    {
      label: string;
      defaultPathSuffix: string;
      defaultAuthEnvVar: string;
      itemsPath?: string;
      idField: string;
      titleField: string;
      textField: string;
    }
  >
> = {
  wordpress: {
    label: "WordPress REST API",
    defaultPathSuffix: "/wp-json/wp/v2/pages?per_page=25",
    defaultAuthEnvVar: "WORDPRESS_AUTH_TOKEN",
    idField: "id",
    titleField: "slug",
    textField: "link",
  },
  webflow: {
    label: "Webflow Data API v2",
    defaultPathSuffix: "/v2/pages",
    defaultAuthEnvVar: "WEBFLOW_API_TOKEN",
    itemsPath: "pages",
    idField: "id",
    titleField: "title",
    textField: "slug",
  },
  shopify: {
    label: "Shopify Storefront & Pages API",
    defaultPathSuffix: "/admin/api/2025-10/pages.json",
    defaultAuthEnvVar: "SHOPIFY_ACCESS_TOKEN",
    itemsPath: "pages",
    idField: "id",
    titleField: "title",
    textField: "body_html",
  },
  "hubspot-cms": {
    label: "HubSpot CMS Pages v3",
    defaultPathSuffix: "/cms/v3/pages/site-pages?limit=25",
    defaultAuthEnvVar: "HUBSPOT_ACCESS_TOKEN",
    itemsPath: "results",
    idField: "id",
    titleField: "name",
    textField: "url",
  },
  ghost: {
    label: "Ghost Admin & Content API",
    defaultPathSuffix: "/ghost/api/admin/pages/?limit=25",
    defaultAuthEnvVar: "GHOST_ADMIN_TOKEN",
    itemsPath: "pages",
    idField: "id",
    titleField: "title",
    textField: "html",
  },
  contentful: {
    label: "Contentful Management API",
    defaultPathSuffix: "/entries?limit=25",
    defaultAuthEnvVar: "CONTENTFUL_MANAGEMENT_TOKEN",
    itemsPath: "items",
    idField: "sys.id",
    titleField: "sys.id",
    textField: "fields",
  },
  strapi: {
    label: "Strapi Headless CMS API",
    defaultPathSuffix: "/api/pages",
    defaultAuthEnvVar: "STRAPI_API_TOKEN",
    itemsPath: "data",
    idField: "id",
    titleField: "title",
    textField: "content",
  },
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Infers the staging provider agnostically from an explicit provider hint, connector ID, URL, or payload shape.
 */
export function detectStagingProvider(opts: {
  providerHint?: string;
  connectorId?: string;
  targetUrl?: string;
  payload?: Record<string, unknown>;
}): StagingProviderId {
  const combined = [opts.providerHint ?? "", opts.connectorId ?? "", opts.targetUrl ?? ""]
    .join(" ")
    .toLowerCase();

  if (/wordpress|wp-json|wp_/.test(combined)) return "wordpress";
  if (/webflow/.test(combined)) return "webflow";
  if (/shopify|myshopify\.com/.test(combined)) return "shopify";
  if (/hubspot[-_]?cms|\/cms\/v3\/pages/.test(combined)) return "hubspot-cms";
  if (/ghost|\/ghost\/api/.test(combined)) return "ghost";
  if (/contentful/.test(combined)) return "contentful";
  if (/strapi/.test(combined)) return "strapi";
  if (/notion/.test(combined)) return "notion";
  if (/sheets|spreadsheet|airtable|excel/.test(combined)) return "sheets";

  const payload = opts.payload ?? {};
  if ("isDraft" in payload && "fieldData" in payload) return "webflow";
  if ("body_html" in payload && ("published" in payload || "handle" in payload)) return "shopify";

  return "generic-cms";
}

export function providerSurfaceLabel(provider: StagingProviderId): string {
  switch (provider) {
    case "wordpress":
      return "WordPress Site";
    case "webflow":
      return "Webflow Site";
    case "shopify":
      return "Shopify Storefront";
    case "hubspot-cms":
      return "HubSpot CMS";
    case "ghost":
      return "Ghost Publication";
    case "contentful":
      return "Contentful Space";
    case "strapi":
      return "Strapi CMS";
    case "notion":
      return "Notion Workspace";
    case "sheets":
      return "Spreadsheet Model";
    default:
      return "Website / CMS";
  }
}

/**
 * Detects whether an outbound tool call or HTTP payload attempts to publish directly to a live
 * website/CMS/storefront/spreadsheet and rewrites a safe `draftOnlyPayload` twin alongside the
 * `promoteLivePayload` held for human approval.
 */
export function inspectAndRewriteLivePublishCall(opts: {
  provider?: StagingProviderId;
  connectorId?: string;
  toolName?: string;
  targetUrl?: string;
  payload: Record<string, unknown>;
  beforeCells?: Record<string, string>;
}): {
  isCmsOrLiveDocumentWrite: boolean;
  attemptedDirectLivePublish: boolean;
  provider: StagingProviderId;
  draftOnlyPayload: Record<string, unknown>;
  promoteLivePayload: Record<string, unknown>;
  formulaOverwritesBlocked: string[];
  reason: string;
} {
  const provider =
    opts.provider ??
    detectStagingProvider({
      connectorId: opts.connectorId,
      targetUrl: opts.targetUrl,
      payload: opts.payload,
    });

  const toolLower = (opts.toolName ?? "").toLowerCase();
  const urlLower = (opts.targetUrl ?? "").toLowerCase();
  const payload = opts.payload ?? {};

  const statusVal = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
  const stateVal = typeof payload.state === "string" ? payload.state.trim().toUpperCase() : "";
  const envVal = typeof payload.environment === "string" ? payload.environment.trim().toLowerCase() : "";

  const isCmsConnector =
    provider !== "generic-cms" ||
    /\b(page|post|article|site|cms|blog|landing|banner|theme|product|entry|publish|dom)\b/i.test(
      `${opts.connectorId ?? ""} ${toolLower} ${urlLower}`,
    );

  const attemptedDirectLivePublish =
    statusVal === "publish" ||
    statusVal === "published" ||
    statusVal === "live" ||
    statusVal === "active" ||
    stateVal === "PUBLISHED" ||
    stateVal === "SCHEDULED" ||
    payload.published === true ||
    payload.isDraft === false ||
    payload.theme_role === "main" ||
    envVal === "production" ||
    /(?:^|[_./-])(publish|publish_page|publish_post|publish_site|promote_live|items\/live|publish-action)(?:$|[_./-])/i.test(
      `${toolLower} ${urlLower}`,
    );

  const draftOnlyPayload: Record<string, unknown> = structuredClone(payload);
  const promoteLivePayload: Record<string, unknown> = structuredClone(payload);

  // Rewrite provider-specific and generic live flags into isolated draft state
  if (provider === "wordpress" || provider === "ghost") {
    draftOnlyPayload.status = "draft";
    if (!promoteLivePayload.status || String(promoteLivePayload.status).toLowerCase() === "draft") {
      promoteLivePayload.status = provider === "wordpress" ? "publish" : "published";
    }
  } else if (provider === "webflow") {
    draftOnlyPayload.isDraft = true;
    draftOnlyPayload.isArchived = false;
    promoteLivePayload.isDraft = false;
  } else if (provider === "shopify") {
    draftOnlyPayload.published = false;
    if ("status" in draftOnlyPayload) draftOnlyPayload.status = "draft";
    promoteLivePayload.published = true;
  } else if (provider === "hubspot-cms") {
    draftOnlyPayload.state = "DRAFT";
    promoteLivePayload.state = "PUBLISHED";
  } else if (provider === "strapi") {
    draftOnlyPayload.publishedAt = null;
    if (!("publishedAt" in promoteLivePayload) || promoteLivePayload.publishedAt === null) {
      promoteLivePayload.publishedAt = new Date().toISOString();
    }
  } else {
    if ("status" in draftOnlyPayload) draftOnlyPayload.status = "draft";
    if ("published" in draftOnlyPayload) draftOnlyPayload.published = false;
    if ("isDraft" in draftOnlyPayload) draftOnlyPayload.isDraft = true;
    if ("state" in draftOnlyPayload) draftOnlyPayload.state = "DRAFT";
  }

  // Formula-cell protection for spreadsheet updates (`=` prefix in existing cells)
  const formulaOverwritesBlocked: string[] = [];
  if (opts.beforeCells && payload.cells && typeof payload.cells === "object") {
    const incomingCells = payload.cells as Record<string, unknown>;
    for (const [cellRef, newVal] of Object.entries(incomingCells)) {
      const priorVal = opts.beforeCells[cellRef];
      if (
        typeof priorVal === "string" &&
        priorVal.trim().startsWith("=") &&
        typeof newVal !== "undefined" &&
        !String(newVal).trim().startsWith("=")
      ) {
        formulaOverwritesBlocked.push(`${cellRef} (${priorVal})`);
      }
    }
  }

  const isWriteTool =
    attemptedDirectLivePublish ||
    /(?:^|[_.:-])(create|update|upsert|patch|put|post|write|edit|set|replace|sync)(?:$|[_.:-])/i.test(
      toolLower || "update",
    );

  const isCmsOrLiveDocumentWrite = Boolean(isCmsConnector && isWriteTool);
  const reason =
    formulaOverwritesBlocked.length > 0
      ? `Blocked formula overwrite on ${formulaOverwritesBlocked.join(", ")}; staged in isolated draft twin.`
      : attemptedDirectLivePublish
        ? `Intercepted direct live publish on ${providerSurfaceLabel(provider)}; rewrote to isolated draft preview awaiting visual approval.`
        : `Staged ${providerSurfaceLabel(provider)} update in isolated draft preview before touching production.`;

  return {
    isCmsOrLiveDocumentWrite,
    attemptedDirectLivePublish,
    provider,
    draftOnlyPayload,
    promoteLivePayload,
    formulaOverwritesBlocked,
    reason,
  };
}

function extractReadableTextFromRecord(rec: Record<string, unknown>): { title: string; body: string } {
  const rawTitle =
    (typeof rec.title === "string"
      ? rec.title
      : rec.title && typeof rec.title === "object" && typeof (rec.title as { rendered?: unknown }).rendered === "string"
        ? String((rec.title as { rendered: string }).rendered)
        : typeof rec.name === "string"
          ? rec.name
          : typeof rec.headline === "string"
            ? rec.headline
            : typeof rec.subject === "string"
              ? rec.subject
              : "") || "";

  const rawBody =
    (typeof rec.content === "string"
      ? rec.content
      : rec.content && typeof rec.content === "object" && typeof (rec.content as { rendered?: unknown }).rendered === "string"
        ? String((rec.content as { rendered: string }).rendered)
        : typeof rec.body_html === "string"
          ? rec.body_html
          : typeof rec.html === "string"
            ? rec.html
            : typeof rec.body === "string"
              ? rec.body
              : typeof rec.markdown === "string"
                ? rec.markdown
                : typeof rec.text === "string"
                  ? rec.text
                  : rec.fieldData && typeof rec.fieldData === "object"
                    ? JSON.stringify(rec.fieldData, null, 2)
                    : rec.cells && typeof rec.cells === "object"
                      ? Object.entries(rec.cells as Record<string, unknown>)
                          .map(([k, v]) => `${k}: ${String(v)}`)
                          .join("\n")
                      : "") || "";

  return {
    title: stripHtmlToBlocks(rawTitle).join(" ").trim(),
    body: rawBody,
  };
}

/**
 * Converts HTML, Gutenberg comments, or Markdown into clean human-readable paragraphs/sections
 * so non-technical reviewers read actual page copy instead of markup tags.
 */
export function stripHtmlToBlocks(raw: string): string[] {
  if (!raw.trim()) return [];
  const withoutComments = raw
    .replace(/<!--[\s\S]*?-->/g, "\n")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n");
  const withLineBreaks = withoutComments
    .replace(/<\/(h[1-6]|p|div|section|article|li|tr|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, lvl) => `${"#".repeat(Number(lvl))} `)
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

  return withLineBreaks
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
}

/**
 * Runs automated Pre-Publish QA on proposed website/CMS/document content before a human approves it.
 */
export function auditStagedContentQa(
  afterBodyRaw: string,
  afterTitleRaw = "",
  formulaOverwritesBlocked: string[] = [],
): ContentQaFinding[] {
  const findings: ContentQaFinding[] = [];
  const combined = `${afterTitleRaw}\n${afterBodyRaw}`;

  if (formulaOverwritesBlocked.length > 0) {
    findings.push({
      severity: "critical",
      code: "formula_cell_overwrite",
      message: `Proposed edit would overwrite spreadsheet formula cell(s): ${formulaOverwritesBlocked.join(", ")}`,
    });
  }

  const secretHits = scanForLeakedSecrets(combined, "staged-content");
  if (secretHits.length > 0) {
    findings.push({
      severity: "critical",
      code: "leaked_secret",
      message: `Detected credential pattern (${secretHits[0]!.kind}) inside proposed page content.`,
    });
  }

  if (/<script\b/i.test(afterBodyRaw) || /\bon(?:error|load|click|mouseover)\s*=/i.test(afterBodyRaw)) {
    findings.push({
      severity: "critical",
      code: "unsafe_inline_script",
      message: "Proposed content contains executable <script> or inline JS event handlers.",
    });
  }

  if (
    /\blorem\s+ipsum\b|\[(?:todo|insert|tbd|placeholder)[^\]]*\]|\bYOUR_COMPANY\b|\bhttps?:\/\/example\.com\b/i.test(
      combined,
    )
  ) {
    findings.push({
      severity: "critical",
      code: "placeholder_text",
      message: "Proposed copy still contains placeholder text (Lorem ipsum, [TODO], or example.com).",
    });
  }

  if (/\bhref\s*=\s*["'](?:\s*|#|javascript:[^"']*)["']/i.test(afterBodyRaw)) {
    findings.push({
      severity: "warning",
      code: "broken_or_empty_link",
      message: "Proposed HTML contains an empty, '#', or javascript: link href.",
    });
  }

  if (/\b(?:src|href)\s*=\s*["']http:\/\/(?!localhost|127\.0\.0\.1)/i.test(afterBodyRaw)) {
    findings.push({
      severity: "warning",
      code: "insecure_http_asset",
      message: "Proposed HTML references an insecure http:// link or image asset.",
    });
  }

  const imgTags = [...afterBodyRaw.matchAll(/<img\b([^>]*)>/gi)];
  if (imgTags.some((m) => !/\balt\s*=\s*["'][^"']+["']/i.test(m[1] ?? ""))) {
    findings.push({
      severity: "warning",
      code: "missing_img_alt",
      message: "One or more <img> tags are missing descriptive alt text for accessibility and SEO.",
    });
  }

  const h1Count = [...afterBodyRaw.matchAll(/<h1\b/gi)].length;
  if (h1Count > 1) {
    findings.push({
      severity: "warning",
      code: "multiple_h1",
      message: `Page body contains ${h1Count} <h1> headings; prefer a single primary <h1>.`,
    });
  }

  return findings;
}

/**
 * Computes a clean block-by-block diff (`unchanged` | `removed` | `added`) using LCS over readable paragraphs.
 */
export function computeCleanVisualDiff(beforeRaw: string, afterRaw: string): VisualDiffBlock[] {
  const beforeBlocks = stripHtmlToBlocks(beforeRaw).slice(0, 120);
  const afterBlocks = stripHtmlToBlocks(afterRaw).slice(0, 120);

  const m = beforeBlocks.length;
  const n = afterBlocks.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (beforeBlocks[i] === afterBlocks[j]) {
        dp[i]![j] = 1 + dp[i + 1]![j + 1]!;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const out: VisualDiffBlock[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (beforeBlocks[i] === afterBlocks[j]) {
      out.push({ kind: "unchanged", text: beforeBlocks[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "removed", text: beforeBlocks[i]! });
      i += 1;
    } else {
      out.push({ kind: "added", text: afterBlocks[j]! });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "removed", text: beforeBlocks[i]! });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "added", text: afterBlocks[j]! });
    j += 1;
  }
  return out;
}

function formatNormalizedUnitsFromPayload(payload: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const walk = (obj: Record<string, unknown>, prefix = ""): void => {
    for (const [k, v] of Object.entries(obj)) {
      if (k === "stagingTwin" || k === "beforeSnapshot" || k === "undoPayload") continue;
      const label = prefix ? `${prefix}.${k}` : k;
      if (typeof v === "number" && Number.isFinite(v)) {
        if (/micros$/i.test(k)) {
          lines.push(`${label.replace(/_?micros$/i, "")}: $${(v / 1_000_000).toFixed(2)}`);
        } else if (/(?:_cents|^amount_cents|^unit_amount)$/i.test(k)) {
          lines.push(`${label}: $${(v / 100).toFixed(2)}`);
        } else if (/(?:budget_usd|daily_budget|spend_usd|price_usd)$/i.test(k)) {
          lines.push(`${label}: $${v.toFixed(2)}`);
        }
      } else if (v && typeof v === "object" && !Array.isArray(v) && lines.length < 6) {
        walk(v as Record<string, unknown>, label);
      }
    }
  };
  walk(payload);
  return lines;
}

/**
 * Generates a Plain-English Human Impact Receipt for ANY staged action (CMS, Ads, Stripe, CRM, or Sheets)
 * so marketers and operators never have to decipher raw JSON payloads, `budget_micros`, or HTML tags.
 */
export function buildHumanImpactReceipt(opts: {
  provider: StagingProviderId;
  beforeTitle: string;
  afterTitle: string;
  beforeBody: string;
  afterBody: string;
  diffBlocks: VisualDiffBlock[];
  qaFindings: ContentQaFinding[];
  rawPayload?: Record<string, unknown>;
}): HumanImpactReceipt {
  const surfaceLabel = providerSurfaceLabel(opts.provider);
  const addedBlocksCount = opts.diffBlocks.filter((b) => b.kind === "added").length;
  const removedBlocksCount = opts.diffBlocks.filter((b) => b.kind === "removed").length;

  const countWords = (s: string) => stripHtmlToBlocks(s).join(" ").split(/\s+/).filter(Boolean).length;
  const wordsDelta = countWords(opts.afterBody) - countWords(opts.beforeBody);

  const beforeAfterLines: string[] = [];
  if (opts.beforeTitle && opts.afterTitle && opts.beforeTitle !== opts.afterTitle) {
    beforeAfterLines.push(`Title: "${opts.beforeTitle}" -> "${opts.afterTitle}"`);
  } else if (opts.afterTitle && !opts.beforeTitle) {
    beforeAfterLines.push(`New Title: "${opts.afterTitle}"`);
  }

  if (addedBlocksCount > 0 || removedBlocksCount > 0) {
    beforeAfterLines.push(
      `Content: +${addedBlocksCount} section(s) added, -${removedBlocksCount} removed (${wordsDelta >= 0 ? `+${wordsDelta}` : wordsDelta} words)`,
    );
  }

  if (opts.rawPayload) {
    beforeAfterLines.push(...formatNormalizedUnitsFromPayload(opts.rawPayload));
  }

  const qaCriticalCount = opts.qaFindings.filter((f) => f.severity === "critical").length;
  const qaWarningCount = opts.qaFindings.filter((f) => f.severity === "warning").length;
  const qaPassed = qaCriticalCount === 0;

  const headlineSummary =
    beforeAfterLines[0] ??
    `${surfaceLabel} staged in isolated draft preview (${qaPassed ? "QA passed" : `${qaCriticalCount} QA blocker(s)`})`;

  return {
    surfaceLabel,
    provider: opts.provider,
    headlineSummary,
    beforeAfterLines,
    addedBlocksCount,
    removedBlocksCount,
    wordsDelta,
    qaPassed,
    qaCriticalCount,
    qaWarningCount,
    reversibleNote: 'Live production snapshot saved; reply "Undo" or click Undo anytime after publishing to revert.',
  };
}

/**
 * Resolves scoped HTTP authentication headers from an environment/vault variable name at execution time
 * without ever persisting credentials into SQLite or HTML.
 */
export async function withResolvedCmsAuthHeaders<T>(
  repoDir: string,
  authEnvVar: string | undefined,
  fn: (headers: Record<string, string>) => Promise<T>,
): Promise<T> {
  if (!authEnvVar?.trim()) {
    return fn({});
  }
  const cleanKey = authEnvVar.trim();
  return withScopedVaultSecrets(repoDir, async () => {
    const secretVal = (process.env[cleanKey] ?? "").trim();
    if (!secretVal) {
      return fn({});
    }
    if (/shopify/i.test(cleanKey)) {
      return fn({ "X-Shopify-Access-Token": secretVal });
    }
    if (secretVal.includes(":") && !secretVal.startsWith("Bearer ") && !secretVal.startsWith("Basic ")) {
      // WordPress Application Password `username:xxxx xxxx` -> HTTP Basic
      const b64 = Buffer.from(secretVal, "utf8").toString("base64");
      return fn({ Authorization: `Basic ${b64}` });
    }
    if (/^(?:Bearer|Basic|Token)\s+/i.test(secretVal)) {
      return fn({ Authorization: secretVal });
    }
    return fn({ Authorization: `Bearer ${secretVal}` });
  });
}

function normalizeStagingTarget(rawTarget: string): { target: string; isHttpUrl: boolean } {
  const trimmed = rawTarget.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return { target: assertSafeExternalUrl(trimmed).toString(), isHttpUrl: true };
  }
  const cleaned = scrubSecrets(trimmed.replace(/[\r\n]+/g, " ").trim()) || "cms/staged-draft";
  return { target: cleaned, isHttpUrl: false };
}

function persistDraftTwinCore(opts: {
  repoDir: string;
  dbPath: string;
  provider?: StagingProviderId;
  connectorId?: string;
  toolName?: string;
  normalizedTarget: string;
  isHttpTarget: boolean;
  isolatedDraftUrl?: string;
  authEnvVar?: string;
  actorEmail?: string;
  runId?: string;
  itemId?: string;
  resourceTitle?: string;
  beforeRawSnapshot: Record<string, unknown>;
  beforeCells?: Record<string, string>;
  proposedPayload: Record<string, unknown>;
  promoteMethod?: "POST" | "PUT" | "PATCH";
  undoMethod?: "POST" | "PUT" | "PATCH";
}): {
  twin: DraftStagingTwinRecord;
  stagedAction: StagedActionRecord;
} {
  const rewritten = inspectAndRewriteLivePublishCall({
    provider: opts.provider,
    connectorId: opts.connectorId,
    toolName: opts.toolName,
    targetUrl: opts.normalizedTarget,
    payload: opts.proposedPayload,
    beforeCells: opts.beforeCells,
  });

  const beforeExtracted = extractReadableTextFromRecord(opts.beforeRawSnapshot);
  const afterExtracted = extractReadableTextFromRecord(rewritten.promoteLivePayload);

  const beforeTitle = beforeExtracted.title;
  const afterTitle = afterExtracted.title || opts.resourceTitle?.trim() || beforeTitle || "Staged Update";
  const beforeBody = beforeExtracted.body;
  const afterBody = afterExtracted.body;

  const qaFindings = auditStagedContentQa(
    afterBody,
    afterTitle,
    rewritten.formulaOverwritesBlocked,
  );
  const diffBlocks = computeCleanVisualDiff(beforeBody, afterBody);
  const impactReceipt = buildHumanImpactReceipt({
    provider: rewritten.provider,
    beforeTitle,
    afterTitle,
    beforeBody,
    afterBody,
    diffBlocks,
    qaFindings,
    rawPayload: rewritten.promoteLivePayload,
  });

  const nowIso = new Date().toISOString();
  const actionId = `act-stg-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const twinId = `twin-${actionId.slice(8)}`;
  const promoteLiveMethod = opts.promoteMethod ?? "PUT";
  const undoMethod = opts.undoMethod ?? promoteLiveMethod;
  const undoPayload: Record<string, unknown> =
    Object.keys(opts.beforeRawSnapshot).length > 0
      ? scrubJsonValue(opts.beforeRawSnapshot)
      : { status: "draft", revertedFromActionId: actionId };

  const payloadSha256 = sha256Hex(JSON.stringify(rewritten.promoteLivePayload));

  const twin: DraftStagingTwinRecord = {
    twinId,
    actionId,
    provider: rewritten.provider,
    createdAt: nowIso,
    actorEmail: (opts.actorEmail?.trim() || "agent").toLowerCase(),
    resourceTitle: scrubSecrets(afterTitle),
    liveTargetUrl: scrubSecrets(opts.normalizedTarget),
    ...(opts.isolatedDraftUrl ? { isolatedDraftUrl: scrubSecrets(opts.isolatedDraftUrl) } : {}),
    ...(opts.authEnvVar?.trim() ? { authEnvVar: opts.authEnvVar.trim() } : {}),
    beforeTitle: scrubSecrets(beforeTitle),
    afterTitle: scrubSecrets(afterTitle),
    beforeBody: scrubSecrets(beforeBody),
    afterBody: scrubSecrets(afterBody),
    beforeRawSnapshot: scrubJsonValue(opts.beforeRawSnapshot),
    draftOnlyPayload: scrubJsonValue(rewritten.draftOnlyPayload),
    promoteLiveMethod,
    promoteLivePayload: scrubJsonValue(rewritten.promoteLivePayload),
    undoMethod,
    undoPayload,
    payloadSha256,
    qaFindings,
    diffBlocks,
    impactReceipt,
  };

  const stagedAction: StagedActionRecord = {
    id: actionId,
    runId: opts.runId ?? `staging-${Date.now()}`,
    itemId: opts.itemId ?? `${rewritten.provider}:${twinId}`,
    createdAt: nowIso,
    updatedAt: nowIso,
    status: "pending",
    kind: "http_request",
    title: `[${impactReceipt.surfaceLabel} Draft] ${afterTitle}`,
    rationale: `${rewritten.reason} ${impactReceipt.headlineSummary}`,
    target: opts.normalizedTarget,
    payload: {
      method: promoteLiveMethod,
      body: twin.promoteLivePayload,
      ...(opts.isHttpTarget ? {} : { mcpLogicalTarget: true }),
      ...(opts.connectorId ? { connectorId: opts.connectorId } : {}),
      ...(opts.toolName ? { toolName: opts.toolName } : {}),
      ...(opts.authEnvVar?.trim() ? { authEnvVar: opts.authEnvVar.trim() } : {}),
      reversible: true,
      beforeSnapshot: twin.beforeRawSnapshot,
      undoTarget: opts.normalizedTarget,
      undoMethod,
      undoPayload,
      stagingTwinId: twinId,
      stagingPreviewPath: `/actions/${actionId}/preview`,
      impactReceipt: twin.impactReceipt,
      qaFindings: twin.qaFindings,
      ...(opts.isolatedDraftUrl ? { isolatedDraftUrl: twin.isolatedDraftUrl } : {}),
    },
  };

  fs.mkdirSync(path.dirname(opts.dbPath), { recursive: true });
  const db = new AgentDatabase(opts.dbPath);
  try {
    const existingTwins = db.getState<DraftStagingTwinRecord[]>(DRAFT_TWINS_KV_KEY) ?? [];
    const nextTwins = [
      twin,
      ...(Array.isArray(existingTwins) ? existingTwins.filter((t) => t.twinId !== twinId) : []),
    ].slice(0, MAX_STORED_TWINS);
    db.setState(DRAFT_TWINS_KV_KEY, nextTwins);
    db.upsertStagedAction(stagedAction);
    db.appendSecurityAuditEvent({
      eventType: "draft_staging_twin_created",
      actor: twin.actorEmail,
      summary: `Created ${impactReceipt.surfaceLabel} draft twin ${twinId} (${actionId}) sha256:${payloadSha256.slice(0, 12)}`,
      metadata: {
        twinId,
        actionId,
        provider: twin.provider,
        qaPassed: impactReceipt.qaPassed,
        qaCriticalCount: impactReceipt.qaCriticalCount,
      },
    });
  } finally {
    db.close();
  }

  return { twin, stagedAction };
}

/**
 * Synchronous staging entry point used by real-time `PreToolUse` hooks (`<25ms`) to intercept
 * live CMS/storefront/spreadsheet mutations and create a visual Before/After preview in `/actions`.
 */
export function createStagedDraftTwinSync(opts: {
  repoDir: string;
  dbPath?: string;
  provider?: StagingProviderId;
  connectorId?: string;
  toolName?: string;
  liveTargetUrl: string;
  isolatedDraftUrl?: string;
  authEnvVar?: string;
  actorEmail?: string;
  runId?: string;
  itemId?: string;
  resourceTitle?: string;
  beforeSnapshot?: Record<string, unknown>;
  beforeCells?: Record<string, string>;
  proposedPayload: Record<string, unknown>;
  promoteMethod?: "POST" | "PUT" | "PATCH";
  undoMethod?: "POST" | "PUT" | "PATCH";
}): {
  twin: DraftStagingTwinRecord;
  stagedAction: StagedActionRecord;
} {
  const repoDir = path.resolve(opts.repoDir);
  const dbPath = path.resolve(opts.dbPath ?? path.join(repoDir, ".agent-data", "agent.db"));
  const { target: normalizedTarget, isHttpUrl } = normalizeStagingTarget(opts.liveTargetUrl);
  const beforeRawSnapshot = opts.beforeSnapshot ? structuredClone(opts.beforeSnapshot) : {};

  return persistDraftTwinCore({
    repoDir,
    dbPath,
    provider: opts.provider,
    connectorId: opts.connectorId,
    toolName: opts.toolName,
    normalizedTarget,
    isHttpTarget: isHttpUrl,
    isolatedDraftUrl: opts.isolatedDraftUrl,
    authEnvVar: opts.authEnvVar,
    actorEmail: opts.actorEmail,
    runId: opts.runId,
    itemId: opts.itemId,
    resourceTitle: opts.resourceTitle,
    beforeRawSnapshot,
    beforeCells: opts.beforeCells,
    proposedPayload: opts.proposedPayload,
    promoteMethod: opts.promoteMethod,
    undoMethod: opts.undoMethod,
  });
}

/**
 * Creates a complete, SHA-256-locked Draft-First Staging Twin in SQLite (`draft_staging_twins_v1`)
 * and stages a human-approvable `StagedActionRecord` in `/actions` with automatic live baseline
 * backup, Pre-Publish QA, Human Impact Receipt, and 1-click Undo wiring.
 */
export async function createStagedDraftTwin(opts: {
  repoDir: string;
  dbPath?: string;
  provider?: StagingProviderId;
  connectorId?: string;
  toolName?: string;
  liveTargetUrl: string;
  isolatedDraftUrl?: string;
  authEnvVar?: string;
  actorEmail?: string;
  runId?: string;
  itemId?: string;
  resourceTitle?: string;
  beforeSnapshot?: Record<string, unknown>;
  beforeCells?: Record<string, string>;
  proposedPayload: Record<string, unknown>;
  promoteMethod?: "POST" | "PUT" | "PATCH";
  undoMethod?: "POST" | "PUT" | "PATCH";
  fetchLiveBaseline?: boolean;
  pushRemoteDraft?: boolean;
}): Promise<{
  twin: DraftStagingTwinRecord;
  stagedAction: StagedActionRecord;
}> {
  const repoDir = path.resolve(opts.repoDir);
  const dbPath = path.resolve(opts.dbPath ?? path.join(repoDir, ".agent-data", "agent.db"));
  const { target: normalizedTarget, isHttpUrl } = normalizeStagingTarget(opts.liveTargetUrl);

  let beforeRawSnapshot: Record<string, unknown> = opts.beforeSnapshot
    ? structuredClone(opts.beforeSnapshot)
    : {};

  // 1. Fetch live production baseline automatically when requested and beforeSnapshot wasn't supplied
  if (opts.fetchLiveBaseline && isHttpUrl && Object.keys(beforeRawSnapshot).length === 0) {
    try {
      beforeRawSnapshot = await withResolvedCmsAuthHeaders(repoDir, opts.authEnvVar, async (authHeaders) => {
        const resp = await safeExternalFetch(normalizedTarget, {
          method: "GET",
          headers: { Accept: "application/json", ...authHeaders },
          signal: AbortSignal.timeout(12_000),
        });
        if (!resp.ok) return {};
        const parsed = (await resp.json()) as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      });
    } catch {
      beforeRawSnapshot = {};
    }
  }

  // 2. Optionally push isolated draft clone (`status: "draft"`) to remote CMS to obtain native preview URL
  let isolatedDraftUrl = opts.isolatedDraftUrl?.trim();
  if (opts.pushRemoteDraft && isolatedDraftUrl) {
    const rewrittenPreview = inspectAndRewriteLivePublishCall({
      provider: opts.provider,
      connectorId: opts.connectorId,
      toolName: opts.toolName,
      targetUrl: normalizedTarget,
      payload: opts.proposedPayload,
      beforeCells: opts.beforeCells,
    });
    const safeDraftEndpoint = assertSafeExternalUrl(isolatedDraftUrl).toString();
    try {
      isolatedDraftUrl = await withResolvedCmsAuthHeaders(repoDir, opts.authEnvVar, async (authHeaders) => {
        const resp = await safeExternalFetch(safeDraftEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders },
          body: JSON.stringify(rewrittenPreview.draftOnlyPayload),
          signal: AbortSignal.timeout(15_000),
        });
        if (!resp.ok) return safeDraftEndpoint;
        const data = (await resp.json()) as Record<string, unknown>;
        const previewCandidate =
          typeof data.link === "string"
            ? data.link
            : typeof data.previewUrl === "string"
              ? data.previewUrl
              : typeof data.url === "string"
                ? data.url
                : safeDraftEndpoint;
        return previewCandidate;
      });
    } catch {
      isolatedDraftUrl = safeDraftEndpoint;
    }
  }

  return persistDraftTwinCore({
    repoDir,
    dbPath,
    provider: opts.provider,
    connectorId: opts.connectorId,
    toolName: opts.toolName,
    normalizedTarget,
    isHttpTarget: isHttpUrl,
    isolatedDraftUrl,
    authEnvVar: opts.authEnvVar,
    actorEmail: opts.actorEmail,
    runId: opts.runId,
    itemId: opts.itemId,
    resourceTitle: opts.resourceTitle,
    beforeRawSnapshot,
    beforeCells: opts.beforeCells,
    proposedPayload: opts.proposedPayload,
    promoteMethod: opts.promoteMethod,
    undoMethod: opts.undoMethod,
  });
}

export function listDraftStagingTwins(dbPath: string): DraftStagingTwinRecord[] {
  if (!fs.existsSync(dbPath)) return [];
  try {
    const ro = openReadOnlySqlite(dbPath);
    try {
      const hasKv = ro
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'kv_state'")
        .get();
      if (!hasKv) return [];
      const row = ro.prepare("SELECT value_json FROM kv_state WHERE key = ?").get(DRAFT_TWINS_KV_KEY) as
        | { value_json?: string }
        | undefined;
      return row?.value_json ? (JSON.parse(row.value_json) as DraftStagingTwinRecord[]) : [];
    } finally {
      ro.close();
    }
  } catch {
    return [];
  }
}

export function getDraftStagingTwinByActionOrId(
  dbPath: string,
  idOrActionId: string,
): DraftStagingTwinRecord | undefined {
  const clean = idOrActionId.trim();
  const all = listDraftStagingTwins(dbPath);
  return all.find((t) => t.actionId === clean || t.twinId === clean);
}

/**
 * Renders a self-contained, zero-JS Side-by-Side Visual Before vs. After Preview page
 * (`GET /actions/:id/preview`) so non-technical marketers, editors, and GMs can review
 * website/CMS/document updates visually and approve or dismiss in 1 click without reading JSON.
 */
export function renderStagingTwinVisualPreviewHtml(opts: {
  twin: DraftStagingTwinRecord;
  actionStatus?: string;
  canEdit?: boolean;
}): string {
  const { twin, actionStatus = "pending", canEdit = false } = opts;
  const beforeBlocks = stripHtmlToBlocks(twin.beforeBody);
  const afterBlocks = stripHtmlToBlocks(twin.afterBody);

  const qaBanner =
    twin.qaFindings.length === 0
      ? `<div style="background:#dcfce7;border:1px solid #15803d;color:#14532d;padding:12px 16px;border-radius:4px;margin-bottom:16px;font-size:14px;">
          <strong>Pre-Publish QA Passed:</strong> Zero broken links, placeholder text, script injections, formula overwrites, or leaked secrets detected.
        </div>`
      : `<div style="background:#fef2f2;border:1px solid #b91c1c;color:#991b1b;padding:12px 16px;border-radius:4px;margin-bottom:16px;font-size:14px;">
          <strong>Pre-Publish QA Flagged ${twin.qaFindings.length} Issue(s):</strong>
          <ul style="margin:6px 0 0;padding-left:20px;">
            ${twin.qaFindings
              .map(
                (f) =>
                  `<li><strong>[${escapeHtml(f.severity.toUpperCase())}]</strong> ${escapeHtml(f.message)}</li>`,
              )
              .join("")}
          </ul>
        </div>`;

  const renderColumnBlocks = (blocks: string[], emptyMsg: string) =>
    blocks.length === 0
      ? `<p style="color:#73726d;font-style:italic;">${escapeHtml(emptyMsg)}</p>`
      : blocks
          .map((b) => {
            if (b.startsWith("# ")) {
              return `<h2 style="font-size:20px;margin:14px 0 6px;color:#111110;">${escapeHtml(b.slice(2))}</h2>`;
            }
            if (b.startsWith("## ") || b.startsWith("### ")) {
              return `<h3 style="font-size:16px;margin:12px 0 4px;color:#111110;">${escapeHtml(b.replace(/^#+\s*/, ""))}</h3>`;
            }
            return `<p style="margin:0 0 10px;line-height:1.55;">${escapeHtml(b)}</p>`;
          })
          .join("");

  const diffRowsHtml = twin.diffBlocks
    .map((blk) => {
      if (blk.kind === "added") {
        return `<div style="background:#dcfce7;color:#14532d;padding:6px 10px;margin-bottom:4px;font-size:13px;"><strong>Added:</strong> ${escapeHtml(blk.text)}</div>`;
      }
      if (blk.kind === "removed") {
        return `<div style="background:#fee2e2;color:#991b1b;padding:6px 10px;margin-bottom:4px;font-size:13px;text-decoration:line-through;"><strong>Removed:</strong> ${escapeHtml(blk.text)}</div>`;
      }
      return `<div style="color:#444440;padding:4px 10px;margin-bottom:2px;font-size:13px;">${escapeHtml(blk.text)}</div>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='0.5' y='0.5' width='31' height='31' rx='4' fill='%23111110' stroke='%23282828'/%3E%3Cpolygon points='16,17.5 26.5,21.5 16,25.5 5.5,21.5' fill='%23F5F5F3'/%3E%3Cpolygon points='16,6.5 26.5,11 16,15.5 5.5,11' fill='%23E32A01'/%3E%3C/svg%3E" />
  <title>Draft Preview: ${escapeHtml(twin.resourceTitle)} · LiftOff</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8f8f6; color: #111110; }
    a[href], button, summary { cursor: pointer; }
    a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid #e32a01; outline-offset: 2px; }
    .wrap { max-width: 1180px; margin: 0 auto; padding: 24px; }
    .topbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; padding-bottom: 16px; border-bottom: 1px solid #e2e1dc; margin-bottom: 20px; }
    .badge { display: inline-block; padding: 3px 8px; font-size: 12px; font-weight: 600; background: #111110; color: #ffffff; border-radius: 2px; }
    .grid { display: grid; grid-template-columns: 1fr; gap: 1px; background: #e2e1dc; border: 1px solid #e2e1dc; margin-bottom: 24px; }
    @media (min-width: 820px) { .grid { grid-template-columns: 1fr 1fr; } }
    .pane { background: #ffffff; padding: 20px; }
    .pane-head { font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; letter-spacing: 0.04em; color: #444440; padding-bottom: 10px; margin-bottom: 14px; border-bottom: 1px solid #e2e1dc; margin-top: 0; }
    .btn { display: inline-flex; align-items: center; min-height: 44px; padding: 10px 18px; border: 1px solid transparent; border-radius: 2px; font-size: 14px; font-weight: 600; text-decoration: none; transition: background-color 160ms ease, border-color 160ms ease; }
    .btn-primary { background: #e32a01; color: #ffffff; }
    .btn-primary:hover { background: #c22500; }
    .btn-secondary { background: #ffffff; color: #111110; border-color: #73726d; }
    .btn-secondary:hover { background: #efefec; border-color: #111110; }
    @media (prefers-reduced-motion: reduce) { .btn { transition: none; } }
  </style>
</head>
<body>
  <header class="wrap" style="padding-bottom:0;">
    <nav aria-label="Breadcrumb" style="margin-bottom:8px;">
      <a href="/actions" style="font-size:13px;color:#c22500;text-decoration:underline;">Back to Staged Actions</a>
    </nav>
    <div class="topbar">
      <div>
        <h1 style="margin:0 0 6px;font-size:24px;font-weight:500;">${escapeHtml(twin.resourceTitle)}</h1>
        <div style="font-size:13px;color:#444440;">
          <span class="badge">${escapeHtml(twin.impactReceipt.surfaceLabel)}</span>
          <span style="margin-left:8px;">Status: <strong>${escapeHtml(actionStatus.toUpperCase())}</strong></span>
          <span style="margin-left:8px;">SHA-256: <code>${escapeHtml(twin.payloadSha256.slice(0, 12))}</code></span>
          ${twin.isolatedDraftUrl ? `<a href="${escapeHtml(twin.isolatedDraftUrl)}" target="_blank" rel="noopener noreferrer" style="margin-left:10px;color:#c22500;">Open External Draft URL</a>` : ""}
        </div>
      </div>
      ${
        canEdit && actionStatus === "pending"
          ? `<form method="POST" action="/actions/decide" style="display:flex;gap:8px;flex-wrap:wrap;margin:0;">
              <input type="hidden" name="action_id" value="${escapeHtml(twin.actionId)}" />
              <input type="hidden" name="target" value="${escapeHtml(twin.liveTargetUrl)}" />
              <button type="submit" name="decision" value="approve" class="btn btn-primary">${
                twin.impactReceipt.qaPassed
                  ? "Approve &amp; Publish to Production"
                  : "Override QA &amp; Publish to Production"
              }</button>
              <button type="submit" name="decision" value="dismiss" class="btn btn-secondary">Discard Draft</button>
            </form>`
          : actionStatus === "executed" && canEdit
            ? `<form method="POST" action="/actions/undo" style="margin:0;">
                <input type="hidden" name="action_id" value="${escapeHtml(twin.actionId)}" />
                <button type="submit" class="btn btn-secondary">Undo &amp; Restore Live Snapshot</button>
              </form>`
            : ""
      }
    </div>
  </header>

  <main class="wrap" style="padding-top:0;">
    ${qaBanner}

    <section style="background:#ffffff;border:1px solid #e2e1dc;padding:16px 20px;margin-bottom:20px;">
      <h2 style="margin:0 0 8px;font-size:15px;font-weight:600;">Plain-English Impact Summary</h2>
      <ul style="margin:0 0 8px;padding-left:20px;font-size:14px;">
        ${twin.impactReceipt.beforeAfterLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}
      </ul>
      <div style="font-size:12px;color:#444440;">${escapeHtml(twin.impactReceipt.reversibleNote)}</div>
    </section>

    <section class="grid" aria-label="Side-by-side live vs draft comparison">
      <div class="pane">
        <h2 class="pane-head">Current Live Production (${escapeHtml(twin.beforeTitle || "No prior snapshot")})</h2>
        ${renderColumnBlocks(beforeBlocks, "New page or live baseline not yet fetched.")}
      </div>
      <div class="pane">
        <h2 class="pane-head">Isolated Staged Draft (${escapeHtml(twin.afterTitle)})</h2>
        ${renderColumnBlocks(afterBlocks, "No readable text blocks in staged draft.")}
      </div>
    </section>

    <section style="background:#ffffff;border:1px solid #e2e1dc;padding:16px 20px;">
      <h2 style="margin:0 0 10px;font-size:15px;font-weight:600;">Highlighted Change Diff</h2>
      ${diffRowsHtml || '<div style="font-size:13px;color:#444440;">No text paragraph changes detected.</div>'}
    </section>
  </main>

  <footer class="wrap" style="padding-top:0;font-size:12px;color:#444440;">
    LiftOff Draft-First Staging Twin · Twin ID <code>${escapeHtml(twin.twinId)}</code> · Action <code>${escapeHtml(twin.actionId)}</code>
  </footer>
</body>
</html>`;
}
