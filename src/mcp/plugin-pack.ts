import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installGlobalSkills, resolvePackageRoot } from "../onboarding/scaffolder.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scanForLeakedSecrets } from "../security/redact.ts";
import { installLiftoffMcpToLocalClients, type McpClientInstallResult } from "./install.ts";

export const AGENT_PLUGINS_SCHEMA_V1 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

export interface PluginFileDigestEntry {
  relativePath: string;
  sha256: string;
  bytes: number;
}

export interface RepoPluginVerificationReport {
  valid: boolean;
  pluginName: string;
  version: string;
  skillCount: number;
  platforms: string[];
  hasMcpConfig: boolean;
  contentDigest: string;
  fileDigests: PluginFileDigestEntry[];
  issues: string[];
}

export interface InstallPluginLocallyOptions {
  homeDir?: string;
  repoRoot?: string;
  agentRepoDir?: string;
  target?: "all" | "claude" | "codex";
  platform?: NodeJS.Platform;
  nodeExecPath?: string;
}

export interface LocalPluginInstallResult {
  target: "all" | "claude" | "codex";
  version: string;
  contentDigest: string;
  claudePluginDir?: string;
  codexPluginDir?: string;
  codexMarketplacePath?: string;
  globalSkillPaths: string[];
  mcpClients: McpClientInstallResult[];
}

export interface ExportRemoteDeskPluginOptions {
  remoteUrl: string;
  outputDir: string;
  pluginName?: string;
  displayName?: string;
  description?: string;
  version?: string;
  developerName?: string;
  repositoryUrl?: string;
  allowLoopback?: boolean;
}

