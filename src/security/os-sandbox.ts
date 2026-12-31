import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type CliProvider,
  parseEnvFileContent,
  parseSandboxWriteDirs,
  type SandboxMode,
} from "../config.ts";
import { parseAllowedEgressHosts } from "./defense-layers.ts";

export type OsSandboxDriver = "auto" | "bwrap" | "openshell" | "native";
export type ResolvedOsSandboxDriver = "bwrap" | "openshell" | "native";

export interface LinuxKernelVersionInfo {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  supportsLandlockV3: boolean;
}

export interface OsSandboxPreflightReport {
  configuredDriver: OsSandboxDriver;
  resolvedDriver: ResolvedOsSandboxDriver;
  sandboxMode: SandboxMode;
  cli: string;
  platform: NodeJS.Platform;
  kernel: LinuxKernelVersionInfo;
  totalRamMb: number;
  bwrapAvailable: boolean;
  bwrapUsable: boolean;
  bwrapPath?: string;
  openshellAvailable: boolean;
  openshellPath?: string;
  dockerAvailable: boolean;
  gatewayUrl?: string;
  openshellReady: boolean;
  estimatedExtraRamMb: number;
  policyPath: string;
  warnings: string[];
  blockers: string[];
}

export interface SandboxedSpawnSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  driverUsed: ResolvedOsSandboxDriver;
}

const OPENSHELL_MIN_RAM_MB = 3800;

let cachedBwrapUsable: { binPath: string; usable: boolean } | null = null;

export function normalizeOsSandboxDriver(raw: string | undefined): OsSandboxDriver {
  const val = (raw ?? "").trim().toLowerCase();
  if (val === "bwrap" || val === "bubblewrap") return "bwrap";
  if (val === "openshell" || val === "nemoclaw") return "openshell";
  if (val === "native" || val === "off" || val === "none") return "native";
  return "auto";
}

export function parseLinuxKernelVersion(releaseStr = os.release()): LinuxKernelVersionInfo {
  const match = releaseStr.trim().match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) {
    return { raw: releaseStr, major: 0, minor: 0, patch: 0, supportsLandlockV3: false };
  }
  const major = Number.parseInt(match[1] ?? "0", 10);
  const minor = Number.parseInt(match[2] ?? "0", 10);
  const patch = Number.parseInt(match[3] ?? "0", 10);
  const supportsLandlockV3 = major > 6 || (major === 6 && minor >= 2);
  return { raw: releaseStr, major, minor, patch, supportsLandlockV3 };
}

