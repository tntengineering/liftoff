import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type AgentConfig, loadConfig } from "../config.ts";
import {
  type ConnectorSourceSpec,
  DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
  loadConnectorsConfig,
  type NotificationSinkSpec,
  saveConnectorsConfig,
} from "../agent/connectors.ts";
import { saveCustomArtifact } from "../server/artifact-host.ts";
import { saveSharedArtifactVersion } from "../server/multiplayer.ts";
import { assertSafeExternalUrl, safeExternalFetch } from "../security/network-guard.ts";
import { createStorageAdapter, type StorageAdapter } from "../storage/index.ts";
import { slugifyAgentName } from "./cloud-ops.ts";

export type ArtifactAccessStatus = "ok" | "auth_required" | "challenge_gated" | "unreachable";

export interface FetchedArtifactSource {
  status: ArtifactAccessStatus;
  resolvedUrl?: string;
  httpStatus?: number;
  kind?: "react" | "html";
  code?: string;
  inferredTitle?: string;
  gateReason?: string;
  nextStepHint?: string;
}

export interface ReplicatedCloudAgentResult {
  status: ArtifactAccessStatus;
  inferredTitle: string;
  inferredSlug: string;
  artifactPath?: string;
  artifactKind?: "react" | "html";
  rubricPath?: string;
  sha256?: string;
  autoSyncEnabled?: boolean;
  autoSyncConfigPath?: string;
  wiredConnectors: string[];
  requiredSecretEnvVars: string[];
  gateReason?: string;
  nextStepHint?: string;
}

export interface ArtifactAutoSyncConfig {
  enabled: boolean;
  sourceUrl: string;
  authEnvVar?: string;
  kind: "react" | "html";
  inferredTitle: string;
  lastSha256: string;
  lastSyncedAt: string;
  lastCheckedAt: string;
  syncCount: number;
}

export interface ArtifactAutoSyncResult {
  status: "updated" | "unchanged" | "disabled" | ArtifactAccessStatus;
  changed: boolean;
  sourceUrl?: string;
  previousSha256?: string;
  sha256?: string;
  artifactPath?: string;
  versionId?: string;
  gateReason?: string;
  nextStepHint?: string;
}

function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function artifactSyncConfigPath(repoDir: string): string {
  return path.join(repoDir, "agent", "artifact-sync.json");
}

export function loadArtifactAutoSyncConfig(repoDir: string): ArtifactAutoSyncConfig | null {
  const filePath = artifactSyncConfigPath(repoDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ArtifactAutoSyncConfig>;
    if (!parsed.sourceUrl || typeof parsed.sourceUrl !== "string") return null;
    return {
      enabled: parsed.enabled !== false,
      sourceUrl: parsed.sourceUrl,
      authEnvVar: parsed.authEnvVar,
      kind: parsed.kind === "html" ? "html" : "react",
      inferredTitle: parsed.inferredTitle ?? "Synced Cloud Artifact",
      lastSha256: parsed.lastSha256 ?? "",
      lastSyncedAt: parsed.lastSyncedAt ?? "",
      lastCheckedAt: parsed.lastCheckedAt ?? "",
      syncCount: typeof parsed.syncCount === "number" ? parsed.syncCount : 0,
    };
  } catch {
    return null;
  }
}

export function saveArtifactAutoSyncConfig(
  repoDir: string,
  config: ArtifactAutoSyncConfig,
): string {
  const filePath = artifactSyncConfigPath(repoDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2) + "\n", "utf8");
  return filePath;
}

const ANTI_BOT_CHALLENGE_RE =
  /(Just a moment\.\.\.|cf-browser-verification|challenges\.cloudflare\.com\/turnstile|_cf_chl_opt|Verify you are human|g-recaptcha|hcaptcha)/i;

