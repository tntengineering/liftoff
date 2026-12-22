import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { z } from "zod";
import { loadConfig, parseEnvFileContent } from "../src/config.ts";
import { importShareableBlueprint } from "../src/onboarding/blueprints.ts";
import { previewSchedule, reviewRunAccess, savedScheduleWarning } from "../src/onboarding/run-review.ts";
import { startUiServer, type RunningServer } from "../src/server/serve.ts";

const schedulePreviewSchema = z.object({
  runs: z.array(z.iso.datetime()).max(3),
  onCalendar: z.string().min(1),
  timeZone: z.string().min(1),
  description: z.string().min(1),
});

it("previews future slots in the scheduler's time zone and identifies a saved conflict", () => {
  const after = new Date("2026-12-22T11:02:00Z");
  const preview = previewSchedule("every evening at 7 ET", "UTC", after);
  assert.equal(preview.timeZone, "America/New_York");
  assert.equal(preview.runs.length, 3);
  assert.equal(preview.runs[0]?.toISOString(), "2026-12-23T00:00:00.000Z");
  assert.match(preview.description, /7:00 PM/);
  assert.deepEqual(previewSchedule("manual", "UTC", after).runs, []);
  assert.throws(() => previewSchedule(" ", "UTC", after), /Enter a schedule/);
  assert.equal(savedScheduleWarning({ AGENT_SCHEDULE_ONCALENDAR: preview.onCalendar }), undefined);
  assert.ok(savedScheduleWarning({ AGENT_SCHEDULE: "every 45 minutes", AGENT_SCHEDULE_ONCALENDAR: preview.onCalendar }));
});

it("reports the local schedule and approval settings through the CLI", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-review-cli-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  await importShareableBlueprint({ source: "inbound-call-and-revops-desk", targetDir: cwd });
  const cli = (...args: string[]) => execFileSync(process.execPath, [path.resolve("bin/liftoff.mjs"), ...args], {
    cwd, encoding: "utf8", timeout: 15_000,
    env: { HOME: cwd, PATH: process.env.PATH, STORAGE_BACKEND: "none", AGENT_TRUST_MODE: "shadow" },
  });
  const args = ["resolve-schedule", "--schedule", "every 15 minutes", "--timezone", "America/New_York"];
  const schedule = schedulePreviewSchema.parse(JSON.parse(cli(...args, "--json")));
  assert.equal(schedule.onCalendar, cli(...args).trim());
  assert.equal(schedule.runs.length, 3);
  const status = z.object({
    stage: z.literal("shadow"),
    access: z.object({
      workspace: z.literal("Read only"),
      billing: z.literal("API key billing off"),
      digests: z.literal("Slack"),
      actions: z.string(),
    }),
  }).parse(JSON.parse(cli("trust", "status", "--json")));
  assert.match(status.access.actions, /hold/i);
});

it("shows the current local plan and requires confirmation before replacing an older timer", async (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-review-"));
  let server: RunningServer | undefined;
  t.after(async () => {
    await server?.close();
    fs.rmSync(repoDir, { recursive: true, force: true });
  });
  const plan = await importShareableBlueprint({ source: "inbound-call-and-revops-desk", targetDir: repoDir });
  const configPath = path.join(repoDir, "agent.config.env");
  const original = fs.readFileSync(configPath, "utf8");
  const stale = original.replace("*:00/15:00", "*:00/30:00");
  assert.notEqual(original, stale);
  fs.writeFileSync(configPath, stale);
  const config = loadConfig({ AGENT_REPO_DIR: repoDir, AGENT_DATA_DIR: path.join(repoDir, ".agent-data"),
    STORAGE_BACKEND: "local", UI_ENABLED: "true", UI_AUTH_MODE: "auto" });
  const access = reviewRunAccess(config, "shadow");
  assert.match(access.actions, /hold/i);
  assert.ok(reviewRunAccess(config, "approval").actions.includes("Internal digests can still go out automatically"));
  assert.equal(access.digests, "Slack");
  assert.equal(access.workspace, "Read only");
  assert.match(reviewRunAccess(config, undefined).actions, /unavailable/);
  server = await startUiServer({ config, port: 0, host: "127.0.0.1", enableLocalSetupWizard: true });
  const base = "http://127.0.0.1:" + server.port;
  const post = (route: string, fields: Record<string, string>) => fetch(base + route, {
    method: "POST", headers: { Origin: base }, body: new URLSearchParams(fields), redirect: "manual",
  });
  const html = await (await fetch(base + "/setup")).text();
  assert.match(html, /Planned for later/);
  assert.match(html, /Try this agent’s example/);
  assert.match(html, /name="replace_timer"/);
  assert.match(html, /Digest destinations<\/dt><dd>Slack/);
  assert.ok(html.includes("For a silent evaluation"));
  assert.ok(html.includes("liftoff trust set shadow"));
  assert.ok(html.includes("Shadow holds both actions and internal digests"));
  const example = await (await fetch(base + "/setup?demo=call-lead-scorer")).text();
  assert.match(example, /Sample preview only/);
  assert.ok(!example.includes('name="replace" value="yes"'));
  const fields = { schedule: "every 15 minutes", timezone: "America/New_York" };
  const valid = await post("/setup/schedule-preview", fields);
  assert.equal(valid.status, 200);
  const preview = schedulePreviewSchema.parse(await valid.json());
  assert.equal(preview.runs.length, 3);
  assert.equal(preview.timeZone, fields.timezone);
  const invalid = await post("/setup/schedule-preview", { ...fields, schedule: "every 45 minutes" });
  assert.equal(invalid.status, 400);
  const { error } = z.object({ error: z.string() }).parse(await invalid.json());
  assert.match(error, /evenly spaced/);
  const denied = await post("/setup/save", fields);
  assert.match(denied.headers.get("location") ?? "", /error=/);
  assert.equal(fs.readFileSync(configPath, "utf8"), stale);
  const prior = parseEnvFileContent(stale);
  const timer = prior.AGENT_SCHEDULE_ONCALENDAR;
  assert.ok(timer);
  for (const schedule of ["*-*-* 25:00:00 UTC", "*-*-* 09:15:30 UTC"]) {
    const invalidFields: Record<string, string> = { ...fields, schedule, replace_timer: timer };
    assert.equal((await post("/setup/schedule-preview", invalidFields)).status, 400);
    const response = await post("/setup/save", invalidFields);
    assert.ok(response.headers.get("location")?.includes("error="));
    assert.equal(fs.readFileSync(configPath, "utf8"), stale);
  }
  const future = await post("/setup/schedule-preview", { ...fields, schedule: "2096-02-29 08:00:00 UTC" });
  assert.equal(future.status, 200);
  assert.ok(schedulePreviewSchema.parse(await future.json()).description.includes("100 days"));
  const saved = await post("/setup/save", { ...fields, agent_name: "Lead review", replace_timer: timer });
  assert.match(saved.headers.get("location") ?? "", /flash=/);
  const final = parseEnvFileContent(fs.readFileSync(configPath, "utf8"));
  assert.equal(final.AGENT_SLUG, plan.configuredAgent);
  assert.equal(final.ACTIVE_BLUEPRINT_ID, prior.ACTIVE_BLUEPRINT_ID);
  assert.equal(final.AGENT_SCHEDULE_ONCALENDAR, preview.onCalendar);
  assert.equal(savedScheduleWarning(final), undefined);
});
