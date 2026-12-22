import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { z } from "zod";
import { parseEnvFileContent } from "../src/config.ts";
import {
  CURATED_BLUEPRINTS,
  exportShareableBlueprint,
  importShareableBlueprint,
} from "../src/onboarding/blueprints.ts";
import { applyStarterRecipe, runPracticePreview } from "../src/onboarding/recipes.ts";
import { parseHumanSchedule, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";

const manifestSchema = z.object({
  schemaVersion: z.literal("liftoff.blueprint.manifest.v1"),
  blueprintId: z.string().min(1),
  agents: z.array(z.looseObject({ slug: z.string(), schedule: z.string() })).min(1),
  integritySha256: z.string().length(64),
});

for (const blueprint of CURATED_BLUEPRINTS) {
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
