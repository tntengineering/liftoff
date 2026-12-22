import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { registerRuntimeSecrets, scrubSecrets } from "../security/redact.ts";
import {
  generatePkcePair,
  OAUTH_PROVIDERS,
  type OAuthProviderId,
} from "./oauth-connect.ts";
import { applyStarterRecipe, STARTER_RECIPES } from "./recipes.ts";

const DEFAULT_LIFTOFF_REPO_URL = "https://github.com/tntengineering/liftoff";
const DELEGATED_OAUTH_SESSION_TTL_MS = 10 * 60 * 1000;

export const DCR_CAPABLE_MCP_PROVIDERS = [
  "canva",
  "linear",
  "notion",
  "cloudflare",
  "hubspot-mcp",
  "stripe",
] as const;

export type DcrCapableMcpProvider = (typeof DCR_CAPABLE_MCP_PROVIDERS)[number];

const DCR_AUTHORIZE_ENDPOINTS: Readonly<Record<DcrCapableMcpProvider, string>> = {
  canva: "https://mcp.canva.com/authorize",
  linear: "https://mcp.linear.app/authorize",
  notion: "https://mcp.notion.com/authorize",
  cloudflare: "https://mcp.cloudflare.com/authorize",
  "hubspot-mcp": "https://mcp.hubspot.com/authorize",
  stripe: "https://mcp.stripe.com/authorize",
};

const EXTRA_BYO_AUTHORIZE_ENDPOINTS: Readonly<Record<string, string>> = {
  "google-ads": "https://accounts.google.com/o/oauth2/v2/auth",
  ga4: "https://accounts.google.com/o/oauth2/v2/auth",
  "meta-ads": "https://www.facebook.com/v19.0/dialog/oauth",
};

export interface OnlineAiConnectorGuide {
  platform:
    | "claude-web"
    | "chatgpt"
    | "grok"
    | "meta-muse"
    | "devin-and-copilot"
    | "gemini-and-openbot";
  label: string;
  transport: "streamable-http-mcp" | "openapi-3.1";
  endpoint: string;
  steps: string[];
}

export interface CloudBrowserLauncher {
  cloud:
    | "gcp"
    | "cloudflare"
    | "aws"
    | "azure"
    | "digitalocean"
    | "linode"
    | "fly"
    | "hetzner"
    | "ssh"
    | "docker"
    | "render"
    | "railway"
    | "codespaces";
  label: string;
  buttonLabel: string;
  launchUrl: string;
  secondaryBrowserShellUrl?: string;
  freeTierDefault: boolean;
  monthlyUsdSummary: string;
  manifestPath?: string;
}

export interface BrowserLaunchBundle {
  repoUrl: string;
  cloudRunDeployUrl: string;
  cloudShellUrl: string;
  codespacesUrl: string;
  cloudBrowserLaunchers: CloudBrowserLauncher[];
  claudeWebConnectorSteps: string[];
  onlineAiConnectorGuides: OnlineAiConnectorGuide[];
  remoteMcpEndpointExample: string;
}

export interface DelegatedOAuthStartResult {
  mode: "delegated-broker" | "oauth21-dcr" | "byo-oauth";
  authorizeUrl: string;
  state: string;
  codeVerifier: string;
  expiresAt: string;
  zeroClientIdSetup: boolean;
}

export interface AutopilotConfigResult {
  agentSlug: string;
  recipeId: string;
  configPath: string;
  enabledDefaults: {
    deltaCursorSkips: boolean;
    tokenSaverMode: "lite";
    quietHours: string;
    autoBacktestOnLearn: boolean;
    twoModelConsensus: boolean;
    zeroKnowledgeMcpProxy: boolean;
    streamableHttpMcp: boolean;
  };
  visibleSteps: [string, string, string];
}

