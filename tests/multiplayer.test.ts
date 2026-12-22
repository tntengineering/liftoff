import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { loadConfig } from "../src/config.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("True Team Multiplayer (Roles, Assignments, Shared Playbook, Shared View Studio & Rollback)", () => {
  it("collaborates across Admin, Editor, and Viewer roles on one shared live app with 1-click version rollback", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-multiplayer-test-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "RUBRIC.md"),
        "# Initial Growth Playbook\nPrioritize untouched inbound leads.\n",
        "utf8",
      );
      fs.copyFileSync(
        path.join(process.cwd(), "agent", "sample-signals.json"),
        path.join(tmpRepo, "agent", "sample-signals.json"),
      );

      const config = loadConfig({
        AGENT_SLUG: "growth-desk",
        AGENT_NAME: "Growth Ops Desk",
        AGENT_CLI: "mock",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "iap",
        UI_ADMIN_EMAILS: "maya@company.com",
      });

      // Seed initial morning run
      const initialRun = await runAgentPipeline({
        config,
        runId: "20261218T070000Z",
      });
      assert.equal(initialRun.status, "completed");

      const ui = await startUiServer({ config, port: 0, host: "127.0.0.1" });
      const baseUrl = `http://127.0.0.1:${ui.port}`;

      const mayaHeaders = {
        "X-Goog-Authenticated-User-Email": "accounts.google.com:maya@company.com",
      };
      const sarahHeaders = {
        "X-Goog-Authenticated-User-Email": "accounts.google.com:sarah@company.com",
      };
      const vpHeaders = {
        "X-Goog-Authenticated-User-Email": "accounts.google.com:vp@company.com",
      };

      try {
        // 1. Maya (Owner/Admin) invites Sarah as Editor and VP as read-only Viewer right in the browser
        const invSarah = await fetch(`${baseUrl}/team/members`, {
          method: "POST",
          headers: { ...mayaHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            action: "invite",
            email: "sarah@company.com",
            display_name: "Sarah (Growth)",
            role: "editor",
          }).toString(),
          redirect: "manual",
        });
        await invSarah.text();
        assert.equal(invSarah.status, 303);

        const invVp = await fetch(`${baseUrl}/team/members`, {
          method: "POST",
          headers: { ...mayaHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            action: "invite",
            email: "vp@company.com",
            display_name: "VP Growth",
            role: "viewer",
          }).toString(),
          redirect: "manual",
        });
        await invVp.text();
        assert.equal(invVp.status, 303);

        // 2. VP (Viewer) can view the shared workspace & /team, but cannot edit rules or invite members
        const vpTeamPage = await fetch(`${baseUrl}/team`, { headers: vpHeaders });
        assert.equal(vpTeamPage.status, 200);
        const vpHtml = await vpTeamPage.text();
        assert.ok(vpHtml.includes("Sarah (Growth)"));

        const vpBlockedEdit = await fetch(`${baseUrl}/team/playbook`, {
          method: "POST",
          headers: { ...vpHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ action: "save", content: "Unauthorized edit" }).toString(),
        });
        await vpBlockedEdit.text();
        assert.equal(vpBlockedEdit.status, 403);

        // 3. Sarah (Editor) assigns sig-101 to herself, updates the Shared Playbook, and customizes the Shared View!
        const assignResp = await fetch(`${baseUrl}/annotations`, {
          method: "POST",
          headers: { ...sarahHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            target_kind: "item",
            target_id: "sig-101",
            form_kind: "item_override",
            owner: "sarah@company.com",
            priority: "critical",
            action_required: "true",
            note: "Claiming enterprise funnel drop-off investigation",
          }),
        });
        await assignResp.text();
        assert.equal(assignResp.status, 201);

        // Editor cannot remove team members (Admin-only)
        const sarahBlockedAdmin = await fetch(`${baseUrl}/team/members`, {
          method: "POST",
          headers: { ...sarahHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ action: "remove", email: "vp@company.com" }).toString(),
        });
        await sarahBlockedAdmin.text();
        assert.equal(sarahBlockedAdmin.status, 403);

        // Sarah updates the Shared Team Playbook in plain English (no Git or redeploy!)
        const savePb = await fetch(`${baseUrl}/team/playbook`, {
          method: "POST",
          headers: { ...sarahHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            action: "save",
            content:
              "# Q4 Holiday Growth Playbook\nIgnore Brand Search CPA spikes during holiday promo week; treat enterprise lead delays >2h as Critical.",
            change_note: "Added holiday promo CPA exception",
          }).toString(),
          redirect: "manual",
        });
        await savePb.text();
        assert.equal(savePb.status, 303);

        // Sarah switches the shared home view to Growth Kanban (v1), then AI-remixes it in plain English (v2)
        const presetResp = await fetch(`${baseUrl}/team/view`, {
          method: "POST",
          headers: { ...sarahHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            action: "preset",
            preset_id: "growth-board",
          }).toString(),
          redirect: "manual",
        });
        await presetResp.text();
        assert.equal(presetResp.status, 303);

        const remixResp = await fetch(`${baseUrl}/team/view`, {
          method: "POST",
          headers: { ...sarahHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            action: "ai-remix",
            prompt: "Highlight paid social CAC alerts at the top",
          }).toString(),
          redirect: "manual",
        });
        await remixResp.text();
        assert.equal(remixResp.status, 303);

        // 4. Both Maya and VP immediately see the SAME shared customized live app (never forked copies!)
        const vpHomeHtml = await (await fetch(`${baseUrl}/`, { headers: vpHeaders })).text();
        assert.ok(vpHomeHtml.includes("Highlight paid social CAC alerts at the top"));
        assert.ok(vpHomeHtml.includes("sig-101"));

        // Verify Team API reports full roster, playbook versions, view versions, and live activity stream
        const teamSchema = z.object({
          members: z.array(z.object({ email: z.string(), role: z.string() })),
          activity: z.array(z.object({ kind: z.string(), summary: z.string() })),
          playbook: z.object({ versionsCount: z.int(), content: z.string() }),
          sharedView: z.object({ hasCustomView: z.boolean(), versionsCount: z.int() }),
        });
        const teamResp = await fetch(`${baseUrl}/api/team`, { headers: mayaHeaders });
        assert.equal(teamResp.status, 200);
        const teamApi = teamSchema.parse(await teamResp.json());
        assert.equal(teamApi.members.length, 3);
        assert.equal(teamApi.playbook.versionsCount, 2);
        assert.ok(teamApi.playbook.content.includes("Ignore Brand Search CPA spikes"));
        assert.equal(teamApi.sharedView.hasCustomView, true);
        assert.equal(teamApi.sharedView.versionsCount, 2);
        assert.ok(teamApi.activity.some((a) => a.kind === "assignment"));
        assert.ok(teamApi.activity.some((a) => a.kind === "playbook_edit"));
        assert.ok(teamApi.activity.some((a) => a.kind === "view_edit"));

        // 5. Next morning's cloud AI run picks up Sarah's assignment AND the updated Shared Playbook (invalidating old cache!)
        const secondRun = await runAgentPipeline({
          config,
          runId: "20261219T070000Z",
        });
        assert.equal(secondRun.status, "completed");
        // Because Sarah updated the Shared Playbook in Chrome, rubric hash changed -> re-evaluated (0 stale cache hits)
        assert.equal(secondRun.cacheHits, 0);
        assert.equal(secondRun.evaluatedCount, 3);

        // Check "Assigned to me" filter (?mine=1) for Sarah
        const sarahMineHtml = await (
          await fetch(`${baseUrl}/items?refresh=1&mine=1`, { headers: sarahHeaders })
        ).text();
        assert.ok(sarahMineHtml.includes("sig-101"));
        assert.ok(!sarahMineHtml.includes("sig-102"));

        // 6. 1-Click Version Rollback on Playbook restores v1-initial cleanly
        const restorePb = await fetch(`${baseUrl}/team/playbook`, {
          method: "POST",
          headers: { ...mayaHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            action: "restore",
            version_id: "v1-initial",
          }).toString(),
          redirect: "manual",
        });
        await restorePb.text();
        assert.equal(restorePb.status, 303);

        const restoredResp = await fetch(`${baseUrl}/api/team`, { headers: mayaHeaders });
        assert.equal(restoredResp.status, 200);
        const afterRestoreApi = teamSchema.parse(await restoredResp.json());
        assert.ok(afterRestoreApi.playbook.content.includes("# Initial Growth Playbook"));
        assert.equal(afterRestoreApi.playbook.versionsCount, 3);

        // 7. Native Claude Artifact `window.storage` compatibility (shared form context feeds into AI runs!)
        const kvSetResp = await fetch(`${baseUrl}/api/artifact-storage`, {
          method: "POST",
          headers: { ...sarahHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            key: "client:acme-corp",
            value: "CFO transition underway: pause upsell outreach until Jan 15",
            shared: true,
          }),
        });
        assert.equal(kvSetResp.status, 200);

        // Viewer can read shared `window.storage`, but cannot overwrite shared keys
        const kvGetVp = await fetch(
          `${baseUrl}/api/artifact-storage?key=client%3Aacme-corp&shared=true`,
          { headers: vpHeaders },
        );
        assert.equal(kvGetVp.status, 200);
        const kvGetBody = z.object({ value: z.string() }).parse(await kvGetVp.json());
        assert.ok(kvGetBody.value.includes("CFO transition underway"));

        const kvBlockedVp = await fetch(`${baseUrl}/api/artifact-storage`, {
          method: "POST",
          headers: { ...vpHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ key: "client:acme-corp", value: "tamper", shared: true }),
        });
        await kvBlockedVp.text();
        assert.equal(kvBlockedVp.status, 403);

        // Next scheduled cloud run automatically ingests the new `window.storage` client context (cache invalidated!)
        const thirdRun = await runAgentPipeline({
          config,
          runId: "20261220T070000Z",
        });
        assert.equal(thirdRun.status, "completed");
        assert.equal(thirdRun.evaluatedCount, 3);
      } finally {
        await ui.close();
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
