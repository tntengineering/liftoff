import { execFileSync, type SpawnSyncOptions, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ResolvedBashRuntime {
  available: boolean;
  bashBinary: string;
  flavor: "native-posix" | "git-bash" | "wsl-bash" | "missing";
  installHint: string;
}

export interface CrossPlatformSpawnSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

/**
 * Resolves a command on Windows (`win32`) so `.cmd` / `.bat` shims installed by npm,
 * winget, Google Cloud SDK (`gcloud.cmd`), or Azure CLI (`az.cmd`) execute cleanly on
 * Node.js 22/24+ without triggering `EINVAL` (CVE-2024-27980) when `shell` is omitted.
 */
export function resolveCrossPlatformSpawnSpec(
  command: string,
  args: readonly string[],
  opts?: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  },
): CrossPlatformSpawnSpec {
  const platform = opts?.platform ?? process.platform;
  if (platform !== "win32") {
    return { command, args: [...args] };
  }

  const env = opts?.env ?? process.env;
  const resolvedPath = findWindowsCommandOnPath(command, env);
  const lower = (resolvedPath ?? command).toLowerCase();

  if (lower.endsWith(".exe") || (!lower.endsWith(".cmd") && !lower.endsWith(".bat") && resolvedPath)) {
    return {
      command: resolvedPath ?? command,
      args: [...args],
    };
  }

  if (lower.endsWith(".cmd") || lower.endsWith(".bat") || !resolvedPath) {
    const targetCmd = resolvedPath ?? command;
    const comspec = env.ComSpec || env.COMSPEC || "C:\\Windows\\System32\\cmd.exe";
    const quotedLine = [quoteForWindowsCmd(targetCmd), ...args.map(quoteForWindowsCmd)].join(" ");
    return {
      command: comspec,
      args: ["/d", "/s", "/c", `"${quotedLine}"`],
      windowsVerbatimArguments: true,
    };
  }

  return { command, args: [...args] };
}