function normalizeGitHubSlug(repoUrl: string): string | undefined {
  try {
    const parsed = new URL(repoUrl);
    if (parsed.hostname.toLowerCase() !== "github.com") {
      return undefined;
    }
    const cleanPath = parsed.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`;
    }
  } catch {
    // Fall back to generic Codespaces URL builder below
  }
  return undefined;
}

function resolveRemoteMcpEndpoint(publicBaseUrl?: string): string {
  const trimmed = publicBaseUrl?.trim().replace(/\/+$/, "") ?? "";
  if (!trimmed) {
    return "https://<your-agent-host>/mcp";
  }
  if (trimmed.endsWith("/mcp")) {
    return trimmed;
  }
  return `${trimmed}/mcp`;
}

/**
 * Builds Day-0 zero-terminal launch links (Google Cloud Shell 1-click interactive tutorial,
 * GitHub Codespaces quickstart, and 3-step `claude.ai -> Settings -> Connectors` instructions).
 */
export function buildZeroTerminalLaunchBundle(opts?: {
  repoUrl?: string;
  recipeId?: string;
  blueprintId?: string;
  publicBaseUrl?: string;
}): BrowserLaunchBundle {
  const repoUrl = (opts?.repoUrl?.trim() || DEFAULT_LIFTOFF_REPO_URL).replace(/\/+$/, "");

  const cloudShell = new URL("https://shell.cloud.google.com/cloudshell/editor");
  cloudShell.searchParams.set("cloudshell_git_repo", repoUrl);
  cloudShell.searchParams.set("cloudshell_tutorial", "CLOUD_SHELL_TUTORIAL.md");
  cloudShell.searchParams.set("cloudshell_workspace", ".");

  const ghSlug = normalizeGitHubSlug(repoUrl) ?? "tntengineering/liftoff";
  const codespacesUrl = normalizeGitHubSlug(repoUrl)
    ? `https://codespaces.new/${ghSlug}?quickstart=1`
    : `https://github.com/codespaces/new?repo=${encodeURIComponent(repoUrl)}&quickstart=1`;

  const templateBase =
    ghSlug.toLowerCase() === "tntengineering/liftoff"
      ? "https://tntengineering.github.io/liftoff"
      : `https://raw.githubusercontent.com/${ghSlug}/main`;
  const cloudRunDeployUrl = `https://deploy.cloud.run/?git_repo=${encodeURIComponent(repoUrl)}`;
  const cloudflareDeployUrl = `https://deploy.workers.cloudflare.com/?url=${encodeURIComponent(repoUrl)}`;
  const awsCfnUrl = `https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?stackName=liftoff-agent&templateURL=${encodeURIComponent(`${templateBase}/deploy/aws-lightsail.cfn.yaml`)}`;
  const azureArmUrl = `https://portal.azure.com/#create/Microsoft.Template/uri/${encodeURIComponent(`${templateBase}/deploy/azuredeploy.json`)}`;
  const digitalOceanAppUrl = `https://cloud.digitalocean.com/apps/new?repo=${encodeURIComponent(`${repoUrl}/tree/main`)}`;
  const flyLaunchUrl = `https://fly.io/launch?repo=${encodeURIComponent(repoUrl)}`;
  const renderDeployUrl = `https://render.com/deploy?repo=${encodeURIComponent(repoUrl)}`;
  const railwayDeployUrl = `https://railway.com/new/github/${ghSlug}`;

  const cloudBrowserLaunchers: CloudBrowserLauncher[] = [
    {
      cloud: "gcp",
      label: "Google Cloud (Cloud Run / e2-micro)",
      buttonLabel: "1-click browser deploy",
      launchUrl: cloudRunDeployUrl,
      secondaryBrowserShellUrl: cloudShell.toString(),
      freeTierDefault: false,
      monthlyUsdSummary: "Cloud Run bills by usage. The default VM public IPv4 adds about $3.65/month before credits.",
      manifestPath: "app.json",
    },
    {
      cloud: "cloudflare",
      label: "Cloudflare (Workers / Containers + R2)",
      buttonLabel: "1-click browser deploy",
      launchUrl: cloudflareDeployUrl,
      freeTierDefault: false,
      monthlyUsdSummary: "Containers require Workers Paid at $5/month per account plus usage.",
      manifestPath: "deploy/provision-cloudflare.sh",
    },
    {
      cloud: "aws",
      label: "AWS Lightsail (CloudFormation Quick-Create)",
      buttonLabel: "1-click browser deploy",
      launchUrl: awsCfnUrl,
      secondaryBrowserShellUrl: "https://console.aws.amazon.com/cloudshell/home",
      freeTierDefault: false,
      monthlyUsdSummary: "1 GB Linux with public IPv4 costs $7/month before credits and extra usage.",
      manifestPath: "deploy/aws-lightsail.cfn.yaml",
    },
    {
      cloud: "azure",
      label: "Microsoft Azure (ARM Custom Deployment)",
      buttonLabel: "1-click browser deploy",
      launchUrl: azureArmUrl,
      secondaryBrowserShellUrl: "https://shell.azure.com",
      freeTierDefault: false,
      monthlyUsdSummary: "Check regional compute, disk and network pricing before deploying.",
      manifestPath: "deploy/azuredeploy.json",
    },
    {
      cloud: "digitalocean",
      label: "DigitalOcean App Platform",
      buttonLabel: "1-click browser deploy",
      launchUrl: digitalOceanAppUrl,
      freeTierDefault: false,
      monthlyUsdSummary: "$5.00-$6.00/mo App Platform container or Basic Droplet",
      manifestPath: ".do/deploy.template.yaml",
    },
    {
      cloud: "linode",
      label: "Linode (Akamai Cloud Manager)",
      buttonLabel: "Open Cloud Manager",
      launchUrl: "https://cloud.linode.com/linodes/create",
      freeTierDefault: false,
      monthlyUsdSummary: "$5.00/mo Nanode 1 GB Ubuntu 24.04",
      manifestPath: "deploy/provision-linode.sh",
    },
    {
      cloud: "fly",
      label: "Fly.io Browser Launch",
      buttonLabel: "1-click browser deploy",
      launchUrl: flyLaunchUrl,
      freeTierDefault: false,
      monthlyUsdSummary: "~$3.19/mo shared-cpu-1x Fly Machine",
      manifestPath: "Dockerfile",
    },
    {
      cloud: "hetzner",
      label: "Hetzner Cloud Console",
      buttonLabel: "Open Cloud Console",
      launchUrl: "https://console.hetzner.cloud/",
      freeTierDefault: false,
      monthlyUsdSummary: "~$4.50/mo CX22 (4 GB RAM, fits 3B-4B open models)",
      manifestPath: "deploy/provision-hetzner.sh",
    },
    {
      cloud: "ssh",
      label: "Oracle Cloud Always-Free ARM / SSH VPS",
      buttonLabel: "Open OCI Console",
      launchUrl: "https://cloud.oracle.com/compute/instances/create",
      freeTierDefault: true,
      monthlyUsdSummary: "$0.00/mo Always-Free Ampere A1 (up to 24 GB RAM)",
      manifestPath: "deploy/provision-ssh.sh",
    },
    {
      cloud: "docker",
      label: "Render / Railway / Docker Container",
      buttonLabel: "1-click browser deploy",
      launchUrl: renderDeployUrl,
      secondaryBrowserShellUrl: railwayDeployUrl,
      freeTierDefault: true,
      monthlyUsdSummary: "$0.00/mo Render Free Docker Blueprint or existing container host",
      manifestPath: "render.yaml",
    },
    {
      cloud: "render",
      label: "Render Free Docker Blueprint",
      buttonLabel: "1-click browser deploy",
      launchUrl: renderDeployUrl,
      freeTierDefault: true,
      monthlyUsdSummary: "$0.00/mo Render Free Docker web service",
      manifestPath: "render.yaml",
    },
    {
      cloud: "railway",
      label: "Railway Docker Template",
      buttonLabel: "1-click browser deploy",
      launchUrl: railwayDeployUrl,
      freeTierDefault: false,
      monthlyUsdSummary: "Usage-based Railway Docker service (/healthz monitored)",
      manifestPath: "railway.json",
    },
    {
      cloud: "codespaces",
      label: "GitHub Codespaces Browser VM",
      buttonLabel: "Open in Codespaces",
      launchUrl: codespacesUrl,
      freeTierDefault: true,
      monthlyUsdSummary: "$0.00/mo (60 free core-hours/month on GitHub Free)",
    },
  ];

  const remoteMcpEndpointExample = resolveRemoteMcpEndpoint(opts?.publicBaseUrl);
  const presetName = opts?.blueprintId?.trim() || opts?.recipeId?.trim() || "";
  const presetDetail = presetName ? ` (${presetName})` : "";

  const openApiEndpointExample = remoteMcpEndpointExample.replace(/\/mcp$/, "/openapi.json");
  const claudeWebConnectorSteps: string[] = [
    `1. Launch your agent${presetDetail} with any 1-click cloud button (Cloud Run, Cloudflare, AWS Lightsail, Azure ARM, Render, DigitalOcean, Fly.io, Cloud Shell, or Codespaces) and copy its HTTPS /mcp URL.`,
    "2. Open claude.ai -> Settings -> Connectors and click Add custom connector.",
    `3. Paste ${remoteMcpEndpointExample}, complete the browser sign-in prompt, and start chatting in claude.ai or the Claude mobile app.`,
  ];

  const onlineAiConnectorGuides: OnlineAiConnectorGuide[] = [
    {
      platform: "claude-web",
      label: "Claude Web & Mobile (claude.ai)",
      transport: "streamable-http-mcp",
      endpoint: remoteMcpEndpointExample,
      steps: claudeWebConnectorSteps,
    },
    {
      platform: "chatgpt",
      label: "ChatGPT Web & Custom GPT Actions",
      transport: "streamable-http-mcp",
      endpoint: remoteMcpEndpointExample,
      steps: [
        `ChatGPT Connectors (Streamable HTTP MCP): Settings -> Connectors -> Create -> paste ${remoteMcpEndpointExample}.`,
        `Custom GPT Actions (OpenAPI 3.1): Configure -> Actions -> Import from URL -> paste ${openApiEndpointExample}.`,
      ],
    },
    {
      platform: "grok",
      label: "xAI Grok Web & Grok Build CLI",
      transport: "streamable-http-mcp",
      endpoint: remoteMcpEndpointExample,
      steps: [
        `Grok Web: open grok.com/connectors -> New Connector -> Custom -> paste ${remoteMcpEndpointExample}.`,
        `Grok Build CLI: run 'grok mcp add liftoff --transport http --url ${remoteMcpEndpointExample}'.`,
      ],
    },
    {
      platform: "meta-muse",
      label: "Meta Muse App & Muse Code CLI",
      transport: "streamable-http-mcp",
      endpoint: remoteMcpEndpointExample,
      steps: [
        `Meta Muse Web / Mobile: open Settings -> Connectors -> Custom Connector -> paste ${remoteMcpEndpointExample}.`,
        `Muse Code CLI: add type 'streamable_http' with url '${remoteMcpEndpointExample}' in ~/.config/muse/settings.json.`,
      ],
    },
    {
      platform: "devin-and-copilot",
      label: "Devin, GitHub Copilot, Antigravity, Kiro & Droid",
      transport: "streamable-http-mcp",
      endpoint: remoteMcpEndpointExample,
      steps: [
        `Devin Web: open Settings -> MCP Marketplace -> Custom MCP -> paste ${remoteMcpEndpointExample} (transport: http).`,
        `GitHub Copilot, Antigravity (agy), Kiro, Factory Droid, Hermes, Pi, Prime & Qwen: run 'liftoff install-mcp' locally or attach ${remoteMcpEndpointExample}.`,
      ],
    },
    {
      platform: "gemini-and-openbot",
      label: "Google Gemini, Perplexity & OpenBot",
      transport: "streamable-http-mcp",
      endpoint: remoteMcpEndpointExample,
      steps: [
        `Attach ${remoteMcpEndpointExample} as an HTTP MCP server or run 'liftoff connect openbot --target <webhook>'.`,
      ],
    },
  ];

  return {
    repoUrl,
    cloudRunDeployUrl,
    cloudShellUrl: cloudShell.toString(),
    codespacesUrl,
    cloudBrowserLaunchers,
    claudeWebConnectorSteps,
    onlineAiConnectorGuides,
    remoteMcpEndpointExample,
  };
}

export function getCloudBrowserLauncher(
  cloudId: string,
  repoUrl?: string,
): CloudBrowserLauncher | undefined {
  const clean = cloudId.trim().toLowerCase();
  const aliases: Record<string, CloudBrowserLauncher["cloud"]> = {
    cf: "cloudflare",
    do: "digitalocean",
    lightsail: "aws",
    gce: "gcp",
    "cloud-run": "gcp",
  };
  const resolved = (aliases[clean] ?? clean) as CloudBrowserLauncher["cloud"];
  const bundle = buildZeroTerminalLaunchBundle({ repoUrl });
  return bundle.cloudBrowserLaunchers.find((item) => item.cloud === resolved);
}

function sanitizeProviderSlug(rawProvider: string): string {
  const clean = rawProvider.trim().toLowerCase();
  if (!clean || !/^[a-z0-9_-]+$/.test(clean)) {
    throw new Error(`Invalid OAuth provider identifier: "${rawProvider}".`);
  }
  return clean;
}

function validateCallbackUrl(rawCallbackUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawCallbackUrl.trim());
  } catch {
    throw new Error(`Invalid OAuth callbackUrl: "${rawCallbackUrl}".`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`OAuth callbackUrl must use https:// or http:// (got "${parsed.protocol}").`);
  }
  return parsed.toString();
}

