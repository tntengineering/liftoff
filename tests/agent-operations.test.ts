import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { handleCodeTask, measureEdits, pendingPatches } from "../src/agent/code-task.ts";
import { history, recordAttempt } from "../src/agent/run-ledger.ts";
import { loadConfig } from "../src/config.ts";
import { registerAgentDirectory } from "../src/onboarding/fleet.ts";
import { configureRecovery, recoveryStatus, resetRecovery, scheduleTick } from "../src/onboarding/recovery.ts";
import { latestScheduledSlot, parseHumanSchedule } from "../src/onboarding/schedule.ts";
import { createStagedDraftTwinSync } from "../src/security/draft-staging.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase, type AgentItemRecord, type RunRecord, type StagedActionRecord } from "../src/storage/db.ts";
import { LocalStorageAdapter } from "../src/storage/index.ts";

function temporary(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-ops-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const cli = path.resolve("src/cli.ts");
const utc = (hour: number, minute: number) => Date.UTC(2026, 0, 7, hour, minute);
const iso = (hour: number, minute: number) => new Date(utc(hour, minute)).toISOString();
const calendar = parseHumanSchedule("every 60 minutes", "UTC").onCalendar;

function invoke(dir: string, ...args: string[]) {
  return execFileSync(process.execPath, ["--experimental-strip-types", cli, ...args], {
    encoding: "utf8", cwd: dir, stdio: "pipe", env: { ...process.env, AGENT_REPO_DIR: dir,
      AGENT_DATA_DIR: path.join(dir, "data"), STORAGE_BACKEND: "none", HOME: dir, USERPROFILE: dir,
      AGENT_SCHEDULE_ONCALENDAR: calendar },
  });
}

it("claims only the latest eligible minute once, even across a new CLI process", async t => {
  const dir = temporary(t);
  const data = path.join(dir, "data");
  invoke(dir, "recovery", "enable", "120");
  assert.equal(recoveryStatus(data).minutes, 120);
  configureRecovery(data, 120, calendar, utc(6, 0));
  const execute = async () => ({ status: invoke(dir, "--version").trim() });
  const tick = await scheduleTick(data, calendar, false, execute, utc(9, 13));
  assert.equal(tick.recovered, true);
  assert.match(tick.slotKey, /09:05/);
  assert.match(invoke(dir, "recovery", "status", "--json"), /"recovered":true/);
  assert.equal((await scheduleTick(data, calendar, false, execute, utc(9, 14))).due, false);
  const next = await Promise.all([0, 1].map(ms => scheduleTick(data, calendar, false, execute, utc(10, 5) + ms)));
  assert.equal(next.filter(item => item.due).length, 1);
  assert.equal(recoveryStatus(data).last?.recovered, false);
  invoke(dir, "recovery", "disable");
  assert.equal(recoveryStatus(data).minutes, 0);
  assert.throws(() => invoke(dir, "recovery", "enable", "1441"));
});

it("executes a missed minute once through two separate daemon processes", t => {
  const dir = temporary(t);
  const data = path.join(dir, "data");
  const now = Date.now();
  const due = new Date(now - 120_000).toISOString().slice(11, 16);
  const calendar = "*-*-* " + due + ":00 UTC";
  configureRecovery(data, 10, calendar, now - 300_000);
  const once = () => execFileSync(process.execPath, ["--experimental-strip-types", cli, "daemon", "--once", "--json"], {
    encoding: "utf8", cwd: dir, stdio: "pipe", env: { ...process.env, AGENT_REPO_DIR: dir, AGENT_DATA_DIR: data,
      STORAGE_BACKEND: "none", AGENT_SCHEDULE_ONCALENDAR: calendar, HOME: dir, USERPROFILE: dir,
      LIFTOFF_RUNNER_EXEC: "node --version", AGENT_PAUSED: "false" },
  });
  assert.match(once(), /"recovered": true/);
  assert.equal(recoveryStatus(data).last?.status, "completed");
  assert.match(once(), /"due": false/);
});

it("respects opt-in, the time window, timer changes, pauses, failed attempts and DST", async t => {
  const dir = temporary(t);
  const execute = async () => ({ status: invoke(dir, "--version").trim() });
  const tick = (hour: number, minute: number, paused = false) =>
    scheduleTick(dir, calendar, paused, execute, utc(hour, minute));
  assert.equal((await tick(6, 0)).due, false);
  assert.equal((await tick(6, 7)).due, false);
  configureRecovery(dir, 5, calendar, utc(7, 0));
  assert.equal((await tick(7, 11)).due, false);
  assert.equal((await tick(8, 5, true)).due, false);
  assert.equal((await tick(8, 6)).due, false);
  resetRecovery(dir);
  assert.equal((await tick(9, 6)).due, false);
  configureRecovery(dir, 60, "disabled", utc(10, 0));
  assert.equal((await tick(10, 6)).due, false);
  await assert.rejects(scheduleTick(dir, calendar, false, async () => ({
    status: invoke(dir, "recovery", "enable", "-2"),
  }), utc(11, 5)));
  assert.equal(recoveryStatus(dir).last?.status, "interrupted");
  assert.equal((await tick(11, 5)).due, false);
  assert.equal((await tick(11, 6)).due, false);
  const local = parseHumanSchedule("daily at 1:30am", "America/New_York").onCalendar;
  const start = Date.UTC(2026, 10, 1, 5);
  const first = latestScheduledSlot(local, start, start + 3_600_000);
  const second = latestScheduledSlot(local, start, start + 7_200_000);
  assert.equal(first?.time, start + 1_800_000);
  assert.equal(second?.time, start + 5_400_000);
  assert.notEqual(first?.slotKey, second?.slotKey);
});

it("reports the bundled release and rejects ambiguous or unavailable switches without touching data", t => {
  const dir = temporary(t);
  const data = path.join(dir, "data");
  configureRecovery(data, 45, calendar);
  const before = fs.readFileSync(path.join(data, "schedule.db"));
  const version = invoke(dir, "--version").trim().split(" ").at(-1);
  assert.ok(version && invoke(dir, "upgrade", "status", "--json").includes(version));
  assert.throws(() => invoke(dir, "upgrade", "apply", "latest"));
  assert.throws(() => invoke(dir, "upgrade", "apply", "../bad"));
  assert.throws(() => invoke(dir, "upgrade", "rollback"));
  assert.throws(() => invoke(dir, "upgrade", "plan", "--vm"));
  assert.deepEqual(fs.readFileSync(path.join(data, "schedule.db")), before);
});

function completed(hour: number, attention: number): RunRecord {
  return { runId: "run-" + hour, startedAt: iso(hour, 0), finishedAt: iso(hour, 2), status: "completed",
    cli: "codex", mode: "workspace", itemsTotal: 3, itemsActionRequired: attention, summaryMarkdown: "",
    metrics: { configuredModel: "local-model", cacheHits: 1, evaluatedCount: 2, failoverCount: 1 }, data: {} };
}

it("keeps failures across restart without storing prompt text or counting previews", async t => {
  const dir = temporary(t);
  const store = new LocalStorageAdapter(dir);
  await recordAttempt(store, { runId: "error-8", startedAt: iso(8, 0), finishedAt: iso(8, 1),
    updatedAt: iso(8, 1), state: "failed", stage: "429 private prompt" }, "codex");
  await recordAttempt(store, { runId: "dry", startedAt: iso(9, 0), finishedAt: iso(9, 1),
    updatedAt: iso(9, 1), state: "failed", stage: "private", preview: true }, "codex");
  const keys = await store.listObjects("status/attempts/");
  assert.equal(keys.length, 1);
  assert.ok(keys[0]);
  assert.doesNotMatch((await store.getObject(keys[0]))?.data.toString() ?? "", /private/);
  const { attempts } = await history(new LocalStorageAdapter(dir), [
    completed(7, 2), completed(10, 1), { ...completed(9, 3), metrics: { dryRun: true } },
  ]);
  assert.equal(attempts.length, 3);
  assert.equal(attempts[0]?.change, -1);
  assert.equal(attempts[1]?.reason, "Usage limit");
});

async function dashboard(t: TestContext, admin = true, daemon = false) {
  const repo = temporary(t);
  const data = path.join(repo, "data");
  fs.mkdirSync(data);
  const env = { AGENT_REPO_DIR: repo, AGENT_DATA_DIR: data,
    UI_ENABLED: "true", UI_AUTH_MODE: "auto", UI_LOCAL_DEV_EMAIL: "operator@localhost",
    UI_ADMIN_EMAILS: admin ? "operator@localhost" : "other@localhost", UI_AUTH_TOKEN: "",
    AGENT_MODE: "workspace", AGENT_SANDBOX: "workspace-write", AGENT_TRUST_MODE: "approval", STORAGE_BACKEND: "none" };
  const config = loadConfig(env);
  const server = await startUiServer({ config, port: 0, host: "127.0.0.1",
    daemonSchedule: daemon ? () => ({ calendar, live: config }) : undefined });
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.port;
  const get = async (view: string) => {
    const res = await fetch(base + "/operations?view=" + view);
    assert.equal(res.status, 200);
    return res.text();
  };
  const post = (route: string, fields: Record<string, string>, origin = base) =>
    fetch(base + route, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(fields), redirect: "manual" });
  return { get, post, config, file: path.join(data, "agent.db") };
}

