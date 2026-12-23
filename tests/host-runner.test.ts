import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { startUiServer } from "../src/server/serve.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { buildSubscriptionSafeEnv } from "../src/cli-runner/executor.ts";
import { receiveInputs } from "../src/agent/pre-run.ts";
import { loadConfig } from "../src/config.ts";
import { resolveRunNow } from "../src/onboarding/cloud-ops.ts";
import { prepareInputs } from "../src/host-prepare.ts";
import { createRunnerHost } from "../src/host-runner.ts";
import { PreconditionFailedError, STORAGE_KEYS } from "../src/storage/adapter.ts";
import { AgentDatabase, publishDatabaseToStorage, syncDatabaseFromStorage } from "../src/storage/db.ts";
import { HostStorageAdapter } from "../src/storage/host.ts";
import { createStorageAdapter } from "../src/storage/index.ts";
import { LocalStorageAdapter } from "../src/storage/local.ts";

function directory(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync("/tmp/lo-host-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function listen(t: TestContext, dir: string, server: http.Server) {
  const socket = path.join(dir, "host.sock");
  server.listen(socket);
  await once(server, "listening");
  t.after(() => { server.close(); });
  return socket;
}

it("preserves binary SQLite snapshots, metadata, conditional writes and deletion over the host socket", async t => {
  const dir = directory(t);
  const storage = new LocalStorageAdapter(path.join(dir, "objects"));
  const socket = await listen(t, dir, createRunnerHost({ storage }));
  const client = new HostStorageAdapter(socket, storage.kind);
  assert.equal(await client.statObject(STORAGE_KEYS.db), null);
  assert.equal(await client.getObject(STORAGE_KEYS.db), null);
  const dbPath = path.join(dir, "agent.db");
  const db = new AgentDatabase(dbPath);
  db.setCachedStep("host", "local", { saved: true });
  db.close();
  await publishDatabaseToStorage(dbPath, client, new Date().toISOString(), "0");
  assert.deepEqual(await client.statObject(STORAGE_KEYS.db), await storage.statObject(STORAGE_KEYS.db));
  await assert.rejects(client.putObject(STORAGE_KEYS.db, "", { ifVersionMatch: "0" }), PreconditionFailedError);
  const restored = path.join(dir, "restored.db");
  await syncDatabaseFromStorage(restored, client);
  const copy = new AgentDatabase(restored);
  assert.deepEqual(copy.getCachedStep("host", "local"), { saved: true });
  copy.close();
  const key = STORAGE_KEYS.annotationsPrefix + "/updated.json";
  const meta = await client.putObject(key, "", { ifVersionMatch: "0" });
  await client.putObject(key, "updated", { ifVersionMatch: meta.version });
  await assert.rejects(client.putObject(key, "", { ifVersionMatch: meta.version }), PreconditionFailedError);
  assert.deepEqual(await client.listObjects("annotations/"), [key]);
  await client.deleteObject(key);
  assert.equal(await storage.getObject(key), null);
  await assert.rejects(client.getObject("unrelated/file"), /400/);
  await assert.rejects(client.getObject("db/unrelated"), /400/);
  await assert.rejects(client.deleteObject(STORAGE_KEYS.db), /400/);
  await assert.rejects(client.listObjects(""), /400/);
  await assert.rejects(client.putObject("db/../unrelated/file", ""), /400/);
});

for (const backend of ["s3", "gcs"]) {
  it(`queues and acknowledges one real CLI trigger via the ${backend} client with local host storage`, async t => {
    const dir = directory(t);
    const storage = new LocalStorageAdapter(path.join(dir, "objects"));
    const socket = await listen(t, dir, createRunnerHost({ storage }));
    const env = {
      PATH: process.env.PATH, HOME: dir, AGENT_REPO_DIR: dir, AGENT_DATA_DIR: dir,
      STORAGE_BACKEND: backend, LIFTOFF_STORAGE_SOCKET: socket,
      LIFTOFF_RUNNER_EXEC: `mkdir ${dir}/dispatched`,
    };
    const cli = path.resolve("src/cli.ts");
    const run = (...args: string[]) => promisify(execFile)(process.execPath, ["--experimental-strip-types", cli, ...args], { env, cwd: dir });
    await run(backend === "s3" ? "run-now" : "trigger");
    const first = await run("watch-trigger", "--once");
    assert.doesNotMatch(first.stderr, /watch-trigger error/);
    assert.equal(fs.existsSync(path.join(dir, "dispatched")), true);
    const ack = await storage.getObject(STORAGE_KEYS.pipelineTrigger);
    assert.match(ack?.data.toString() ?? "", /"handled": true/);
    const second = await run("watch-trigger", "--once");
    assert.doesNotMatch(second.stderr + second.stdout, /watch-trigger error|Handling trigger/);
  });
}

it("keeps local and disabled storage independent from host credentials", t => {
  const dir = directory(t);
  for (const backend of ["local", "none"]) {
    const config = loadConfig({ AGENT_REPO_DIR: dir, STORAGE_BACKEND: backend, LIFTOFF_STORAGE_SOCKET: "/unused" });
    const store = createStorageAdapter(config);
    assert.equal(store.kind, backend);
    assert.ok(!(store instanceof HostStorageAdapter));
  }
});

it("runs a fixed executable in a fresh directory and returns only the named input files", async t => {
  const dir = directory(t);
  const program = path.join(dir, "pre-run");
  fs.writeFileSync(program, `#!/bin/sh
set -eu
test "$#" = 0
test -z "\${AGENT_REPO_DIR:-}"
test -z "\${LIFTOFF_STORAGE_SOCKET:-}"
printf '[]' > "$LIFTOFF_OUTPUT_DIR/signals.json"
date -u > "$LIFTOFF_OUTPUT_DIR/time.txt"
pwd > "$HOME/private"
`, { mode: 0o700 });
  const socket = await listen(t, dir, createRunnerHost({ program }));
  const first = await receiveInputs(socket, dir);
  const next = await receiveInputs(socket, dir);
  assert.notEqual(first, next);
  assert.deepEqual(fs.readdirSync(first).sort(), ["signals.json", "time.txt"]);
  assert.equal(fs.statSync(first).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(first, "time.txt")).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(first, "signals.json"), "utf8"), "[]");
  fs.writeFileSync(program, "#!/bin/sh\nexit 1\n");
  await assert.rejects(receiveInputs(socket, dir), /Pre-run failed/);
  assert.equal(fs.readdirSync(dir).filter(file => file.startsWith("inputs-")).length, 2);
});

