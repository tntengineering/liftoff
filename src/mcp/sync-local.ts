import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConnectorsConfig, saveConnectorsConfig } from "../agent/connectors.ts";

export interface ImportedMcpServerSummary {
  name: string;
  sourceClient: string;
  transport: "stdio" | "remote";
  portableToCloud: boolean;
  portabilityNote?: string;
}

export interface LocalMcpSyncResult {
  importedServers: ImportedMcpServerSummary[];
  extractedSecretEnvVars: string[];
  skippedServers: Array<{ name: string; reason: string }>;
  mcpJsonPath: string;
  secretsEnvPath?: string;
}

interface RawMcpServerEntry {
  type?: string;
  command?: string;
  args?: string[];
  url?: string;
  serverUrl?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

const SECRET_LIKE_KEY_RE =
  /(token|key|secret|password|passwd|auth|bearer|pat|cookie|credential|dsn|connection_string)/i;

const SECRET_LIKE_VALUE_RE =
  /^(sk-|xox[baprs]-|gh[pousr]_|github_pat_|lin_api_|pat-|Bearer\s+|Basic\s+|eyJ[A-Za-z0-9_-]{10,}|postgres(?:ql)?:\/\/|mysql:\/\/)/i;

function normalizeEnvVarName(serverName: string, keyName: string): string {
  const raw = keyName.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase();
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(raw) && raw !== "AUTHORIZATION") {
    return raw;
  }
  const prefix = serverName
    .replace(/[^A-Za-z0-9]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .toUpperCase();
  return `${prefix || "MCP"}_${raw || "AUTH_TOKEN"}`;
}

function isPlaceholderReference(val: string): boolean {
  const trimmed = val.trim();
  return /^\$\{[A-Za-z0-9_]+\}$/.test(trimmed) || /^\$[A-Za-z0-9_]+$/.test(trimmed);
}

function checkPortability(entry: RawMcpServerEntry): { portable: boolean; note?: string } {
  if (entry.url || entry.serverUrl) {
    const u = entry.url ?? entry.serverUrl ?? "";
    if (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(u)) {
      return {
        portable: false,
        note: `Points to localhost (${u}) — will only work in the cloud if that service is also deployed or replaced with a public HTTPS MCP endpoint.`,
      };
    }
    return { portable: true };
  }

  const cmd = (entry.command ?? "").trim();
  const joinedArgs = (entry.args ?? []).join(" ");
  if (
    cmd.startsWith("/Users/") ||
    cmd.startsWith("/home/") ||
    /^[A-Za-z]:\\/.test(cmd) ||
    /\/Users\/|\/home\/|[A-Za-z]:\\/.test(joinedArgs)
  ) {
    return {
      portable: false,
      note: "Uses a machine-local file path; copy any custom script into `agent/workspace/` so it runs identically on your cloud VM.",
    };
  }
  return { portable: true };
}

function parseCodexTomlMcpServers(tomlText: string): Record<string, RawMcpServerEntry> {
  const found: Record<string, RawMcpServerEntry> = {};
  const lines = tomlText.split(/\r?\n/);
  let currentServer: string | null = null;
  let inEnvSubtable = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      const sec = sectionMatch[1].trim();
      const envMatch = /^mcp_servers\.([A-Za-z0-9_-]+)\.env$/.exec(sec);
      const srvMatch = /^mcp_servers\.([A-Za-z0-9_-]+)$/.exec(sec);
      if (envMatch?.[1]) {
        currentServer = envMatch[1];
        inEnvSubtable = true;
        found[currentServer] = found[currentServer] ?? {};
        found[currentServer]!.env = found[currentServer]!.env ?? {};
      } else if (srvMatch?.[1]) {
        currentServer = srvMatch[1];
        inEnvSubtable = false;
        found[currentServer] = found[currentServer] ?? {};
      } else {
        currentServer = null;
        inEnvSubtable = false;
      }
      continue;
    }

    if (!currentServer) continue;
    const kvMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kvMatch?.[1] || !kvMatch[2]) continue;
    const key = kvMatch[1];
    const valRaw = kvMatch[2].trim();
    const target = found[currentServer]!;

    if (inEnvSubtable) {
      const strMatch = /^"([^"]*)"$|^'([^']*)'$/.exec(valRaw);
      if (strMatch) {
        target.env = target.env ?? {};
        target.env[key] = strMatch[1] ?? strMatch[2] ?? "";
      }
      continue;
    }

    if (key === "command" || key === "url") {
      const strMatch = /^"([^"]*)"$|^'([^']*)'$/.exec(valRaw);
      if (strMatch) {
        target[key] = strMatch[1] ?? strMatch[2] ?? "";
      }
    } else if (key === "args" && valRaw.startsWith("[") && valRaw.endsWith("]")) {
      try {
        const parsedArgs = JSON.parse(valRaw.replace(/'/g, '"')) as unknown;
        if (Array.isArray(parsedArgs)) {
          target.args = parsedArgs.map((x) => String(x));
        }
      } catch {
        // Ignore non-JSON TOML array
      }
    }
  }
  return found;
}

