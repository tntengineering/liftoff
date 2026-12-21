#!/usr/bin/env node
/**
 * Fast, zero-dependency Claude Code & OpenAI Codex Hook Runner (`PreToolUse` & `Stop`).
 * - Fast-path (<5ms) no-op when no `agent/org-policy.json` or `~/.liftoff/org-policy.json` is enrolled,
 *   so developer sessions without an enrolled non-tech role profile run with zero latency.
 * - When an org role profile (`marketer`, `analyst`, `operator`, `builder`) is enrolled via
 *   `liftoff guard enroll`, enforces `PreToolUse` blast-radius checks and `Stop` protected snapshots.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mode = (process.argv[2] || "pretool").trim().toLowerCase();
const rawStdin = fs.readFileSync(0, "utf8");

let payload = {};
try {
  payload = rawStdin.trim() ? JSON.parse(rawStdin) : {};
} catch {
  payload = {};
}

const cwd = typeof payload.cwd === "string" && payload.cwd.trim() ? payload.cwd.trim() : process.cwd();
const homeDir = process.env.LIFTOFF_HOME_DIR || os.homedir();
const repoPolicy = path.join(cwd, "agent", "org-policy.json");
const globalPolicy = path.join(homeDir, ".liftoff", "org-policy.json");

if (!fs.existsSync(repoPolicy) && !fs.existsSync(globalPolicy)) {
  process.exit(0);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRootCandidate = path.resolve(scriptDir, "..", "..", "..");
const distCli = path.join(repoRootCandidate, "dist", "cli.js");
const srcCli = path.join(repoRootCandidate, "src", "cli.ts");
const subcommand = mode === "stop" ? "hook-stop" : "hook-pretool";

let result;
if (fs.existsSync(distCli)) {
  result = spawnSync(process.execPath, [distCli, "guard", subcommand], {
    cwd,
    input: rawStdin,
    encoding: "utf8",
  });
} else if (fs.existsSync(srcCli)) {
  result = spawnSync(process.execPath, ["--experimental-strip-types", srcCli, "guard", subcommand], {
    cwd,
    input: rawStdin,
    encoding: "utf8",
  });
} else {
  result = spawnSync("npx", ["--yes", "@tntgrowth/liftoff@latest", "guard", subcommand], {
    cwd,
    input: rawStdin,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
}

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
process.exit(result.status ?? 0);
