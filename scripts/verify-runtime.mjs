import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { verifySetup } from "./verify-setup.mjs";

const root = path.resolve(import.meta.dirname, "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const source = process.argv[2] === "--source";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-installed-"));
const install = path.join(tmp, "full installation");
const programs = path.join(tmp, "tools");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

async function exerciseScheduler(command, args, env, cwd) {
  fs.mkdirSync(cwd);
  const clock = new Date(Date.now() + 35 * 60_000).toISOString().slice(11, 16);
  const config = ['AGENT_SLUG=scheduled', 'AGENT_PAUSED=true', 'UI_ENABLED=false', 'STORAGE_BACKEND=none',
    `AGENT_SCHEDULE_ONCALENDAR="*-*-* ${clock}:00 UTC"`];
  fs.writeFileSync(path.join(cwd, "agent.config.env"), config.join("\n") + "\n");
  const heartbeat = path.join(cwd, ".agent-data/scheduler-status.json");
  const daemon = spawn(command, [...args, "daemon"], { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  const stopped = once(daemon, "close");
  const timeout = setTimeout(() => daemon.kill("SIGKILL"), 50_000);
  const run = (...params) => execFileSync(command, [...args, ...params], { cwd, env, encoding: "utf8", timeout: 10000 });
  try {
    const [message] = await Promise.race([once(daemon.stdout, "data"), stopped]);
    assert.match(String(message), /paused/i);
    assert.equal(fs.existsSync(heartbeat), false);
    run("resume", "--local-only");
    const deadline = Date.now() + 32_000;
    while (!fs.existsSync(heartbeat) && Date.now() < deadline && daemon.exitCode === null) await wait(250);
    const status = JSON.parse(run("status", "--json"));
    assert.equal(status.state, "Scheduled");
    assert.ok(Date.parse(status.next) > Date.now());
    assert.equal(JSON.parse(fs.readFileSync(heartbeat, "utf8")).pid, daemon.pid);
  } finally {
    daemon.kill("SIGTERM");
    await stopped;
    clearTimeout(timeout);
  }
  assert.equal(fs.existsSync(heartbeat), false);
}

async function exercise(runtime, command, args) {
  const home = path.join(tmp, runtime);
  const cwd = path.join(home, "working folder");
  fs.mkdirSync(cwd, { recursive: true });
  const env = { HOME: home, LIFTOFF_HOME_DIR: home, PATH: programs, TMPDIR: tmp, CI: "true", NO_OPEN_BROWSER: "1",
    LIFTOFF_MIGRATION_PASSPHRASE: randomBytes(32).toString("hex") };
  const options = { cwd, env, timeout: 25000, encoding: "utf8", stdio: "pipe" };
  const cli = (...params) => execFileSync(command, [...args, ...params], options).trim();
  const json = (...params) => JSON.parse(cli(...params, "--json"));
  function rejected(...params) {
    const result = spawnSync(command, [...args, ...params], options);
    if (result.error) throw result.error;
    assert.ok(result.status > 0, "Expected rejection of " + params.join(" "));
    return result.stderr + result.stdout;
  }
  assert.equal(cli("--version"), "liftoff " + version);
  const report = json("capabilities");
  assert.equal(report.runtime, runtime);
  if (!source) {
    assert.equal(report.version, version);
    assert.equal(report.engine, "node");
    assert.equal(report.engineVersion, process.version);
  }
  const mode = runtime === "node" ? "native" : "bundled";
  assert.deepEqual(report.capabilities, { bootstrap: mode, offboard: mode, pipeline: mode, deploy: mode, setup: mode, coding: mode });
  assert.equal(json("status").configured, false);
  await verifySetup(command, args, { cwd, env }, false);
  const data = path.join(cwd, ".agent-data/local-checks");
  const databases = fs.readdirSync(data).filter(name => name.endsWith(".db") && name !== "timer.db");
  assert.equal(databases.length, 1);
  const sqlite = process.getBuiltinModule("node:sqlite");
  assert.ok(sqlite, "Use a Node release with built-in SQLite to check the installed database.");
  const db = new sqlite.DatabaseSync(path.join(data, databases[0]), { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
  } finally {
    db.close();
  }
  const saved = json("status");
  assert.equal(saved.localCheck.attention, 1);
  assert.equal(saved.localCheck.next, undefined);
  assert.ok(saved.localCheck.last);
  assert.equal(saved.lastSuccess, undefined);
  const dir = path.join(home, "Finance team");
  const created = json("bootstrap", "Finance", "--dir", dir);
  assert.equal(created.agentSlug, "finance");
  options.cwd = dir;
  const config = path.join(dir, "agent.config.env");
  const original = fs.readFileSync(config);
  const plan = json("deploy", "-c", "docker", "--dry-run");
  assert.equal(plan.status, "dry_run");
  assert.equal(plan.deploymentVerified, false);
  assert.match(rejected("deploy", "-c", "digitalocean", "--strict-free", "--dry-run", "--json"), /billing|charges|paid/i);
  assert.match(rejected("cloud", "verify"), /dedicated VM/);
  assert.match(rejected("cloud", "runner-status", "../invalid"), /AGENT_SLUG/);
  assert.deepEqual(fs.readFileSync(config), original);
  assert.deepEqual(json("offboard").find(entry => entry.slug === "finance").scopes, ["remove"]);
  assert.equal(json("pause", "--local-only").paused, true);
  assert.equal(json("daemon", "--once").scheduleTick.due, false);
  assert.match(rejected("run"), /paused/i);
  assert.equal(json("resume", "--local-only").paused, false);
  assert.match(rejected("run"), /authentication|authenticated|login|not found|sign in|installed/i);
  assert.equal(json("status").lastSuccess, undefined);
  assert.equal(json("migrate-host", "-c", "docker", "--dry-run").stage, "planned");
  const { encryptedBundlePath } = json("migrate-host", "-c", "docker", "--prepare");
  assert.equal(json("migrate-host", "--verify", encryptedBundlePath).stage, "verified");
  const restored = path.join(home, "Recovered");
  assert.equal(json("migrate-host", "--restore", encryptedBundlePath, "--dir", restored).stage, "restored");
  assert.match(fs.readFileSync(path.join(restored, "agent.config.env"), "utf8"), /AGENT_PAUSED="true"/);

  const project = path.join(home, "Git project");
  fs.mkdirSync(project);
  const git = (...params) => execFileSync("git", params, { cwd: project, env, encoding: "utf8" });
  git("init", "-q");
  const file = path.join(project, "settings.json");
  fs.writeFileSync(file, "{}\n");
  git("add", "settings.json");
  git("-c", "user.name=LiftOff", "-c", "user.email=liftoff@localhost", "commit", "-qm", "Initial settings");
  const base = git("rev-parse", "HEAD").trim();
  const task = ["code-task", "set", "--project", project, "--file", "settings.json", "--check", "json", "--task", "Review settings"];
  assert.match(rejected(...task, "--allow-edits"), /writes are off/i);
  assert.match(rejected(...task, "--file", "../private"), /relative filenames/i);
  cli(...task);
  const patch = path.join(home, "changes.patch");
  for (const text of ['{"enabled":true}\n', '{"enabled":\n']) {
    fs.writeFileSync(file, text);
    fs.writeFileSync(patch, git("diff", "--no-ext-diff"));
    git("restore", "settings.json");
    const check = ["code-task", "check", "--patch", patch];
    if (text.endsWith("}\n")) {
      const result = JSON.parse(cli(...check));
      assert.equal(result.base, base);
      assert.equal(result.applied, false);
      assert.deepEqual(result.files, ["settings.json"]);
    } else assert.match(rejected(...check), /JSON syntax settings.json failed/);
  }
  assert.match(rejected("code-task", "review", "unpublished", "--ci"), /No draft recorded/);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(git("rev-parse", "HEAD").trim(), base);
  assert.match(rejected("remove", dir, "--cloud"), /offboard/);
  assert.equal(json("remove", dir).localDeleted, false);
  assert.ok(fs.existsSync(config));
  options.cwd = cwd;
  assert.equal(json("offboard").some(item => item.slug === "finance"), false);
  await exerciseScheduler(command, args, env, path.join(home, "scheduled agent"));
  console.log(runtime + " passed setup, SQLite history, scheduling, lifecycle, recovery and scoped Git checks.");
}

try {
  fs.mkdirSync(programs);
  for (const tool of ["python3", "git", "dirname", "readlink", "bash"]) {
    fs.symlinkSync(execFileSync("which", [tool], { encoding: "utf8" }).trim(), path.join(programs, tool));
  }
  if (source) {
    await exercise("node", process.execPath, ["--experimental-strip-types", path.join(root, "src/cli.ts")]);
  } else {
    const archive = path.resolve(process.argv[2]);
    assert.equal(fs.readFileSync(archive + ".sha256", "utf8").trim(), digest(archive) + "  " + path.basename(archive));
    fs.mkdirSync(install);
    execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", install]);
    const metadata = JSON.parse(fs.readFileSync(path.join(install, "release.json"), "utf8"));
    assert.equal(metadata.version, version);
    assert.equal(metadata.node, process.version);
    assert.equal(metadata.commit, commit);
    assert.equal(metadata.platform, process.platform + "-" + process.arch);
    assert.equal(metadata.packageSha256, digest(process.argv[3]));
    for (const runtime of ["node", "python", "go", "rust"]) {
      const executable = path.join(install, "bin", runtime === "node" ? "liftoff" : "liftoff-" + runtime);
      const alias = path.join(tmp, "linked " + runtime);
      fs.symlinkSync(executable, alias);
      assert.equal(execFileSync(alias, ["--version"], { cwd: tmp, encoding: "utf8" }).trim(), "liftoff " + version);
      await exercise(runtime, executable, []);
    }
    fs.renameSync(path.join(install, "engine/bin/node"), path.join(install, "engine/bin/unavailable"));
    for (const name of ["liftoff", "liftoff-go", "liftoff-python", "liftoff-rust"]) {
      const result = spawnSync(path.join(install, "bin", name), ["capabilities"], { cwd: tmp, encoding: "utf8" });
      assert.ok(result.status > 0, name + " must fail closed with a missing engine");
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