const SSO_LOGIN_PAGE_RE =
  /(accounts\.google\.com\/o\/oauth2|okta\.com\/login|auth0\.com\/login|<input[^>]+type=["']password["'])/i;

function normalizeSanctionedFetchUrl(rawUrl: string): {
  url: string;
  isGistApi: boolean;
} {
  const trimmed = rawUrl.trim();
  // 1. GitHub blob URL -> raw.githubusercontent.com
  const ghBlob = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i.exec(trimmed);
  if (ghBlob) {
    return {
      url: `https://raw.githubusercontent.com/${ghBlob[1]}/${ghBlob[2]}/${ghBlob[3]}/${ghBlob[4]}`,
      isGistApi: false,
    };
  }

  // 2. GitHub Gist URL -> official GitHub Gists REST API
  const gistMatch = /^https:\/\/gist\.github\.com\/(?:[^/]+\/)?([0-9a-f]{20,40})\/?$/i.exec(trimmed);
  if (gistMatch?.[1]) {
    return {
      url: `https://api.github.com/gists/${gistMatch[1]}`,
      isGistApi: true,
    };
  }

  return { url: trimmed, isGistApi: false };
}

function detectCodeKindAndExtract(rawBody: string, contentType: string, sourceUrl: string): {
  kind: "react" | "html";
  code: string;
} {
  const trimmed = rawBody.trim();

  // Check if URL ends in .jsx / .tsx or content clearly defines a React component
  if (
    /\.(jsx|tsx)(\?|$)/i.test(sourceUrl) ||
    /^\s*import\s+React|export\s+default\s+function\s+[A-Z]|from\s+["']lucide-react["']|from\s+["']recharts["']/m.test(
      trimmed,
    )
  ) {
    return { kind: "react", code: trimmed };
  }

  // If HTML wraps an inline <script type="text/babel"> React Artifact, preserve full HTML if rich, or extract JSX if minimal shell
  const babelMatch = /<script[^>]*type=["']text\/babel["'][^>]*>([\s\S]*?)<\/script>/i.exec(
    trimmed,
  );
  if (babelMatch?.[1] && /export\s+default\s+function/.test(babelMatch[1])) {
    return { kind: "react", code: babelMatch[1].trim() };
  }

  // If someone shared a Markdown doc containing a ```jsx or ```html fenced Artifact
  if (!contentType.includes("text/html") && /```(jsx|tsx|html)\s*\n/i.test(trimmed)) {
    const fence = /```(jsx|tsx|html)\s*\n([\s\S]*?)```/i.exec(trimmed);
    if (fence?.[1] && fence[2]) {
      const lang = fence[1].toLowerCase();
      return {
        kind: lang === "html" ? "html" : "react",
        code: fence[2].trim(),
      };
    }
  }

  return { kind: "html", code: trimmed };
}

export function inferArtifactTitle(code: string): string {
  const titleTag = /<title[^>]*>([^<]{2,90})<\/title>/i.exec(code);
  if (titleTag?.[1]) {
    const t = titleTag[1].trim();
    if (!/^(React App|Document|Vite App|Claude)$/i.test(t)) return t;
  }
  const h1Tag = /<h1[^>]*>([^<{]{3,80})<\/h1>/i.exec(code);
  if (h1Tag?.[1]?.trim()) return h1Tag[1].trim();

  const fnMatch = /export\s+default\s+function\s+([A-Z][A-Za-z0-9_]*)/.exec(code);
  if (fnMatch?.[1]) {
    return fnMatch[1]
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/(Artifact|Component|App|View)$/i, "")
      .trim() || fnMatch[1];
  }
  return "Replicated Cloud Agent";
}

interface DetectedConnectorHint {
  id: string;
  spec?: ConnectorSourceSpec;
  notification?: NotificationSinkSpec;
  secretEnvVars: string[];
}

export function inferConnectorsFromArtifactCode(code: string): DetectedConnectorHint[] {
  const hints: DetectedConnectorHint[] = [];
  const lower = code.toLowerCase();

  if (/\bclay\b|clay\.com|clay_webhook/.test(lower)) {
    hints.push({
      id: "clay",
      spec: { id: "clay", type: "clay", webhookSourceId: "clay" },
      secretEnvVars: ["INBOUND_WEBHOOK_SECRET"],
    });
  }
  if (/\bhubspot\b|dealstage|hs_pipeline/.test(lower)) {
    hints.push({
      id: "hubspot",
      spec: { id: "hubspot-1", type: "hubspot", objectType: "deals" },
      secretEnvVars: ["HUBSPOT_ACCESS_TOKEN"],
    });
  }
  if (/\bjira\b|jql\b/.test(lower)) {
    hints.push({
      id: "jira",
      spec: {
        id: "jira-1",
        type: "jira",
        jql: "statusCategory != Done ORDER BY updated DESC",
      },
      secretEnvVars: ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"],
    });
  }
  if (/\blinear\b/.test(lower)) {
    hints.push({
      id: "linear",
      spec: { id: "linear-1", type: "linear" },
      secretEnvVars: ["LINEAR_API_KEY"],
    });
  }
  if (/\bclickup\b/.test(lower)) {
    hints.push({
      id: "clickup",
      spec: { id: "clickup-1", type: "clickup", listIds: ["000000"] },
      secretEnvVars: ["CLICKUP_API_TOKEN"],
    });
  }
  if (/\bzendesk\b/.test(lower)) {
    hints.push({
      id: "zendesk",
      spec: { id: "zendesk-1", type: "zendesk" },
      secretEnvVars: ["ZENDESK_SUBDOMAIN", "ZENDESK_EMAIL", "ZENDESK_API_TOKEN"],
    });
  }
  if (/\bservicenow\b/.test(lower)) {
    hints.push({
      id: "servicenow",
      spec: { id: "servicenow-1", type: "servicenow" },
      secretEnvVars: ["SERVICENOW_INSTANCE_URL", "SERVICENOW_TOKEN"],
    });
  }
  if (/\bgmail\b/.test(lower)) {
    hints.push({
      id: "gmail",
      spec: { id: "gmail-1", type: "gmail" },
      secretEnvVars: ["GMAIL_ACCESS_TOKEN"],
    });
  }
  if (/\boutlook\b|microsoft\s*365/.test(lower)) {
    hints.push({
      id: "outlook",
      spec: { id: "outlook-1", type: "outlook" },
      secretEnvVars: ["MS_GRAPH_ACCESS_TOKEN"],
    });
  }
  if (/\bgithub\.com\/|pull_request|\bprs?\b/.test(lower) && /\brepo\b|\bgithub\b/.test(lower)) {
    hints.push({
      id: "github",
      spec: { id: "github-1", type: "github", repo: "owner/repo" },
      secretEnvVars: ["GITHUB_TOKEN"],
    });
  }
  if (/\bslack\b/.test(lower)) {
    hints.push({
      id: "slack-digest",
      notification: {
        id: "slack-digest-1",
        type: "slack-webhook",
        webhookEnvVar: "SLACK_WEBHOOK_URL",
      },
      secretEnvVars: ["SLACK_WEBHOOK_URL"],
    });
  }
  if (/microsoft\s+teams|teams\s+webhook/.test(lower)) {
    hints.push({
      id: "teams-digest",
      notification: {
        id: "teams-digest-1",
        type: "teams-webhook",
        webhookEnvVar: "TEAMS_WEBHOOK_URL",
      },
      secretEnvVars: ["TEAMS_WEBHOOK_URL"],
    });
  }
  if (/\bbigquery\b|googleapis\.com\/bigquery/.test(lower)) {
    hints.push({
      id: "bigquery",
      spec: {
        id: "sql-bigquery-1",
        type: "sql-poll",
        engine: "bigquery",
        maxBytesBilled: DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
        cursorColumn: "updated_at",
        query:
          "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` WHERE updated_at > '{{cursor}}' ORDER BY updated_at DESC LIMIT 50",
      },
      secretEnvVars: ["BIGQUERY_PROJECT_ID", "GOOGLE_APPLICATION_CREDENTIALS"],
    });
  }
  if (/\bsnowflake\b|snowflakecomputing\.com/.test(lower)) {
    hints.push({
      id: "snowflake",
      spec: {
        id: "sql-snowflake-1",
        type: "sql-poll",
        engine: "snowflake",
        cursorColumn: "updated_at",
        query:
          "SELECT id, title, summary, status, updated_at FROM ANALYTICS.PUBLIC.SIGNALS WHERE updated_at > '{{cursor}}' ORDER BY updated_at DESC LIMIT 50",
      },
      secretEnvVars: ["SNOWFLAKE_ACCOUNT", "SNOWFLAKE_ACCESS_TOKEN"],
    });
  }
  if (/\bdatabricks\b|cloud\.databricks\.com/.test(lower)) {
    hints.push({
      id: "databricks",
      spec: {
        id: "sql-databricks-1",
        type: "sql-poll",
        engine: "databricks",
        maxBytesBilled: DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
        cursorColumn: "updated_at",
        query:
          "SELECT id, title, summary, status, updated_at FROM main.analytics.signals WHERE updated_at > '{{cursor}}' ORDER BY updated_at DESC LIMIT 50",
      },
      secretEnvVars: ["DATABRICKS_HOST", "DATABRICKS_WAREHOUSE_ID", "DATABRICKS_TOKEN"],
    });
  }
  if (/\bclickhouse\b|clickhouse\.cloud/.test(lower)) {
    hints.push({
      id: "clickhouse",
      spec: {
        id: "sql-clickhouse-1",
        type: "sql-poll",
        engine: "clickhouse",
        maxBytesBilled: DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
        cursorColumn: "updated_at",
        query:
          "SELECT id, title, summary, status, updated_at FROM events_signals WHERE updated_at > '{{cursor}}' ORDER BY updated_at DESC LIMIT 50",
      },
      secretEnvVars: ["CLICKHOUSE_URL", "CLICKHOUSE_PASSWORD"],
    });
  }
  if (/\bdbt\b|getdbt\.com|metricflow/.test(lower)) {
    hints.push({
      id: "dbt",
      spec: {
        id: "dbt-1",
        type: "dbt",
        onlyFailuresOrAnomalies: true,
      },
      secretEnvVars: ["DBT_CLOUD_ACCOUNT_ID", "DBT_SERVICE_TOKEN"],
    });
  }
  if (/\bposthog\b|posthog\.com|hogql/.test(lower)) {
    hints.push({
      id: "posthog",
      spec: {
        id: "sql-posthog-1",
        type: "sql-poll",
        engine: "posthog",
        cursorColumn: "updated_at",
        query:
          "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events WHERE timestamp > '{{cursor}}' ORDER BY timestamp DESC LIMIT 50",
      },
      secretEnvVars: ["POSTHOG_PROJECT_ID", "POSTHOG_PERSONAL_API_KEY"],
    });
  }

  return hints;
}