export function execCrossPlatformSync(
  command: string,
  args: readonly string[],
  opts?: SpawnSyncOptions,
): string {
  const spec = resolveCrossPlatformSpawnSpec(command, args, {
    env: opts?.env,
  });
  const res = spawnSync(spec.command, spec.args, {
    ...opts,
    encoding: "utf8",
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    const err = new Error(
      `Command "${command}" exited with status ${res.status}: ${String(res.stderr ?? "").trim()}`,
    ) as Error & { stdout?: string; stderr?: string; status?: number | null };
    err.stdout = String(res.stdout ?? "");
    err.stderr = String(res.stderr ?? "");
    err.status = res.status;
    throw err;
  }
  return String(res.stdout ?? "");
}

function findWindowsCommandOnPath(command: string, env: NodeJS.ProcessEnv): string | undefined {
  if (command.includes("\\") || command.includes("/") || path.isAbsolute(command)) {
    if (fs.existsSync(command)) return command;
  }
  const rawPath = env.PATH ?? env.Path ?? "";
  const rawExts = env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  const dirs = rawPath.split(";").map((d) => d.trim()).filter(Boolean);
  const hasExt = /\.[a-z0-9]+$/i.test(command);
  const exts = hasExt
    ? [""]
    : [".exe", ".cmd", ".bat", ...rawExts.split(";").map((e) => e.trim().toLowerCase()).filter(Boolean)];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${command}${ext}`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function quoteForWindowsCmd(arg: string): string {
  const clean = String(arg).replace(/\r?\n/g, " ");
  if (clean.length > 0 && !/[\s"&|<>^()%!]/.test(clean)) {
    return clean;
  }
  // Escape internal double quotes and percent expansion signs for cmd.exe /d /s /c
  const escaped = clean.replace(/%/g, "%%").replace(/"/g, '""');
  return `"${escaped}"`;
}

/**
 * Locates a working POSIX `bash` executable across macOS, Linux, and Windows 10/11.
 * On Windows, prefers Git for Windows (`Git\bin\bash.exe`) over `System32\bash.exe`
 * because `System32\bash.exe` is often an unconfigured WSL stub and does not inherit
 * Win32 `winget` cloud CLIs (`gcloud.cmd`, `az.cmd`, `aws.exe`) as cleanly as Git Bash.
 */
export function resolveCrossPlatformBash(opts?: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  probeFileExists?: (filePath: string) => boolean;
}): ResolvedBashRuntime {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const exists = opts?.probeFileExists ?? ((p: string) => fs.existsSync(p));

  if (platform !== "win32") {
    return {
      available: true,
      bashBinary: env.LIFTOFF_BASH_BIN?.trim() || "bash",
      flavor: "native-posix",
      installHint: "",
    };
  }

  const explicit = env.LIFTOFF_BASH_BIN?.trim();
  if (explicit && exists(explicit)) {
    return {
      available: true,
      bashBinary: explicit,
      flavor: "git-bash",
      installHint: "",
    };
  }

  const programFiles = env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");

  const gitBashCandidates = [
    path.win32.join(programFiles, "Git", "bin", "bash.exe"),
    path.win32.join(programFiles, "Git", "usr", "bin", "bash.exe"),
    path.win32.join(programFilesX86, "Git", "bin", "bash.exe"),
    path.win32.join(localAppData, "Programs", "Git", "bin", "bash.exe"),
  ];

  for (const candidate of gitBashCandidates) {
    if (exists(candidate)) {
      return {
        available: true,
        bashBinary: candidate,
        flavor: "git-bash",
        installHint: "",
      };
    }
  }

  if (!opts?.probeFileExists) {
    try {
      const whereOut = execFileSync("where.exe", ["bash"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 4_000,
      });
      const lines = whereOut
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const nonSystem32 = lines.find((l) => !l.toLowerCase().includes("\\windows\\system32\\bash.exe"));
      if (nonSystem32 && exists(nonSystem32)) {
        return {
          available: true,
          bashBinary: nonSystem32,
          flavor: "git-bash",
          installHint: "",
        };
      }
      const wslBash = lines.find((l) => l.toLowerCase().includes("\\windows\\system32\\bash.exe"));
      if (wslBash) {
        const probe = spawnSync(wslBash, ["-c", "echo ok"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 4_000,
        });
        if (probe.status === 0 && probe.stdout.trim() === "ok") {
          return {
            available: true,
            bashBinary: wslBash,
            flavor: "wsl-bash",
            installHint: "",
          };
        }
      }
    } catch {
      // Fall through to guided Windows install hint
    }
  }

  return {
    available: false,
    bashBinary: "bash",
    flavor: "missing",
    installHint:
      "Windows provisioning scripts require Git Bash (Git for Windows). Install it in one command with `winget install --id Git.Git -e --source winget` (or deploy to Cloudflare with `-c cloudflare` or 1-click Browser Cloud Shell with zero local shell required).",
  };
}

export function toPosixScriptPath(scriptPath: string, repoDir?: string): string {
  const rel = repoDir ? path.relative(repoDir, scriptPath) : scriptPath;
  const normalized = rel.replace(/\\/g, "/");
  if (normalized.startsWith(".") || normalized.startsWith("/")) {
    return normalized;
  }
  return `./${normalized}`;
}

export function runPosixScriptCrossPlatform(
  scriptPath: string,
  scriptArgs: readonly string[],
  opts: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
  },
): void {
  const bashRt = resolveCrossPlatformBash({ env: opts.env });
  if (!bashRt.available) {
    throw new Error(bashRt.installHint);
  }
  const posixScript =
    process.platform === "win32" ? toPosixScriptPath(scriptPath, opts.cwd) : scriptPath;
  execFileSync(bashRt.bashBinary, [posixScript, ...scriptArgs], {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdio: "inherit",
  });
}

/**
 * Copies text to the OS clipboard across macOS (`pbcopy`), Windows (`clip.exe`),
 * and Linux (`wl-copy` / `xclip`) without external dependencies.
 */
export function copyTextToSystemClipboard(
  text: string,
  platform: NodeJS.Platform = process.platform,
): { copied: boolean; tool?: string } {
  const candidates: Array<{ cmd: string; args: string[] }> =
    platform === "darwin"
      ? [{ cmd: "pbcopy", args: [] }]
      : platform === "win32"
        ? [{ cmd: "clip.exe", args: [] }]
        : [
            { cmd: "wl-copy", args: [] },
            { cmd: "xclip", args: ["-selection", "clipboard"] },
          ];

  for (const c of candidates) {
    try {
      const res = spawnSync(c.cmd, c.args, {
        input: text,
        encoding: "utf8",
        stdio: ["pipe", "ignore", "ignore"],
        timeout: 4_000,
      });
      if (res.status === 0) {
        return { copied: true, tool: c.cmd };
      }
    } catch {
      // Try next clipboard binary
    }
  }
  return { copied: false };
}
