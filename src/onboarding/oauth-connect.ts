import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { loadConnectorsConfig, saveConnectorsConfig } from "../agent/connectors.ts";
import { GOOGLE_TOKEN_URL, SHEETS_READ_SCOPE, sheetsCredentials, type SheetsRecipeId } from "../agent/google-sheets.ts";
import { parseEnvFileContent } from "../config.ts";
import { scrubSecrets } from "../security/redact.ts";
import {
  loadUnlockedVaultSecrets,
  resolveVaultFilePath,
  setVaultSecrets,
} from "../security/vault.ts";

export type OAuthProviderId =
  | "slack"
  | "teams"
  | "gmail"
  | "google-sheets"
  | "outlook"
  | "hubspot"
  | "linear"
  | "github";

export interface OAuthProviderDescriptor {
  id: OAuthProviderId;
  label: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  clientIdEnvVars: string[];
  clientSecretEnvVar?: string;
  accessTokenEnvVar: string;
  refreshTokenEnvVar?: string;
  webhookFallbackEnvVar?: string;
  createAppDocsUrl: string;
}

export const OAUTH_PROVIDERS: Record<OAuthProviderId, OAuthProviderDescriptor> = {
  slack: {
    id: "slack",
    label: "Slack (Workspace OAuth + Digests)",
    authorizeUrl: "https://slack.com/oauth/v2/authorize",
    tokenUrl: "https://slack.com/api/oauth.v2.access",
    scopes: ["channels:history", "groups:history", "chat:write", "incoming-webhook"],
    clientIdEnvVars: ["SLACK_CLIENT_ID", "LIFTOFF_SLACK_CLIENT_ID"],
    clientSecretEnvVar: "SLACK_CLIENT_SECRET",
    accessTokenEnvVar: "SLACK_READ_TOKEN",
    refreshTokenEnvVar: "SLACK_REFRESH_TOKEN",
    webhookFallbackEnvVar: "SLACK_WEBHOOK_URL",
    createAppDocsUrl: "https://api.slack.com/apps",
  },
  teams: {
    id: "teams",
    label: "Microsoft Teams (Microsoft 365 OAuth)",
    authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: ["offline_access", "ChannelMessage.Send", "Chat.Read"],
    clientIdEnvVars: ["MS_CLIENT_ID", "LIFTOFF_MS_CLIENT_ID"],
    clientSecretEnvVar: "MS_CLIENT_SECRET",
    accessTokenEnvVar: "MS_GRAPH_ACCESS_TOKEN",
    refreshTokenEnvVar: "MS_GRAPH_REFRESH_TOKEN",
    webhookFallbackEnvVar: "TEAMS_WEBHOOK_URL",
    createAppDocsUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
  },
  gmail: {
    id: "gmail",
    label: "Google Gmail (Browser OAuth)",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    clientIdEnvVars: ["GMAIL_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_ID", "LIFTOFF_GOOGLE_CLIENT_ID"],
    clientSecretEnvVar: "GMAIL_CLIENT_SECRET",
    accessTokenEnvVar: "GMAIL_ACCESS_TOKEN",
    refreshTokenEnvVar: "GMAIL_REFRESH_TOKEN",
    createAppDocsUrl: "https://console.cloud.google.com/apis/credentials",
  },
  "google-sheets": {
    id: "google-sheets",
    label: "Google Sheets",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: GOOGLE_TOKEN_URL,
    scopes: [SHEETS_READ_SCOPE],
    clientIdEnvVars: ["GOOGLE_SHEETS_CLIENT_ID"],
    clientSecretEnvVar: "GOOGLE_SHEETS_CLIENT_SECRET",
    accessTokenEnvVar: "GOOGLE_SHEETS_ACCESS_TOKEN",
    refreshTokenEnvVar: "GOOGLE_SHEETS_REFRESH_TOKEN",
    createAppDocsUrl: "https://console.cloud.google.com/apis/credentials",
  },
  outlook: {
    id: "outlook",
    label: "Microsoft 365 Outlook (Browser OAuth)",
    authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: ["offline_access", "Mail.Read"],
    clientIdEnvVars: ["MS_CLIENT_ID", "LIFTOFF_MS_CLIENT_ID"],
    clientSecretEnvVar: "MS_CLIENT_SECRET",
    accessTokenEnvVar: "MS_GRAPH_ACCESS_TOKEN",
    refreshTokenEnvVar: "MS_GRAPH_REFRESH_TOKEN",
    createAppDocsUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
  },
  hubspot: {
    id: "hubspot",
    label: "HubSpot CRM (Browser OAuth)",
    authorizeUrl: "https://app.hubspot.com/oauth/authorize",
    tokenUrl: "https://api.hubapi.com/oauth/v1/token",
    scopes: ["crm.objects.deals.read", "crm.objects.contacts.read", "tickets"],
    clientIdEnvVars: ["HUBSPOT_CLIENT_ID", "LIFTOFF_HUBSPOT_CLIENT_ID"],
    clientSecretEnvVar: "HUBSPOT_CLIENT_SECRET",
    accessTokenEnvVar: "HUBSPOT_ACCESS_TOKEN",
    refreshTokenEnvVar: "HUBSPOT_REFRESH_TOKEN",
    createAppDocsUrl: "https://developers.hubspot.com/",
  },
  linear: {
    id: "linear",
    label: "Linear (Browser OAuth)",
    authorizeUrl: "https://linear.app/oauth/authorize",
    tokenUrl: "https://api.linear.app/oauth/token",
    scopes: ["read"],
    clientIdEnvVars: ["LINEAR_CLIENT_ID", "LIFTOFF_LINEAR_CLIENT_ID"],
    clientSecretEnvVar: "LINEAR_CLIENT_SECRET",
    accessTokenEnvVar: "LINEAR_API_KEY",
    refreshTokenEnvVar: "LINEAR_REFRESH_TOKEN",
    createAppDocsUrl: "https://linear.app/settings/api",
  },
  github: {
    id: "github",
    label: "GitHub (Browser OAuth)",
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    scopes: ["repo", "read:org"],
    clientIdEnvVars: ["GITHUB_OAUTH_CLIENT_ID", "LIFTOFF_GITHUB_CLIENT_ID"],
    clientSecretEnvVar: "GITHUB_OAUTH_CLIENT_SECRET",
    accessTokenEnvVar: "GITHUB_TOKEN",
    createAppDocsUrl: "https://github.com/settings/developers",
  },
};

