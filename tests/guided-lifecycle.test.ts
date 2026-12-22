import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { assessChecks } from "../src/agent/code-checks.ts";
import { handleCodeTask, loadCodeTask, measureEdits, publishCodeReview } from "../src/agent/code-task.ts";
import { loadConfig } from "../src/config.ts";
import { registerAgentDirectory } from "../src/onboarding/fleet.ts";
import { applySpreadsheetRecipe } from "../src/onboarding/guided-table.ts";
import { LocalChecks } from "../src/onboarding/local-checks.ts";
import { confirmOffboard, offboardInventory, previewOffboard } from "../src/onboarding/offboard.ts";
import { nextAction, readRunStatus, recordScheduler } from "../src/onboarding/run-status.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase } from "../src/storage/db.ts";

function temporary(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-lifecycle-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}

it("records the first result, preserves it across samples and reloads, and verifies the effective silent mode", async t => {
  const repoDir = temporary(t);
  const config = loadConfig({ AGENT_REPO_DIR: repoDir, UI_LOCAL_DEV_EMAIL: "setup@localhost", UI_AUTH_MODE: "auto", STORAGE_BACKEND: "local", AGENT_DATA_DIR: path.join(repoDir, ".agent-data") });
  const server = await startUiServer({ config, port: 0, host: "127.0.0.1", enableLocalSetupWizard: true });
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.port;
  const setup = () => fetch(base + "/setup").then(res => res.text());
  const post = (route: string, body: Record<string, string>, origin = base) => fetch(base + "/setup/" + route,
    { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(body), redirect: "manual" });
  const saved = await post("apply-recipe", { recipe_id: "ad-spend-guard", rows: "Budget\t120\t100" });
  assert.equal(saved.headers.get("location"), "/setup#local-checks");
  const checks = new LocalChecks(repoDir);
  t.after(() => checks.close());
  const initial = checks.status();
  assert.ok(initial?.lastSuccess);
  assert.equal(initial.results[0]?.attention, 1);
  const reopened = readRunStatus(repoDir, {}, false, false);
  assert.equal(reopened.localCheck?.last, initial.lastSuccess);
  assert.equal(reopened.localCheck?.attention, 1);
  assert.equal(reopened.localCheck?.next, undefined);
  assert.equal(reopened.lastSuccess, undefined);
  assert.match(nextAction(reopened), /flagged results/);
  await fetch(base + "/setup?demo=call-lead-scorer").then(res => res.text());
  const html = await setup();
  assert.equal(checks.status()?.results.length, 1);
  assert.doesNotMatch(html, /id="frequency"/);
  assert.match(html, /Update rows/);
  assert.match((await post("checks", { action: "start", source: initial.key, interval: "1" })).headers.get("location") ?? "", /error=/);
  const key = html.match(/action="\/setup\/trust"[^>]*>\s*<input[^>]+value="(\w+)"/)?.[1];
  assert.ok(key);
  assert.equal((await post("trust", { key, stage: "shadow" }, "null")).status, 403);
  assert.match((await post("trust", { key, stage: "shadow" })).headers.get("location") ?? "", /flash=/);
  const silent = await setup();
  assert.match(silent, /· shadow<\/h3>/);
  assert.match(silent, /Explain my results/);
  assert.match((await post("explain", { key })).headers.get("location") ?? "", /error=/);
  assert.match((await post("trust", { key, stage: "approval", agree: "yes" })).headers.get("location") ?? "", /error=/);
  assert.equal(checks.status()?.lastSuccess, initial.lastSuccess);
  assert.equal(fs.existsSync(config.runsDir), false);
});

it("blocks viewer changes and silent trials without consent", async t => {
  const repoDir = temporary(t);
  const config = loadConfig({ AGENT_REPO_DIR: repoDir, UI_LOCAL_DEV_EMAIL: "viewer@localhost",
    UI_ADMIN_EMAILS: "operator@localhost", UI_AUTH_MODE: "auto", STORAGE_BACKEND: "local" });
  const server = await startUiServer({ config, port: 0, host: "127.0.0.1", enableLocalSetupWizard: true });
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.port;
  for (const route of ["trust", "explain", "offboard"]) {
    const res = await fetch(base + "/setup/" + route, { method: "POST", headers: { Origin: base }, redirect: "manual" });
    assert.equal(res.status, 403);
  }
  assert.deepEqual(fs.readdirSync(repoDir), []);
});

it("separates new, recurring and explicitly resolved rows without treating missing or ambiguous names as resolved", async t => {
  const root = temporary(t);
  const checks = new LocalChecks(root);
  t.after(() => checks.close());
  const read = async (rows: string) => {
    applySpreadsheetRecipe(root, "ad-spend-guard", rows, true);
    const state = checks.status();
    assert.ok(state);
    await checks.control("check", state.key);
    return checks.status()?.results[0]?.findings.map(f => [f.title, f.change]);
  };
  await read("A\t120\t100\nB\t120\t100\nC\t120\t100");
  assert.deepEqual(await read("A\t123\t100\nC\t90\t100\nD\t150\t100"), [["D", "New"], ["A", "Recurring"], ["C", "Resolved"]]);
  assert.deepEqual(await read("A\t90\t100\nA\t140\t100"), [["A", undefined], ["A", undefined]]);
  assert.deepEqual(await read("A\t80\t100"), [["A", undefined]]);
});