it("limits recovery controls to daemon administrators and validates the requested window", async t => {
  const route = "/operations/recovery";
  const dashboardOnly = await dashboard(t);
  assert.equal((await dashboardOnly.post(route, { minutes: "20" })).status, 403);
  const viewer = await dashboard(t, false, true);
  assert.equal((await viewer.post(route, { minutes: "20" })).status, 403);
  const admin = await dashboard(t, true, true);
  assert.match(await admin.get("health"), /Enable recovery/);
  assert.equal((await admin.post(route, { minutes: "1500" })).status, 400);
  await admin.post(route, { minutes: "45" });
  assert.equal(recoveryStatus(admin.config.dataDir).minutes, 45);
  assert.match(await admin.get("health"), /Recover within 45 minutes/);
  await admin.post(route, { minutes: "0" });
  assert.equal(recoveryStatus(admin.config.dataDir).minutes, 0);
});

function item(runId: string, itemId: string, actionRequired: boolean): AgentItemRecord {
  return { runId, itemId, title: itemId, source: "local", status: "open", priority: "medium", actionRequired,
    nextStep: "", owner: "", summary: "", citations: [], raw: {}, updatedAt: iso(8, 0) };
}

it("compares stable item IDs and distinguishes a saved timeout from subscription exhaustion", async t => {
  const { get, file } = await dashboard(t);
  const db = new AgentDatabase(file);
  try {
    db.recordRun(completed(7, 1), [item("run-7", "a", true), item("run-7", "b", false), item("run-7", "c", false)]);
    db.recordRun(completed(8, 1), [item("run-8", "a", false), item("run-8", "c", false), item("run-8", "d", true)]);
    const checkpoint = { interruptedRunId: "run-9", fromCli: "codex", interruptedAt: iso(9, 1) };
    db.setState("continuation:active_checkpoint", { ...checkpoint, failureReason: "timed out" });
    const runs = await get("runs");
    assert.match(runs, /New items · 1<br>No longer listed · 1<br>Changed status, priority, owner, next step or attention · 1/);
    assert.match(await get("usage"), /Run interrupted on codex/);
    db.setState("continuation:active_checkpoint", { ...checkpoint, failureReason: "429 usage limit" });
    assert.match(await get("usage"), /Usage limit reported by codex/);
  } finally { db.close(); }
});