it("rejects unsafe programs, missing outputs, linked files and oversized exports", async t => {
  const dir = directory(t);
  const program = path.join(dir, "pre-run");
  for (const command of [
    "exit 0",
    'ln -s "$HOME" "$LIFTOFF_OUTPUT_DIR/data.json"',
    'dd if=/dev/zero of="$LIFTOFF_OUTPUT_DIR/data.csv" bs=1048576 count=9',
  ]) {
    fs.writeFileSync(program, "#!/bin/sh\n" + command + "\n", { mode: 0o700 });
    await assert.rejects(prepareInputs(program), /Invalid pre-run output/);
  }
  fs.chmodSync(program, 0o777);
  await assert.rejects(prepareInputs(program), /ownership/);
});

it("skips paused runs and stops a real pipeline before model sign-in when host preparation fails", async t => {
  const dir = directory(t);
  const program = path.join(dir, "pre-run");
  fs.writeFileSync(program, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const server = createRunnerHost({ program });
  const socket = await listen(t, dir, server);
  let calls = 0;
  server.on("request", () => { calls += 1; });
  const config = loadConfig({
    AGENT_REPO_DIR: dir, AGENT_DATA_DIR: dir, STORAGE_BACKEND: "local", AGENT_CLI: "codex",
    LIFTOFF_PRE_RUN_SOCKET: socket, AGENT_PAUSED: "true",
  });
  const result = await runAgentPipeline({ config });
  assert.equal(result.status, "paused");
  assert.equal(calls, 0);
  await assert.rejects(runAgentPipeline({ config: { ...config, paused: false } }), /Pre-run failed/);
  assert.equal(calls, 1);
  const status = await createStorageAdapter(config).getObject(STORAGE_KEYS.pipelineStatus);
  assert.match(status?.data.toString() ?? "", /Pre-run failed/);
});

it("runs the standalone host process over a private socket without systemd", {
  skip: !process.getuid?.(),
}, async t => {
  const dir = directory(t);
  const program = path.join(dir, "pre-run");
  const socket = path.join(dir, "standalone.sock");
  fs.writeFileSync(program, '#!/bin/sh\ndate -u > "$LIFTOFF_OUTPUT_DIR/time.txt"\n', { mode: 0o700 });
  const child = spawn(process.execPath, ["--experimental-strip-types", path.resolve("src/host-runner.ts")], {
    env: { LIFTOFF_LISTEN_SOCKET: socket, LIFTOFF_PRE_RUN_PROGRAM: program, TMPDIR: dir },
    stdio: "inherit",
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  for (let i = 0; !fs.existsSync(socket) && child.exitCode === null && i < 150; i++) await delay(20);
  const inputs = await receiveInputs(socket, dir);
  assert.equal(fs.statSync(socket).mode & 0o777, 0o660);
  assert.deepEqual(fs.readdirSync(inputs), ["time.txt"]);
  const done = once(child, "close");
  child.kill();
  await done;
  assert.equal(fs.existsSync(socket), false);
});

it("keeps host controls out of the model subprocess environment", () => {
  const env = buildSubscriptionSafeEnv({
    LIFTOFF_PRE_RUN_SOCKET: "/run/host/prepare.sock", LIFTOFF_STORAGE_SOCKET: "/run/host/storage.sock",
  });
  assert.equal(env.LIFTOFF_PRE_RUN_SOCKET, undefined);
  assert.equal(env.LIFTOFF_STORAGE_SOCKET, undefined);
});

it("routes run-now by configured transport and keeps other clouds off gcloud", t => {
  const dir = directory(t);
  const config = path.join(dir, "agent.config.env");
  for (const target of ["aws", "lightsail", "azure", "digitalocean", "hetzner", "linode", "ssh"]) {
    fs.writeFileSync(config, `AGENT_SLUG=reports\nDEPLOY_TARGET=${target}\nDEPLOY_SSH_HOST=localhost\n`);
    const route = resolveRunNow(dir);
    assert.ok(route.kind === "ssh");
    assert.equal(route.args[1], "localhost");
    assert.match(route.args.at(-1) ?? "", /systemctl start reports-run.service/);
  }
  fs.writeFileSync(config, "DEPLOY_TARGET=fly\nSTORAGE_BACKEND=s3\n");
  assert.deepEqual(resolveRunNow(dir), { kind: "queue", remote: true });
  fs.writeFileSync(config, "DEPLOY_TARGET=gcp\nGCP_PROJECT_ID=local-test\n");
  assert.equal(resolveRunNow(dir).kind, "gcloud");
  fs.writeFileSync(config, "DEPLOY_SSH_HOST=localhost\nAGENT_PAUSED=true\n");
  assert.throws(() => resolveRunNow(dir), /Resume/);
});

for (const backend of ["local", "s3", "gcs", "none"]) {
  it(`checks dashboard Run now through a local daemon with ${backend} settings`, async t => {
    const dir = directory(t);
    const storage = new LocalStorageAdapter(path.join(dir, "objects"));
    const socket = backend === "s3" || backend === "gcs"
      ? await listen(t, dir, createRunnerHost({ storage })) : "";
    const env = {
      HOME: dir, PATH: process.env.PATH, AGENT_REPO_DIR: dir, AGENT_DATA_DIR: dir,
      AGENT_PAUSED: "false", AGENT_SCHEDULE_ONCALENDAR: "disabled",
      STORAGE_BACKEND: backend, LIFTOFF_STORAGE_SOCKET: socket,
      LIFTOFF_RUNNER_EXEC: `mkdir ${dir}/dispatched`,
    };
    const token = randomUUID();
    const config = loadConfig({ ...env, UI_ENABLED: "true", UI_AUTH_MODE: "token", UI_AUTH_TOKEN: token });
    const ui = await startUiServer({ config, port: 0, host: "127.0.0.1" });
    try {
      const response = await fetch(`http://127.0.0.1:${ui.port}/trigger`, {
        method: "POST", headers: { Accept: "application/json", Authorization: "Bearer " + token },
      });
      if (backend === "none") {
        assert.equal(response.status, 409);
        z.object({ queued: z.literal(false), error: z.string() }).parse(await response.json());
        return;
      }
      assert.equal(response.status, 202);
      const { trigger } = z.object({
        queued: z.literal(true), trigger: z.object({ requestId: z.string() }),
      }).parse(await response.json());
      const result = await promisify(execFile)(process.execPath,
        ["--experimental-strip-types", path.resolve("src/cli.ts"), "daemon", "--once"], { env, cwd: dir });
      assert.doesNotMatch(result.stderr, /watch-trigger error/);
      assert.ok(fs.existsSync(path.join(dir, "dispatched")));
      const ack = await createStorageAdapter(config).getObject(STORAGE_KEYS.pipelineTrigger);
      assert.ok(ack);
      z.object({ requestId: z.literal(trigger.requestId), handled: z.literal(true) })
        .parse(JSON.parse(ack.data.toString()));
    } finally {
      await ui.close();
    }
  });
}