it("keeps paused and removed cohosts protected and ties removal to the selected directory even with duplicate slugs", async t => {
  const homeDir = temporary(t);
  const context = { homeDir, cwd: homeDir };
  const first = path.join(homeDir, "CloudAgents", "first");
  const other = path.join(homeDir, "CloudAgents", "second");
  for (const dir of [first, other]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "agent.config.env"), "AGENT_SLUG=agent\nGCP_PROJECT_ID=project\nGCE_INSTANCE_NAME=agent-runner\nAGENT_PAUSED=true\n");
    registerAgentDirectory(dir, homeDir);
  }
  const list = offboardInventory(context);
  assert.equal(list.length, 2);
  const target = list.find(a => a.dir === other);
  assert.ok(target);
  assert.deepEqual(target.scopes, ["remove"]);
  await assert.rejects(previewOffboard(context, target.key, "vm"), /shared server/);
  const plan = await previewOffboard(context, target.key, "remove");
  await assert.rejects(confirmOffboard(context, target.key, plan.scope, plan.token, "DELETE agent"), /match/);
  fs.appendFileSync(path.join(other, "agent.config.env"), "AGENT_NAME=Second\n");
  await assert.rejects(confirmOffboard(context, target.key, plan.scope, plan.token, plan.phrase), /selection changed/);
  const updated = offboardInventory(context).find(a => a.dir === other);
  assert.ok(updated);
  const fresh = await previewOffboard(context, updated.key, "remove");
  await confirmOffboard(context, updated.key, fresh.scope, fresh.token, fresh.phrase);
  assert.deepEqual(offboardInventory(context).map(a => a.dir), [first]);
  assert.deepEqual(offboardInventory(context)[0]?.scopes, ["remove"]);
  assert.ok(fs.existsSync(path.join(other, "agent.config.env")));
  registerAgentDirectory(other, homeDir);
  assert.equal(offboardInventory(context).length, 2);
});

it("lists dedicated choices, fails closed without a provider CLI and preserves an agent with an unreachable server", async t => {
  const homeDir = temporary(t);
  const dir = path.join(homeDir, "CloudAgents", "only");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "agent.config.env"), "AGENT_SLUG=only\nGCP_PROJECT_ID=project\n");
  const ctx = { homeDir, cwd: dir };
  const [agent] = offboardInventory(ctx);
  assert.ok(agent);
  assert.deepEqual(agent.scopes, ["remove", "vm", "vm-ui", "storage"]);
  const previous = process.env.PATH;
  try {
    process.env.PATH = homeDir;
    await assert.rejects(previewOffboard(ctx, agent.key, "vm"), /Nothing was deleted/);
    assert.equal(offboardInventory(ctx)[0]?.key, agent.key);
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
});

it("distinguishes a saved schedule, live timer, missing hosted evidence and paused state", t => {
  const dir = temporary(t);
  const data = path.join(dir, ".agent-data");
  const calendar = "*-*-* 07:07:00 America/New_York";
  const env = { AGENT_SCHEDULE_ONCALENDAR: calendar };
  assert.equal(readRunStatus(dir, env, false, false).state, "Schedule saved");
  assert.equal(readRunStatus(dir, env, false, true).state, "Status unknown");
  recordScheduler(data, calendar);
  assert.ok(readRunStatus(dir, env, false, false).next);
  assert.equal(readRunStatus(dir, env, true, false).state, "Paused");
  recordScheduler(data);
  assert.equal(readRunStatus(dir, env, false, false).next, undefined);
  const db = new AgentDatabase(path.join(data, "agent.db"));
  db.close();
  assert.equal(readRunStatus(dir, env, false, false).state, "Schedule saved");
});

