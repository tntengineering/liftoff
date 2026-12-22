import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConnectorsConfig } from "../src/agent/connectors.ts";
import { googleSheetsSource, parseGoogleSheetsRows, sheetsReadRequest } from "../src/agent/google-sheets.ts";
import { buildSubscriptionSafeEnv } from "../src/cli-runner/executor.ts";
import { completeOAuthCallbackExchange } from "../src/onboarding/oauth-connect.ts";
import { applyStarterRecipe, evaluateRecipeItem } from "../src/onboarding/recipes.ts";
import { handleSheetsSetup, renderSheetsSetup } from "../src/server/sheets-setup.ts";

describe("Read-only Google Sheets connections", () => {
  const sheetId = randomUUID();
  const sheetUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/edit`;
  const ads = "ad-spend-guard";
  const leads = "call-lead-scorer";

  it("pins the tab, limits the range and never forwards the pasted address or unrelated query fields", () => {
    const source = googleSheetsSource(ads, sheetUrl + "?gid=17&extra=discard#gid=17", true);
    const request = sheetsReadRequest(source);
    assert.equal(request.url, `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values:batchGetByDataFilter`);
    assert.deepEqual(request.body.dataFilters[0]?.gridRange, {
      sheetId: 17, startRowIndex: 1, endRowIndex: 101, startColumnIndex: 0, endColumnIndex: 3,
    });
    assert.doesNotMatch(JSON.stringify(source), /discard|docs.google.com/);
    const calls = googleSheetsSource(leads, sheetUrl + "#gid=0", false);
    assert.deepEqual(sheetsReadRequest(calls).body.dataFilters[0]?.gridRange, {
      sheetId: 0, startRowIndex: 0, endRowIndex: 100, startColumnIndex: 0, endColumnIndex: 2,
    });
    for (const invalid of [sheetUrl, sheetUrl + "#gid=-1", sheetUrl + "?gid=2#gid=1",
      sheetUrl.replace("https:", "http:") + "#gid=3", sheetUrl.replace("docs.", "docs.google.com@") + "?gid=4"]) {
      assert.throws(() => googleSheetsSource(ads, invalid, true));
    }
    assert.throws(() => sheetsReadRequest({ ...source, spreadsheetId: "../other" }));
  });

  it("checks budgets and missed calls with the same rules as locally pasted rows", () => {
    const [campaign] = parseGoogleSheetsRows(ads, [["Campaign", "$1,200.00", "$1,000.00"]]);
    assert.ok(campaign);
    assert.equal(campaign.source, "google-sheets");
    assert.equal(evaluateRecipeItem(ads, campaign).label, "Over budget");
    const calls = parseGoogleSheetsRows(leads, [[], ["Lead", "Missed call\nrequesting\ta quote"]]);
    assert.equal(calls.length, 1);
    assert.equal(evaluateRecipeItem(leads, calls[0]!).label, "Check callback");
    assert.deepEqual(parseGoogleSheetsRows(leads, []), []);
    assert.throws(() => parseGoogleSheetsRows(leads, [["Lead", "Call", "Extra column"]]));
    assert.throws(() => parseGoogleSheetsRows(ads, [["Campaign", "$50", "£20"]]));
    assert.throws(() => parseGoogleSheetsRows(ads, Array(101).fill([])));
  });

  it("stages credentials until Google consent and rejects callbacks from a different workspace", async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-sheets-"));
    try {
      const secret = randomUUID();
      const params = new URLSearchParams({
        recipe_id: ads, action: "connect", client_id: randomUUID() + ".apps.googleusercontent.com", client_secret: secret,
      });
      await assert.rejects(handleSheetsSetup(repoDir, params, "localhost:3000/other"), /this computer/);
      const url = new URL(await handleSheetsSetup(repoDir, params, "127.0.0.1:3000"));
      assert.equal(url.origin, "https://accounts.google.com");
      assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:3000/setup/oauth/callback");
      assert.equal(url.searchParams.get("scope"), "https://www.googleapis.com/auth/spreadsheets.readonly");
      assert.equal(url.searchParams.get("access_type"), "offline");
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      assert.ok(url.searchParams.get("code_challenge"));
      assert.ok(!url.href.includes(secret));
      const state = url.searchParams.get("state")!;
      await assert.rejects(completeOAuthCallbackExchange({ repoDir: path.join(repoDir, "other"), state, code: "" }), /expired/);
      await assert.rejects(completeOAuthCallbackExchange({ repoDir, state, code: "" }), /state verification/);
      assert.deepEqual(fs.readdirSync(repoDir), []);
      const html = renderSheetsSetup(repoDir, ads, false);
      assert.match(html, /all spreadsheets/);
      assert.ok(!html.includes(secret));
      assert.equal(renderSheetsSetup(repoDir, "landing-page-qa", false), "");
      assert.deepEqual(buildSubscriptionSafeEnv({
        GOOGLE_SHEETS_CLIENT_SECRET: secret,
        GOOGLE_SHEETS_REFRESH_TOKEN: secret,
        GOOGLE_SHEETS_ACCESS_TOKEN: secret,
      }), {});
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("keeps a single live source and protects saved settings before any network request", async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-sheet-config-"));
    try {
      const source = googleSheetsSource(leads, sheetUrl + "#gid=555", false);
      const applied = applyStarterRecipe(repoDir, leads, { googleSheets: source });
      assert.deepEqual(loadConnectorsConfig(repoDir).sources, [source]);
      assert.match(fs.readFileSync(applied.configPath, "utf8"), /AGENT_SIGNALS_FILE=""/);
      const config = fs.readFileSync(applied.connectorsPath, "utf8");
      assert.doesNotMatch(config, /TOKEN|SECRET/);
      const save = new URLSearchParams({ recipe_id: ads, action: "save", sheet_url: sheetUrl + "?gid=2" });
      await assert.rejects(handleSheetsSetup(repoDir, save, "localhost:3000"), /Confirm replacement/);
      assert.equal(fs.readFileSync(applied.connectorsPath, "utf8"), config);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
