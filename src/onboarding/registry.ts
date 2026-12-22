import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";

export interface RegisteredAgentEntry {
  slug: string;
  name: string;
  repoDir: string;
  addedAt: string;
  updatedAt: string;
}

interface FleetRegistryFile {
  agents: RegisteredAgentEntry[];
  removed?: string[];
}

export function resolveHomeDir(homeDir?: string): string {
  if (homeDir?.trim()) return path.resolve(homeDir.trim());
  if (process.env.LIFTOFF_HOME_DIR?.trim()) return path.resolve(process.env.LIFTOFF_HOME_DIR.trim());
  return path.resolve(os.homedir());
}

function registryFilePath(homeDir?: string): string {
  if (process.env.LIFTOFF_REGISTRY_PATH?.trim()) {
    return path.resolve(process.env.LIFTOFF_REGISTRY_PATH.trim());
  }
  const baseHome = resolveHomeDir(homeDir);
  return path.join(baseHome, ".liftoff", "agents.json");
}

export function identity(dir: string) {
  return fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir);
}

function isEntry(entry: unknown): entry is RegisteredAgentEntry {
  return !!entry && typeof entry === "object" &&
    "repoDir" in entry && typeof entry.repoDir === "string" && path.isAbsolute(entry.repoDir) &&
    "slug" in entry && typeof entry.slug === "string" && "name" in entry && typeof entry.name === "string" &&
    "addedAt" in entry && typeof entry.addedAt === "string" && "updatedAt" in entry && typeof entry.updatedAt === "string";
}

export function loadRegistry(homeDir?: string): FleetRegistryFile {
  const p = registryFilePath(homeDir);
  if (!fs.existsSync(p)) return { agents: [] };
  const error = "Cannot read the fleet registry. Restore agents.json before making changes.";
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!parsed || typeof parsed !== "object" || !("agents" in parsed) || !Array.isArray(parsed.agents) ||
        !parsed.agents.every(isEntry)) throw new Error(error);
    const removed = "removed" in parsed ? parsed.removed : [];
    if (!Array.isArray(removed) || !removed.every(dir => typeof dir === "string" && path.isAbsolute(dir))) throw new Error(error);
    return { ...parsed, agents: parsed.agents, removed };
  } catch {
    throw new Error(error);
  }
}

export function saveRegistry(reg: FleetRegistryFile, homeDir?: string): void {
  const p = registryFilePath(homeDir);
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const temp = p + "." + process.pid + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(reg, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temp, p);
}

export function registerAgentDirectory(repoDir: string, homeDir?: string): RegisteredAgentEntry {
  const absDir = path.resolve(repoDir);
  const cfgPath = path.join(absDir, "agent.config.env");
  const exPath = path.join(absDir, "agent.config.env.example");
  const raw = fs.existsSync(cfgPath)
    ? fs.readFileSync(cfgPath, "utf8")
    : fs.existsSync(exPath)
      ? fs.readFileSync(exPath, "utf8")
      : "";
  const map = parseEnvFileContent(raw);
  const slug = (map.AGENT_SLUG || path.basename(absDir) || "my-agent").trim();
  const name = (map.AGENT_NAME || slug).trim();
  const nowIso = new Date().toISOString();

  const reg = loadRegistry(homeDir);
  reg.removed = reg.removed?.filter(dir => identity(dir) !== identity(absDir));
  const existingIdx = reg.agents.findIndex(
    (a) => identity(a.repoDir) === identity(absDir),
  );
  const entry: RegisteredAgentEntry = {
    slug,
    name,
    repoDir: absDir,
    addedAt: existingIdx >= 0 ? reg.agents[existingIdx]!.addedAt : nowIso,
    updatedAt: nowIso,
  };
  if (existingIdx >= 0) {
    reg.agents[existingIdx] = entry;
  } else {
    reg.agents.push(entry);
  }
  saveRegistry(reg, homeDir);
  return entry;
}

/**
 * Discovers all local & cloud-configured LiftOff agents across:
 *   1. Explicit registry (`~/.liftoff/agents.json`)
 *   2. `~/CloudAgents/*`
 *   3. Current working directory (if it contains `agent.config.env` or `agent.config.env.example`)
 */
export function discoverFleetDirectories(options?: {
  cwd?: string;
  homeDir?: string;
  includeCwd?: boolean;
  includeRemoved?: boolean;
}): string[] {
  const homeDir = resolveHomeDir(options?.homeDir);
  const found = new Set<string>();

  const reg = loadRegistry(homeDir);
  for (const item of reg.agents) {
    if (fs.existsSync(item.repoDir)) {
      found.add(path.resolve(item.repoDir));
    }
  }

  const cloudAgentsRoot = path.join(homeDir, "CloudAgents");
  if (fs.existsSync(cloudAgentsRoot)) {
    for (const entry of fs.readdirSync(cloudAgentsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(cloudAgentsRoot, entry.name);
      if (
        fs.existsSync(path.join(candidate, "agent.config.env")) ||
        fs.existsSync(path.join(candidate, "agent.config.env.example"))
      ) {
        found.add(path.resolve(candidate));
      }
    }
  }

  if (options?.includeCwd !== false) {
    const cwd = path.resolve(options?.cwd ?? process.cwd());
    if (
      fs.existsSync(path.join(cwd, "agent.config.env")) ||
      (fs.existsSync(path.join(cwd, "agent.config.env.example")) &&
        fs.existsSync(path.join(cwd, "src", "cli.ts")))
    ) {
      found.add(cwd);
    }
  }

  if (options?.includeRemoved) {
    for (const dir of reg.removed ?? []) if (fs.existsSync(dir)) found.add(dir);
  }
  const hidden = new Set(options?.includeRemoved ? [] : reg.removed?.map(identity));
  const distinct = new Map<string, string>();
  for (const dir of found) {
    const id = identity(dir);
    if (!hidden.has(id) && !distinct.has(id)) distinct.set(id, dir);
  }
  return [...distinct.values()];
}