it("builds a real scoped Git diff, checks JavaScript, rejects out-of-scope changes and leaves the project clean", async t => {
  const project = temporary(t);
  const repoDir = temporary(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project, encoding: "utf8" });
  git("init", "-q");
  const original = [{ file: "index.js", text: "export const label = 'Hello';\n" }];
  const file = path.join(project, "index.js");
  fs.writeFileSync(file, original[0]?.text ?? "");
  git("add", "index.js");
  git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-qm", "Initial file");
  const config = loadConfig({ AGENT_REPO_DIR: repoDir, AGENT_DATA_DIR: path.join(repoDir, ".agent-data"), AGENT_SANDBOX: "read-only" });
  const args = ["set", "--project", project, "--task", "Adjust greeting", "--file", "index.js"];
  assert.throws(() => handleCodeTask(config, [...args, "--allow-edits"]), /writes are off/);
  assert.throws(() => handleCodeTask(config, [...args, "--file", "../index.js"]), /relative filenames/);
  assert.throws(() => handleCodeTask(config, [...args, "--allow-edits", "--output", "draft"]), /--allow-push/);
  assert.throws(() => handleCodeTask(config, [...args, "--require-check", "CI"]), /draft PR/);
  assert.throws(() => handleCodeTask(config, [...args, "--check", "npm test"]), /Choose --check/);
  handleCodeTask(config, args);
  assert.equal(loadCodeTask(config)?.edits, false);
  const work = temporary(t);
  fs.copyFileSync(file, path.join(work, "index.js"));
  assert.equal(measureEdits(work, original).patch, "");
  fs.writeFileSync(path.join(work, "index.js"), "export const label = 'Hello, Guest';\n");
  const result = measureEdits(work, original);
  assert.ok(result.passed);
  assert.deepEqual(result.files, ["index.js"]);
  assert.match(result.patch, /\+export const label = 'Hello, Guest';/);
  assert.ok(result.checks.includes("Project tests skipped"));
  git("config", "user.name", "Test");
  git("config", "user.email", "test@localhost");
  const writable = { ...config, sandbox: config.sandbox };
  writable.sandbox = "workspace-write";
  handleCodeTask(writable, [...args, "--allow-edits", "--output", "branch"]);
  const task = loadCodeTask(writable);
  assert.ok(task);
  const head = git("rev-parse", "HEAD").trim();
  const patchFile = path.join(repoDir, "edit.patch");
  fs.writeFileSync(patchFile, result.patch);
  assert.match(handleCodeTask(config, ["check", "--patch", patchFile]), /JavaScript syntax index.js passed/);
  assert.throws(() => handleCodeTask(config, ["check", "morning", "--patch", patchFile]), /Choose a saved run ID/);
  assert.throws(() => handleCodeTask(config, ["check", "../other"]), /Invalid run ID/);
  assert.equal(git("status", "--porcelain"), "");
  await assert.rejects(publishCodeReview(config, task, head, result.patch, "blocked"), /approved/);
  await assert.rejects(publishCodeReview({ ...writable, trustMode: "shadow" }, task, head, result.patch, "silent"), /Shadow/);
  assert.match(await publishCodeReview(writable, task, head, result.patch, "morning"), /Local branch/);
  assert.equal(git("rev-parse", "HEAD").trim(), head);
  assert.match(git("show", "liftoff/morning:index.js"), /Hello, Guest/);
  const published = git("rev-parse", "liftoff/morning").trim();
  assert.throws(() => assessChecks(published, head, [], []), /commit changed/);
  assert.throws(() => assessChecks(published, published, [], ["Unit tests"]), /MISSING/);
  for (const result of ["SKIPPED", "FAILURE", "CANCELLED", "PENDING"]) {
    assert.throws(() => assessChecks(published, published, [{ name: "Unit tests", result }], ["Unit tests"]), /unconfirmed/);
  }
  const checks = [{ name: "Unit tests", result: "SUCCESS" }, { name: "Deploy", result: "SKIPPED" }];
  assert.match(assessChecks(published, published, checks, ["Unit tests"]), /Required CI passed/);
  assert.throws(() => assessChecks(published, published, checks, ["Deploy"]), /SKIPPED/);
  assert.throws(() => assessChecks(published, published, checks, []), /SKIPPED/);
  fs.writeFileSync(path.join(work, "index.js"), "const broken = \n");
  assert.equal(measureEdits(work, original).passed, false);
  fs.writeFileSync(path.join(work, "other.js"), "");
  assert.throws(() => measureEdits(work, original), /outside the approved scope/);
  assert.equal(git("status", "--porcelain"), "");
  handleCodeTask(config, ["clear"]);
  assert.equal(loadCodeTask(config), undefined);
});

it("runs requested syntax checks on scoped copies and preserves a failed patch", t => {
  const work = temporary(t);
  const original = [
    { file: "data.json", text: "{}\n" },
    { file: "task.py", text: "print(1)\n" },
    { file: "task.sh", text: "exit 0\n" },
  ];
  for (const { file, text } of original) fs.writeFileSync(path.join(work, file), text);
  const checks = ["json", "python", "shell"];
  const data = path.join(work, "data.json");
  fs.writeFileSync(data, "[1]\n");
  const passed = measureEdits(work, original, checks);
  assert.equal(passed.passed, true);
  assert.ok(passed.checks.includes("Python syntax task.py passed"));
  assert.ok(passed.checks.includes("Bash syntax task.sh passed"));
  fs.writeFileSync(data, "[1,\n");
  const failed = measureEdits(work, original, checks);
  assert.equal(failed.passed, false);
  assert.ok(failed.checks.includes("JSON syntax data.json failed"));
  assert.match(failed.patch, /\+\[1,/);
  fs.unlinkSync(data);
  assert.equal(measureEdits(work, original.slice(1), ["json"]).passed, false);
});