export function findExecutableOnPath(
  binaryName: string,
  envPath = process.env.PATH ?? "",
): string | undefined {
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${binaryName}${ext}`);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // Ignore missing path entry
      }
    }
  }
  return undefined;
}

export function probeBwrapRuntimeUsable(bwrapPath?: string): boolean {
  if (process.platform !== "linux") return false;
  const resolved = bwrapPath ?? findExecutableOnPath("bwrap");
  if (!resolved) return false;
  if (cachedBwrapUsable && cachedBwrapUsable.binPath === resolved) {
    return cachedBwrapUsable.usable;
  }
  const trueBin = fs.existsSync("/bin/true") ? "/bin/true" : "/usr/bin/true";
  try {
    execFileSync(
      resolved,
      ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", trueBin],
      { timeout: 1500, stdio: "ignore" },
    );
    cachedBwrapUsable = { binPath: resolved, usable: true };
    return true;
  } catch {
    cachedBwrapUsable = { binPath: resolved, usable: false };
    return false;
  }
}

export function openShellPolicyPath(repoDir: string): string {
  return path.join(repoDir, "agent", "openshell-policy.yaml");
}

export function readConfiguredAllowedEgressHosts(repoDir: string): string[] {
  const cfgPath = path.join(repoDir, "agent.config.env");
  const fileCfg = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  return parseAllowedEgressHosts(
    fileCfg.AGENT_ALLOWED_EGRESS_HOSTS ?? process.env.AGENT_ALLOWED_EGRESS_HOSTS,
  );
}

function resolveCliAuthDirsToPreserve(
  cli: CliProvider | string,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string[] {
  const candidates: Array<string | undefined> = [];
  switch (cli) {
    case "claude":
      candidates.push(env.CLAUDE_CONFIG_DIR, path.join(homeDir, ".claude"), path.join(homeDir, ".claude.json"));
      break;
    case "codex":
      candidates.push(env.CODEX_HOME, path.join(homeDir, ".codex"));
      break;
    case "gemini":
      candidates.push(env.GEMINI_CLI_HOME, path.join(homeDir, ".gemini"));
      break;
    case "grok":
      candidates.push(env.GROK_HOME, path.join(homeDir, ".grok"));
      break;
    case "muse":
      candidates.push(env.MUSE_HOME, path.join(homeDir, ".muse"));
      break;
    case "copilot":
      candidates.push(env.COPILOT_HOME, path.join(homeDir, ".config", "github-copilot"));
      break;
    case "kiro":
    case "ergo":
      candidates.push(env.KIRO_HOME, env.ERGO_HOME, path.join(homeDir, ".kiro"));
      break;
    case "droid":
      candidates.push(env.FACTORY_HOME, path.join(homeDir, ".factory"));
      break;
    case "hermes":
      candidates.push(env.HERMES_HOME, path.join(homeDir, ".hermes"));
      break;
    case "pi":
      candidates.push(env.PI_CODING_AGENT_DIR, path.join(homeDir, ".pi"));
      break;
    case "prime":
      candidates.push(env.PRIME_HOME, path.join(homeDir, ".prime"));
      break;
    case "qwen":
      candidates.push(env.QWEN_HOME, path.join(homeDir, ".qwen"));
      break;
    case "glm":
      candidates.push(env.GLM_HOME, path.join(homeDir, ".glm"));
      break;
    case "kimi":
      candidates.push(env.KIMI_HOME, path.join(homeDir, ".kimi"));
      break;
    default:
      break;
  }
  const seen = new Set<string>();
  const existing: string[] = [];
  for (const raw of candidates) {
    if (!raw || !raw.trim()) continue;
    const abs = path.resolve(raw.trim());
    if (!seen.has(abs) && fs.existsSync(abs)) {
      seen.add(abs);
      existing.push(abs);
    }
  }
  return existing;
}

export function resolveBwrapDnsReadOnlyBinds(opts?: {
  systemdResolveDir?: string;
  resolvConfPath?: string;
}): string[] {
  const systemdResolveDir = opts?.systemdResolveDir ?? "/run/systemd/resolve";
  const resolvConfPath = opts?.resolvConfPath ?? "/etc/resolv.conf";
  const binds: string[] = [];

  if (fs.existsSync(systemdResolveDir)) {
    binds.push(systemdResolveDir);
  }

  try {
    const lstat = fs.lstatSync(resolvConfPath);
    if (lstat.isSymbolicLink() || lstat.isFile()) {
      const realResolv = fs.realpathSync(resolvConfPath);
      const normalizedResolv = realResolv.replace(/\\/g, "/");
      const normalizedSystemd = systemdResolveDir.replace(/\\/g, "/").replace(/\/+$/, "");
      const alreadyCovered =
        binds.includes(systemdResolveDir) &&
        (normalizedResolv === normalizedSystemd ||
          normalizedResolv.startsWith(`${normalizedSystemd}/`));
      if (
        !alreadyCovered &&
        normalizedResolv.startsWith("/run/") &&
        !/^\/run\/(?:secrets|credentials|liftoff|lock)(?:\/|$)/i.test(normalizedResolv)
      ) {
        binds.push(realResolv);
      }
    }
  } catch {
    // Missing or dangling /etc/resolv.conf in minimal environments is non-fatal
  }

  return binds;
}

export function resolveCliConfigReadOnlyBinds(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  extraReadOnlyBinds?: readonly string[],
): string[] {
  const rawCandidates: string[] = [...(extraReadOnlyBinds ?? [])];
  const flagNamesWithValues = new Set([
    "--settings",
    "--config",
    "--config-dir",
    "--additional-mcp-config",
    "--mcp-config",
  ]);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg) continue;
    if (flagNamesWithValues.has(arg) && args[i + 1]) {
      const val = args[i + 1]!;
      rawCandidates.push(val.startsWith("@") ? val.slice(1) : val);
      i += 1;
      continue;
    }
    for (const prefix of [
      "--settings=",
      "--config=",
      "--config-dir=",
      "--additional-mcp-config=",
      "--mcp-config=",
    ]) {
      if (arg.startsWith(prefix)) {
        const val = arg.slice(prefix.length);
        rawCandidates.push(val.startsWith("@") ? val.slice(1) : val);
      }
    }
  }

  for (const [key, val] of Object.entries(env)) {
    const trimmed = val?.trim();
    if (!trimmed) continue;
    if (
      key === "AGENT_CLI_SETTINGS_FILE" ||
      key === "GEMINI_CLI_SYSTEM_SETTINGS_PATH" ||
      key === "QWEN_CODE_SYSTEM_SETTINGS_PATH" ||
      key === "OPENCODE_CONFIG" ||
      key === "HERMES_CONFIG" ||
      key === "COPILOT_SETTINGS_FILE" ||
      key === "GROK_SETTINGS_FILE" ||
      key === "MUSE_SETTINGS_FILE" ||
      key === "KIRO_CONFIG_PATH" ||
      key === "FACTORY_SETTINGS_PATH" ||
      /^AGENT_[A-Z0-9_]+_SETTINGS_FILE$/i.test(key)
    ) {
      rawCandidates.push(trimmed);
    }
  }

  const seen = new Set<string>();
  const resolvedPaths: string[] = [];
  for (const rawCandidate of rawCandidates) {
    const clean = rawCandidate.trim();
    if (!clean || clean.startsWith("{")) continue;
    const abs = path.resolve(cwd, clean);
    if (seen.has(abs) || !fs.existsSync(abs)) continue;
    const posixPath = abs.replace(/\\/g, "/");
    if (
      /^\/run\/(?:secrets|credentials|liftoff)(?:\/|$)/i.test(posixPath) ||
      /(?:^|\/)\.(?:ssh|aws|gnupg)(?:\/|$)/i.test(posixPath)
    ) {
      continue;
    }
    try {
      const st = fs.statSync(abs);
      if (st.isFile() || st.isDirectory()) {
        seen.add(abs);
        resolvedPaths.push(abs);
      }
    } catch {
      // Unreadable path skipped gracefully
    }
  }
  return resolvedPaths;
}

export function buildBwrapSandboxInvocation(opts: {
  bwrapPath?: string;
  command: string;
  args: string[];
  cwd: string;
  sandboxMode: SandboxMode;
  cli?: CliProvider | string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  extraReadOnlyBinds?: readonly string[];
  extraWriteDirs?: readonly string[];
  dnsProbeOverrides?: {
    systemdResolveDir?: string;
    resolvConfPath?: string;
  };
}): SandboxedSpawnSpec {
  const env = { ...(opts.env ?? process.env) };
  const resolvedCwd = path.resolve(opts.cwd);
  const homeDir = path.resolve(opts.homeDir ?? env.HOME ?? os.homedir());
  const bwrapBin = opts.bwrapPath ?? "bwrap";

  const bwrapArgs: string[] = [
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/run",
  ];

  // Re-bind /run/systemd/resolve (or symlinked /run resolver target) read-only so /etc/resolv.conf DNS resolution works.
  for (const dnsBind of resolveBwrapDnsReadOnlyBinds(opts.dnsProbeOverrides)) {
    bwrapArgs.push("--ro-bind", dnsBind, dnsBind);
  }

  bwrapArgs.push(
    "--tmpfs",
    "/tmp",
    "--unshare-pid",
    "--die-with-parent",
  );

  // Mask user home directory first so ~/.ssh, ~/.aws, ~/.config/gcloud, and ~/.liftoff/mcp-vault are hidden.
  if (homeDir !== "/" && fs.existsSync(homeDir) && !resolvedCwd.startsWith(`${homeDir}${path.sep}`)) {
    bwrapArgs.push("--tmpfs", homeDir);
    const preservedAuthPaths = resolveCliAuthDirsToPreserve(opts.cli ?? "claude", env, homeDir);
    for (const authPath of preservedAuthPaths) {
      bwrapArgs.push("--bind", authPath, authPath);
    }
  }

  const cliConfigReadOnlyBinds = resolveCliConfigReadOnlyBinds(
    opts.args,
    env,
    resolvedCwd,
    opts.extraReadOnlyBinds,
  );
  for (const cfgBind of cliConfigReadOnlyBinds) {
    const posixCfg = cfgBind.replace(/\\/g, "/");
    if (
      cfgBind.startsWith(`${homeDir}${path.sep}`) ||
      posixCfg.startsWith("/run/") ||
      posixCfg.startsWith("/tmp/")
    ) {
      bwrapArgs.push("--ro-bind", cfgBind, cfgBind);
    }
  }

  const maskSecretFilesInWritableDir = (dirPath: string): void => {
    for (const secretRel of [
      ".env",
      ".secrets.env",
      "agent.config.env",
      path.join("agent", "secrets.vault.enc"),
    ]) {
      const target = path.join(dirPath, secretRel);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        bwrapArgs.push("--ro-bind", "/dev/null", target);
      }
    }
    const gitHooksDir = path.join(dirPath, ".git", "hooks");
    if (fs.existsSync(gitHooksDir) && fs.statSync(gitHooksDir).isDirectory()) {
      bwrapArgs.push("--ro-bind", gitHooksDir, gitHooksDir);
    }
  };

  if (fs.existsSync(resolvedCwd)) {
    if (opts.sandboxMode === "workspace-write") {
      bwrapArgs.push("--bind", resolvedCwd, resolvedCwd);
      maskSecretFilesInWritableDir(resolvedCwd);
    } else {
      bwrapArgs.push("--ro-bind", resolvedCwd, resolvedCwd);
      const roScratchDir = path.join(resolvedCwd, ".cli-scratch");
      if (fs.existsSync(roScratchDir) && fs.statSync(roScratchDir).isDirectory()) {
        bwrapArgs.push("--bind", roScratchDir, roScratchDir);
      }
    }
  }

  const configuredWriteDirs = [
    ...(opts.extraWriteDirs ?? []),
    ...parseSandboxWriteDirs(env.AGENT_SANDBOX_WRITE_DIRS, resolvedCwd),
    ...(env.LIFTOFF_INTERNAL_SCRATCH_DIR?.trim()
      ? parseSandboxWriteDirs(env.LIFTOFF_INTERNAL_SCRATCH_DIR.trim(), resolvedCwd)
      : []),
  ];
  const boundWriteDirs = new Set<string>([
    ...(opts.sandboxMode === "workspace-write" ? [resolvedCwd] : []),
  ]);
  for (const rawDir of configuredWriteDirs) {
    const absDir = path.resolve(resolvedCwd, rawDir);
    if (boundWriteDirs.has(absDir)) continue;
    if (!fs.existsSync(absDir)) {
      try {
        fs.mkdirSync(absDir, { recursive: true });
      } catch {
        // Parent directory may be owned by root; bind only if it exists
      }
    }
    if (fs.existsSync(absDir) && fs.statSync(absDir).isDirectory()) {
      boundWriteDirs.add(absDir);
      bwrapArgs.push("--bind", absDir, absDir);
      maskSecretFilesInWritableDir(absDir);
    }
  }

  bwrapArgs.push("--chdir", resolvedCwd, "--", opts.command, ...opts.args);

  return {
    command: bwrapBin,
    args: bwrapArgs,
    env,
    driverUsed: "bwrap",
  };
}

export function generateOpenShellPolicyYaml(opts: {
  workspaceDir: string;
  sandboxMode: SandboxMode;
  allowedEgressHosts?: readonly string[];
  extraWriteDirs?: readonly string[];
}): string {
  const defaultProviderHosts = [
    "api.anthropic.com",
    "api.openai.com",
    "generativelanguage.googleapis.com",
    "openrouter.ai",
    "integrate.api.nvidia.com",
  ];
  const mergedHosts = Array.from(
    new Set([
      ...defaultProviderHosts,
      ...(opts.allowedEgressHosts ?? []).filter((h) => !h.startsWith("*.")),
    ]),
  );
  const extraWriteLines = Array.from(new Set(opts.extraWriteDirs ?? [])).map(
    (dir) => `    - ${dir}`,
  );

  const fsSection =
    opts.sandboxMode === "workspace-write"
      ? [
          "filesystem_policy:",
          "  include_workdir: true",
          "  read_only:",
          "    - /usr",
          "    - /lib",
          "    - /lib64",
          "    - /bin",
          "    - /etc/ssl",
          "    - /etc/resolv.conf",
          "    - /run/systemd/resolve",
          "  read_write:",
          "    - /sandbox",
          "    - /tmp",
          ...extraWriteLines,
        ]
      : [
          "filesystem_policy:",
          "  include_workdir: true",
          "  read_only:",
          "    - /usr",
          "    - /lib",
          "    - /lib64",
          "    - /bin",
          "    - /etc/ssl",
          "    - /etc/resolv.conf",
          "    - /run/systemd/resolve",
          "    - /sandbox",
          "  read_write:",
          "    - /tmp",
          ...extraWriteLines,
        ];

  const endpointLines = mergedHosts.flatMap((host) => [
    `      - host: ${host}`,
    "        port: 443",
    "        protocol: rest",
    "        tls: terminate",
    "        enforcement: enforce",
  ]);

  return [
    "# Generated by LiftOff (`liftoff sandbox policy`)",
    "# CNCF OpenShell (ai-openshell/openshell) zero-trust Landlock + seccomp_unotify + L7 egress policy",
    "version: 1",
    "",
    ...fsSection,
    "",
    "landlock:",
    "  compatibility: hard_requirement",
    "",
    "process:",
    "  run_as_user: sandbox",
    "  run_as_group: sandbox",
    "",
    "network_policies:",
    "  liftoff_egress:",
    "    name: liftoff-approved-https-egress",
    "    endpoints:",
    ...endpointLines,
    "",
  ].join("\n");
}

export function writeOpenShellPolicyFile(
  repoDir: string,
  opts: {
    sandboxMode: SandboxMode;
    allowedEgressHosts?: readonly string[];
    extraWriteDirs?: readonly string[];
  },
): string {
  const outPath = openShellPolicyPath(repoDir);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const yaml = generateOpenShellPolicyYaml({
    workspaceDir: path.join(repoDir, "agent", "workspace"),
    sandboxMode: opts.sandboxMode,
    allowedEgressHosts: opts.allowedEgressHosts,
    extraWriteDirs:
      opts.extraWriteDirs ??
      parseSandboxWriteDirs(process.env.AGENT_SANDBOX_WRITE_DIRS, repoDir),
  });
  fs.writeFileSync(outPath, yaml, "utf8");
  return outPath;
}

export function buildOpenShellSandboxInvocation(opts: {
  openshellPath?: string;
  policyPath: string;
  gatewayUrl?: string;
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}): SandboxedSpawnSpec {
  const openshellBin = opts.openshellPath ?? "openshell";
  const osArgs: string[] = ["sandbox", "create", "--no-keep", "--policy", opts.policyPath];
  if (opts.gatewayUrl?.trim()) {
    osArgs.push("--gateway", opts.gatewayUrl.trim());
  }
  osArgs.push("--", opts.command, ...opts.args);
  return {
    command: openshellBin,
    args: osArgs,
    env: {
      ...(opts.env ?? process.env),
      OPENSHELL_TELEMETRY_ENABLED: "false",
    },
    driverUsed: "openshell",
  };
}

export function inspectOsSandboxCapabilities(
  repoDir: string,
  opts?: {
    envOverrides?: Record<string, string | undefined>;
    platformOverride?: NodeJS.Platform;
    kernelReleaseOverride?: string;
    totalRamMbOverride?: number;
    bwrapPathOverride?: string | null;
    bwrapUsableOverride?: boolean;
    openshellPathOverride?: string | null;
    dockerAvailableOverride?: boolean;
  },
): OsSandboxPreflightReport {
  const cfgPath = path.join(repoDir, "agent.config.env");
  const fileCfg = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const merged: Record<string, string | undefined> = {
    ...fileCfg,
    ...process.env,
    ...(opts?.envOverrides ?? {}),
  };

  const configuredDriver = normalizeOsSandboxDriver(merged.AGENT_SANDBOX_DRIVER);
  const sandboxMode: SandboxMode =
    (merged.AGENT_SANDBOX ?? "read-only").trim().toLowerCase() === "workspace-write"
      ? "workspace-write"
      : "read-only";
  const cli = (merged.AGENT_CLI ?? "claude").trim().toLowerCase();
  const platform = opts?.platformOverride ?? process.platform;
  const kernel = parseLinuxKernelVersion(opts?.kernelReleaseOverride ?? os.release());
  const explicitRam = Number.parseInt(merged.HOST_RAM_MB ?? "", 10);
  const totalRamMb =
    opts?.totalRamMbOverride ??
    (Number.isFinite(explicitRam) && explicitRam >= 256
      ? explicitRam
      : Math.round(os.totalmem() / (1024 * 1024)));

  const bwrapPath =
    opts?.bwrapPathOverride !== undefined
      ? (opts.bwrapPathOverride ?? undefined)
      : platform === "linux"
        ? findExecutableOnPath("bwrap", merged.PATH ?? process.env.PATH ?? "")
        : undefined;
  const bwrapAvailable = Boolean(bwrapPath);
  const bwrapUsable =
    opts?.bwrapUsableOverride !== undefined
      ? opts.bwrapUsableOverride
      : bwrapAvailable && probeBwrapRuntimeUsable(bwrapPath);

  const openshellPath =
    opts?.openshellPathOverride !== undefined
      ? (opts.openshellPathOverride ?? undefined)
      : findExecutableOnPath("openshell", merged.PATH ?? process.env.PATH ?? "");
  const openshellAvailable = Boolean(openshellPath);
  const dockerAvailable =
    opts?.dockerAvailableOverride !== undefined
      ? opts.dockerAvailableOverride
      : Boolean(
          findExecutableOnPath("docker", merged.PATH ?? process.env.PATH ?? "") ||
            findExecutableOnPath("podman", merged.PATH ?? process.env.PATH ?? ""),
        );
  const gatewayUrl = merged.OPENSHELL_GATEWAY_URL?.trim() || undefined;
  const allowApiBilling = ["1", "true", "yes"].includes(
    (merged.ALLOW_API_KEY_BILLING ?? "").trim().toLowerCase(),
  );

  const warnings: string[] = [];
  const blockers: string[] = [];

  const hasOpenShellCompute = Boolean(gatewayUrl) || dockerAvailable;
  const hasOpenShellKernel =
    Boolean(gatewayUrl) || (platform === "linux" && kernel.supportsLandlockV3) || platform === "darwin";
  const openshellReady =
    openshellAvailable && hasOpenShellCompute && hasOpenShellKernel && (Boolean(gatewayUrl) || totalRamMb >= OPENSHELL_MIN_RAM_MB);

  if (platform === "linux" && bwrapAvailable && !bwrapUsable) {
    warnings.push(
      "bubblewrap (bwrap) is installed but unprivileged user namespaces are restricted by AppArmor/sysctl; run setup-runner-vm.sh or enable an AppArmor bwrap profile.",
    );
  }

  let resolvedDriver: ResolvedOsSandboxDriver = "native";
  if (configuredDriver === "auto") {
    const disableAutoBwrap = ["1", "true", "yes"].includes(
      (merged.LIFTOFF_DISABLE_BWRAP ?? "").trim().toLowerCase(),
    );
    resolvedDriver = !disableAutoBwrap && bwrapUsable ? "bwrap" : "native";
  } else if (configuredDriver === "bwrap") {
    resolvedDriver = "bwrap";
    if (platform !== "linux") {
      blockers.push(`AGENT_SANDBOX_DRIVER="bwrap" requires Linux (current platform: ${platform}).`);
    } else if (!bwrapAvailable) {
      blockers.push(
        `bubblewrap binary ("bwrap") not found on PATH. Install via "sudo apt-get install -y bubblewrap".`,
      );
    } else if (!bwrapUsable) {
      blockers.push(
        "bubblewrap failed unprivileged namespace probe (check kernel.apparmor_restrict_unprivileged_userns or /etc/apparmor.d/bwrap).",
      );
    }
  } else if (configuredDriver === "openshell") {
    resolvedDriver = "openshell";
    if (!openshellAvailable) {
      blockers.push(
        'OpenShell CLI ("openshell") not found on PATH. Install from https://github.com/ai-openshell/openshell/releases (Apache-2.0, CNCF).',
      );
    }
    if (!gatewayUrl && totalRamMb < OPENSHELL_MIN_RAM_MB) {
      blockers.push(
        `OpenShell local gateway + supervisor + container runtime requires >= 4 GB RAM (detected ${totalRamMb} MB). Keep $0 1 GB VMs on "bwrap" or point OPENSHELL_GATEWAY_URL at a remote K8s gateway.`,
      );
    }
    if (!gatewayUrl && platform === "linux" && !kernel.supportsLandlockV3) {
      blockers.push(
        `OpenShell Landlock ABI v3 requires Linux kernel >= 6.2 (detected ${kernel.raw}). Upgrade to Ubuntu 24.04+ or use "bwrap" on Debian 12 / Linux 6.1.`,
      );
    }
    if (!hasOpenShellCompute) {
      blockers.push(
        "OpenShell requires Docker >= 28.0, Podman 5.x, or OPENSHELL_GATEWAY_URL pointing to a Kubernetes OpenShell gateway.",
      );
    }
    if ((cli === "claude" || cli === "codex") && !allowApiBilling) {
      warnings.push(
        `OpenShell container profiles do not support host ${cli} flat-rate subscription OAuth tokens cleanly (claude requires API key; codex rotates single-use refresh tokens). Prefer "bwrap" for $0 subscription runs or set ALLOW_API_KEY_BILLING=true / OPENROUTER_API_KEY for OpenShell.`,
      );
    }
  }

  const estimatedExtraRamMb =
    resolvedDriver === "openshell" && !gatewayUrl ? 550 : resolvedDriver === "bwrap" ? 2 : 0;

  return {
    configuredDriver,
    resolvedDriver,
    sandboxMode,
    cli,
    platform,
    kernel,
    totalRamMb,
    bwrapAvailable,
    bwrapUsable,
    bwrapPath,
    openshellAvailable,
    openshellPath,
    dockerAvailable,
    gatewayUrl,
    openshellReady,
    estimatedExtraRamMb,
    policyPath: merged.OPENSHELL_POLICY_PATH?.trim() || openShellPolicyPath(repoDir),
    warnings,
    blockers,
  };
}

export function wrapSpawnWithOsSandbox(opts: {
  repoDir: string;
  command: string;
  args: string[];
  cwd: string;
  sandboxMode: SandboxMode;
  cli: CliProvider | string;
  env: NodeJS.ProcessEnv;
  extraReadOnlyBinds?: readonly string[];
  extraWriteDirs?: readonly string[];
}): SandboxedSpawnSpec {
  const report = inspectOsSandboxCapabilities(opts.repoDir, {
    envOverrides: opts.env as Record<string, string | undefined>,
  });

  if (report.resolvedDriver === "openshell") {
    if (report.blockers.length > 0) {
      throw new Error(`OpenShell preflight failed: ${report.blockers.join(" ")}`);
    }
    const allowedHosts = parseAllowedEgressHosts(opts.env.AGENT_ALLOWED_EGRESS_HOSTS);
    const policyFile = fs.existsSync(report.policyPath)
      ? report.policyPath
      : writeOpenShellPolicyFile(opts.repoDir, {
          sandboxMode: opts.sandboxMode,
          allowedEgressHosts: allowedHosts,
        });
    return buildOpenShellSandboxInvocation({
      openshellPath: report.openshellPath,
      policyPath: policyFile,
      gatewayUrl: report.gatewayUrl,
      command: opts.command,
      args: opts.args,
      env: opts.env,
    });
  }

  if (report.resolvedDriver === "bwrap") {
    if (report.blockers.length > 0) {
      throw new Error(`bubblewrap (bwrap) preflight failed: ${report.blockers.join(" ")}`);
    }
    return buildBwrapSandboxInvocation({
      bwrapPath: report.bwrapPath,
      command: opts.command,
      args: opts.args,
      cwd: opts.cwd,
      sandboxMode: opts.sandboxMode,
      cli: opts.cli,
      env: opts.env,
      extraReadOnlyBinds: opts.extraReadOnlyBinds,
      extraWriteDirs: opts.extraWriteDirs,
    });
  }

  return {
    command: opts.command,
    args: opts.args,
    env: opts.env,
    driverUsed: "native",
  };
}
