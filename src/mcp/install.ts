import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePackageRoot } from "../onboarding/scaffolder.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";

export interface McpClientInstallResult {
  client:
    | "claude-desktop"
    | "claude-code"
    | "gemini-cli"
    | "codex-cli"
    | "github-copilot"
    | "antigravity"
    | "kiro-cli"
    | "factory-droid"
    | "qwen-cli";
  configPath: string;
  updated: boolean;
}

export interface InstallLocalMcpOptions {
  homeDir?: string;
  agentRepoDir?: string;
  platform?: NodeJS.Platform;
  nodeExecPath?: string;
  includeExtendedClients?: boolean;
  remoteMcpUrl?: string;
  bearerToken?: string;
  serverName?: string;
}

type McpServerEntrySpec =
  | { command: string; args: string[]; env: Record<string, string> }
  | { type: "http"; url: string; headers?: Record<string, string> };

function normalizeRemoteMcpEndpoint(rawUrl: string): string {
  const parsed = assertSafeExternalUrl(rawUrl.trim(), {
    allowPrivateNetworks: false,
    blockLoopback: false,
  });
  const clean = parsed.toString().replace(/\/+$/, "");
  return clean.endsWith("/mcp") ? clean : `${clean}/mcp`;
}

export function resolveCliLaunchSpec(
  agentRepoDir: string,
  nodeExecPath: string,
  platform: NodeJS.Platform = process.platform,
  packageRootOverride?: string,
): {
  command: string;
  args: string[];
  env: Record<string, string>;
} {
  const env = {
    AGENT_REPO_DIR: path.resolve(agentRepoDir),
  };
  const distCli = path.join(agentRepoDir, "dist", "cli.js");
  const srcCli = path.join(agentRepoDir, "src", "cli.ts");

  if (fs.existsSync(distCli)) {
    return {
      command: nodeExecPath,
      args: [distCli, "mcp"],
      env,
    };
  }

  if (fs.existsSync(srcCli)) {
    return {
      command: nodeExecPath,
      args: ["--experimental-strip-types", srcCli, "mcp"],
      env,
    };
  }

  const pkgRoot = packageRootOverride ?? resolvePackageRoot();
  if (/[\\/]_npx[\\/]/.test(pkgRoot)) {
    if (platform === "win32") {
      return {
        command: process.env.ComSpec || "cmd.exe",
        args: ["/d", "/s", "/c", "npx --yes @tntgrowth/liftoff@latest mcp"],
        env,
      };
    }
    return {
      command: "npx",
      args: ["--yes", "@tntgrowth/liftoff@latest", "mcp"],
      env,
    };
  }

  const pkgDist = path.join(pkgRoot, "dist", "cli.js");
  const pkgSrc = path.join(pkgRoot, "src", "cli.ts");
  const args = fs.existsSync(pkgDist)
    ? [pkgDist, "mcp"]
    : ["--experimental-strip-types", pkgSrc, "mcp"];

  return {
    command: nodeExecPath,
    args,
    env,
  };
}

function mergeJsonMcpServer(
  filePath: string,
  serverName: string,
  spec: McpServerEntrySpec,
  restrictPermissions = false,
): void {
  let root: Record<string, unknown> = {};
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        root = parsed as Record<string, unknown>;
      }
    } catch {
      // Back up malformed JSON before writing clean config
      fs.copyFileSync(filePath, `${filePath}.bak.${Date.now()}`);
    }
  }

  const existingServers =
    root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : {};

  root.mcpServers = {
    ...existingServers,
    [serverName]: spec,
  };

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(root, null, 2) + "\n", "utf8");
  if (restrictPermissions) {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Windows fallback
    }
  }
}

function mergeCodexTomlMcpServer(
  tomlPath: string,
  serverName: string,
  spec: McpServerEntrySpec,
  restrictPermissions = false,
): void {
  const beginMarker = "# BEGIN LIFTOFF MCP";
  const endMarker = "# END LIFTOFF MCP";
  const safeTomlKey = serverName.replace(/[^a-zA-Z0-9_-]/g, "_");
  const lines = [beginMarker, `[mcp_servers.${safeTomlKey}]`];
  if ("type" in spec && spec.type === "http") {
    lines.push(`url = ${JSON.stringify(spec.url)}`);
    if (spec.headers?.Authorization) {
      lines.push(
        `http_headers = { Authorization = ${JSON.stringify(spec.headers.Authorization)} }`,
      );
    }
  } else if ("command" in spec) {
    const escapedArgs = spec.args.map((a) => JSON.stringify(a)).join(", ");
    lines.push(`command = ${JSON.stringify(spec.command)}`);
    lines.push(`args = [${escapedArgs}]`);
    lines.push(`env = { AGENT_REPO_DIR = ${JSON.stringify(spec.env.AGENT_REPO_DIR ?? "")} }`);
  }
  lines.push(endMarker);
  const block = lines.join("\n");

  let existing = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, "utf8") : "";
  const markerRegex = /# BEGIN LIFTOFF MCP[\s\S]*?# END LIFTOFF MCP\n?/g;
  if (markerRegex.test(existing)) {
    existing = existing.replace(markerRegex, block + "\n");
  } else {
    existing = (existing.trimEnd() ? existing.trimEnd() + "\n\n" : "") + block + "\n";
  }

  fs.mkdirSync(path.dirname(tomlPath), { recursive: true });
  fs.writeFileSync(tomlPath, existing, "utf8");
  if (restrictPermissions) {
    try {
      fs.chmodSync(tomlPath, 0o600);
    } catch {
      // Windows fallback
    }
  }
}