export interface PkceSession {
  provider: OAuthProviderId;
  state: string;
  codeVerifier: string;
  codeChallenge: string;
  redirectUri: string;
  createdAtMs: number;
  sheetsRecipeId?: SheetsRecipeId;
  sheetsRepoDir?: string;
  sheetsClientId?: string;
}

export interface OAuthProviderStatus {
  provider: OAuthProviderId;
  label: string;
  connected: boolean;
  authMode: "oauth_refresh" | "access_token" | "webhook_fallback" | "not_connected";
  hasClientId: boolean;
  clientIdEnvVar: string;
  accessTokenEnvVar: string;
  webhookFallbackEnvVar?: string;
  plainEnglishPrompt: string;
}

const activeWebOAuthSessions = new Map<string, PkceSession>();
type SheetsClient = { clientId: string; clientSecret: string };
const pendingSheetsClients = new WeakMap<PkceSession, SheetsClient>();

export function normalizeOAuthProvider(raw: string): OAuthProviderId {
  const clean = raw.trim().toLowerCase();
  const aliases: Record<string, OAuthProviderId> = {
    m365: "outlook",
    microsoft: "outlook",
    "ms-teams": "teams",
    msteams: "teams",
    email: "gmail",
    google: "gmail",
  };
  const resolved = (aliases[clean] ?? clean) as OAuthProviderId;
  if (!Object.hasOwn(OAUTH_PROVIDERS, resolved)) {
    throw new Error(
      `Unsupported OAuth provider "${raw}". Supported: ${Object.keys(OAUTH_PROVIDERS).join(", ")}.`,
    );
  }
  return resolved;
}

export function generatePkcePair(): {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
} {
  const state = crypto.randomBytes(20).toString("hex");
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
  return { state, codeVerifier, codeChallenge };
}

