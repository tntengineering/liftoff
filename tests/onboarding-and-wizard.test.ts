import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig, parseEnvFileContent } from "../src/config.ts";
import { importLocalAgentFolder } from "../src/onboarding/importer.ts";
import { installGlobalSkills, scaffoldAgentProject } from "../src/onboarding/scaffolder.ts";
import { parseHumanSchedule } from "../src/onboarding/schedule.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Plain-English schedule parser", () => {
  it("converts natural phrases into systemd OnCalendar expressions", () => {
    assert.equal(
      parseHumanSchedule("Weekdays at 8:30am", "America/New_York").onCalendar,
      "Mon..Fri *-*-* 08:30:00 America/New_York",
    );
    assert.equal(
      parseHumanSchedule("Every morning at 7am", "America/Chicago").onCalendar,
      "*-*-* 07:00:00 America/Chicago",
    );
    assert.equal(
      parseHumanSchedule("Every hour", "UTC").onCalendar,
      "*-*-* *:05:00 UTC",
    );
    assert.equal(
      parseHumanSchedule("Business hours every 15 minutes", "America/New_York").onCalendar,
      "Mon..Fri *-*-* 08..18:00/15:00 America/New_York",
    );
    assert.equal(
      parseHumanSchedule("Mondays at 9:00am", "America/Los_Angeles").onCalendar,
      "Mon *-*-* 09:00:00 America/Los_Angeles",
    );
    assert.equal(
      parseHumanSchedule("Weekdays at 9am and 5pm", "America/New_York").onCalendar,
      "Mon..Fri *-*-* 09,17:00:00 America/New_York",
    );
  });
});