export function synthesizeRubricFromArtifact(title: string, code: string, connectors: string[]): string {
  const statusTokens = new Set<string>();
  for (const m of code.matchAll(
    /\b(critical|urgent|at[-_\s]risk|blocked|overdue|late|healthy|on[-_\s]track|pending|escalated|churn)\b/gi,
  )) {
    if (m[1]) statusTokens.add(m[1].toLowerCase());
  }

  const detectedStatuses =
    statusTokens.size > 0 ? [...statusTokens].slice(0, 8).join(", ") : "critical, high, medium, low";
  const sourcesLine =
    connectors.length > 0
      ? `Connected / detected data sources: ${connectors.join(", ")}.`
      : "Evaluate inbound operational items from configured connectors.";

  return [
    `# ${title} — Evaluation Rubric`,
    "",
    sourcesLine,
    "",
    "## Triage & Scoring Rules",
    `- Classify each item aligned with the dashboard's operational states (${detectedStatuses}).`,
    "- Mark `action_required: true` (`critical` or `high` priority) whenever an item is blocked, overdue, escalated, or requires human intervention today.",
    "- Assign a clear `owner` and concrete 1-sentence `next_step` grounded strictly in cited `[ev-...]` packet evidence.",
    "- Incorporate any saved team context notes or `window.storage` submissions from the live web UI.",
    "",
  ].join("\n");
}

