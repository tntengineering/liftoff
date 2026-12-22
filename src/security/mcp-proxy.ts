/**
 * Host-side zero-knowledge credential-injecting MCP proxy (liftoff-mcp-proxy)
 * with OAuth 2.1 Dynamic Client Registration (RFC 9728 + RFC 7591 + PKCE S256).
 *
 * Security model:
 * - Raw OAuth 2.1 access and refresh tokens live strictly in a 0600 host vault
 *   (/run/liftoff-vault tmpfs on Linux when writable, or an isolated 0700/0600 host
 *   directory outside agent/workspace/).
 * - Sandboxed agent workspaces receive only secret-free loopback URLs
 *   (http://127.0.0.1:<port>/mcp/<connectorId>).
 * - Mutating and destructive MCP tool calls are enforced at the host boundary
 *   before any network request reaches the upstream SaaS server.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { URL, URLSearchParams } from "node:url";
import { AgentDatabase } from "../storage/db.ts";
import { assertSafeExternalUrl } from "./network-guard.ts";
import {
  registerRuntimeSecrets,
  scanForLeakedSecrets,
  scrubJsonValue,
  scrubSecrets,
} from "./redact.ts";

export const DEFAULT_LINUX_TMPFS_VAULT_DIR = "/run/liftoff-vault";

const CONNECTOR_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const OAUTH_ROTATION_BUFFER_MS = 60_000;
const MAX_PROXY_BODY_BYTES = 4 * 1024 * 1024;

const DELETE_TOOL_REGEX = /^(delete|remove|drop|destroy|purge)[_-]|[_-](delete|remove|drop)$/i;
const READ_TOOL_REGEX = /^(get|list|search|find|read|fetch|query|inspect|describe)[_-]/i;

const LAPTOP_HARDWARE_KEYWORDS = [
  "apple-notes",
  "applenotes",
  "notes-mcp",
  "imessage",
  "messages-mcp",
  "applescript",
  "osascript",
  "apple-reminders",
  "apple-calendar",
  "omnifocus",
  "bear-notes",
  "things-mcp",
  "raycast",
  "hammerspoon",
  "screencapture",
  "screen-capture",
  "desktop-commander",
  "server-filesystem",
  "local-filesystem",
];

const REMOTE_BRIDGE_PACKAGES = ["mcp-remote", "@anthropic-ai/mcp-proxy", "supergateway"];

export interface VaultedMcpConnectorGrant {
  connectorId: string;
  upstreamMcpUrl: string;
  accessToken: string;
  refreshToken?: string;
  tokenEndpoint?: string;
  clientId?: string;
  expiresAtIso?: string;
  allowReadTools: boolean;
  stageWriteTools: boolean;
  blockDeleteTools: boolean;
  updatedAt: string;
}

export type VaultedMcpGrantSummary = Omit<
  VaultedMcpConnectorGrant,
  "accessToken" | "refreshToken"
> & {
  hasRefreshToken: boolean;
};

export interface DiscoveredLocalConnector {
  connectorId: string;
  kind: "remote-http-mcp" | "cloud-portable-stdio" | "laptop-hardware-only";
  upstreamUrl?: string;
  command?: string;
  requiresIndependentCloudOAuth: boolean;
  warning?: string;
}

export interface OAuth21DiscoveredEndpoints {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
}

export interface OAuth21AuthorizeFlowOptions {
  upstreamMcpUrl: string;
  redirectUri: string;
  clientName?: string;
  clientId?: string;
  scope?: string;
  state?: string;
  fetchImpl?: typeof fetch;
}

export interface OAuth21AuthorizeFlowResult {
  authorizationUrl: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  clientId: string;
  clientSecret?: string;
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}

export interface ZeroKnowledgeProxyHandle {
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

const inflightGrantRotations = new Map<string, Promise<VaultedMcpConnectorGrant>>();

function assertValidConnectorId(connectorId: string): string {
  const trimmed = connectorId.trim();
  if (!CONNECTOR_ID_REGEX.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `Invalid MCP connectorId "${connectorId}". Expected alphanumeric, dot, underscore, or hyphen characters.`,
    );
  }
  return trimmed;
}

function isSafeConnectorId(connectorId: string): boolean {
  const trimmed = connectorId.trim();
  return CONNECTOR_ID_REGEX.test(trimmed) && !trimmed.includes("..");
}

function assertSafeVaultDirectory(vaultDir: string): string {
  const resolved = path.resolve(vaultDir);
  if (/[/\\]agent[/\\]workspace(?:[/\\]|$)/i.test(resolved)) {
    throw new Error(
      `Refusing to place MCP token vault inside agent/workspace (${resolved}). Use an isolated host path such as /run/liftoff-vault.`,
    );
  }
  return resolved;
}

export function resolveZeroLeakageVaultDir(preferredVaultDir?: string): string {
  const envDir = (process.env.LIFTOFF_MCP_VAULT_DIR ?? "").trim();
  if (preferredVaultDir && preferredVaultDir.trim()) {
    return assertSafeVaultDirectory(preferredVaultDir);
  }
  if (envDir) {
    return assertSafeVaultDirectory(envDir);
  }
  if (process.platform === "linux") {
    try {
      fs.mkdirSync(DEFAULT_LINUX_TMPFS_VAULT_DIR, { recursive: true, mode: 0o700 });
      fs.accessSync(DEFAULT_LINUX_TMPFS_VAULT_DIR, fs.constants.W_OK);
      return DEFAULT_LINUX_TMPFS_VAULT_DIR;
    } catch {
      // Fall back to user-isolated host directory when /run is not writable by non-root user.
    }
  }
  return assertSafeVaultDirectory(path.join(os.homedir(), ".liftoff", "mcp-vault"));
}

function grantFilePath(vaultDir: string, connectorId: string): string {
  const resolvedVault = assertSafeVaultDirectory(vaultDir);
  const safeId = assertValidConnectorId(connectorId);
  const candidate = path.resolve(resolvedVault, `${safeId}.json`);
  const rel = path.relative(resolvedVault, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Vault path traversal blocked for connector "${connectorId}".`);
  }
  return candidate;
}

function registerGrantSecrets(grant: { accessToken?: string; refreshToken?: string }): void {
  const secrets: string[] = [];
  if (grant.accessToken) secrets.push(grant.accessToken);
  if (grant.refreshToken) secrets.push(grant.refreshToken);
  registerRuntimeSecrets(secrets);
}

export function saveVaultedMcpGrant(vaultDir: string, grant: VaultedMcpConnectorGrant): string {
  const resolvedVault = assertSafeVaultDirectory(vaultDir);
  const safeId = assertValidConnectorId(grant.connectorId);
  if (!grant.accessToken || !grant.accessToken.trim()) {
    throw new Error(`Cannot save vaulted MCP grant for "${safeId}" with an empty accessToken.`);
  }
  assertSafeExternalUrl(grant.upstreamMcpUrl);
  if (grant.tokenEndpoint) {
    assertSafeExternalUrl(grant.tokenEndpoint);
  }

  registerGrantSecrets({
    accessToken: grant.accessToken,
    refreshToken: grant.refreshToken ?? "",
  });

  fs.mkdirSync(resolvedVault, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(resolvedVault, 0o700);
  } catch {
    // Ignore chmod errors on virtual filesystems that do not support directory mode changes.
  }

  const normalizedGrant: VaultedMcpConnectorGrant = {
    connectorId: safeId,
    upstreamMcpUrl: grant.upstreamMcpUrl.trim(),
    accessToken: grant.accessToken.trim(),
    ...(grant.refreshToken !== undefined && grant.refreshToken.trim() !== ""
      ? { refreshToken: grant.refreshToken.trim() }
      : {}),
    ...(grant.tokenEndpoint !== undefined && grant.tokenEndpoint.trim() !== ""
      ? { tokenEndpoint: grant.tokenEndpoint.trim() }
      : {}),
    ...(grant.clientId !== undefined && grant.clientId.trim() !== ""
      ? { clientId: grant.clientId.trim() }
      : {}),
    ...(grant.expiresAtIso !== undefined && grant.expiresAtIso.trim() !== ""
      ? { expiresAtIso: grant.expiresAtIso.trim() }
      : {}),
    allowReadTools: Boolean(grant.allowReadTools),
    stageWriteTools: Boolean(grant.stageWriteTools),
    blockDeleteTools: Boolean(grant.blockDeleteTools),
    updatedAt: grant.updatedAt || new Date().toISOString(),
  };

  const targetPath = grantFilePath(resolvedVault, safeId);
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  const serialized = `${JSON.stringify(normalizedGrant, null, 2)}\n`;

  fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, targetPath);
  fs.chmodSync(targetPath, 0o600);

  return targetPath;
}

export function loadVaultedMcpGrant(
  vaultDir: string,
  connectorId: string,
): VaultedMcpConnectorGrant | null {
  if (!isSafeConnectorId(connectorId)) {
    return null;
  }
  const resolvedVault = assertSafeVaultDirectory(vaultDir);
  const targetPath = grantFilePath(resolvedVault, connectorId);
  if (!fs.existsSync(targetPath)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(targetPath, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const raw = parsed as Record<string, unknown>;
  const accessToken = typeof raw.accessToken === "string" ? raw.accessToken : "";
  const upstreamMcpUrl = typeof raw.upstreamMcpUrl === "string" ? raw.upstreamMcpUrl : "";
  const storedId = typeof raw.connectorId === "string" ? raw.connectorId : connectorId.trim();
  if (!accessToken || !upstreamMcpUrl) {
    return null;
  }

  const refreshToken =
    typeof raw.refreshToken === "string" && raw.refreshToken.trim() !== ""
      ? raw.refreshToken
      : undefined;
  const tokenEndpoint =
    typeof raw.tokenEndpoint === "string" && raw.tokenEndpoint.trim() !== ""
      ? raw.tokenEndpoint
      : undefined;
  const clientId =
    typeof raw.clientId === "string" && raw.clientId.trim() !== "" ? raw.clientId : undefined;
  const expiresAtIso =
    typeof raw.expiresAtIso === "string" && raw.expiresAtIso.trim() !== ""
      ? raw.expiresAtIso
      : undefined;

  registerGrantSecrets({ accessToken, refreshToken });

  return {
    connectorId: storedId,
    upstreamMcpUrl,
    accessToken,
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    ...(tokenEndpoint !== undefined ? { tokenEndpoint } : {}),
    ...(clientId !== undefined ? { clientId } : {}),
    ...(expiresAtIso !== undefined ? { expiresAtIso } : {}),
    allowReadTools: raw.allowReadTools !== false,
    stageWriteTools: Boolean(raw.stageWriteTools),
    blockDeleteTools: Boolean(raw.blockDeleteTools),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
  };
}

export function listVaultedMcpGrants(vaultDir: string): VaultedMcpGrantSummary[] {
  const resolvedVault = assertSafeVaultDirectory(vaultDir);
  if (!fs.existsSync(resolvedVault)) {
    return [];
  }

  const entries = fs.readdirSync(resolvedVault, { withFileTypes: true });
  const summaries: VaultedMcpGrantSummary[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      continue;
    }
    const connectorId = entry.name.slice(0, -".json".length);
    const grant = loadVaultedMcpGrant(resolvedVault, connectorId);
    if (!grant) {
      continue;
    }
    summaries.push({
      connectorId: grant.connectorId,
      upstreamMcpUrl: grant.upstreamMcpUrl,
      ...(grant.tokenEndpoint !== undefined ? { tokenEndpoint: grant.tokenEndpoint } : {}),
      ...(grant.clientId !== undefined ? { clientId: grant.clientId } : {}),
      ...(grant.expiresAtIso !== undefined ? { expiresAtIso: grant.expiresAtIso } : {}),
      allowReadTools: grant.allowReadTools,
      stageWriteTools: grant.stageWriteTools,
      blockDeleteTools: grant.blockDeleteTools,
      updatedAt: grant.updatedAt,
      hasRefreshToken: Boolean(grant.refreshToken && grant.refreshToken.trim().length > 0),
    });
  }

  summaries.sort((a, b) => a.connectorId.localeCompare(b.connectorId));
  return summaries;
}

// --- Local .mcp.json / ~/.claude.json Safe Discovery ---

function normalizeDiscoveredConnectorId(rawId: string): string {
  const cleaned = rawId
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "mcp-connector";
}

function collectRawMcpServerEntries(
  parsedConfig: Record<string, unknown>,
): Array<[string, Record<string, unknown>]> {
  const collected: Array<[string, Record<string, unknown>]> = [];

  const pushMap = (maybeMap: unknown): void => {
    if (!maybeMap || typeof maybeMap !== "object" || Array.isArray(maybeMap)) {
      return;
    }
    for (const [name, spec] of Object.entries(maybeMap as Record<string, unknown>)) {
      if (spec && typeof spec === "object" && !Array.isArray(spec)) {
        collected.push([name, spec as Record<string, unknown>]);
      }
    }
  };

  pushMap(parsedConfig.mcpServers);
  pushMap(parsedConfig.servers);

  const projects = parsedConfig.projects;
  if (projects && typeof projects === "object" && !Array.isArray(projects)) {
    for (const projectCfg of Object.values(projects as Record<string, unknown>)) {
      if (projectCfg && typeof projectCfg === "object" && !Array.isArray(projectCfg)) {
        pushMap((projectCfg as Record<string, unknown>).mcpServers);
      }
    }
  }

  // Support flat server maps when neither mcpServers nor projects is present.
  if (collected.length === 0 && !("mcpServers" in parsedConfig) && !("projects" in parsedConfig)) {
    for (const [name, spec] of Object.entries(parsedConfig)) {
      if (spec && typeof spec !== "object") continue;
      if (!spec || Array.isArray(spec)) continue;
      const obj = spec as Record<string, unknown>;
      if (
        typeof obj.url === "string" ||
        typeof obj.serverUrl === "string" ||
        typeof obj.command === "string"
      ) {
        collected.push([name, obj]);
      }
    }
  }

  return collected;
}

function sanitizeDiscoveredUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    u.username = "";
    u.password = "";
    return scrubSecrets(u.toString());
  } catch {
    return scrubSecrets(rawUrl.trim());
  }
}

function isLaptopHardwareMcp(
  connectorId: string,
  command: string,
  args: string[],
  rawUrl?: string,
): boolean {
  const haystack = `${connectorId} ${command} ${args.join(" ")} ${rawUrl ?? ""}`
    .toLowerCase()
    .replace(/_/g, "-");
  for (const kw of LAPTOP_HARDWARE_KEYWORDS) {
    if (haystack.includes(kw)) {
      return true;
    }
  }

  // Standalone "filesystem" server IDs or packages bind to host folders on the user's laptop.
  if (
    /(?:^|[/._-])filesystem(?:$|[/._-])/.test(haystack) ||
    /(?:^|[/._-])imessage(?:$|[/._-])/.test(haystack) ||
    /(?:^|[/._-])notes(?:$|[/._-])/.test(connectorId.toLowerCase())
  ) {
    return true;
  }

  // Detect arguments pointing at macOS/Windows personal laptop directories.
  for (const arg of args) {
    if (
      /^\/Users\/[^/]+\/(?:Desktop|Documents|Downloads|Library|Pictures|Movies|Music)(?:\/|$)/i.test(
        arg,
      ) ||
      /^~\/(?:Desktop|Documents|Downloads|Library)(?:\/|$)/i.test(arg) ||
      /^\/Volumes\//i.test(arg) ||
      /^[A-Za-z]:\\Users\\/i.test(arg)
    ) {
      return true;
    }
  }

  return false;
}

function extractRemoteBridgeUrl(command: string, args: string[]): string | undefined {
  const joined = `${command} ${args.join(" ")}`.toLowerCase();
  const usesBridge = REMOTE_BRIDGE_PACKAGES.some((pkg) => joined.includes(pkg));
  if (!usesBridge) {
    return undefined;
  }
  for (const arg of args) {
    if (/^https?:\/\//i.test(arg.trim())) {
      return arg.trim();
    }
  }
  return undefined;
}

const REMOTE_OAUTH_WARNING =
  "Requires an independent cloud OAuth 2.1 grant via liftoff-mcp-proxy. LiftOff will NOT copy macOS Keychain refresh tokens to avoid OAuth 2.1 refresh token rotation revoking your laptop or cloud session.";

const LAPTOP_SLEEP_WARNING =
  "Depends on local laptop hardware or macOS filesystem access and stops working whenever your laptop sleeps or goes offline. Keep local or replace with a cloud-reachable connector.";

export function discoverLocalMcpConnectorsForCloud(
  mcpConfigPaths: string[],
): DiscoveredLocalConnector[] {
  const discovered = new Map<string, DiscoveredLocalConnector>();

  for (const configPath of mcpConfigPaths) {
    if (!configPath || !configPath.trim()) continue;
    const resolvedPath = configPath.startsWith("~/")
      ? path.join(os.homedir(), configPath.slice(2))
      : path.resolve(configPath);
    if (!fs.existsSync(resolvedPath)) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      continue;
    }

    const entries = collectRawMcpServerEntries(parsed as Record<string, unknown>);
    for (const [rawName, spec] of entries) {
      const connectorId = normalizeDiscoveredConnectorId(rawName);
      if (discovered.has(connectorId)) {
        continue;
      }

      const rawUrlCandidate =
        typeof spec.url === "string"
          ? spec.url
          : typeof spec.serverUrl === "string"
            ? spec.serverUrl
            : typeof spec.httpUrl === "string"
              ? spec.httpUrl
              : undefined;

      const command = typeof spec.command === "string" ? spec.command.trim() : "";
      const args = Array.isArray(spec.args)
        ? spec.args.filter((a): a is string => typeof a === "string")
        : [];
      const commandPreview = command
        ? scrubSecrets([command, ...args].join(" ").trim())
        : undefined;

      if (isLaptopHardwareMcp(connectorId, command, args, rawUrlCandidate)) {
        discovered.set(connectorId, {
          connectorId,
          kind: "laptop-hardware-only",
          ...(rawUrlCandidate ? { upstreamUrl: sanitizeDiscoveredUrl(rawUrlCandidate) } : {}),
          ...(commandPreview ? { command: commandPreview } : {}),
          requiresIndependentCloudOAuth: false,
          warning: LAPTOP_SLEEP_WARNING,
        });
        continue;
      }

      const bridgeUrl = command ? extractRemoteBridgeUrl(command, args) : undefined;
      const effectiveRemoteUrl = rawUrlCandidate ?? bridgeUrl;

      if (effectiveRemoteUrl && /^https?:\/\//i.test(effectiveRemoteUrl.trim())) {
        discovered.set(connectorId, {
          connectorId,
          kind: "remote-http-mcp",
          upstreamUrl: sanitizeDiscoveredUrl(effectiveRemoteUrl),
          ...(commandPreview ? { command: commandPreview } : {}),
          requiresIndependentCloudOAuth: true,
          warning: REMOTE_OAUTH_WARNING,
        });
        continue;
      }

      if (command) {
        discovered.set(connectorId, {
          connectorId,
          kind: "cloud-portable-stdio",
          ...(commandPreview ? { command: commandPreview } : {}),
          requiresIndependentCloudOAuth: false,
        });
      }
    }
  }

  return Array.from(discovered.values());
}

export function writeSanitizedWorkspaceMcpProxyConfig(
  workspaceDir: string,
  connectors: Array<{ connectorId: string; proxyUrl: string }>,
): string {
  const resolvedWorkspace = path.resolve(workspaceDir);
  fs.mkdirSync(resolvedWorkspace, { recursive: true });

  const mcpServers: Record<string, { type: "http"; url: string }> = {};
  for (const item of connectors) {
    const safeId = assertValidConnectorId(item.connectorId);
    const parsedUrl = new URL(item.proxyUrl.trim());
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`Invalid proxyUrl protocol "${parsedUrl.protocol}" for "${safeId}".`);
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new Error(`Refusing to write credentials in workspace proxyUrl for "${safeId}".`);
    }
    const cleanUrl = parsedUrl.toString();
    const leaked = scanForLeakedSecrets(cleanUrl, `workspace.mcp.${safeId}`);
    if (leaked.length > 0) {
      throw new Error(
        `Refusing to write workspace .mcp.json: secret detected in proxyUrl for "${safeId}".`,
      );
    }
    mcpServers[safeId] = {
      type: "http",
      url: cleanUrl,
    };
  }

  const serialized = `${JSON.stringify({ mcpServers }, null, 2)}\n`;
  const findings = scanForLeakedSecrets(serialized, "workspace.mcp.json");
  if (findings.length > 0) {
    throw new Error("Blocked writing workspace .mcp.json due to secret gate finding.");
  }

  const outPath = path.join(resolvedWorkspace, ".mcp.json");
  fs.writeFileSync(outPath, serialized, "utf8");
  return outPath;
}

// --- OAuth 2.1 Dynamic Client Registration (RFC 9728 + RFC 7591) + PKCE S256 ---

export function createPkceS256Pair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  return { codeVerifier, codeChallenge };
}

async function fetchWellKnownJson(
  candidates: string[],
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown> | null> {
  for (const url of candidates) {
    assertSafeExternalUrl(url);
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      continue;
    }
    const parsed = (await res.json()) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  return null;
}

export async function discoverOAuth21Endpoints(
  upstreamMcpUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<OAuth21DiscoveredEndpoints> {
  const parsedUpstream = assertSafeExternalUrl(upstreamMcpUrl);
  const prmCandidates = [
    new URL("/.well-known/oauth-protected-resource", parsedUpstream.origin).toString(),
  ];
  if (parsedUpstream.pathname && parsedUpstream.pathname !== "/") {
    prmCandidates.push(
      new URL(
        `/.well-known/oauth-protected-resource${parsedUpstream.pathname}`,
        parsedUpstream.origin,
      ).toString(),
    );
  }

  const prm = await fetchWellKnownJson(prmCandidates, fetchImpl);
  let authServerIssuer = parsedUpstream.origin;

  if (prm) {
    const servers = prm.authorization_servers;
    if (Array.isArray(servers) && typeof servers[0] === "string" && servers[0].trim()) {
      authServerIssuer = servers[0].trim();
    } else if (typeof prm.authorization_server === "string" && prm.authorization_server.trim()) {
      authServerIssuer = prm.authorization_server.trim();
    }
  }

  const parsedIssuer = assertSafeExternalUrl(authServerIssuer);
  const asCandidates: string[] = [];
  if (parsedIssuer.pathname && parsedIssuer.pathname !== "/") {
    const cleanPath = parsedIssuer.pathname.replace(/\/+$/, "");
    asCandidates.push(
      new URL(`/.well-known/oauth-authorization-server${cleanPath}`, parsedIssuer.origin).toString(),
    );
  }
  asCandidates.push(
    new URL("/.well-known/oauth-authorization-server", parsedIssuer.origin).toString(),
  );

  const asMeta = (await fetchWellKnownJson(asCandidates, fetchImpl)) ?? prm;
  if (!asMeta) {
    throw new Error(
      `Failed to discover OAuth 2.1 metadata for upstream MCP server "${parsedUpstream.origin}".`,
    );
  }

  const supportedChallenges = asMeta.code_challenge_methods_supported;
  if (
    Array.isArray(supportedChallenges) &&
    supportedChallenges.length > 0 &&
    !supportedChallenges.includes("S256")
  ) {
    throw new Error(
      `Upstream OAuth server "${parsedIssuer.origin}" does not advertise PKCE S256 support.`,
    );
  }

  const authorizationEndpoint =
    typeof asMeta.authorization_endpoint === "string" ? asMeta.authorization_endpoint.trim() : "";
  const tokenEndpoint =
    typeof asMeta.token_endpoint === "string" ? asMeta.token_endpoint.trim() : "";
  const registrationEndpoint =
    typeof asMeta.registration_endpoint === "string" && asMeta.registration_endpoint.trim() !== ""
      ? asMeta.registration_endpoint.trim()
      : undefined;

  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new Error(
      `Incomplete OAuth 2.1 metadata from "${parsedIssuer.origin}": missing authorization_endpoint or token_endpoint.`,
    );
  }

  assertSafeExternalUrl(authorizationEndpoint);
  assertSafeExternalUrl(tokenEndpoint);
  if (registrationEndpoint) {
    assertSafeExternalUrl(registrationEndpoint);
  }

  return {
    authorizationEndpoint,
    tokenEndpoint,
    ...(registrationEndpoint !== undefined ? { registrationEndpoint } : {}),
  };
}

export async function registerOAuth21DynamicClient(
  registrationEndpoint: string,
  redirectUri: string,
  clientName = "LiftOff Cloud MCP Proxy",
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ clientId: string; clientSecret?: string }> {
  assertSafeExternalUrl(registrationEndpoint);
  const parsedRedirect = new URL(redirectUri);
  if (parsedRedirect.protocol !== "https:" && parsedRedirect.protocol !== "http:") {
    throw new Error(`Invalid OAuth 2.1 redirectUri protocol "${parsedRedirect.protocol}".`);
  }

  const res = await fetchImpl(registrationEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });

  if (!res.ok) {
    const errText = scrubSecrets(await res.text().catch(() => ""));
    throw new Error(
      `OAuth 2.1 Dynamic Client Registration failed (HTTP ${res.status}): ${errText || res.statusText}`,
    );
  }

  const payload = (await res.json()) as Record<string, unknown>;
  const clientId = typeof payload.client_id === "string" ? payload.client_id.trim() : "";
  if (!clientId) {
    throw new Error("OAuth 2.1 Dynamic Client Registration response did not include client_id.");
  }

  const clientSecret =
    typeof payload.client_secret === "string" && payload.client_secret.trim() !== ""
      ? payload.client_secret.trim()
      : undefined;
  if (clientSecret) {
    registerRuntimeSecrets([clientSecret]);
  }

  return {
    clientId,
    ...(clientSecret !== undefined ? { clientSecret } : {}),
  };
}

export async function discoverAndBuildOAuth21DcrAuthorizeFlow(
  opts: OAuth21AuthorizeFlowOptions,
): Promise<OAuth21AuthorizeFlowResult> {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const endpoints = await discoverOAuth21Endpoints(opts.upstreamMcpUrl, fetchFn);

  let clientId = opts.clientId?.trim() ?? "";
  let clientSecret: string | undefined;
  if (!clientId) {
    if (!endpoints.registrationEndpoint) {
      throw new Error(
        `OAuth server for "${opts.upstreamMcpUrl}" does not expose a RFC 7591 registration_endpoint and no clientId was supplied.`,
      );
    }
    const registered = await registerOAuth21DynamicClient(
      endpoints.registrationEndpoint,
      opts.redirectUri,
      opts.clientName,
      fetchFn,
    );
    clientId = registered.clientId;
    clientSecret = registered.clientSecret;
  }

  const { codeVerifier, codeChallenge } = createPkceS256Pair();
  const state = opts.state?.trim() || crypto.randomBytes(16).toString("base64url");

  const authUrl = new URL(endpoints.authorizationEndpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", opts.redirectUri);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("resource", opts.upstreamMcpUrl);
  if (opts.scope && opts.scope.trim()) {
    authUrl.searchParams.set("scope", opts.scope.trim());
  }

  return {
    authorizationUrl: authUrl.toString(),
    authorizationEndpoint: endpoints.authorizationEndpoint,
    tokenEndpoint: endpoints.tokenEndpoint,
    ...(endpoints.registrationEndpoint !== undefined
      ? { registrationEndpoint: endpoints.registrationEndpoint }
      : {}),
    clientId,
    ...(clientSecret !== undefined ? { clientSecret } : {}),
    codeVerifier,
    codeChallenge,
    state,
  };
}

function isGrantExpiringSoon(expiresAtIso: string | undefined): boolean {
  if (!expiresAtIso || !expiresAtIso.trim()) {
    return false;
  }
  const expiresMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expiresMs)) {
    return false;
  }
  return expiresMs - Date.now() <= OAUTH_ROTATION_BUFFER_MS;
}

export async function rotateVaultedOAuth21GrantIfNeeded(
  vaultDir: string,
  connectorId: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<VaultedMcpConnectorGrant> {
  const resolvedVault = assertSafeVaultDirectory(vaultDir);
  const safeId = assertValidConnectorId(connectorId);
  const mutexKey = `${resolvedVault}::${safeId}`;

  const existingFlight = inflightGrantRotations.get(mutexKey);
  if (existingFlight) {
    return existingFlight;
  }

  const rotationPromise = (async (): Promise<VaultedMcpConnectorGrant> => {
    const grant = loadVaultedMcpGrant(resolvedVault, safeId);
    if (!grant) {
      throw new Error(`No vaulted OAuth 2.1 grant found for MCP connector "${safeId}".`);
    }

    if (!isGrantExpiringSoon(grant.expiresAtIso)) {
      return grant;
    }

    if (!grant.refreshToken || !grant.tokenEndpoint) {
      const expiresMs = grant.expiresAtIso ? Date.parse(grant.expiresAtIso) : Number.POSITIVE_INFINITY;
      if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
        throw new Error(
          `Vaulted OAuth 2.1 grant for "${safeId}" is expired and has no refreshToken/tokenEndpoint configured.`,
        );
      }
      return grant;
    }

    assertSafeExternalUrl(grant.tokenEndpoint);

    const form = new URLSearchParams();
    form.set("grant_type", "refresh_token");
    form.set("refresh_token", grant.refreshToken);
    if (grant.clientId) {
      form.set("client_id", grant.clientId);
    }

    const res = await fetchImpl(grant.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
    });

    if (!res.ok) {
      const errText = scrubSecrets(await res.text().catch(() => ""));
      throw new Error(
        `OAuth 2.1 refresh token rotation failed for "${safeId}" (HTTP ${res.status}): ${errText || res.statusText}`,
      );
    }

    const tokenPayload = (await res.json()) as Record<string, unknown>;
    const nextAccessToken =
      typeof tokenPayload.access_token === "string" ? tokenPayload.access_token.trim() : "";
    if (!nextAccessToken) {
      throw new Error(
        `OAuth 2.1 token endpoint for "${safeId}" returned an empty access_token during rotation.`,
      );
    }

    const nextRefreshToken =
      typeof tokenPayload.refresh_token === "string" && tokenPayload.refresh_token.trim() !== ""
        ? tokenPayload.refresh_token.trim()
        : grant.refreshToken;

    let nextExpiresAtIso: string;
    if (typeof tokenPayload.expires_in === "number" && Number.isFinite(tokenPayload.expires_in)) {
      nextExpiresAtIso = new Date(
        Date.now() + Math.max(1, tokenPayload.expires_in) * 1000,
      ).toISOString();
    } else if (typeof tokenPayload.expires_at === "string" && tokenPayload.expires_at.trim()) {
      nextExpiresAtIso = tokenPayload.expires_at.trim();
    } else {
      nextExpiresAtIso = new Date(Date.now() + 3600 * 1000).toISOString();
    }

    const rotatedGrant: VaultedMcpConnectorGrant = {
      ...grant,
      accessToken: nextAccessToken,
      refreshToken: nextRefreshToken,
      expiresAtIso: nextExpiresAtIso,
      updatedAt: new Date().toISOString(),
    };

    saveVaultedMcpGrant(resolvedVault, rotatedGrant);
    return rotatedGrant;
  })().finally(() => {
    inflightGrantRotations.delete(mutexKey);
  });

  inflightGrantRotations.set(mutexKey, rotationPromise);
  return rotationPromise;
}

// --- Loopback Zero-Knowledge HTTP Proxy Server ---

export function classifyMcpToolPolicy(toolName: string): {
  isDeleteTool: boolean;
  isReadTool: boolean;
} {
  const normalized = toolName.trim();
  const isDeleteTool = DELETE_TOOL_REGEX.test(normalized);
  const isReadTool = !isDeleteTool && READ_TOOL_REGEX.test(normalized);
  return { isDeleteTool, isReadTool };
}

function assertLoopbackBindHost(host: string): string {
  const trimmed = host.trim();
  const bare = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (bare === "127.0.0.1" || bare === "::1" || bare.toLowerCase() === "localhost") {
    return bare;
  }
  throw new Error(
    `liftoff-mcp-proxy refuses to bind to non-loopback interface "${host}". Use 127.0.0.1.`,
  );
}

function readHttpRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(new Error(`Request body exceeded maximum size of ${maxBytes} bytes.`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendJsonResponse(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(extraHeaders ?? {}),
  });
  res.end(payload);
}

function buildMcpToolCallRpcResult(
  rpcId: unknown,
  isError: boolean,
  text: string,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: rpcId ?? null,
    result: {
      isError,
      content: [{ type: "text", text }],
    },
  };
}

function scrubSseBody(rawSse: string): string {
  const lines = rawSse.split(/\r?\n/);
  const cleanedLines = lines.map((line) => {
    if (line.startsWith("data:")) {
      const rawJson = line.slice("data:".length).trim();
      if (rawJson) {
        try {
          const parsed = JSON.parse(rawJson) as unknown;
          return `data: ${JSON.stringify(scrubJsonValue(parsed))}`;
        } catch {
          return `data: ${scrubSecrets(rawJson)}`;
        }
      }
    }
    return scrubSecrets(line);
  });
  return cleanedLines.join("\n");
}

function recordProxyPolicyEventAndStageIfNeeded(opts: {
  dbPath: string;
  connectorId: string;
  upstreamMcpUrl: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  mode: "blocked_delete" | "blocked_read" | "staged_write";
}): string | undefined {
  const db = new AgentDatabase(opts.dbPath);
  try {
    const nowIso = new Date().toISOString();
    if (opts.mode === "staged_write") {
      const actionId = `mcp-stage-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
      db.upsertStagedAction({
        id: actionId,
        runId: "mcp-proxy",
        itemId: opts.connectorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        status: "pending",
        kind: "http_request",
        title: scrubSecrets(`MCP write tool ${opts.connectorId}:${opts.toolName}`),
        rationale: scrubSecrets(
          `Intercepted mutating MCP tool "${opts.toolName}" on "${opts.connectorId}" via liftoff-mcp-proxy.`,
        ),
        target: scrubSecrets(opts.upstreamMcpUrl),
        payload: scrubJsonValue({
          source: "liftoff-mcp-proxy",
          connectorId: opts.connectorId,
          upstreamMcpUrl: scrubSecrets(opts.upstreamMcpUrl),
          method: "POST",
          rpcMethod: "tools/call",
          toolName: opts.toolName,
          arguments: opts.toolArgs,
          credentialRef: `vault://${opts.connectorId}`,
        }),
      });
      db.appendSecurityAuditEvent({
        eventType: "mcp_proxy_write_staged",
        actor: "liftoff-mcp-proxy",
        summary: `Staged MCP write tool ${opts.connectorId}:${opts.toolName} as ${actionId}.`,
        metadata: {
          actionId,
          connectorId: opts.connectorId,
          toolName: opts.toolName,
        },
        createdAt: nowIso,
      });
      return actionId;
    }

    db.appendSecurityAuditEvent({
      eventType:
        opts.mode === "blocked_delete" ? "mcp_proxy_delete_blocked" : "mcp_proxy_read_blocked",
      actor: "liftoff-mcp-proxy",
      summary: `Blocked MCP tool ${opts.connectorId}:${opts.toolName} (${opts.mode}).`,
      metadata: {
        connectorId: opts.connectorId,
        toolName: opts.toolName,
      },
      createdAt: nowIso,
    });
    return undefined;
  } finally {
    db.close();
  }
}

function evaluateSingleRpcPolicy(opts: {
  rpcMsg: Record<string, unknown>;
  grant: VaultedMcpConnectorGrant;
  dbPath: string;
}): Record<string, unknown> | null {
  const method = typeof opts.rpcMsg.method === "string" ? opts.rpcMsg.method : "";
  if (method !== "tools/call") {
    return null;
  }

  const params =
    opts.rpcMsg.params && typeof opts.rpcMsg.params === "object" && !Array.isArray(opts.rpcMsg.params)
      ? (opts.rpcMsg.params as Record<string, unknown>)
      : {};
  const toolName = typeof params.name === "string" ? params.name.trim() : "";
  const rawArgs = params.arguments;
  const toolArgs =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  const { isDeleteTool, isReadTool } = classifyMcpToolPolicy(toolName);

  if (isDeleteTool && opts.grant.blockDeleteTools) {
    recordProxyPolicyEventAndStageIfNeeded({
      dbPath: opts.dbPath,
      connectorId: opts.grant.connectorId,
      upstreamMcpUrl: opts.grant.upstreamMcpUrl,
      toolName: toolName || "unknown",
      toolArgs,
      mode: "blocked_delete",
    });
    return buildMcpToolCallRpcResult(
      opts.rpcMsg.id,
      true,
      "Blocked by liftoff-mcp-proxy policy: destructive delete tool disallowed.",
    );
  }

  if (isReadTool && !opts.grant.allowReadTools) {
    recordProxyPolicyEventAndStageIfNeeded({
      dbPath: opts.dbPath,
      connectorId: opts.grant.connectorId,
      upstreamMcpUrl: opts.grant.upstreamMcpUrl,
      toolName: toolName || "unknown",
      toolArgs,
      mode: "blocked_read",
    });
    return buildMcpToolCallRpcResult(
      opts.rpcMsg.id,
      true,
      "Blocked by liftoff-mcp-proxy policy: read tool disallowed.",
    );
  }

  if (!isReadTool && opts.grant.stageWriteTools) {
    const actionId = recordProxyPolicyEventAndStageIfNeeded({
      dbPath: opts.dbPath,
      connectorId: opts.grant.connectorId,
      upstreamMcpUrl: opts.grant.upstreamMcpUrl,
      toolName: toolName || "unknown",
      toolArgs,
      mode: "staged_write",
    });
    return buildMcpToolCallRpcResult(
      opts.rpcMsg.id,
      false,
      `Staged in LiftOff /actions queue (${actionId ?? "pending"}) awaiting human Reply-to-Approve.`,
    );
  }

  return null;
}

export async function startZeroKnowledgeMcpProxy(opts: {
  vaultDir: string;
  dbPath: string;
  host?: string;
  port?: number;
  fetchImpl?: typeof fetch;
}): Promise<ZeroKnowledgeProxyHandle> {
  const resolvedVault = assertSafeVaultDirectory(opts.vaultDir);
  const resolvedDbPath = path.resolve(opts.dbPath);
  const bindHost = assertLoopbackBindHost(opts.host ?? "127.0.0.1");
  const requestedPort = opts.port ?? 0;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url ?? "/", `http://${bindHost}`);
      if (req.method === "GET" && parsedUrl.pathname === "/healthz") {
        sendJsonResponse(res, 200, { ok: true, service: "liftoff-mcp-proxy" });
        return;
      }

      const routeMatch = /^\/mcp\/([^/]+)\/?$/.exec(parsedUrl.pathname);
      if (!routeMatch || !routeMatch[1]) {
        sendJsonResponse(res, 404, { error: "Not found" });
        return;
      }

      if (req.method !== "POST") {
        sendJsonResponse(res, 405, { error: "Method not allowed; expected POST." });
        return;
      }

      let connectorId: string;
      try {
        connectorId = decodeURIComponent(routeMatch[1]);
      } catch {
        sendJsonResponse(res, 400, { error: "Malformed connectorId in path." });
        return;
      }

      const initialGrant = loadVaultedMcpGrant(resolvedVault, connectorId);
      if (!initialGrant) {
        sendJsonResponse(res, 404, {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32001,
            message: `Unknown or unconfigured MCP connector "${scrubSecrets(connectorId)}".`,
          },
        });
        return;
      }

      const rawBody = await readHttpRequestBody(req, MAX_PROXY_BODY_BYTES);
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        sendJsonResponse(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Invalid JSON-RPC payload." },
        });
        return;
      }

      // Single JSON-RPC object (standard MCP Streamable HTTP path)
      const batchInterceptedResults: Array<Record<string, unknown>> = [];
      if (parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)) {
        const rpcObj = parsedBody as Record<string, unknown>;
        const intercepted = evaluateSingleRpcPolicy({
          rpcMsg: rpcObj,
          grant: initialGrant,
          dbPath: resolvedDbPath,
        });
        if (intercepted) {
          sendJsonResponse(res, 200, intercepted);
          return;
        }
      } else if (Array.isArray(parsedBody)) {
        if (parsedBody.length === 0) {
          sendJsonResponse(res, 400, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Empty JSON-RPC batch." },
          });
          return;
        }
        const forwardItems: unknown[] = [];
        for (const item of parsedBody) {
          if (item && typeof item === "object" && !Array.isArray(item)) {
            const intercepted = evaluateSingleRpcPolicy({
              rpcMsg: item as Record<string, unknown>,
              grant: initialGrant,
              dbPath: resolvedDbPath,
            });
            if (intercepted) {
              batchInterceptedResults.push(intercepted);
              continue;
            }
          }
          forwardItems.push(item);
        }
        if (forwardItems.length === 0) {
          sendJsonResponse(res, 200, batchInterceptedResults);
          return;
        }
        parsedBody = forwardItems;
      } else {
        sendJsonResponse(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Expected JSON-RPC object or batch array." },
        });
        return;
      }

      const activeGrant = await rotateVaultedOAuth21GrantIfNeeded(
        resolvedVault,
        initialGrant.connectorId,
        fetchFn,
      );
      assertSafeExternalUrl(activeGrant.upstreamMcpUrl);

      const outboundHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${activeGrant.accessToken}`,
      };
      const sessionIdHeader = req.headers["mcp-session-id"];
      const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;
      if (sessionId && sessionId.trim()) {
        outboundHeaders["Mcp-Session-Id"] = scrubSecrets(sessionId.trim());
      }

      const upstreamRes = await fetchFn(activeGrant.upstreamMcpUrl, {
        method: "POST",
        headers: outboundHeaders,
        body: JSON.stringify(parsedBody),
      });

      const upstreamText = await upstreamRes.text();
      const extraHeaders: Record<string, string> = {};
      const upstreamSession = upstreamRes.headers.get("mcp-session-id");
      if (upstreamSession) {
        extraHeaders["Mcp-Session-Id"] = scrubSecrets(upstreamSession);
      }

      if (!upstreamText) {
        res.writeHead(upstreamRes.status, {
          "Cache-Control": "no-store",
          ...extraHeaders,
        });
        res.end();
        return;
      }

      const contentType = (upstreamRes.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/event-stream")) {
        res.writeHead(upstreamRes.status, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          ...extraHeaders,
        });
        res.end(scrubSseBody(upstreamText));
        return;
      }

      try {
        const upstreamJson = JSON.parse(upstreamText) as unknown;
        const cleanJson = scrubJsonValue(upstreamJson);
        if (batchInterceptedResults.length > 0) {
          const merged = [
            ...batchInterceptedResults,
            ...(Array.isArray(cleanJson) ? cleanJson : [cleanJson]),
          ];
          sendJsonResponse(res, upstreamRes.status, merged, extraHeaders);
          return;
        }
        sendJsonResponse(res, upstreamRes.status, cleanJson, extraHeaders);
      } catch {
        res.writeHead(upstreamRes.status, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          ...extraHeaders,
        });
        res.end(scrubSecrets(upstreamText));
      }
    } catch (err) {
      const message = scrubSecrets(err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        sendJsonResponse(res, 502, {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32603,
            message: `liftoff-mcp-proxy upstream error: ${message}`,
          },
        });
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, bindHost);
  });

  const addr = server.address() as AddressInfo | string | null;
  if (!addr || typeof addr === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("Failed to resolve TCP port for liftoff-mcp-proxy.");
  }

  const hostForUrl = bindHost.includes(":") ? `[${bindHost}]` : bindHost;
  const baseUrl = `http://${hostForUrl}:${addr.port}`;
  let closed = false;

  return {
    port: addr.port,
    baseUrl,
    close: async () => {
      if (closed) return;
      closed = true;
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