function readJsonMcpCandidates(filePath: string): Record<string, RawMcpServerEntry> {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const result: Record<string, RawMcpServerEntry> = {};

    // Top-level mcpServers (Claude Desktop, Cursor, Gemini CLI, .mcp.json, ~/.claude.json)
    if (parsed.mcpServers && typeof parsed.mcpServers === "object") {
      for (const [k, v] of Object.entries(parsed.mcpServers as Record<string, unknown>)) {
        if (v && typeof v === "object") {
          result[k] = v as RawMcpServerEntry;
        }
      }
    }

    // Claude Code per-project `projects["/path"].mcpServers` inside ~/.claude.json
    if (parsed.projects && typeof parsed.projects === "object") {
      for (const proj of Object.values(parsed.projects as Record<string, unknown>)) {
        if (proj && typeof proj === "object" && "mcpServers" in proj) {
          const srvMap = (proj as { mcpServers?: Record<string, unknown> }).mcpServers;
          if (srvMap && typeof srvMap === "object") {
            for (const [k, v] of Object.entries(srvMap)) {
              if (v && typeof v === "object" && !(k in result)) {
                result[k] = v as RawMcpServerEntry;
              }
            }
          }
        }
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Discovers MCP servers & tool connectors already configured in the user's local Claude Code,
 * Claude Desktop, OpenAI Codex, Gemini CLI, or Cursor installations and imports them into
 * `agent/workspace/.mcp.json` for autonomous cloud runs!
 *
 * Security guarantee:
 * - Never writes literal API keys or tokens into `agent/workspace/.mcp.json`.
 * - Replaces any hardcoded secret in `env` or `headers` with `${ENV_VAR}` and saves the raw
 *   secret into gitignored `.secrets.env` (`0600`) so it can be uploaded to Cloud Secret Manager.
 */
export function syncLocalMcpsToWorkspace(opts: {
  repoDir: string;
  workspaceDir: string;
  homeDir?: string;
  extraConfigPaths?: string[];
}): LocalMcpSyncResult {
  const home = opts.homeDir ?? os.homedir();
  const sources: Array<{ label: string; filePath: string; kind: "json" | "toml" }> = [
    { label: "Project .mcp.json", filePath: path.join(opts.repoDir, ".mcp.json"), kind: "json" },
    { label: "Claude Code (~/.claude.json)", filePath: path.join(home, ".claude.json"), kind: "json" },
    {
      label: "Claude Code (~/.claude/settings.json)",
      filePath: path.join(home, ".claude", "settings.json"),
      kind: "json",
    },
    {
      label: "Claude Desktop (macOS)",
      filePath: path.join(
        home,
        "Library",
        "Application Support",
        "Claude",
        "claude_desktop_config.json",
      ),
      kind: "json",
    },
    {
      label: "Claude Desktop (Linux)",
      filePath: path.join(home, ".config", "Claude", "claude_desktop_config.json"),
      kind: "json",
    },
    { label: "OpenAI Codex (~/.codex/config.toml)", filePath: path.join(home, ".codex", "config.toml"), kind: "toml" },
    { label: "Gemini CLI (~/.gemini/settings.json)", filePath: path.join(home, ".gemini", "settings.json"), kind: "json" },
    { label: "Cursor (~/.cursor/mcp.json)", filePath: path.join(home, ".cursor", "mcp.json"), kind: "json" },
    ...(opts.extraConfigPaths ?? []).map((p) => ({
      label: path.basename(p),
      filePath: p,
      kind: (p.endsWith(".toml") ? "toml" : "json") as "json" | "toml",
    })),
  ];

  fs.mkdirSync(opts.workspaceDir, { recursive: true });
  const mcpJsonPath = path.join(opts.workspaceDir, ".mcp.json");
  let existingDoc: { mcpServers: Record<string, unknown> } = { mcpServers: {} };
  if (fs.existsSync(mcpJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8")) as {
        mcpServers?: Record<string, unknown>;
      };
      existingDoc = { mcpServers: parsed.mcpServers ?? {} };
    } catch {
      existingDoc = { mcpServers: {} };
    }
  }

  const importedServers: ImportedMcpServerSummary[] = [];
  const skippedServers: Array<{ name: string; reason: string }> = [];
  const extractedSecrets = new Map<string, string>();
  const seenNames = new Set<string>();

  for (const src of sources) {
    if (!fs.existsSync(src.filePath)) continue;
    const entries =
      src.kind === "toml"
        ? parseCodexTomlMcpServers(fs.readFileSync(src.filePath, "utf8"))
        : readJsonMcpCandidates(src.filePath);

    for (const [name, rawEntry] of Object.entries(entries)) {
      if (seenNames.has(name)) continue;
      seenNames.add(name);

      const argsJoined = (rawEntry.args ?? []).join(" ");
      if (
        name.toLowerCase() === "liftoff" ||
        name.toLowerCase().startsWith("liftoff-") ||
        argsJoined.includes("src/cli.ts") && argsJoined.includes("mcp")
      ) {
        skippedServers.push({
          name,
          reason: "Skipped LiftOff's own local MCP bridge to avoid circular self-connection.",
        });
        continue;
      }

      if (!rawEntry.command && !rawEntry.url && !rawEntry.serverUrl) {
        skippedServers.push({
          name,
          reason: "Entry has neither `command` nor remote `url`.",
        });
        continue;
      }

      const portability = checkPortability(rawEntry);
      const sanitizedEntry: Record<string, unknown> = {};
      const isRemote = Boolean(rawEntry.url || rawEntry.serverUrl);

      if (isRemote) {
        sanitizedEntry.type = rawEntry.type ?? "http";
        sanitizedEntry.url = rawEntry.url ?? rawEntry.serverUrl;
      } else {
        sanitizedEntry.command = rawEntry.command;
        if (Array.isArray(rawEntry.args)) {
          sanitizedEntry.args = [...rawEntry.args];
        }
      }

      if (rawEntry.env && typeof rawEntry.env === "object") {
        const cleanEnv: Record<string, string> = {};
        for (const [envKey, envVal] of Object.entries(rawEntry.env)) {
          const strVal = String(envVal ?? "").trim();
          if (!strVal) continue;
          if (isPlaceholderReference(strVal)) {
            cleanEnv[envKey] = strVal;
          } else if (SECRET_LIKE_KEY_RE.test(envKey) || SECRET_LIKE_VALUE_RE.test(strVal)) {
            const safeVar = normalizeEnvVarName(name, envKey);
            cleanEnv[envKey] = `\${${safeVar}}`;
            extractedSecrets.set(safeVar, strVal);
          } else {
            cleanEnv[envKey] = strVal;
          }
        }
        if (Object.keys(cleanEnv).length > 0) {
          sanitizedEntry.env = cleanEnv;
        }
      }

      if (rawEntry.headers && typeof rawEntry.headers === "object") {
        const cleanHeaders: Record<string, string> = {};
        for (const [hdrKey, hdrVal] of Object.entries(rawEntry.headers)) {
          const strVal = String(hdrVal ?? "").trim();
          if (!strVal) continue;
          if (isPlaceholderReference(strVal)) {
            cleanHeaders[hdrKey] = strVal;
          } else if (SECRET_LIKE_KEY_RE.test(hdrKey) || SECRET_LIKE_VALUE_RE.test(strVal)) {
            const safeVar = normalizeEnvVarName(name, hdrKey);
            if (/^Bearer\s+/i.test(strVal)) {
              cleanHeaders[hdrKey] = `Bearer \${${safeVar}}`;
              extractedSecrets.set(safeVar, strVal.replace(/^Bearer\s+/i, "").trim());
            } else {
              cleanHeaders[hdrKey] = `\${${safeVar}}`;
              extractedSecrets.set(safeVar, strVal);
            }
          } else {
            cleanHeaders[hdrKey] = strVal;
          }
        }
        if (Object.keys(cleanHeaders).length > 0) {
          sanitizedEntry.headers = cleanHeaders;
        }
      }

      existingDoc.mcpServers[name] = sanitizedEntry;
      importedServers.push({
        name,
        sourceClient: src.label,
        transport: isRemote ? "remote" : "stdio",
        portableToCloud: portability.portable,
        portabilityNote: portability.note,
      });
    }
  }

  fs.writeFileSync(mcpJsonPath, `${JSON.stringify(existingDoc, null, 2)}\n`, "utf8");

  // Record imported server names in agent/connectors.json for UI visibility
  if (importedServers.length > 0) {
    const connCfg = loadConnectorsConfig(opts.repoDir);
    const mcpSet = new Set(connCfg.mcpServers ?? []);
    for (const s of importedServers) mcpSet.add(s.name);
    connCfg.mcpServers = [...mcpSet];
    saveConnectorsConfig(opts.repoDir, connCfg);
  }

  let secretsEnvPath: string | undefined;
  if (extractedSecrets.size > 0) {
    secretsEnvPath = path.join(opts.repoDir, ".secrets.env");
    const existingMap = new Map<string, string>();
    if (fs.existsSync(secretsEnvPath)) {
      for (const line of fs.readFileSync(secretsEnvPath, "utf8").split(/\r?\n/)) {
        const idx = line.indexOf("=");
        if (idx > 0 && !line.trim().startsWith("#")) {
          existingMap.set(line.slice(0, idx).trim(), line.slice(idx + 1));
        }
      }
    }
    for (const [k, v] of extractedSecrets.entries()) {
      existingMap.set(k, JSON.stringify(v));
    }
    const serialized =
      "# Auto-extracted local MCP secrets (gitignored — upload to cloud with /secrets)\n" +
      [...existingMap.entries()].map(([k, v]) => `${k}=${v}`).join("\n") +
      "\n";
    fs.writeFileSync(secretsEnvPath, serialized, { encoding: "utf8", mode: 0o600 });
  }

  return {
    importedServers,
    extractedSecretEnvVars: [...extractedSecrets.keys()],
    skippedServers,
    mcpJsonPath,
    secretsEnvPath,
  };
}