/**
 * Fetches an Artifact or web prototype from a URL using strictly sanctioned HTTP requests.
 * Never attempts to bypass authentication walls, SSO redirects, or anti-bot/CAPTCHA gates;
 * if gated, stops cleanly and returns actionable instructions for the user.
 */
export async function fetchArtifactFromUrl(
  rawUrl: string,
  opts?: { authEnvVar?: string; fetchImpl?: typeof fetch },
): Promise<FetchedArtifactSource> {
  const fetchFn = opts?.fetchImpl ?? fetch;
  const { url, isGistApi } = normalizeSanctionedFetchUrl(rawUrl);
  const headers: Record<string, string> = {
    Accept: isGistApi
      ? "application/vnd.github+json"
      : "text/html, text/plain, application/javascript, application/json;q=0.9, */*;q=0.8",
    "User-Agent": "liftoff-artifact-replicator/1.0",
  };

  if (opts?.authEnvVar && process.env[opts.authEnvVar]?.trim()) {
    const tok = process.env[opts.authEnvVar]!.trim();
    headers.Authorization = tok.toLowerCase().startsWith("bearer ") ? tok : `Bearer ${tok}`;
  } else if (isGistApi && process.env.GITHUB_TOKEN?.trim()) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN.trim()}`;
  }

  let resp: Response;
  try {
    const safeInitial = assertSafeExternalUrl(url);
    resp = await safeExternalFetch(
      safeInitial.toString(),
      {
        headers,
        signal: AbortSignal.timeout(15_000),
      },
      { fetchImpl: opts?.fetchImpl },
    );
    if (resp.url) {
      assertSafeExternalUrl(resp.url);
    }
  } catch (err) {
    return {
      status: "unreachable",
      resolvedUrl: url,
      gateReason: `Could not reach ${url}: ${err instanceof Error ? err.message : String(err)}`,
      nextStepHint:
        "Check that the URL is spelled right and publicly reachable, or share the exported .jsx/.html file.",
    };
  }

  const finalUrl = resp.url || url;
  const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
  const cfMitigated = resp.headers.get("cf-mitigated") ?? "";
  const bodyText = await resp.text();

  // 1. Detect anti-bot / CAPTCHA / Cloudflare Turnstile challenge — STOP immediately per security guidelines
  if (cfMitigated || ANTI_BOT_CHALLENGE_RE.test(bodyText)) {
    return {
      status: "challenge_gated",
      resolvedUrl: finalUrl,
      httpStatus: resp.status,
      gateReason:
        "This link is protected by an interactive browser verification / anti-bot challenge (e.g. Cloudflare Turnstile on claude.ai).",
      nextStepHint:
        "Open the link in your own browser where you're already signed in, click the Copy (📋) or Download button on the Artifact (or publish it to a GitHub Gist), and paste/drop it here — LiftOff will replicate the UI, rubric, and connectors automatically.",
    };
  }

  // 2. Detect HTTP 401/403 or SSO login redirect — STOP cleanly and guide user
  if (
    resp.status === 401 ||
    resp.status === 403 ||
    SSO_LOGIN_PAGE_RE.test(finalUrl) ||
    SSO_LOGIN_PAGE_RE.test(bodyText)
  ) {
    return {
      status: "auth_required",
      resolvedUrl: finalUrl,
      httpStatus: resp.status,
      gateReason: `Access requires authentication (HTTP ${resp.status} at ${finalUrl}).`,
      nextStepHint:
        "This URL is private or behind SSO. Either (a) enable public link sharing / paste a GitHub Gist URL, (b) pass --auth-env <TOKEN_VAR> if it's your own private server/repo, or (c) click Copy (📋) inside the Artifact in your browser and paste it once.",
    };
  }

  if (!resp.ok) {
    return {
      status: "unreachable",
      resolvedUrl: finalUrl,
      httpStatus: resp.status,
      gateReason: `URL returned HTTP ${resp.status}.`,
      nextStepHint: "Verify the share link is active, or paste the Artifact source directly.",
    };
  }

  // 3. Handle GitHub Gist API JSON response
  if (isGistApi) {
    const gistJson = JSON.parse(bodyText) as {
      description?: string;
      files?: Record<string, { filename?: string; content?: string }>;
    };
    const fileEntries = Object.values(gistJson.files ?? {});
    const best =
      fileEntries.find((f) => /\.(jsx|tsx)$/i.test(f.filename ?? "")) ??
      fileEntries.find((f) => /\.html$/i.test(f.filename ?? "")) ??
      fileEntries[0];
    if (!best?.content) {
      return {
        status: "unreachable",
        resolvedUrl: finalUrl,
        gateReason: "Gist contained no readable files.",
      };
    }
    const kind = /\.(jsx|tsx)$/i.test(best.filename ?? "") ? "react" : "html";
    return {
      status: "ok",
      resolvedUrl: finalUrl,
      httpStatus: resp.status,
      kind,
      code: best.content,
      inferredTitle: gistJson.description?.trim() || inferArtifactTitle(best.content),
    };
  }

  const extracted = detectCodeKindAndExtract(bodyText, contentType, finalUrl);
  return {
    status: "ok",
    resolvedUrl: finalUrl,
    httpStatus: resp.status,
    kind: extracted.kind,
    code: extracted.code,
    inferredTitle: inferArtifactTitle(extracted.code),
  };
}

/**
 * End-to-end Artifact / Prototype Replicator:
 * Accepts a URL (or local file / raw code), handles access checks cleanly, hosts the live UI
 * in `agent/artifact/`, synthesizes `agent/RUBRIC.md`, and auto-wires detected data connectors
 * in `agent/connectors.json` so the prototype becomes a real 24/7 cloud agent + multiplayer app!
 */
export async function replicateArtifactToCloudAgent(opts: {
  repoDir: string;
  urlOrPath?: string;
  rawCode?: string;
  explicitKind?: "react" | "html";
  authEnvVar?: string;
  autoSync?: boolean;
  updateRubric?: boolean;
  autoWireConnectors?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<ReplicatedCloudAgentResult> {
  const {
    repoDir,
    urlOrPath,
    rawCode,
    explicitKind,
    authEnvVar,
    autoSync = false,
    updateRubric = true,
    autoWireConnectors = true,
    fetchImpl,
  } = opts;

  let kind: "react" | "html" = explicitKind ?? "react";
  let code = (rawCode ?? "").trim();
  let inferredTitle = "Replicated Cloud Agent";
  let remoteSourceUrl: string | undefined;

  if (!code && urlOrPath) {
    const target = urlOrPath.trim();
    if (/^https?:\/\//i.test(target)) {
      remoteSourceUrl = target;
      const fetched = await fetchArtifactFromUrl(target, { authEnvVar, fetchImpl });
      if (fetched.status !== "ok" || !fetched.code || !fetched.kind) {
        return {
          status: fetched.status,
          inferredTitle,
          inferredSlug: slugifyAgentName(inferredTitle),
          wiredConnectors: [],
          requiredSecretEnvVars: [],
          gateReason: fetched.gateReason,
          nextStepHint: fetched.nextStepHint,
        };
      }
      kind = explicitKind ?? fetched.kind;
      code = fetched.code;
      inferredTitle = fetched.inferredTitle ?? inferArtifactTitle(code);
    } else {
      const resolvedFile = path.resolve(target);
      if (!fs.existsSync(resolvedFile)) {
        throw new Error(`File or URL not found: "${target}"`);
      }
      code = fs.readFileSync(resolvedFile, "utf8");
      const ext = path.extname(resolvedFile).toLowerCase();
      kind = explicitKind ?? (ext === ".jsx" || ext === ".tsx" ? "react" : "html");
      inferredTitle = inferArtifactTitle(code);
    }
  } else if (code) {
    kind =
      explicitKind ??
      (/^\s*<!doctype\s+html|^\s*<html/i.test(code) ? "html" : "react");
    inferredTitle = inferArtifactTitle(code);
  } else {
    throw new Error("Provide an Artifact URL, file path, or source code to replicate.");
  }

  // Save live Artifact into agent/artifact/
  const artifactPath = saveCustomArtifact(repoDir, { kind, code });
  const codeSha256 = sha256Text(code);

  let autoSyncConfigPath: string | undefined;
  let autoSyncEnabled = false;
  if (autoSync && remoteSourceUrl) {
    const nowIso = new Date().toISOString();
    autoSyncConfigPath = saveArtifactAutoSyncConfig(repoDir, {
      enabled: true,
      sourceUrl: remoteSourceUrl,
      ...(authEnvVar ? { authEnvVar } : {}),
      kind,
      inferredTitle,
      lastSha256: codeSha256,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      syncCount: 1,
    });
    autoSyncEnabled = true;
  }

  // Auto-detect & wire referenced connectors in agent/connectors.json
  const detectedHints = inferConnectorsFromArtifactCode(code);
  const wiredConnectors: string[] = [];
  const requiredSecrets = new Set<string>();

  if (autoWireConnectors && detectedHints.length > 0) {
    const connCfg = loadConnectorsConfig(repoDir);
    const sourceKey = (s: ConnectorSourceSpec): string =>
      s.type === "sql-poll" ? `sql-poll:${s.engine}` : s.type;
    const existingTypes = new Set<string>(connCfg.sources.map(sourceKey));
    const existingNotifs = new Set<string>(connCfg.notifications.map((n) => n.type));

    for (const h of detectedHints) {
      for (const s of h.secretEnvVars) requiredSecrets.add(s);
      if (h.spec && !existingTypes.has(sourceKey(h.spec))) {
        connCfg.sources.push(h.spec);
        existingTypes.add(sourceKey(h.spec));
        wiredConnectors.push(h.id);
      }
      if (h.notification && !existingNotifs.has(h.notification.type)) {
        connCfg.notifications.push(h.notification);
        existingNotifs.add(h.notification.type);
        wiredConnectors.push(h.id);
      }
    }
    saveConnectorsConfig(repoDir, connCfg);
  }

  // Synthesize tailored agent/RUBRIC.md if requested
  let rubricPath: string | undefined;
  if (updateRubric) {
    rubricPath = path.join(repoDir, "agent", "RUBRIC.md");
    fs.mkdirSync(path.dirname(rubricPath), { recursive: true });
    const rubric = synthesizeRubricFromArtifact(
      inferredTitle,
      code,
      detectedHints.map((h) => h.id),
    );
    fs.writeFileSync(rubricPath, rubric, "utf8");
  }

  return {
    status: "ok",
    inferredTitle,
    inferredSlug: slugifyAgentName(inferredTitle),
    artifactPath,
    artifactKind: kind,
    rubricPath,
    sha256: codeSha256,
    autoSyncEnabled,
    autoSyncConfigPath,
    wiredConnectors,
    requiredSecretEnvVars: [...requiredSecrets],
  };
}

/**
 * 1-Click Auto-Sync Artifact from URL (Zero GitHub Repo Required):
 * Checks the registered upstream Artifact/Gist/raw URL in `agent/artifact-sync.json`,
 * compares SHA-256 against `lastSha256`, and hot-updates `agent/artifact/` + versioned
 * `SharedArtifactState` in object storage only when the upstream source has changed.
 */
export async function syncArtifactFromRegisteredUrl(opts: {
  repoDir: string;
  config?: AgentConfig;
  storage?: StorageAdapter;
  force?: boolean;
  actorEmail?: string;
  fetchImpl?: typeof fetch;
}): Promise<ArtifactAutoSyncResult> {
  const syncCfg = loadArtifactAutoSyncConfig(opts.repoDir);
  if (!syncCfg || (!syncCfg.enabled && !opts.force)) {
    return {
      status: "disabled",
      changed: false,
    };
  }

  const nowIso = new Date().toISOString();
  const fetched = await fetchArtifactFromUrl(syncCfg.sourceUrl, {
    authEnvVar: syncCfg.authEnvVar,
    fetchImpl: opts.fetchImpl,
  });

  if (fetched.status !== "ok" || !fetched.code || !fetched.kind) {
    saveArtifactAutoSyncConfig(opts.repoDir, {
      ...syncCfg,
      lastCheckedAt: nowIso,
    });
    return {
      status: fetched.status,
      changed: false,
      sourceUrl: syncCfg.sourceUrl,
      gateReason: fetched.gateReason,
      nextStepHint: fetched.nextStepHint,
    };
  }

  const nextSha256 = sha256Text(fetched.code);
  if (!opts.force && nextSha256 === syncCfg.lastSha256) {
    saveArtifactAutoSyncConfig(opts.repoDir, {
      ...syncCfg,
      lastCheckedAt: nowIso,
    });
    return {
      status: "unchanged",
      changed: false,
      sourceUrl: syncCfg.sourceUrl,
      previousSha256: syncCfg.lastSha256,
      sha256: nextSha256,
    };
  }

  const artifactPath = saveCustomArtifact(opts.repoDir, {
    kind: fetched.kind,
    code: fetched.code,
  });

  const agentCfg =
    opts.config ??
    loadConfig({
      AGENT_REPO_DIR: opts.repoDir,
      AGENT_DATA_DIR: path.join(opts.repoDir, ".agent-data"),
    });
  const storage = opts.storage ?? createStorageAdapter(agentCfg);
  let versionId: string | undefined;
  if (storage.kind !== "none") {
    const savedVer = await saveSharedArtifactVersion(storage, agentCfg, {
      kind: fetched.kind,
      code: fetched.code,
      summary: `Auto-synced upstream URL (${nextSha256.slice(0, 8)})`,
      authorEmail: opts.actorEmail ?? "artifact-auto-sync",
    });
    versionId = savedVer.versionId;
  }

  saveArtifactAutoSyncConfig(opts.repoDir, {
    ...syncCfg,
    enabled: true,
    kind: fetched.kind,
    inferredTitle: fetched.inferredTitle ?? syncCfg.inferredTitle,
    lastSha256: nextSha256,
    lastSyncedAt: nowIso,
    lastCheckedAt: nowIso,
    syncCount: syncCfg.syncCount + 1,
  });

  return {
    status: "updated",
    changed: true,
    sourceUrl: syncCfg.sourceUrl,
    previousSha256: syncCfg.lastSha256,
    sha256: nextSha256,
    artifactPath,
    versionId,
  };
}