function readMergedSecretsMap(repoDir: string): Record<string, string> {
  const secretsPath = path.join(repoDir, ".secrets.env");
  const dotenvPath = path.join(repoDir, ".env");
  const cfgPath = path.join(repoDir, "agent.config.env");
  const merged: Record<string, string> = {};
  for (const p of [cfgPath, dotenvPath, secretsPath]) {
    if (fs.existsSync(p)) {
      Object.assign(merged, parseEnvFileContent(fs.readFileSync(p, "utf8")));
    }
  }
  Object.assign(merged, loadUnlockedVaultSecrets(repoDir));
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && v.trim()) {
      merged[k] = v.trim();
    }
  }
  return merged;
}

export function upsertSecretEnvEntries(
  repoDir: string,
  entries: Record<string, string>,
  opts?: { syncProcessEnv?: boolean; preferVault?: boolean },
): string {
  const vaultFile = resolveVaultFilePath(repoDir);
  const useVaultOnly =
    opts?.preferVault === true ||
    fs.existsSync(vaultFile) ||
    ["1", "true", "yes"].includes((process.env.LIFTOFF_VAULT_ONLY ?? "").trim().toLowerCase());

  if (useVaultOnly) {
    const cleanEntries: Record<string, string> = {};
    for (const [key, val] of Object.entries(entries)) {
      if (!val) continue;
      const cleanVal = val.replace(/[\r\n"]/g, "").trim();
      cleanEntries[key] = cleanVal;
      if (opts?.syncProcessEnv) {
        process.env[key] = cleanVal;
      }
    }
    setVaultSecrets(repoDir, cleanEntries);
    return vaultFile;
  }
  const secretsPath = path.join(repoDir, ".secrets.env");
  let content = fs.existsSync(secretsPath) ? fs.readFileSync(secretsPath, "utf8") : "";
  for (const [key, val] of Object.entries(entries)) {
    if (!val) continue;
    const cleanVal = val.replace(/[\r\n"]/g, "").trim();
    const re = new RegExp(`^#?\\s*${key}=.*$`, "m");
    if (re.test(content)) {
      content = content.replace(re, `${key}="${cleanVal}"`);
    } else {
      content = `${content.trimEnd()}\n${key}="${cleanVal}"\n`.trimStart();
    }
    if (opts?.syncProcessEnv) {
      process.env[key] = cleanVal;
    }
  }
  fs.writeFileSync(secretsPath, content, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(secretsPath, 0o600);
  } catch {
    // Windows filesystems ignore POSIX chmod
  }
  return secretsPath;
}

export function inspectOAuthProviderStatus(
  repoDir: string,
  providerRaw: OAuthProviderId | string,
): OAuthProviderStatus {
  const id = normalizeOAuthProvider(providerRaw);
  const spec = OAUTH_PROVIDERS[id];
  if (id === "google-sheets") {
    const { clientId, clientSecret, refreshToken } = sheetsCredentials(repoDir);
    const hasClientId = Boolean(clientId && clientSecret);
    const connected = hasClientId && Boolean(refreshToken);
    return {
      provider: id, label: spec.label, connected, hasClientId,
      authMode: connected ? "oauth_refresh" : "not_connected",
      clientIdEnvVar: spec.clientIdEnvVars[0]!,
      accessTokenEnvVar: spec.accessTokenEnvVar,
      plainEnglishPrompt: connected ? "Choose a Google Sheets tab in setup." : "Sign in from the Google Sheets section of setup.",
    };
  }
  const envMap = readMergedSecretsMap(repoDir);

  const hasRefresh = Boolean(spec.refreshTokenEnvVar && envMap[spec.refreshTokenEnvVar]?.trim());
  const hasAccess = Boolean(envMap[spec.accessTokenEnvVar]?.trim());
  const hasWebhook = Boolean(
    spec.webhookFallbackEnvVar && envMap[spec.webhookFallbackEnvVar]?.trim(),
  );
  const clientId = spec.clientIdEnvVars.map((k) => envMap[k]?.trim()).find(Boolean) ?? "";

  const authMode: OAuthProviderStatus["authMode"] = hasRefresh
    ? "oauth_refresh"
    : hasAccess
      ? "access_token"
      : hasWebhook
        ? "webhook_fallback"
        : "not_connected";

  const connected = authMode !== "not_connected";
  const plainEnglishPrompt = connected
    ? `${spec.label} is connected (${authMode.replace(/_/g, " ")}).`
    : clientId
      ? `Click 'Connect ${spec.id} in browser' to sign in via OAuth 2.0 (developer API token fallback also available).`
      : `Sign in via Browser OAuth (recommended once ${spec.clientIdEnvVars[0]} is set, or reuse your Claude/Codex MCP sign-in via sync-local). Developers can also paste ${spec.accessTokenEnvVar}${spec.webhookFallbackEnvVar ? ` or ${spec.webhookFallbackEnvVar}` : ""} as a fallback.`;

  return {
    provider: id,
    label: spec.label,
    connected,
    authMode,
    hasClientId: Boolean(clientId),
    clientIdEnvVar: spec.clientIdEnvVars[0]!,
    accessTokenEnvVar: spec.accessTokenEnvVar,
    webhookFallbackEnvVar: spec.webhookFallbackEnvVar,
    plainEnglishPrompt,
  };
}

export function inspectAllOAuthProviders(repoDir: string): OAuthProviderStatus[] {
  return (Object.keys(OAUTH_PROVIDERS) as OAuthProviderId[]).map((id) =>
    inspectOAuthProviderStatus(repoDir, id),
  );
}

export function buildOAuthAuthorizationUrl(opts: {
  repoDir: string;
  provider: OAuthProviderId;
  redirectUri: string;
  clientIdOverride?: string;
  sheetsRecipeId?: SheetsRecipeId;
  sheetsClient?: SheetsClient;
}): { authorizeUrl: string; session: PkceSession } {
  const spec = OAUTH_PROVIDERS[opts.provider];
  const sheets = opts.provider === "google-sheets" ? opts.sheetsClient ?? sheetsCredentials(opts.repoDir) : undefined;
  if (sheets && (opts.clientIdOverride || !sheets.clientId || !sheets.clientSecret)) {
    throw new Error("Register the Google Sheets app in local setup first.");
  }
  const envMap = readMergedSecretsMap(opts.repoDir);
  const clientId =
    sheets?.clientId ||
    opts.clientIdOverride?.trim() ||
    spec.clientIdEnvVars.map((k) => envMap[k]?.trim()).find(Boolean) ||
    "";

  if (!clientId) {
    throw new Error(
      `Browser OAuth for ${spec.label} needs ${spec.clientIdEnvVars[0]} configured once for your workspace (create at ${spec.createAppDocsUrl}), or reuse an existing signed-in MCP via 'liftoff connect sync-local'. Developers can also pass --token as a fallback.`,
    );
  }

  if (opts.clientIdOverride?.trim()) {
    upsertSecretEnvEntries(opts.repoDir, {
      [spec.clientIdEnvVars[0]!]: opts.clientIdOverride.trim(),
    });
  }

  const pkce = generatePkcePair();
  const session: PkceSession = {
    provider: opts.provider,
    state: pkce.state,
    codeVerifier: pkce.codeVerifier,
    codeChallenge: pkce.codeChallenge,
    redirectUri: opts.redirectUri,
    createdAtMs: Date.now(),
    ...(sheets ? {
      sheetsRecipeId: opts.sheetsRecipeId,
      sheetsRepoDir: path.resolve(opts.repoDir),
      sheetsClientId: sheets.clientId,
    } : {}),
  };
  activeWebOAuthSessions.set(session.state, session);
  if (sheets) {
    if (opts.sheetsClient) pendingSheetsClients.set(session, opts.sheetsClient);
    setTimeout(() => activeWebOAuthSessions.delete(pkce.state), 10 * 60_000).unref();
  }

  const url = new URL(spec.authorizeUrl);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", opts.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", session.state);

  if (opts.provider === "slack") {
    url.searchParams.set("scope", spec.scopes.join(","));
  } else {
    url.searchParams.set("scope", spec.scopes.join(" "));
  }

  if (opts.provider === "gmail" || opts.provider === "google-sheets") {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("code_challenge", session.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  } else if (opts.provider === "outlook" || opts.provider === "teams" || opts.provider === "linear") {
    url.searchParams.set("code_challenge", session.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  }

  return { authorizeUrl: url.toString(), session };
}

function ensureConnectorEnabledAfterAuth(repoDir: string, provider: OAuthProviderId): void {
  const cfg = loadConnectorsConfig(repoDir);
  if (provider === "slack") {
    if (!cfg.notifications.some((n) => n.type === "slack-webhook" || n.type === "slack-channel")) {
      cfg.notifications.push({
        id: "slack-oauth-digest",
        type: "slack-webhook",
        enabled: true,
        webhookEnvVar: "SLACK_WEBHOOK_URL",
      });
    }
  } else if (provider === "teams") {
    if (!cfg.notifications.some((n) => n.type === "teams-webhook")) {
      cfg.notifications.push({
        id: "teams-oauth-digest",
        type: "teams-webhook",
        enabled: true,
        webhookEnvVar: "TEAMS_WEBHOOK_URL",
      });
    }
  } else if (provider === "gmail") {
    const existing = cfg.sources.find((s) => s.type === "gmail");
    if (existing) existing.enabled = true;
    else cfg.sources.push({ id: "gmail-oauth", type: "gmail", enabled: true, query: "is:unread newer_than:2d" });
  } else if (provider === "outlook") {
    const existing = cfg.sources.find((s) => s.type === "outlook");
    if (existing) existing.enabled = true;
    else cfg.sources.push({ id: "outlook-oauth", type: "outlook", enabled: true, filter: "isRead eq false" });
  } else if (provider === "hubspot") {
    const existing = cfg.sources.find((s) => s.type === "hubspot");
    if (existing) existing.enabled = true;
    else cfg.sources.push({ id: "hubspot-oauth", type: "hubspot", enabled: true, objectType: "deals" });
  } else if (provider === "linear") {
    const existing = cfg.sources.find((s) => s.type === "linear");
    if (existing) existing.enabled = true;
    else cfg.sources.push({ id: "linear-oauth", type: "linear", enabled: true });
  }
  saveConnectorsConfig(repoDir, cfg);
}

export async function completeOAuthCallbackExchange(opts: {
  repoDir: string;
  state: string;
  code: string;
  explicitSession?: PkceSession;
  customTokenFetcher?: (
    tokenUrl: string,
    formParams: URLSearchParams,
  ) => Promise<Record<string, unknown>>;
}): Promise<{
  provider: OAuthProviderId;
  secretsPath: string;
  savedEnvKeys: string[];
  plainEnglishMessage: string;
  sheetsRecipeId?: SheetsRecipeId;
}> {
  const session = opts.explicitSession ?? activeWebOAuthSessions.get(opts.state);
  if (!session || session.state !== opts.state) {
    throw new Error("OAuth state verification failed or expired. Please start sign-in again.");
  }
  activeWebOAuthSessions.delete(opts.state);

  const spec = OAUTH_PROVIDERS[session.provider];
  const registration = pendingSheetsClients.get(session);
  pendingSheetsClients.delete(session);
  const sheets = session.provider === "google-sheets" ? registration ?? sheetsCredentials(opts.repoDir) : undefined;
  if (sheets && (session.sheetsRepoDir !== path.resolve(opts.repoDir) ||
      session.sheetsClientId !== sheets.clientId || !sheets.clientSecret ||
      Date.now() - session.createdAtMs > 10 * 60_000 || !opts.code.trim())) {
    throw new Error("Google Sheets sign-in expired or changed. Start sign-in again.");
  }
  const envMap = readMergedSecretsMap(opts.repoDir);
  const clientId = sheets?.clientId ?? spec.clientIdEnvVars.map((k) => envMap[k]?.trim()).find(Boolean) ?? "";
  const clientSecret = sheets?.clientSecret ?? (spec.clientSecretEnvVar ? envMap[spec.clientSecretEnvVar]?.trim() : undefined);

  const form = new URLSearchParams({
    client_id: clientId,
    code: opts.code,
    redirect_uri: session.redirectUri,
    grant_type: "authorization_code",
    code_verifier: session.codeVerifier,
  });
  if (clientSecret) {
    form.set("client_secret", clientSecret);
  }

  let tokenJson: Record<string, unknown>;
  if (opts.customTokenFetcher) {
    tokenJson = await opts.customTokenFetcher(spec.tokenUrl, form);
  } else {
    const resp = await fetch(spec.tokenUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      throw new Error(`OAuth token exchange for ${spec.label} returned HTTP ${resp.status}.`);
    }
    tokenJson = (await resp.json()) as Record<string, unknown>;
  }

  if (session.provider === "slack" && tokenJson.ok === false) {
    throw new Error(`Slack OAuth error: ${scrubSecrets(String(tokenJson.error ?? "oauth_failed"))}`);
  }

  const accessToken = String(
    tokenJson.access_token ??
      (tokenJson.authed_user && typeof tokenJson.authed_user === "object"
        ? (tokenJson.authed_user as Record<string, unknown>).access_token
        : "") ??
      "",
  ).trim();
  if (!accessToken) {
    throw new Error(`OAuth response from ${spec.label} did not include an access_token.`);
  }
  if (sheets) {
    if (tokenJson.scope !== SHEETS_READ_SCOPE || typeof tokenJson.refresh_token !== "string" ||
        !tokenJson.refresh_token.trim()) {
      throw new Error("Google did not grant read-only Sheets access for future checks. Sign in again.");
    }
    const { vaultPath, savedKeys } = setVaultSecrets(opts.repoDir, {
      ...(registration ? {
        GOOGLE_SHEETS_CLIENT_ID: registration.clientId,
        GOOGLE_SHEETS_CLIENT_SECRET: registration.clientSecret,
      } : {}),
      GOOGLE_SHEETS_REFRESH_TOKEN: tokenJson.refresh_token.trim(),
    });
    return {
      provider: session.provider, secretsPath: vaultPath, savedEnvKeys: savedKeys,
      sheetsRecipeId: session.sheetsRecipeId,
      plainEnglishMessage: "Google Sheets connected. Paste the address of the tab you want to check.",
    };
  }

  const toSave: Record<string, string> = {
    [spec.accessTokenEnvVar]: accessToken,
  };
  if (session.provider === "slack") {
    toSave.SLACK_BOT_TOKEN = accessToken;
    const incomingHook =
      tokenJson.incoming_webhook && typeof tokenJson.incoming_webhook === "object"
        ? String((tokenJson.incoming_webhook as Record<string, unknown>).url ?? "").trim()
        : "";
    if (incomingHook) {
      toSave.SLACK_WEBHOOK_URL = incomingHook;
    }
  }

  const refreshToken = String(tokenJson.refresh_token ?? "").trim();
  if (refreshToken && spec.refreshTokenEnvVar) {
    toSave[spec.refreshTokenEnvVar] = refreshToken;
  }

  const secretsPath = upsertSecretEnvEntries(opts.repoDir, toSave);
  ensureConnectorEnabledAfterAuth(opts.repoDir, session.provider);

  return {
    provider: session.provider,
    secretsPath,
    savedEnvKeys: Object.keys(toSave),
    plainEnglishMessage: `Connected ${spec.label} via Browser OAuth and saved encrypted runtime tokens to .secrets.env (0600).`,
  };
}

/**
 * Developer fallback when an engineer prefers pasting a bot token, Personal Access Token,
 * or Incoming Webhook URL instead of browser OAuth.
 */
export function saveDeveloperTokenFallback(opts: {
  repoDir: string;
  providerRaw: string;
  tokenOrWebhook: string;
}): {
  provider: OAuthProviderId;
  savedEnvKey: string;
  secretsPath: string;
  plainEnglishMessage: string;
} {
  const provider = normalizeOAuthProvider(opts.providerRaw);
  if (provider === "google-sheets") {
    throw new Error("Sign in to Google Sheets from setup so LiftOff can refresh read-only access.");
  }
  const spec = OAUTH_PROVIDERS[provider];
  const val = opts.tokenOrWebhook.trim();
  if (!val) {
    throw new Error(`Provide a non-empty token or webhook URL for ${spec.label}.`);
  }

  const isWebhookUrl = /^https?:\/\//i.test(val) && Boolean(spec.webhookFallbackEnvVar);
  const envKey = isWebhookUrl ? spec.webhookFallbackEnvVar! : spec.accessTokenEnvVar;
  const secretsPath = upsertSecretEnvEntries(opts.repoDir, { [envKey]: val });
  ensureConnectorEnabledAfterAuth(opts.repoDir, provider);

  return {
    provider,
    savedEnvKey: envKey,
    secretsPath,
    plainEnglishMessage: `Saved developer ${isWebhookUrl ? "webhook URL" : "API token"} (${envKey}) to 0600 .secrets.env and enabled ${spec.label}.`,
  };
}

function tryOpenBrowserUrl(url: string): boolean {
  if (process.env.CI || process.env.NO_OPEN_BROWSER === "1") return false;
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Starts an ephemeral 127.0.0.1 loopback callback server, opens the official OAuth consent
 * screen in the user's browser, and exchanges the returned authorization code via PKCE.
 */
export async function runLoopbackOAuthBrowserFlow(opts: {
  repoDir: string;
  providerRaw: string;
  clientIdOverride?: string;
  timeoutMs?: number;
}): Promise<{
  provider: OAuthProviderId;
  authorizeUrl: string;
  savedEnvKeys: string[];
  plainEnglishMessage: string;
}> {
  const provider = normalizeOAuthProvider(opts.providerRaw);
  const timeoutMs = opts.timeoutMs ?? 180_000;

  return new Promise((resolve, reject) => {
    let sessionRef: PkceSession | undefined;
    let timer: NodeJS.Timeout | undefined;

    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (reqUrl.pathname !== "/oauth/callback") {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }
        const errParam = reqUrl.searchParams.get("error");
        if (errParam) {
          throw new Error(`Browser OAuth canceled or denied: ${errParam}`);
        }
        const code = reqUrl.searchParams.get("code") ?? "";
        const state = reqUrl.searchParams.get("state") ?? "";
        if (!code || !sessionRef) {
          throw new Error("Missing authorization code in callback.");
        }

        const completed = await completeOAuthCallbackExchange({
          repoDir: opts.repoDir,
          state,
          code,
          explicitSession: sessionRef,
        });

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>LiftOff Connected</title></head><body style="font-family:system-ui,sans-serif;padding:48px;max-width:540px;margin:0 auto;"><h2>Connected to LiftOff</h2><p>${completed.plainEnglishMessage}</p><p>You can close this browser tab and return to your chat or terminal.</p></body></html>`,
        );

        if (timer) clearTimeout(timer);
        server.close(() => {
          resolve({
            provider,
            authorizeUrl: "",
            savedEnvKeys: completed.savedEnvKeys,
            plainEnglishMessage: completed.plainEnglishMessage,
          });
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`OAuth connection error: ${scrubSecrets(msg)}`);
        if (timer) clearTimeout(timer);
        server.close(() => reject(err));
      }
    });

    server.listen(0, "127.0.0.1", () => {
      try {
        const port = (server.address() as { port: number }).port;
        const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
        const built = buildOAuthAuthorizationUrl({
          repoDir: opts.repoDir,
          provider,
          redirectUri,
          clientIdOverride: opts.clientIdOverride,
        });
        sessionRef = built.session;
        tryOpenBrowserUrl(built.authorizeUrl);
        console.error(`\nComplete OAuth sign-in in your browser:\n  ${built.authorizeUrl}\n`);
        timer = setTimeout(() => {
          server.close(() =>
            reject(
              new Error(
                `Timed out waiting ${Math.round(timeoutMs / 1000)}s for browser OAuth callback.`,
              ),
            ),
          );
        }, timeoutMs);
      } catch (err) {
        server.close(() => reject(err));
      }
    });
  });
}