export interface ExportedRemotePluginResult {
  pluginName: string;
  displayName: string;
  version: string;
  mcpEndpointUrl: string;
  outputDir: string;
  pluginRootDir: string;
  claudeMarketplacePath: string;
  openaiMarketplacePath: string;
  openaiPluginJsonPath: string;
  claudePluginJsonPath: string;
  mcpJsonPath: string;
  skillPath: string;
  sourceManifestPath: string;
  contentDigest: string;
  fileDigests: PluginFileDigestEntry[];
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function parseSkillFrontmatter(markdown: string): { name: string; description: string } | null {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx < 0) return null;
  const header = normalized.slice(4, endIdx);
  const nameMatch = header.match(/^name:\s*(.+)$/m);
  const descMatch = header.match(/^description:\s*(.+)$/m);
  const name = (nameMatch?.[1] ?? "").trim().replace(/^["']|["']$/g, "");
  let description = (descMatch?.[1] ?? "").trim().replace(/^["']|["']$/g, "");
  if (description === ">-" || description === ">" || description === "|") {
    const afterDesc = header.slice((descMatch?.index ?? 0) + (descMatch?.[0].length ?? 0));
    const indentedLines: string[] = [];
    for (const line of afterDesc.split("\n")) {
      if (!line.trim()) continue;
      if (/^[ \t]+/.test(line)) {
        indentedLines.push(line.trim());
      } else if (indentedLines.length > 0) {
        break;
      }
    }
    description = indentedLines.join(" ");
  }
  if (!name || !description) return null;
  return { name, description };
}

function assertContainedRelativePath(rootDir: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\.\//, "");
  if (
    !cleanRel ||
    cleanRel.startsWith("/") ||
    cleanRel.includes("\\") ||
    cleanRel.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    throw new Error(`Unsafe plugin relative path: "${relPath}"`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedFull = path.resolve(resolvedRoot, cleanRel);
  if (resolvedFull !== resolvedRoot && !resolvedFull.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Plugin path escapes root directory: "${relPath}"`);
  }
  return resolvedFull;
}

const TRANSIENT_NAMES = new Set([".DS_Store", "__pycache__", ".pytest_cache", "node_modules"]);

function collectPluginDigests(pluginRoot: string): {
  contentDigest: string;
  fileDigests: PluginFileDigestEntry[];
} {
  const entries: PluginFileDigestEntry[] = [];
  const walk = (dir: string): void => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (TRANSIENT_NAMES.has(dirent.name) || dirent.name.endsWith(".swp") || dirent.name.endsWith("~")) {
        continue;
      }
      const fullPath = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(fullPath);
      } else if (dirent.isFile()) {
        const rel = path.relative(pluginRoot, fullPath).split(path.sep).join("/");
        if (rel === "source-manifest.json") continue;
        const buf = fs.readFileSync(fullPath);
        entries.push({
          relativePath: rel,
          sha256: sha256Buffer(buf),
          bytes: buf.byteLength,
        });
      }
    }
  };
  if (fs.existsSync(pluginRoot)) {
    walk(pluginRoot);
  }
  entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const aggregate = crypto.createHash("sha256");
  for (const item of entries) {
    aggregate.update(`${item.relativePath}\0${item.sha256}\n`, "utf8");
  }
  return {
    contentDigest: aggregate.digest("hex"),
    fileDigests: entries,
  };
}

function copyDirectoryClean(srcDir: string, destDir: string): void {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (TRANSIENT_NAMES.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryClean(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      if (entry.name.endsWith(".sh")) {
        try {
          fs.chmodSync(destPath, 0o755);
        } catch {
          // Non-POSIX filesystems ignore chmod
        }
      }
    }
  }
}

function sanitizePluginSlug(raw: string, fallback = "liftoff-team-desk"): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return clean && /^[a-z0-9]/.test(clean) ? clean : fallback;
}

/**
 * Validates LiftOff's unified Claude (`.claude-plugin/`) and OpenAI Codex / ChatGPT
 * (`agent-plugins.org` + `.agents/plugins/marketplace.json`) plugin manifests, MCP bindings,
 * skill frontmatter, and SHA-256 content digest.
 */
export function verifyRepoPluginPackage(repoRoot?: string): RepoPluginVerificationReport {
  const root = path.resolve(repoRoot ?? resolvePackageRoot());
  const pluginDir = path.join(root, "plugins", "cloud-agent");
  const claudeMarketPath = path.join(root, ".claude-plugin", "marketplace.json");
  const openaiMarketPath = path.join(root, ".agents", "plugins", "marketplace.json");
  const claudePluginPath = path.join(pluginDir, ".claude-plugin", "plugin.json");
  const openaiPluginPath = path.join(pluginDir, "plugin.json");
  const mcpJsonPath = path.join(pluginDir, ".mcp.json");

  const issues: string[] = [];
  let pluginName = "cloud-agent";
  let version = "0.0.0";
  let skillCount = 0;
  let platforms: string[] = [];
  let hasMcpConfig = false;

  const readJsonSafe = <T>(filePath: string, label: string): T | null => {
    if (!fs.existsSync(filePath)) {
      issues.push(`Missing ${label} at ${path.relative(root, filePath)}`);
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
    } catch (err) {
      issues.push(`Invalid JSON in ${label}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

  const claudeMarket = readJsonSafe<{
    name?: string;
    metadata?: { version?: string };
    plugins?: Array<{ name?: string; version?: string; source?: string; skills?: string[] }>;
  }>(claudeMarketPath, "Claude marketplace.json");

  const openaiMarket = readJsonSafe<{
    name?: string;
    interface?: { displayName?: string };
    plugins?: Array<{ name?: string; source?: { source?: string; path?: string } }>;
  }>(openaiMarketPath, "OpenAI .agents/plugins/marketplace.json");

  const claudePlugin = readJsonSafe<{
    name?: string;
    version?: string;
    description?: string;
  }>(claudePluginPath, "Claude .claude-plugin/plugin.json");

  const openaiPlugin = readJsonSafe<{
    $schema?: string;
    name?: string;
    version?: string;
    description?: string;
    skills?: string[];
    extensions?: {
      "com.openai"?: {
        platforms?: string[];
        interface?: {
          displayName?: string;
          shortDescription?: string;
          longDescription?: string;
          developerName?: string;
          defaultPrompt?: string;
        };
      };
    };
  }>(openaiPluginPath, "OpenAI agent-plugins.org plugin.json");

  const mcpJson = readJsonSafe<{
    mcpServers?: Record<string, { command?: string; args?: string[]; url?: string; type?: string }>;
  }>(mcpJsonPath, "Plugin .mcp.json");

  if (openaiPlugin) {
    pluginName = openaiPlugin.name ?? pluginName;
    version = openaiPlugin.version ?? version;
    if (openaiPlugin.$schema !== AGENT_PLUGINS_SCHEMA_V1) {
      issues.push(`Expected $schema "${AGENT_PLUGINS_SCHEMA_V1}", got "${openaiPlugin.$schema ?? ""}"`);
    }
    const ext = openaiPlugin.extensions?.["com.openai"];
    platforms = Array.isArray(ext?.platforms) ? ext.platforms : [];
    if (!platforms.includes("codex") || !platforms.includes("chatgpt")) {
      issues.push('extensions["com.openai"].platforms must include both "codex" and "chatgpt"');
    }
    if (!ext?.interface?.displayName || !ext.interface.shortDescription || !ext.interface.defaultPrompt) {
      issues.push('extensions["com.openai"].interface must define displayName, shortDescription, and defaultPrompt');
    }

    const declaredSkills = Array.isArray(openaiPlugin.skills) ? openaiPlugin.skills : [];
    skillCount = declaredSkills.length;
    if (declaredSkills.length === 0) {
      issues.push("OpenAI plugin.json must declare at least one skill in `skills`");
    }
    for (const relSkill of declaredSkills) {
      try {
        const skillFullPath = assertContainedRelativePath(pluginDir, relSkill);
        if (!fs.existsSync(skillFullPath)) {
          issues.push(`Declared skill file does not exist: ${relSkill}`);
          continue;
        }
        const rawMd = fs.readFileSync(skillFullPath, "utf8");
        const fm = parseSkillFrontmatter(rawMd);
        if (!fm) {
          issues.push(`Skill ${relSkill} is missing valid YAML frontmatter (name & description)`);
        }
        const secretHits = scanForLeakedSecrets(rawMd, relSkill);
        if (secretHits.length > 0) {
          issues.push(`Leaked secret pattern detected in ${relSkill}: ${secretHits[0]!.detector}`);
        }
      } catch (err) {
        issues.push(err instanceof Error ? err.message : String(err));
      }
    }
  }

  if (claudePlugin && openaiPlugin) {
    if (claudePlugin.name !== openaiPlugin.name) {
      issues.push(`Name mismatch: Claude "${claudePlugin.name}" vs OpenAI "${openaiPlugin.name}"`);
    }
    if (claudePlugin.version !== openaiPlugin.version) {
      issues.push(`Version mismatch: Claude "${claudePlugin.version}" vs OpenAI "${openaiPlugin.version}"`);
    }
  }

  if (claudeMarket && openaiPlugin) {
    const entry = claudeMarket.plugins?.find((p) => p.name === openaiPlugin.name);
    if (!entry) {
      issues.push(`Claude marketplace.json is missing plugin entry "${openaiPlugin.name}"`);
    } else if (entry.version && entry.version !== openaiPlugin.version) {
      issues.push(
        `Version mismatch: Claude marketplace "${entry.version}" vs plugin.json "${openaiPlugin.version}"`,
      );
    }
    if (claudeMarket.metadata?.version && claudeMarket.metadata.version !== openaiPlugin.version) {
      issues.push(
        `Version mismatch: Claude marketplace metadata "${claudeMarket.metadata.version}" vs plugin.json "${openaiPlugin.version}"`,
      );
    }
  }

  if (openaiMarket && openaiPlugin) {
    const entry = openaiMarket.plugins?.find((p) => p.name === openaiPlugin.name);
    if (!entry) {
      issues.push(`OpenAI .agents/plugins/marketplace.json is missing plugin "${openaiPlugin.name}"`);
    } else if (entry.source?.path !== "./plugins/cloud-agent") {
      issues.push(
        `OpenAI marketplace plugin source.path expected "./plugins/cloud-agent", got "${entry.source?.path ?? ""}"`,
      );
    }
  }

  if (mcpJson?.mcpServers && Object.keys(mcpJson.mcpServers).length > 0) {
    hasMcpConfig = true;
  } else {
    issues.push("Plugin .mcp.json must define at least one MCP server entry");
  }

  const { contentDigest, fileDigests } = collectPluginDigests(pluginDir);

  return {
    valid: issues.length === 0,
    pluginName,
    version,
    skillCount,
    platforms,
    hasMcpConfig,
    contentDigest,
    fileDigests,
    issues,
  };
}

/**
 * Installs LiftOff's unified plugin bundle + skills + MCP configuration locally for
 * Claude Code / Claude Desktop and/or OpenAI Codex Desktop / CLI.
 */
export function installLiftoffPluginLocally(
  opts?: InstallPluginLocallyOptions,
): LocalPluginInstallResult {
  const homeDir = path.resolve(opts?.homeDir ?? os.homedir());
  const repoRoot = path.resolve(opts?.repoRoot ?? resolvePackageRoot());
  const agentRepoDir = path.resolve(opts?.agentRepoDir ?? process.cwd());
  const target = opts?.target ?? "all";

  const verified = verifyRepoPluginPackage(repoRoot);
  if (!verified.valid) {
    throw new Error(`Plugin package verification failed: ${verified.issues.join("; ")}`);
  }

  const srcPluginDir = path.join(repoRoot, "plugins", "cloud-agent");
  let claudePluginDir: string | undefined;
  let codexPluginDir: string | undefined;
  let codexMarketplacePath: string | undefined;

  if (target === "claude" || target === "all") {
    claudePluginDir = path.join(homeDir, ".claude", "plugins", "liftoff-cloud-agent");
    copyDirectoryClean(srcPluginDir, claudePluginDir);
  }

  if (target === "codex" || target === "all") {
    const codexPluginsRoot = path.join(homeDir, ".codex", "plugins");
    codexPluginDir = path.join(codexPluginsRoot, "liftoff-cloud-agent");
    copyDirectoryClean(srcPluginDir, codexPluginDir);

    codexMarketplacePath = path.join(codexPluginsRoot, "marketplace.json");
    let existingMarket: {
      name?: string;
      interface?: { displayName?: string };
      plugins?: Array<{ name: string; source: { source: string; path: string } }>;
    } = {};
    if (fs.existsSync(codexMarketplacePath)) {
      try {
        existingMarket = JSON.parse(fs.readFileSync(codexMarketplacePath, "utf8")) as typeof existingMarket;
      } catch {
        existingMarket = {};
      }
    }
    const pluginsList = Array.isArray(existingMarket.plugins)
      ? existingMarket.plugins.filter((p) => p.name !== "cloud-agent")
      : [];
    pluginsList.push({
      name: "cloud-agent",
      source: {
        source: "local",
        path: "./liftoff-cloud-agent",
      },
    });
    fs.writeFileSync(
      codexMarketplacePath,
      `${JSON.stringify(
        {
          name: existingMarket.name ?? "local-codex-plugins",
          interface: existingMarket.interface ?? { displayName: "Local Codex Plugins" },
          plugins: pluginsList,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  const globalSkills = installGlobalSkills({
    homeDir,
    templateRoot: repoRoot,
  });

  // Also copy cloud-migrate into ~/.agents/skills so Codex CLI picks it up globally
  const migrateSrc = path.join(repoRoot, ".agents", "skills", "cloud-migrate", "SKILL.md");
  const globalSkillPaths = [...globalSkills.installedPaths];
  if (fs.existsSync(migrateSrc) && (target === "codex" || target === "all")) {
    const migrateDest = path.join(homeDir, ".agents", "skills", "cloud-agent-migrate", "SKILL.md");
    fs.mkdirSync(path.dirname(migrateDest), { recursive: true });
    fs.copyFileSync(migrateSrc, migrateDest);
    globalSkillPaths.push(migrateDest);
  }

  const allMcpClients = installLiftoffMcpToLocalClients({
    homeDir,
    agentRepoDir,
    platform: opts?.platform,
    nodeExecPath: opts?.nodeExecPath,
  });
  const mcpClients =
    target === "claude"
      ? allMcpClients.filter((c) => c.client === "claude-code" || c.client === "claude-desktop")
      : target === "codex"
        ? allMcpClients.filter((c) => c.client === "codex-cli")
        : allMcpClients;

  return {
    target,
    version: verified.version,
    contentDigest: verified.contentDigest,
    claudePluginDir,
    codexPluginDir,
    codexMarketplacePath,
    globalSkillPaths,
    mcpClients,
  };
}

/**
 * Generates a self-contained, credential-free Remote Connector Plugin bundle compatible with
 * BOTH Anthropic Claude (`.claude-plugin/marketplace.json` + `.claude-plugin/plugin.json`) AND
 * OpenAI Codex / ChatGPT (`agent-plugins.org` `plugin.json` + `.agents/plugins/marketplace.json`)
 * wired to a deployed LiftOff cloud VM's Streamable HTTP `/mcp` endpoint.
 */
export function exportRemoteDeskPlugin(
  opts: ExportRemoteDeskPluginOptions,
): ExportedRemotePluginResult {
  const rawUrl = (opts.remoteUrl ?? "").trim();
  if (!rawUrl) {
    throw new Error("exportRemoteDeskPlugin requires a non-empty `remoteUrl` (e.g. https://desk.example.com).");
  }

  const parsed = assertSafeExternalUrl(rawUrl, {
    allowPrivateNetworks: false,
    blockLoopback: !opts.allowLoopback,
  });
  if (parsed.username || parsed.password) {
    throw new Error("Refusing to bake URL basic-auth credentials into a shareable plugin package.");
  }
  if (parsed.search) {
    throw new Error("Refusing query parameters on shareable plugin MCP endpoint URL; use OAuth/IAP headers instead.");
  }

  const cleanBase = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  const mcpEndpointUrl = cleanBase.endsWith("/mcp") ? cleanBase : `${cleanBase}/mcp`;
  const deskWebUrl = cleanBase.endsWith("/mcp") ? cleanBase.slice(0, -4) || parsed.origin : cleanBase;

  const hostSlug = parsed.hostname.split(".")[0] ?? "team-desk";
  const pluginName = sanitizePluginSlug(opts.pluginName ?? `${hostSlug}-desk`, "liftoff-team-desk");
  const displayName = (opts.displayName?.trim() || `${hostSlug.toUpperCase()} Cloud Desk`).slice(0, 80);
  const version = (opts.version?.trim() || "1.0.0").replace(/[^0-9A-Za-z.-]/g, "");
  const developerName = (opts.developerName?.trim() || "TNT Growth").slice(0, 80);
  const description =
    opts.description?.trim() ||
    `Connect Claude, ChatGPT, and OpenAI Codex directly to ${displayName} (${mcpEndpointUrl}) to query live cloud runs, Team Brain canon and facts, shadow-mode comparisons, and staged actions.`;

  const outputDir = path.resolve(opts.outputDir);
  const pluginRootDir = path.join(outputDir, "plugins", pluginName);
  const claudePluginDir = path.join(pluginRootDir, ".claude-plugin");
  const skillRelPath = `skills/${pluginName}/SKILL.md`;
  const skillFullPath = path.join(pluginRootDir, "skills", pluginName, "SKILL.md");

  fs.mkdirSync(claudePluginDir, { recursive: true });
  fs.mkdirSync(path.dirname(skillFullPath), { recursive: true });
  fs.mkdirSync(path.join(outputDir, ".claude-plugin"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, ".agents", "plugins"), { recursive: true });

  const openaiPluginJsonPath = path.join(pluginRootDir, "plugin.json");
  const claudePluginJsonPath = path.join(claudePluginDir, "plugin.json");
  const mcpJsonPath = path.join(pluginRootDir, ".mcp.json");
  const claudeMarketplacePath = path.join(outputDir, ".claude-plugin", "marketplace.json");
  const openaiMarketplacePath = path.join(outputDir, ".agents", "plugins", "marketplace.json");
  const sourceManifestPath = path.join(pluginRootDir, "source-manifest.json");

  const openaiManifest = {
    $schema: AGENT_PLUGINS_SCHEMA_V1,
    name: pluginName,
    version,
    description,
    author: { name: developerName },
    ...(opts.repositoryUrl?.trim() ? { repository: opts.repositoryUrl.trim() } : {}),
    skills: [skillRelPath],
    extensions: {
      "com.openai": {
        platforms: ["codex", "chatgpt"],
        interface: {
          displayName,
          shortDescription: `Live runs, Team Brain & staged actions from ${displayName}`,
          longDescription: description,
          developerName,
          category: "Productivity",
          capabilities: ["Interactive"],
          defaultPrompt: `Use ${displayName} to summarize the latest cloud run, flagged items, and pending decisions, citing exact run IDs.`,
        },
      },
    },
  };

  const claudePluginManifest = {
    name: pluginName,
    version,
    description,
    author: { name: developerName },
    keywords: ["liftoff", "mcp", "team-brain", pluginName],
  };

  const mcpManifest = {
    mcpServers: {
      [pluginName]: {
        type: "streamable-http",
        url: mcpEndpointUrl,
        transport: "http",
      },
    },
  };

  const claudeMarketplace = {
    name: `${pluginName}-catalog`,
    owner: { name: developerName },
    metadata: {
      description,
      version,
    },
    plugins: [
      {
        name: pluginName,
        source: `./plugins/${pluginName}`,
        strict: false,
        version,
        description,
        skills: [`./plugins/${pluginName}/skills/${pluginName}`],
      },
    ],
  };

  const openaiMarketplace = {
    name: `${pluginName}-catalog`,
    interface: {
      displayName,
    },
    plugins: [
      {
        name: pluginName,
        source: {
          source: "local",
          path: `./plugins/${pluginName}`,
        },
      },
    ],
  };

  const skillMarkdown = [
    "---",
    `name: ${pluginName}`,
    `description: Query live cloud runs, flagged items, shadow-mode comparisons, Team Brain canon/facts, and staged approvals on ${displayName} over Streamable HTTP MCP.`,
    "---",
    "",
    `# ${displayName} Remote Connector`,
    "",
    `Connected endpoint: \`${mcpEndpointUrl}\` · Web desk: \`${deskWebUrl}\``,
    "",
    "## Operating Rules",
    "",
    "1. **Read-first & cite sources:** Start with `liftoff_get_briefing`, `liftoff_query_items`, or `liftoff_team_brain` (`action: \"query\"`) and cite exact `runId`, `itemId`, or `docPath` values.",
    "2. **Respect trust tiers & client ACLs:** Prefer `[CANON]` Gold rules over `[LIVE]` telemetry and `[INFERENCE]` hypotheses. If an entity is restricted by `acl_emails`, report the scope boundary rather than guessing.",
    "3. **Human confirmation before mutations:** Never approve, execute, or dismiss a staged action in `/actions` unless the signed-in teammate explicitly instructs you to do so in this turn.",
    "",
  ].join("\n");

  fs.writeFileSync(openaiPluginJsonPath, `${JSON.stringify(openaiManifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(claudePluginJsonPath, `${JSON.stringify(claudePluginManifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(mcpJsonPath, `${JSON.stringify(mcpManifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(claudeMarketplacePath, `${JSON.stringify(claudeMarketplace, null, 2)}\n`, "utf8");
  fs.writeFileSync(openaiMarketplacePath, `${JSON.stringify(openaiMarketplace, null, 2)}\n`, "utf8");
  fs.writeFileSync(skillFullPath, skillMarkdown, "utf8");

  const { contentDigest, fileDigests } = collectPluginDigests(pluginRootDir);
  for (const digest of fileDigests) {
    const content = fs.readFileSync(path.join(pluginRootDir, digest.relativePath), "utf8");
    const findings = scanForLeakedSecrets(content, digest.relativePath);
    if (findings.length > 0) {
      throw new Error(`Secret scan blocked plugin export (${digest.relativePath}: ${findings[0]!.detector})`);
    }
  }

  const sourceManifest = {
    plugin_name: pluginName,
    version,
    mcp_endpoint: mcpEndpointUrl,
    content_digest: contentDigest,
    files: fileDigests.map((f) => ({
      path: f.relativePath,
      packaged_sha256: f.sha256,
      bytes: f.bytes,
    })),
  };
  fs.writeFileSync(sourceManifestPath, `${JSON.stringify(sourceManifest, null, 2)}\n`, "utf8");

  return {
    pluginName,
    displayName,
    version,
    mcpEndpointUrl,
    outputDir,
    pluginRootDir,
    claudeMarketplacePath,
    openaiMarketplacePath,
    openaiPluginJsonPath,
    claudePluginJsonPath,
    mcpJsonPath,
    skillPath: skillFullPath,
    sourceManifestPath,
    contentDigest,
    fileDigests,
  };
}