function claudeDesktopConfigPath(homeDir: string, platform: NodeJS.Platform): string {
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (platform === "win32") {
    const appData = process.env.APPDATA || path.join(homeDir, "AppData", "Roaming");
    return path.join(appData, "Claude", "claude_desktop_config.json");
  }
  return path.join(homeDir, ".config", "Claude", "claude_desktop_config.json");
}

/**
 * Registers the built-in `liftoff` MCP server across Claude Desktop, Claude Code, Google Gemini CLI,
 * and OpenAI Codex CLI with zero manual JSON/TOML editing required from the user!
 */
export function installLiftoffMcpToLocalClients(
  options?: InstallLocalMcpOptions,
): McpClientInstallResult[] {
  const homeDir = path.resolve(
    options?.homeDir ??
      (process.env.LIFTOFF_HOME_DIR?.trim() ? process.env.LIFTOFF_HOME_DIR.trim() : os.homedir()),
  );
  const agentRepoDir = path.resolve(options?.agentRepoDir ?? process.cwd());
  const platform = options?.platform ?? process.platform;
  const nodeExecPath = options?.nodeExecPath ?? process.execPath;

  const serverName = options?.serverName?.trim() || "liftoff";
  const remoteUrl = options?.remoteMcpUrl?.trim()
    ? normalizeRemoteMcpEndpoint(options.remoteMcpUrl)
    : undefined;
  const cleanToken = options?.bearerToken?.trim();
  const restrictPerms = Boolean(cleanToken);
  const spec: McpServerEntrySpec = remoteUrl
    ? {
        type: "http",
        url: remoteUrl,
        ...(cleanToken ? { headers: { Authorization: `Bearer ${cleanToken}` } } : {}),
      }
    : resolveCliLaunchSpec(agentRepoDir, nodeExecPath, platform);
  const results: McpClientInstallResult[] = [];

  // 1. Claude Desktop
  const desktopPath = claudeDesktopConfigPath(homeDir, platform);
  mergeJsonMcpServer(desktopPath, serverName, spec, restrictPerms);
  results.push({ client: "claude-desktop", configPath: desktopPath, updated: true });

  // 2. Claude Code (~/.claude.json)
  const claudeCodePath = path.join(homeDir, ".claude.json");
  mergeJsonMcpServer(claudeCodePath, serverName, spec, restrictPerms);
  results.push({ client: "claude-code", configPath: claudeCodePath, updated: true });

  // 3. Google Gemini CLI (~/.gemini/settings.json)
  const geminiSettingsPath = path.join(homeDir, ".gemini", "settings.json");
  mergeJsonMcpServer(geminiSettingsPath, serverName, spec, restrictPerms);
  results.push({ client: "gemini-cli", configPath: geminiSettingsPath, updated: true });

  // 4. OpenAI Codex CLI (~/.codex/config.toml)
  const codexTomlPath = path.join(homeDir, ".codex", "config.toml");
  mergeCodexTomlMcpServer(codexTomlPath, serverName, spec, restrictPerms);
  results.push({ client: "codex-cli", configPath: codexTomlPath, updated: true });

  // 5. Auto-register detected extended agent harnesses (or all when includeExtendedClients is true)
  const extendedTargets: Array<{
    client: McpClientInstallResult["client"];
    detectDir: string;
    configPath: string;
  }> = [
    {
      client: "github-copilot",
      detectDir: path.join(homeDir, ".copilot"),
      configPath: path.join(homeDir, ".copilot", "mcp-config.json"),
    },
    {
      client: "antigravity",
      detectDir: path.join(homeDir, ".gemini", "antigravity"),
      configPath: path.join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
    },
    {
      client: "kiro-cli",
      detectDir: path.join(homeDir, ".kiro"),
      configPath: path.join(homeDir, ".kiro", "settings", "mcp.json"),
    },
    {
      client: "factory-droid",
      detectDir: path.join(homeDir, ".factory"),
      configPath: path.join(homeDir, ".factory", "mcp.json"),
    },
    {
      client: "qwen-cli",
      detectDir: path.join(homeDir, ".qwen"),
      configPath: path.join(homeDir, ".qwen", "settings.json"),
    },
  ];

  for (const ext of extendedTargets) {
    if (options?.includeExtendedClients || fs.existsSync(ext.detectDir)) {
      mergeJsonMcpServer(ext.configPath, serverName, spec, restrictPerms);
      results.push({ client: ext.client, configPath: ext.configPath, updated: true });
    }
  }

  return results;
}
