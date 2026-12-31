import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnvFileContent } from "../config.ts";

export interface LiftoffUpdateReport {
  packageName: string;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  checkedAt: string;
  fromCache: boolean;
  localUpgradeCommand: string;
  projectUpgradeCommand?: string;
  vmUpgradeCommand?: string;
  releaseNotesUrl: string;
  assistantAdvisory?: string;
}

export interface CheckLiftoffUpdateOptions {
  currentVersion?: string;
  repoDir?: string;
  homeDir?: string;
  cacheFilePath?: string;
  cacheTtlMs?: number;
  registryUrl?: string;
  forceCheck?: boolean;
  allowNetworkInTests?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  runtime?: "node" | "python" | "go" | "rust";
}

interface CachedUpdateRecord {
  latestVersion: string;
  checkedAt: string;
  checkedAtMs: number;
}

const DEFAULT_NPM_LATEST_URL = "https://registry.npmjs.org/@tntgrowth%2fliftoff/latest";
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const RELEASE_NOTES_URL = "https://github.com/tntengineering/liftoff/blob/main/CHANGELOG.md";

let cachedInstalledVersion: string | undefined;

export function getInstalledLiftoffVersion(): string {
  if (cachedInstalledVersion) return cachedInstalledVersion;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const rel of ["../../package.json", "../../../package.json", "../package.json"]) {
      const candidate = path.resolve(here, rel);
      if (fs.existsSync(candidate)) {
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf8")) as {
          name?: string;
          version?: string;
        };
        if (typeof pkg.version === "string" && pkg.version.trim()) {
          cachedInstalledVersion = pkg.version.trim();
          return cachedInstalledVersion;
        }
      }
    }
  } catch {
    // Fallback below if package.json cannot be resolved
  }
  return "0.9.0-beta.20";
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
}

function parseSemver(raw: string): ParsedSemver | undefined {
  const cleaned = raw.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const pep440Normalized = cleaned.replace(/^(\d+\.\d+\.\d+)b(\d+)$/i, "$1-beta.$2");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(pep440Normalized);
  if (!match) return undefined;
  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  const patch = Number.parseInt(match[3]!, 10);
  const prerelease = match[4]
    ? match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number.parseInt(part, 10) : part))
    : [];
  return { major, minor, patch, prerelease };
}

export function compareSemverVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    if (a.trim() === b.trim()) return 0;
    return a.trim() < b.trim() ? -1 : 1;
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  // Release without prerelease > prerelease (e.g. 0.9.0 > 0.9.0-beta.18)
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;
    if (typeof idA === "number" && typeof idB === "number") {
      return idA < idB ? -1 : 1;
    }
    if (typeof idA === "number") return -1;
    if (typeof idB === "number") return 1;
    return idA < idB ? -1 : 1;
  }
  return 0;
}

function resolveDefaultCacheFile(homeDir?: string): string {
  const explicitFile = process.env.LIFTOFF_UPDATE_CACHE_FILE?.trim();
  if (explicitFile) return path.resolve(explicitFile);
  const baseHome = homeDir?.trim() || process.env.HOME?.trim() || os.homedir();
  return path.join(baseHome, ".liftoff", "update-check.json");
}

function isAutomaticNetworkCheckDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const disabledFlag = (env.LIFTOFF_NO_UPDATE_CHECK ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(disabledFlag)) return true;
  if ((env.DO_NOT_TRACK ?? "").trim() === "1") return true;
  if (env.NODE_TEST_CONTEXT || env.CI === "true" || env.GITHUB_ACTIONS === "true") return true;
  return false;
}

