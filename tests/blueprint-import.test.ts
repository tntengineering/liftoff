import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { z } from "zod";
import { loadConfig, parseEnvFileContent } from "../src/config.ts";
import {
  CURATED_BLUEPRINTS,
  exportShareableBlueprint,
  importShareableBlueprint,
} from "../src/onboarding/blueprints.ts";
import { saveWizardSettings } from "../src/onboarding/cloud-ops.ts";
import { applyStarterRecipe, runPracticePreview } from "../src/onboarding/recipes.ts";
import { nextScheduledRuns, parseHumanSchedule, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";

const manifestSchema = z.object({
  schemaVersion: z.literal("liftoff.blueprint.manifest.v1"),
  blueprintId: z.string().min(1),
  agents: z.array(z.looseObject({ slug: z.string(), schedule: z.string() })).min(1),
  integritySha256: z.string().length(64),
});

const INVALID_ZONE = /time zone/;

function readSettings(file: string) {
  return parseEnvFileContent(fs.readFileSync(file, "utf8"));
}

for (const blueprint of CURATED_BLUEPRINTS) {
  it(`preserves ${blueprint.id} settings on unchanged and schedule-only saves`, async t => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-save-"));
    t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
    await importShareableBlueprint({ source: blueprint.id, targetDir: repoDir });
    const configPath = path.join(repoDir, "agent.config.env");
    const original = fs.readFileSync(configPath, "utf8");
    const before = parseEnvFileContent(original);
    const prior = exportShareableBlueprint({ repoDir }).blueprint;
    const config = loadConfig({ ...before, AGENT_REPO_DIR: repoDir });
    function save(scheduleInput: string) {
      return saveWizardSettings(repoDir, {
        agentName: config.name, agentSlug: config.slug, cli: config.cli, mode: config.mode,
        scheduleInput, timezone: config.timezone, uiEnabled: before.UI_ENABLED === "true",
        adminEmails: before.UI_ADMIN_EMAILS ?? "",
      });
    }
    assert.ok(before.AGENT_SCHEDULE);
    assert.equal(config.judge.model, blueprint.agents[0]?.judgeId);
    save(before.AGENT_SCHEDULE);
    assert.equal(fs.readFileSync(configPath, "utf8"), original);
    const changed = "weekdays at 4:30pm";
    const { onCalendar } = save(changed);
    const saved = readSettings(configPath);
    assert.deepEqual(saved, {
      ...before, AGENT_SCHEDULE: changed, AGENT_SCHEDULE_ONCALENDAR: onCalendar,
    });
    assert.equal(loadConfig({ ...saved, AGENT_REPO_DIR: repoDir }).judge.model, config.judge.model);
    const after = exportShareableBlueprint({ repoDir }).blueprint;
    assert.deepEqual(after.quietHours, prior.quietHours);
    assert.equal(after.recommendedCloud, prior.recommendedCloud);
    assert.deepEqual(after.agents, prior.agents.map((agent, i) => i === 0 ? { ...agent, schedule: changed } : agent));
  });

  const download = path.resolve("website/public/blueprints", blueprint.id + ".liftoff.json");
  for (const source of [blueprint.id, download]) {
    it(`imports ${path.basename(source)} with one local agent and the team's chosen schedule`, async (t) => {
      const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-plan-"));
      t.after(() => fs.rmSync(targetDir, { recursive: true, force: true }));
      const result = await importShareableBlueprint({ source, targetDir });
      const [primary, ...planned] = blueprint.agents;
      assert.ok(primary);
      assert.deepEqual(result.blueprint, blueprint);
      assert.equal(result.configuredAgent, primary.slug);
      assert.deepEqual(result.plannedAgents, planned.map(agent => agent.slug));
      assert.deepEqual(result.installedAgents, blueprint.agents.map(agent => agent.slug));
      assert.equal(result.hostingStarted, false);
      assert.equal(result.timezone, "America/New_York");
      assert.equal(result.usedDefaultTimezone, true);
      assert.ok(result.nextStepPrompt.includes("America/New_York as the default"));
      assert.match(result.nextStepPrompt, /1 agent configured locally/);
      assert.match(result.nextStepPrompt, /planned for later/);
      assert.match(result.nextStepPrompt, /liftoff preview --sample/);
      assert.match(result.nextStepPrompt, /Hosting has not started/);

      const saved = manifestSchema.parse(JSON.parse(fs.readFileSync(path.join(targetDir, "agent/blueprint.manifest.json"), "utf8")));
      assert.equal(saved.blueprintId, blueprint.id);
      assert.deepEqual(saved.agents, blueprint.agents);
      assert.equal(saved.integritySha256, blueprint.integritySha256);
      const cfg = parseEnvFileContent(fs.readFileSync(path.join(targetDir, "agent.config.env"), "utf8"));
      assert.equal(cfg.ACTIVE_BLUEPRINT_ID, blueprint.id);
      assert.equal(cfg.ACTIVE_RECIPE_ID, primary.recipeId);
      assert.equal(cfg.AGENT_SLUG, primary.slug);
      assert.equal(cfg.AGENT_SANDBOX, "read-only");
      assert.equal(cfg.AGENT_BILLING_FAILSAFE, "confirm");
      assert.equal(cfg.AGENT_SCHEDULE, primary.schedule);
      const calendar = cfg.AGENT_SCHEDULE_ONCALENDAR;
      assert.equal(calendar, parseHumanSchedule(primary.schedule, cfg.AGENT_TIMEZONE).onCalendar);
      if (blueprint.id === "inbound-call-and-revops-desk") {
        assert.equal(cfg.AGENT_SCHEDULE, "every 15 minutes");
        assert.equal(shouldRunScheduledTick(calendar, new Date("2026-12-22T08:15:00-05:00")).due, true);
      }

      const preview = await runPracticePreview({ repoDir: targetDir, skipLiveFetch: true });
      assert.equal(preview.dataSource, "sample_preview");
      assert.ok(preview.itemsChecked > 0);
      assert.equal(preview.scheduleSummary, primary.schedule);
      const named = await runPracticePreview({ repoDir: targetDir, recipeId: primary.recipeId, skipLiveFetch: true });
      assert.equal(named.scheduleSummary, primary.schedule);
    });
  }
}