describe("Local agent folder importer", () => {
  it("copies workspace prompts and skills while skipping dotenv and key files", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-import-test-"));
    try {
      const srcDir = path.join(tmpRoot, "my-local-agent");
      const destDir = path.join(tmpRoot, "dest-workspace");
      fs.mkdirSync(path.join(srcDir, ".claude", "skills", "triage"), { recursive: true });
      fs.mkdirSync(path.join(srcDir, "node_modules", "ignored-pkg"), { recursive: true });

      fs.writeFileSync(path.join(srcDir, "CLAUDE.md"), "# My Local Agent\n");
      fs.writeFileSync(
        path.join(srcDir, ".claude", "skills", "triage", "SKILL.md"),
        "# Triage Skill\n",
      );
      fs.writeFileSync(path.join(srcDir, ".env"), "SLACK_TOKEN=xoxb-secret\n");
      fs.writeFileSync(path.join(srcDir, "id_ed25519"), "PRIVATE KEY\n");
      fs.writeFileSync(path.join(srcDir, "node_modules", "ignored-pkg", "index.js"), "ignored");

      const res = importLocalAgentFolder(srcDir, destDir);
      assert.equal(res.copiedPaths.length, 2);
      assert.equal(res.skippedSecretFiles.length, 2);
      assert.ok(fs.existsSync(path.join(destDir, "CLAUDE.md")));
      assert.ok(!fs.existsSync(path.join(destDir, ".env")));
      assert.ok(!fs.existsSync(path.join(destDir, "id_ed25519")));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Browser Setup Wizard security boundary & settings persistence", () => {
  it("blocks /setup in normal production mode and enables saving settings in setup mode", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "agent-wizard-test-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Initial Rubric\n");

      const config = loadConfig({
        AGENT_SLUG: "wizard-test",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "dev@localhost",
      });

      // 1. Production server must NOT expose /setup
      const prodUi = await startUiServer({ config, port: 0, host: "127.0.0.1" });
      try {
        const resp = await fetch(`http://127.0.0.1:${prodUi.port}/setup`);
        assert.equal(resp.status, 404);
      } finally {
        await prodUi.close();
      }

      // 2. Local setup server (`npm run setup`) renders /setup and persists plain-English settings
      const setupUi = await startUiServer({
        config,
        port: 0,
        host: "127.0.0.1",
        enableLocalSetupWizard: true,
      });
      try {
        const baseUrl = `http://127.0.0.1:${setupUi.port}`;
        const pageResp = await fetch(`${baseUrl}/setup`);
        assert.equal(pageResp.status, 200);
        const html = await pageResp.text();
        assert.ok(html.includes("Move Your Agent to the Cloud"));

        const saveBody = new URLSearchParams({
          agent_name: "Customer Ops Helper",
          cli: "gemini",
          mode: "hybrid",
          schedule: "Weekdays at 9:15am",
          timezone: "America/New_York",
          ui_enabled: "true",
          admin_emails: "ops@example.com",
          gcp_project_id: "demo-gcp-123",
          rubric_content: "# Custom Plain English Rules\nPrioritize urgent tickets.",
        });
        const saveResp = await fetch(`${baseUrl}/setup/save`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: saveBody.toString(),
          redirect: "manual",
        });
        assert.equal(saveResp.status, 303);

        const writtenEnv = parseEnvFileContent(
          fs.readFileSync(path.join(tmpRepo, "agent.config.env"), "utf8"),
        );
        assert.equal(writtenEnv.AGENT_SLUG, "customer-ops-helper");
        assert.equal(writtenEnv.AGENT_CLI, "gemini");
        assert.equal(
          writtenEnv.AGENT_SCHEDULE_ONCALENDAR,
          "Mon..Fri *-*-* 09:15:00 America/New_York",
        );
        assert.equal(writtenEnv.GCP_PROJECT_ID, "demo-gcp-123");
      } finally {
        await setupUi.close();
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});

describe("Zero-GitHub offline skill installer and project scaffolder", () => {
  it("installs self-contained Claude & Codex skills and scaffolds standalone projects offline", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "agent-skill-home-"));
    try {
      const installed = installGlobalSkills({ homeDir: tmpHome });
      assert.equal(installed.installedSkillDirs.length, 8);

      // Verify Claude Code (~/.claude/skills), Codex (~/.agents/skills), and Gemini CLI (~/.gemini/skills)
      const codexLaunchSkill = path.join(tmpHome, ".agents", "skills", "cloud-agent-launch");
      const claudeLaunchSkill = path.join(tmpHome, ".claude", "skills", "cloud-agent-launch");
      const geminiLaunchSkill = path.join(tmpHome, ".gemini", "skills", "cloud-agent-launch");
      assert.ok(fs.existsSync(path.join(codexLaunchSkill, "SKILL.md")));
      assert.ok(fs.existsSync(path.join(claudeLaunchSkill, "SKILL.md")));
      assert.ok(fs.existsSync(path.join(geminiLaunchSkill, "SKILL.md")));
      assert.ok(fs.existsSync(path.join(codexLaunchSkill, "template", "Dockerfile")));

      // Execute bundled scaffold.sh directly (simulating Claude/Codex running it offline with zero GitHub)
      const targetProject = path.join(tmpHome, "CloudAgents", "ops-assistant");
      execFileSync(path.join(codexLaunchSkill, "scaffold.sh"), [targetProject], {
        stdio: "pipe",
      });

      assert.ok(fs.existsSync(path.join(targetProject, "agent.config.env")));
      assert.ok(fs.existsSync(path.join(targetProject, "deploy", "provision-gcp.sh")));
      assert.ok(fs.existsSync(path.join(targetProject, "src", "cli.ts")));
      assert.ok(!fs.existsSync(path.join(targetProject, ".git")));

      // Also verify TypeScript scaffoldAgentProject API directly
      const apiProject = path.join(tmpHome, "CloudAgents", "api-created");
      const scRes = scaffoldAgentProject(apiProject);
      assert.ok(scRes.filesCopied > 20);
      assert.ok(fs.existsSync(path.join(apiProject, "ONBOARDING.md")));
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("verifies every README top-level anchor link resolves to an explicit target id", () => {
    const readme = fs.readFileSync(path.join(process.cwd(), "README.md"), "utf8");
    const definedIds = new Set(
      [...readme.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1]!),
    );
    const linkedIds = [
      ...readme.matchAll(/(?:\]\(#([a-z0-9-]+)\)|href="#([a-z0-9-]+)")/g),
    ].map((m) => (m[1] ?? m[2])!);

    assert.ok(linkedIds.length >= 10);
    for (const id of linkedIds) {
      assert.ok(definedIds.has(id), `Missing <a id="${id}"></a> target in README.md`);
    }
  });
});
