import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { campaignSource } from "../src/agent/business-accounts.ts";
import { loadConnectorsConfig } from "../src/agent/connectors.ts";
import { applySpreadsheetRecipe } from "../src/onboarding/guided-table.ts";
import { LocalChecks } from "../src/onboarding/local-checks.ts";
import { applyStarterRecipe } from "../src/onboarding/recipes.ts";
import { renderCheckCenter } from "../src/server/check-center.ts";
import { connectAccount } from "../src/server/business-setup.ts";

it("runs one local timer per workspace and recovers a missing snapshot without losing history", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-schedule-"));
  const first = new LocalChecks(root);
  const other = new LocalChecks(root);
  try {
    assert.equal(first.status(), undefined);
    const recipe = "ad-spend-guard";
    applySpreadsheetRecipe(root, recipe, "Budget\t120\t100", false);
    const { key } = first.status()!;
    assert.match(renderCheckCenter(first.status()), /schedule off/);
    await assert.rejects(first.control("start", key, -1), /frequency/);
    await first.control("start", key, 15);
    const live = first.status()!;
    assert.ok(live.active && live.nextAt && live.lastSuccess);
    assert.equal(live.results[0]?.findings[0]?.label, "Over budget");
    assert.ok(renderCheckCenter(live).includes("Pause checks"));
    await assert.rejects(other.control("start", key, 15), /Another Setup/);
    await assert.rejects(first.control("start", key, 15), /Pause/);
    await first.control("pause", key);
    assert.equal(first.status()?.nextAt, undefined);
    assert.equal(first.status()?.paused, true);
    assert.match(renderCheckCenter(other.status()), /Stopped/);
    fs.unlinkSync(path.join(root, ".agent-data", "imported-signals.json"));
    await other.control("check", key);
    assert.equal(other.status()?.lastSuccess, live.lastSuccess);
    assert.match(renderCheckCenter(other.status()), /Retry check/);
    applySpreadsheetRecipe(root, recipe, "Budget\t90\t100", true, true);
    await other.control("start", key, 1);
    assert.equal(other.status()?.results[0]?.attention, 0);
    assert.equal(other.status()?.results.length, 3);
    fs.appendFileSync(path.join(root, "agent.config.env"), "EMERGENCY_LOCKDOWN=true\n");
    assert.equal(other.status()?.active, false);
    await assert.rejects(first.control("check", key), /locked/);
  } finally {
    first.close();
    other.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects invalid account options before reads, prevents stale controls and disconnects without deleting rules", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-sources-"));
  const runner = new LocalChecks(root);
  try {
    assert.throws(() => campaignSource("abc", "10"), /numeric/);
    assert.throws(() => campaignSource("1", "10.999"), /two decimal/);
    assert.throws(() => applyStarterRecipe(root, "landing-page-qa", { accountSource: campaignSource("1", "10") }), /matches/);
    await assert.rejects(connectAccount(root, new URLSearchParams({ recipe_id: "ad-spend-guard" })), /numeric/);
    assert.deepEqual(fs.readdirSync(root), []);
    applySpreadsheetRecipe(root, "call-lead-scorer", "Lead\tMissed call", false);
    const { key } = runner.status()!;
    await runner.control("start", key, 1);
    await assert.rejects(connectAccount(root, new URLSearchParams({ recipe_id: "call-lead-scorer" })), /replacement/);
    applyStarterRecipe(root, "ad-spend-guard", { replace: true, accountSource: campaignSource("1", "10") });
    const changed = runner.status()!;
    assert.equal(changed.active, false);
    assert.equal(changed.results.length, 0);
    await assert.rejects(runner.control("check", key), /source changed/);
    assert.throws(() => runner.disconnect(key), /Refresh/);
    const before = fs.readFileSync(path.join(root, "agent", "RUBRIC.md"), "utf8");
    runner.disconnect(changed.key);
    assert.equal(runner.status(), undefined);
    assert.equal(loadConnectorsConfig(root).sources.length, 0);
    assert.equal(fs.readFileSync(path.join(root, "agent", "RUBRIC.md"), "utf8"), before);
  } finally {
    runner.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