it("keeps the next three winter and summer runs when transferring a Pacific schedule", async t => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-transfer-"));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const timezone = "America/Los_Angeles";
  const { configPath } = applyStarterRecipe(repoDir, "pr-incident-triage", { timezone, scheduleInput: "weekdays at 9am" });
  const { blueprint, outPath } = exportShareableBlueprint({ repoDir });
  const primary = blueprint.agents[0];
  assert.ok(primary);
  assert.equal(primary.timezone, timezone);
  const targetDir = path.join(repoDir, "imported");
  const result = await importShareableBlueprint({ source: outPath, targetDir });
  assert.equal(result.usedDefaultTimezone, false);
  assert.equal(result.timezone, timezone);
  const before = readSettings(configPath);
  const after = readSettings(path.join(targetDir, "agent.config.env"));
  assert.equal(after.AGENT_TIMEZONE, timezone);
  assert.ok(before.AGENT_SCHEDULE_ONCALENDAR && after.AGENT_SCHEDULE_ONCALENDAR);
  for (const start of ["2026-12-21", "2026-06-22"]) {
    const date = new Date(start);
    const expected = nextScheduledRuns(before.AGENT_SCHEDULE_ONCALENDAR, date);
    assert.equal(expected.runs.length, 3);
    assert.equal(expected.runs[0]?.getUTCHours(), date.getUTCMonth() === 11 ? 17 : 16);
    assert.deepEqual(nextScheduledRuns(after.AGENT_SCHEDULE_ONCALENDAR, date), expected);
  }
  primary.timezone = "Invalid/Zone";
  fs.writeFileSync(outPath, JSON.stringify(blueprint));
  const invalidDir = path.join(repoDir, "invalid");
  await assert.rejects(importShareableBlueprint({ source: outPath, targetDir: invalidDir }), INVALID_ZONE);
  assert.equal(fs.existsSync(invalidDir), false);
});

it("keeps the imported plan until the user replaces it with a standalone recipe", async (t) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-replace-plan-"));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
  const source = "inbound-call-and-revops-desk";
  const imported = await importShareableBlueprint({ source, targetDir: repoDir });
  const exported = exportShareableBlueprint({ repoDir });
  assert.deepEqual(exported.blueprint.agents.map(agent => agent.slug), imported.installedAgents);
  const replacement = applyStarterRecipe(repoDir, "call-lead-scorer", { replace: true });
  const cfg = parseEnvFileContent(fs.readFileSync(replacement.configPath, "utf8"));
  assert.equal(cfg.ACTIVE_BLUEPRINT_ID, "");
  assert.equal(cfg.AGENT_SCHEDULE, "every 30 minutes");
  assert.equal(exportShareableBlueprint({ repoDir }).blueprint.agents.length, 1);
});