function action(): StagedActionRecord {
  return { id: "task-1", runId: "run-8", itemId: "1", status: "pending", kind: "http_request",
    title: "Review <draft>", rationale: "Editorial approval", payload: { stagingTwinId: "draft", impactReceipt: { qaPassed: false } },
    target: "", createdAt: iso(9, 1), updatedAt: iso(9, 1) };
}

function digest(body: string) {
  const value = /name="review_digest" value="([a-f0-9]{64})"/.exec(body)?.[1];
  assert.ok(value);
  return value;
}

it("shows failures, approvals and usage while keeping fleet records admin-only", async t => {
  const home = temporary(t);
  const prior = process.env.LIFTOFF_HOME_DIR;
  process.env.LIFTOFF_HOME_DIR = home;
  t.after(() => {
    if (prior === undefined) delete process.env.LIFTOFF_HOME_DIR;
    else process.env.LIFTOFF_HOME_DIR = prior;
  });
  const other = temporary(t);
  fs.writeFileSync(path.join(other, "agent.config.env"), "AGENT_NAME=Second agent\nAGENT_SLUG=second\nAGENT_PAUSED=true\n");
  registerAgentDirectory(other, home);
  const { get, post, file } = await dashboard(t);
  assert.match(await get("runs"), /No run history/);
  const db = new AgentDatabase(file);
  try {
    db.recordRun(completed(7, 2), []);
    db.recordRun(completed(8, 1), []);
    db.recordRun({ ...completed(9, 0), status: "failed" }, []);
    db.upsertStagedAction(action());
  } finally { db.close(); }
  const health = await get("health");
  assert.match(health, /Second agent/);
  assert.match(health, /Paused/);
  assert.match(health, /Failed/);
  assert.match(await get("runs"), /-1 since the previous completed run/);
  const usage = await get("usage");
  assert.match(usage, /codex \/ local-model/);
  assert.match(usage, /6 evaluations/);
  assert.match(usage, /3 account or model switches/);
  const inbox = await get("approvals");
  assert.match(inbox, /Review &lt;draft&gt;/);
  assert.doesNotMatch(inbox, /Approve publishing/);
  const fields = { action_id: action().id, decision: "dismiss", review_digest: digest(inbox) };
  assert.equal((await post("/actions/decide", fields, "https://example.org")).status, 403);
  await post("/actions/decide", { ...fields, review_digest: "old" });
  assert.match(await get("approvals"), /Review &lt;draft&gt;/);
  await post("/actions/decide", { ...fields, decision: "approve" });
  assert.match(await get("approvals"), /Review &lt;draft&gt;/);
  const decisions = await Promise.all([post("/actions/decide", fields), post("/actions/decide", fields)]);
  assert.equal(decisions.filter(result => /operations.*dismissed/.test(result.headers.get("location") ?? "")).length, 1);
  assert.match(await get("approvals"), /No pending decisions/);
  const viewer = await dashboard(t, false);
  assert.doesNotMatch(await viewer.get("health"), /Second agent/);
  assert.doesNotMatch(await viewer.get("usage"), /Estimated hosting costs/);
  assert.equal((await viewer.post("/operations/review", fields)).status, 403);
  assert.equal((await viewer.post("/actions/decide", fields)).status, 403);
});