function attachPkceQueryParams(
  targetUrl: URL,
  params: { callbackUrl: string; state: string; codeChallenge: string },
): URL {
  targetUrl.searchParams.set("response_type", "code");
  targetUrl.searchParams.set("redirect_uri", params.callbackUrl);
  targetUrl.searchParams.set("state", params.state);
  targetUrl.searchParams.set("code_challenge", params.codeChallenge);
  targetUrl.searchParams.set("code_challenge_method", "S256");
  return targetUrl;
}

/**
 * Starts a 1-click PKCE S256 OAuth flow without requiring non-technical users to register
 * developer OAuth apps (`CLIENT_ID` / `CLIENT_SECRET`) when using a Stateless Delegated OAuth
 * Broker or an OAuth 2.1 Dynamic Client Registration (DCR) MCP provider.
 */
export function buildDelegatedOAuthStart(opts: {
  provider: string;
  brokerBaseUrl?: string;
  callbackUrl: string;
}): DelegatedOAuthStartResult {
  const cleanProvider = sanitizeProviderSlug(opts.provider);
  const callbackUrl = validateCallbackUrl(opts.callbackUrl);
  const pkce = generatePkcePair();
  const expiresAt = new Date(Date.now() + DELEGATED_OAUTH_SESSION_TTL_MS).toISOString();

  const resolvedBroker = (
    opts.brokerBaseUrl ??
    process.env.LIFTOFF_OAUTH_BROKER_URL ??
    ""
  )
    .trim()
    .replace(/\/+$/, "");

  if (resolvedBroker) {
    const safeBrokerBase = assertSafeExternalUrl(resolvedBroker);
    const basePath = safeBrokerBase.pathname.replace(/\/+$/, "");
    safeBrokerBase.pathname = `${basePath}/v1/oauth/${encodeURIComponent(cleanProvider)}/authorize`;
    attachPkceQueryParams(safeBrokerBase, {
      callbackUrl,
      state: pkce.state,
      codeChallenge: pkce.codeChallenge,
    });
    return {
      mode: "delegated-broker",
      authorizeUrl: safeBrokerBase.toString(),
      state: pkce.state,
      codeVerifier: pkce.codeVerifier,
      expiresAt,
      zeroClientIdSetup: true,
    };
  }

  if ((DCR_CAPABLE_MCP_PROVIDERS as readonly string[]).includes(cleanProvider)) {
    const dcrEndpoint = DCR_AUTHORIZE_ENDPOINTS[cleanProvider as DcrCapableMcpProvider];
    const dcrUrl = attachPkceQueryParams(new URL(dcrEndpoint), {
      callbackUrl,
      state: pkce.state,
      codeChallenge: pkce.codeChallenge,
    });
    return {
      mode: "oauth21-dcr",
      authorizeUrl: dcrUrl.toString(),
      state: pkce.state,
      codeVerifier: pkce.codeVerifier,
      expiresAt,
      zeroClientIdSetup: true,
    };
  }

  const knownOAuthSpec =
    cleanProvider in OAUTH_PROVIDERS
      ? OAUTH_PROVIDERS[cleanProvider as OAuthProviderId]
      : undefined;
  const fallbackEndpoint =
    knownOAuthSpec?.authorizeUrl ?? EXTRA_BYO_AUTHORIZE_ENDPOINTS[cleanProvider] ?? "";
  const byoAuthorizeUrl = fallbackEndpoint
    ? attachPkceQueryParams(new URL(fallbackEndpoint), {
        callbackUrl,
        state: pkce.state,
        codeChallenge: pkce.codeChallenge,
      }).toString()
    : "";

  return {
    mode: "byo-oauth",
    authorizeUrl: byoAuthorizeUrl,
    state: pkce.state,
    codeVerifier: pkce.codeVerifier,
    expiresAt,
    zeroClientIdSetup: false,
  };
}