export function buildVmUpgradeCommand(repoDir?: string): string | undefined {
  if (!repoDir) return undefined;
  const cfgPath = path.join(repoDir, "agent.config.env");
  if (!fs.existsSync(cfgPath)) return undefined;
  let cfg: Record<string, string> = {};
  try {
    cfg = parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"));
  } catch {
    return undefined;
  }
  const slug = (cfg.AGENT_SLUG || "my-agent").trim();
  const target = (cfg.DEPLOY_TARGET || cfg.HOST_PROVIDER || "").trim().toLowerCase();
  const sshHost = (cfg.DEPLOY_SSH_HOST || "").trim();
  const remoteScript = [
    `tmp=$(mktemp -d)`,
    `cd "$tmp"`,
    `npm pack @tntgrowth/liftoff@latest --quiet`,
    `sudo tar -xzf tntgrowth-liftoff-*.tgz --strip-components=1 -C /opt/${slug}`,
    `sudo bash /opt/${slug}/deploy/setup-runner-vm.sh --ssh-install`,
    `rm -rf "$tmp"`,
  ].join(" && ");

  if (sshHost) {
    return `ssh ${sshHost} '${remoteScript}'`;
  }
  if (target === "gcp" || cfg.GCP_PROJECT_ID) {
    const proj = (cfg.GCP_PROJECT_ID || "").trim();
    const zone = (cfg.GCP_ZONE || `${(cfg.GCP_REGION || "us-east1").trim()}-b`).trim();
    if (proj && proj !== "your-gcp-project-id") {
      return `gcloud compute ssh ${slug}-runner --project ${proj} --zone ${zone} --command '${remoteScript}'`;
    }
  }
  return undefined;
}

function buildLocalUpgradeCommand(runtime: "node" | "python" | "go" | "rust" = "node"): string {
  if (runtime === "python") return "pip install --upgrade liftoff-runtime";
  if (runtime === "go") return "go install github.com/tntengineering/liftoff/cmd/liftoff@latest";
  if (runtime === "rust") return "cargo install --git https://github.com/tntengineering/liftoff liftoff";
  return "npm install -g @tntgrowth/liftoff@latest";
}

function buildReportFromVersions(opts: {
  currentVersion: string;
  latestVersion: string | null;
  checkedAt: string;
  fromCache: boolean;
  repoDir?: string;
  runtime?: "node" | "python" | "go" | "rust";
}): LiftoffUpdateReport {
  const updateAvailable = Boolean(
    opts.latestVersion && compareSemverVersions(opts.currentVersion, opts.latestVersion) < 0,
  );
  const localUpgradeCommand = buildLocalUpgradeCommand(opts.runtime);
  const vmUpgradeCommand = buildVmUpgradeCommand(opts.repoDir);
  const projectPkgPath = opts.repoDir ? path.join(opts.repoDir, "package.json") : undefined;
  let projectUpgradeCommand: string | undefined;
  if (projectPkgPath && fs.existsSync(projectPkgPath)) {
    try {
      const pkgText = fs.readFileSync(projectPkgPath, "utf8");
      if (pkgText.includes("@tntgrowth/liftoff")) {
        projectUpgradeCommand = "npm install @tntgrowth/liftoff@latest";
      }
    } catch {
      // Non-fatal
    }
  }

  const assistantAdvisory =
    updateAvailable && opts.latestVersion
      ? `LiftOff ${opts.latestVersion} is available (currently running ${opts.currentVersion}). Let the user know a newer LiftOff release is out and offer to run \`liftoff upgrade\`${vmUpgradeCommand ? " (and `liftoff upgrade --vm` for their cloud VM)" : ""}.`
      : undefined;

  return {
    packageName: "@tntgrowth/liftoff",
    currentVersion: opts.currentVersion,
    latestVersion: opts.latestVersion,
    updateAvailable,
    checkedAt: opts.checkedAt,
    fromCache: opts.fromCache,
    localUpgradeCommand,
    ...(projectUpgradeCommand ? { projectUpgradeCommand } : {}),
    ...(vmUpgradeCommand ? { vmUpgradeCommand } : {}),
    releaseNotesUrl: RELEASE_NOTES_URL,
    ...(assistantAdvisory ? { assistantAdvisory } : {}),
  };
}

function readCacheRecord(cacheFilePath: string): CachedUpdateRecord | undefined {
  if (!fs.existsSync(cacheFilePath)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFilePath, "utf8")) as Partial<CachedUpdateRecord>;
    if (
      typeof parsed.latestVersion === "string" &&
      parsed.latestVersion.trim() &&
      typeof parsed.checkedAtMs === "number" &&
      Number.isFinite(parsed.checkedAtMs)
    ) {
      return {
        latestVersion: parsed.latestVersion.trim(),
        checkedAt:
          typeof parsed.checkedAt === "string"
            ? parsed.checkedAt
            : new Date(parsed.checkedAtMs).toISOString(),
        checkedAtMs: parsed.checkedAtMs,
      };
    }
  } catch {
    // Ignore corrupted cache file
  }
  return undefined;
}