it("opens the saved publishing preview and records a connected draft decision locally", async t => {
  const { config, file, get, post } = await dashboard(t);
  const { stagedAction, twin } = createStagedDraftTwinSync({
    repoDir: config.repoDir, dbPath: file, liveTargetUrl: "cms/weekly-report", resourceTitle: "Weekly report",
    beforeSnapshot: { title: "Previous report", content: "Archive" },
    proposedPayload: { title: "Weekly report", content: "This week’s report is ready." },
  });
  assert.equal(twin.impactReceipt.qaPassed, true);
  const inbox = await get("approvals");
  assert.ok(inbox.includes("/actions/" + stagedAction.id + "/preview"));
  const decision = await post("/actions/decide", { action_id: stagedAction.id, decision: "approve",
    review_digest: digest(inbox) });
  assert.match(decision.headers.get("location") ?? "", /executed/);
  const db = new AgentDatabase(file, { readOnly: true });
  try {
    assert.match(db.getStagedAction(stagedAction.id)?.executionResult ?? "", /ready for production promotion/);
  } finally { db.close(); }
  assert.match(await get("approvals"), /No pending decisions/);
});

it("rechecks the exact coding patch and saves one receipt without editing the project", async t => {
  const { config, get, post } = await dashboard(t);
  const project = temporary(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();
  git("init", "-q");
  const file = "note.txt";
  const text = "Before\n";
  fs.writeFileSync(path.join(project, file), text);
  git("add", file);
  git("-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "Initial");
  handleCodeTask(config, ["set", "--project", project, "--file", file, "--task", "Update the note", "--allow-edits"]);
  const work = temporary(t);
  fs.writeFileSync(path.join(work, file), "After\n");
  const result = measureEdits(work, [{ file, text }]);
  const dir = path.join(config.runsDir, "run-1", "code-review");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "review.txt"), ["run-1", project, git("rev-parse", "HEAD"), ""].join("\n"));
  fs.writeFileSync(path.join(dir, "change.patch"), result.patch);
  const fields = { action_id: "run-1", decision: "approve", review_digest: digest(await get("approvals")) };
  const decide = () => post("/operations/review", fields);
  fs.appendFileSync(path.join(dir, "review.txt"), "Second revision");
  await decide();
  assert.equal(pendingPatches(config).rows.length, 1);
  fields.review_digest = digest(await get("approvals"));
  const response = await decide();
  assert.match(response.headers.get("location") ?? "", /recorded/);
  assert.equal(pendingPatches(config).rows.length, 0);
  assert.match(handleCodeTask(config, ["review", "run-1"]), /"decision":"approve"/);
  assert.equal(fs.readFileSync(path.join(project, file), "utf8"), text);
  assert.equal(git("status", "--porcelain"), "");
  assert.doesNotMatch((await decide()).headers.get("location") ?? "", /recorded/);
});