export const startDelegatedOAuthStartUrl = buildDelegatedOAuthStart;

function assertSafeSecretsDir(secretsDir: string): string {
  const trimmed = secretsDir.trim();
  if (!trimmed) {
    throw new Error("secretsDir must be a non-empty directory path.");
  }
  const resolved = path.resolve(trimmed);
  const segments = resolved.split(path.sep).filter(Boolean);
  if (
    resolved.endsWith(".mcp.json") ||
    segments.includes(".mcp.json") ||
    segments.includes(".git")
  ) {
    throw new Error(
      "Refusing to persist OAuth credentials inside .mcp.json or git metadata directories.",
    );
  }
  return resolved;
}

/**
 * Exchanges a delegated OAuth authorization code with the stateless broker using PKCE,
 * registers returned tokens with `registerRuntimeSecrets`, and writes them strictly with
 * `0o600` permissions inside `secretsDir` (never in `.mcp.json` or git-tracked files).
 */
export async function redeemDelegatedOAuthCode(opts: {
  brokerBaseUrl: string;
  provider: string;
  code: string;
  codeVerifier: string;
  callbackUrl: string;
  secretsDir: string;
  fetchImpl?: typeof fetch;
}): Promise<{ savedSecretFile: string; provider: string; expiresInSec?: number }> {
  const cleanProvider = sanitizeProviderSlug(opts.provider);
  const callbackUrl = validateCallbackUrl(opts.callbackUrl);
  const code = opts.code.trim();
  const codeVerifier = opts.codeVerifier.trim();
  if (!code) {
    throw new Error("OAuth authorization code is required.");
  }
  if (!codeVerifier) {
    throw new Error("PKCE codeVerifier is required.");
  }

  const rawBroker = opts.brokerBaseUrl.trim().replace(/\/+$/, "");
  if (!rawBroker) {
    throw new Error("brokerBaseUrl is required to redeem a delegated OAuth code.");
  }
  const safeBrokerUrl = assertSafeExternalUrl(rawBroker);
  const basePath = safeBrokerUrl.pathname.replace(/\/+$/, "");
  safeBrokerUrl.pathname = `${basePath}/v1/oauth/${encodeURIComponent(cleanProvider)}/token`;

  const resolvedSecretsDir = assertSafeSecretsDir(opts.secretsDir);
  fs.mkdirSync(resolvedSecretsDir, { recursive: true, mode: 0o700 });

  const fetcher = opts.fetchImpl ?? fetch;
  const resp = await fetcher(safeBrokerUrl.toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      grant_type: "authorization_code",
      provider: cleanProvider,
      code,
      code_verifier: codeVerifier,
      redirect_uri: callbackUrl,
      callback_url: callbackUrl,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!resp.ok) {
    throw new Error(
      `Delegated OAuth token exchange for "${cleanProvider}" failed with HTTP ${resp.status}.`,
    );
  }

  const body = (await resp.json()) as Record<string, unknown>;
  if (body.error) {
    throw new Error(
      `Delegated OAuth broker error for "${cleanProvider}": ${scrubSecrets(String(body.error))}.`,
    );
  }

  const accessToken = String(body.access_token ?? body.accessToken ?? "").trim();
  if (!accessToken) {
    throw new Error(
      `Delegated OAuth broker response for "${cleanProvider}" did not include an access_token.`,
    );
  }
  const refreshToken = String(body.refresh_token ?? body.refreshToken ?? "").trim();

  registerRuntimeSecrets([accessToken, ...(refreshToken ? [refreshToken] : [])]);

  const rawExpires = body.expires_in ?? body.expiresIn;
  const numericExpires =
    typeof rawExpires === "number"
      ? rawExpires
      : typeof rawExpires === "string"
        ? Number(rawExpires)
        : Number.NaN;
  const expiresInSec =
    Number.isFinite(numericExpires) && numericExpires > 0
      ? Math.floor(numericExpires)
      : undefined;

  const savedSecretFile = path.join(resolvedSecretsDir, `oauth-${cleanProvider}.json`);
  const secretRecord = {
    provider: cleanProvider,
    tokenType: typeof body.token_type === "string" ? body.token_type : "Bearer",
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresInSec !== undefined ? { expiresInSec } : {}),
    savedAt: new Date().toISOString(),
  };

  fs.writeFileSync(savedSecretFile, `${JSON.stringify(secretRecord, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(savedSecretFile, 0o600);
  } catch {
    // Windows filesystems ignore POSIX chmod
  }

  return {
    savedSecretFile,
    provider: cleanProvider,
    ...(expiresInSec !== undefined ? { expiresInSec } : {}),
  };
}

export const exchangeDelegatedOAuthGrant = redeemDelegatedOAuthCode;

function slugifyIdentifier(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "my-agent";
}

function upsertEnvKeyValues(rawContent: string, entries: Record<string, string>): string {
  let content = rawContent;
  for (const [key, rawValue] of Object.entries(entries)) {
    const cleanVal = rawValue.replace(/[\r\n"]/g, "").trim();
    const lineRe = new RegExp(`^#?\\s*${key}=.*$`, "m");
    if (lineRe.test(content)) {
      content = content.replace(lineRe, `${key}="${cleanVal}"`);
    } else {
      content = content.trimEnd()
        ? `${content.trimEnd()}\n${key}="${cleanVal}"\n`
        : `${key}="${cleanVal}"\n`;
    }
  }
  return content;
}