function writeCacheRecord(cacheFilePath: string, record: CachedUpdateRecord): void {
  try {
    fs.mkdirSync(path.dirname(cacheFilePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(cacheFilePath, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Best-effort cache write (read-only filesystems skip silently)
  }
}

export async function checkLiftoffUpdate(
  opts: CheckLiftoffUpdateOptions = {},
): Promise<LiftoffUpdateReport> {
  const currentVersion =
    opts.currentVersion?.trim() ||
    process.env.LIFTOFF_CURRENT_VERSION_OVERRIDE?.trim() ||
    getInstalledLiftoffVersion();
  const cacheFilePath = opts.cacheFilePath ?? resolveDefaultCacheFile(opts.homeDir);
  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const nowMs = Date.now();
  const cached = readCacheRecord(cacheFilePath);
  const envRegistryUrl = process.env.LIFTOFF_REGISTRY_URL?.trim();

  if (!opts.forceCheck && cached && nowMs - cached.checkedAtMs < cacheTtlMs) {
    return buildReportFromVersions({
      currentVersion,
      latestVersion: cached.latestVersion,
      checkedAt: cached.checkedAt,
      fromCache: true,
      repoDir: opts.repoDir,
      runtime: opts.runtime,
    });
  }

  const explicitNetworkOverride = Boolean(
    opts.forceCheck || opts.allowNetworkInTests || opts.registryUrl || envRegistryUrl || opts.fetchImpl,
  );
  if (!explicitNetworkOverride && isAutomaticNetworkCheckDisabled()) {
    return buildReportFromVersions({
      currentVersion,
      latestVersion: cached?.latestVersion ?? null,
      checkedAt: cached?.checkedAt ?? new Date(nowMs).toISOString(),
      fromCache: Boolean(cached),
      repoDir: opts.repoDir,
      runtime: opts.runtime,
    });
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const registryUrl = opts.registryUrl ?? envRegistryUrl ?? DEFAULT_NPM_LATEST_URL;
  const timeoutMs = opts.timeoutMs ?? 1_800;

  try {
    const resp = await fetchFn(registryUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.ok) {
      const body = (await resp.json()) as { version?: unknown };
      if (typeof body.version === "string" && body.version.trim()) {
        const latestVersion = body.version.trim();
        const checkedAt = new Date().toISOString();
        writeCacheRecord(cacheFilePath, {
          latestVersion,
          checkedAt,
          checkedAtMs: Date.now(),
        });
        return buildReportFromVersions({
          currentVersion,
          latestVersion,
          checkedAt,
          fromCache: false,
          repoDir: opts.repoDir,
          runtime: opts.runtime,
        });
      }
    }
  } catch {
    // Offline or registry unreachable; fall back cleanly to cached entry or null
  }

  return buildReportFromVersions({
    currentVersion,
    latestVersion: cached?.latestVersion ?? null,
    checkedAt: cached?.checkedAt ?? new Date(nowMs).toISOString(),
    fromCache: Boolean(cached),
    repoDir: opts.repoDir,
    runtime: opts.runtime,
  });
}

export function readCachedUpdateAdvisory(opts?: {
  currentVersion?: string;
  repoDir?: string;
  homeDir?: string;
  cacheFilePath?: string;
}): LiftoffUpdateReport | undefined {
  const currentVersion =
    opts?.currentVersion?.trim() ||
    process.env.LIFTOFF_CURRENT_VERSION_OVERRIDE?.trim() ||
    getInstalledLiftoffVersion();
  const cacheFilePath = opts?.cacheFilePath ?? resolveDefaultCacheFile(opts?.homeDir);
  const cached = readCacheRecord(cacheFilePath);
  if (!cached) {
    if (!isAutomaticNetworkCheckDisabled()) {
      void checkLiftoffUpdate({
        currentVersion,
        repoDir: opts?.repoDir,
        homeDir: opts?.homeDir,
        cacheFilePath,
      });
    }
    return undefined;
  }
  if (Date.now() - cached.checkedAtMs >= DEFAULT_CACHE_TTL_MS && !isAutomaticNetworkCheckDisabled()) {
    void checkLiftoffUpdate({
      currentVersion,
      repoDir: opts?.repoDir,
      homeDir: opts?.homeDir,
      cacheFilePath,
    });
  }
  const report = buildReportFromVersions({
    currentVersion,
    latestVersion: cached.latestVersion,
    checkedAt: cached.checkedAt,
    fromCache: true,
    repoDir: opts?.repoDir,
  });
  return report.updateAvailable ? report : undefined;
}

export async function checkHeadlessRuntimeUpdate(
  opts: CheckLiftoffUpdateOptions = {},
): Promise<LiftoffUpdateReport | undefined> {
  const rawToggle = (process.env.AGENT_UPDATE_ALERTS ?? "true").trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(rawToggle)) {
    return undefined;
  }
  try {
    const report = await checkLiftoffUpdate({
      cacheTtlMs: 24 * 60 * 60 * 1000,
      timeoutMs: 1_500,
      ...opts,
    });
    return report.updateAvailable && report.latestVersion ? report : undefined;
  } catch {
    return undefined;
  }
}

export function formatCliUpdateBanner(report: LiftoffUpdateReport): string {
  if (!report.updateAvailable || !report.latestVersion) return "";
  const lines = [
    `[UPDATE AVAILABLE] LiftOff ${report.currentVersion} -> ${report.latestVersion}`,
    `  Local upgrade: ${report.localUpgradeCommand} (or \`liftoff upgrade\`)`,
    ...(report.vmUpgradeCommand ? [`  Cloud VM:      liftoff upgrade --vm`] : []),
    `  Changelog:     ${report.releaseNotesUrl}`,
  ];
  return lines.join("\n");
}

export interface RunLiftoffUpgradeOptions {
  repoDir?: string;
  homeDir?: string;
  checkOnly?: boolean;
  dryRun?: boolean;
  upgradeVm?: boolean;
  runtime?: "node" | "python" | "go" | "rust";
  registryUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface RunLiftoffUpgradeResult {
  action: "checked" | "dry_run" | "upgraded" | "already_up_to_date";
  report: LiftoffUpdateReport;
  executedCommands: string[];
}

export async function runLiftoffUpgrade(
  opts: RunLiftoffUpgradeOptions = {},
): Promise<RunLiftoffUpgradeResult> {
  const report = await checkLiftoffUpdate({
    repoDir: opts.repoDir,
    homeDir: opts.homeDir,
    forceCheck: true,
    runtime: opts.runtime,
    registryUrl: opts.registryUrl,
    fetchImpl: opts.fetchImpl,
  });

  if (opts.checkOnly) {
    return { action: "checked", report, executedCommands: [] };
  }

  const plannedCommands: string[] = [];
  if (opts.upgradeVm) {
    if (!report.vmUpgradeCommand) {
      throw new Error(
        "No deployed GCP or SSH VM target found in agent.config.env for --vm upgrade.",
      );
    }
    plannedCommands.push(report.vmUpgradeCommand);
  } else {
    plannedCommands.push(report.projectUpgradeCommand ?? report.localUpgradeCommand);
  }

  if (opts.dryRun) {
    return { action: "dry_run", report, executedCommands: plannedCommands };
  }

  if (!opts.upgradeVm && report.latestVersion && !report.updateAvailable) {
    return { action: "already_up_to_date", report, executedCommands: [] };
  }

  for (const cmd of plannedCommands) {
    if (cmd === "npm install -g @tntgrowth/liftoff@latest") {
      execFileSync("npm", ["install", "-g", "@tntgrowth/liftoff@latest"], {
        stdio: "inherit",
        timeout: 120_000,
      });
    } else if (cmd === "npm install @tntgrowth/liftoff@latest") {
      execFileSync("npm", ["install", "@tntgrowth/liftoff@latest"], {
        cwd: opts.repoDir ?? process.cwd(),
        stdio: "inherit",
        timeout: 120_000,
      });
    } else {
      execFileSync(process.platform === "win32" ? "cmd.exe" : "/bin/sh", [
        process.platform === "win32" ? "/c" : "-c",
        cmd,
      ], {
        cwd: opts.repoDir ?? process.cwd(),
        stdio: "inherit",
        timeout: 300_000,
      });
    }
  }

  return {
    action: "upgraded",
    report,
    executedCommands: plannedCommands,
  };
}