/**
 * Configures 3-Step Autopilot Mode in `agent.config.env` so non-technical users automatically
 * receive Day-2 cost, approval, quiet-hours, and zero-knowledge MCP safeguards without manual flags.
 */
export function configureAutopilotMode(opts: {
  repoDir: string;
  recipeId?: string;
  enableTwoModelConsensus?: boolean;
  quietHours?: string;
}): AutopilotConfigResult {
  const repoDir = path.resolve(opts.repoDir);
  fs.mkdirSync(repoDir, { recursive: true });

  const configPath = path.join(repoDir, "agent.config.env");
  const initialMap = fs.existsSync(configPath)
    ? parseEnvFileContent(fs.readFileSync(configPath, "utf8"))
    : {};

  const recipeId = (
    opts.recipeId?.trim().toLowerCase() ||
    initialMap.ACTIVE_RECIPE_ID?.trim().toLowerCase() ||
    "ad-spend-guard"
  ).replace(/[\r\n"]/g, "");

  if (!STARTER_RECIPES.some((r) => r.id === recipeId)) {
    throw new Error("Choose an available starter recipe.");
  }
  if (initialMap.ACTIVE_RECIPE_ID !== recipeId) {
    applyStarterRecipe(repoDir, recipeId);
  }

  const currentRaw = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  const currentMap = parseEnvFileContent(currentRaw);

  const agentSlug = slugifyIdentifier(currentMap.AGENT_SLUG || recipeId);
  const quietHours = (opts.quietHours?.trim() || "22:00-07:00").replace(/[\r\n"]/g, "");
  const twoModelConsensus = Boolean(opts.enableTwoModelConsensus);

  const updatedRaw = upsertEnvKeyValues(currentRaw, {
    AGENT_SLUG: agentSlug,
    ACTIVE_RECIPE_ID: recipeId,
    TOKEN_SAVER_MODE: "lite",
    ACTION_QUEUE_ENABLED: "true",
    AUTOPILOT_MODE: "true",
    AUTOPILOT_CONSENSUS_GATE: twoModelConsensus ? "true" : "false",
    AUTOPILOT_QUIET_HOURS: quietHours,
    AUTOPILOT_DELTA_CURSOR_SKIPS: "true",
    AUTOPILOT_AUTO_BACKTEST_ON_LEARN: "true",
    AUTOPILOT_ZERO_KNOWLEDGE_MCP_PROXY: "true",
    AUTOPILOT_STREAMABLE_HTTP_MCP: "true",
    UI_ENABLED: "true",
  });

  fs.writeFileSync(configPath, updatedRaw, "utf8");

  return {
    agentSlug,
    recipeId,
    configPath,
    enabledDefaults: {
      deltaCursorSkips: true,
      tokenSaverMode: "lite",
      quietHours,
      autoBacktestOnLearn: true,
      twoModelConsensus,
      zeroKnowledgeMcpProxy: true,
      streamableHttpMcp: true,
    },
    visibleSteps: [
      "1. Pick what your agent watches (recipe, quiet hours, and human approval queue turned on).",
      "2. Connect your data source and check the first records before enabling notifications.",
      "3. Paste your https://<your-agent-host>/mcp link into claude.ai -> Settings -> Connectors.",
    ],
  };
}
