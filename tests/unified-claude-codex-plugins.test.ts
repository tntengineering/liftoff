import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { loadConfig } from "../src/config.ts";
import {
  AGENT_PLUGINS_SCHEMA_V1,
  exportRemoteDeskPlugin,
  installLiftoffPluginLocally,
  verifyRepoPluginPackage,
} from "../src/mcp/plugin-pack.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import { inspectGcpBillingReadiness } from "../src/onboarding/cloud-ops.ts";
import { normalizeCliInvocation } from "../src/onboarding/tty-wizard.ts";
import {
  enrollTeamGuardrails,
  evaluatePreToolUseHook,
  loadOrgGuardrailLedger,
  runSessionStopProtectedSave,
} from "../src/security/team-guardrails.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase } from "../src/storage/db.ts";

describe("Unified Claude (.claude-plugin) & OpenAI Codex/ChatGPT (agent-plugins.org) Plugins + Team Guardrails", () => {
  it("verifies version parity, agent-plugins.org schema, .mcp.json + hooks/hooks.json, and all 14 skills in repo", () => {
    const report = verifyRepoPluginPackage();
    assert.equal(report.valid, true, `Unexpected plugin issues: ${report.issues.join("; ")}`);
    assert.equal(report.pluginName, "cloud-agent");
    assert.equal(report.version, "0.9.0");
    assert.equal(report.skillCount, 14);
    assert.equal(report.hasMcpConfig, true);
    assert.ok(report.platforms.includes("codex"));
    assert.ok(report.platforms.includes("chatgpt"));
    assert.match(report.contentDigest, /^[0-9a-f]{64}$/);
    assert.ok(fs.existsSync(path.resolve("plugins/cloud-agent/hooks/hooks.json")));
    assert.ok(fs.existsSync(path.resolve("plugins/cloud-agent/scripts/run-hook.mjs")));

    // package.json must ship .agents/plugins and .agents/skills/cloud-migrate while still excluding antislop
    const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as {
      files: string[];
    };
    assert.ok(pkg.files.includes(".agents/plugins"));
    assert.ok(pkg.files.includes(".agents/skills/cloud-migrate"));
    assert.ok(!pkg.files.some((f) => f.includes("antislop")));

    // CLI plural synonym normalization
    assert.equal(normalizeCliInvocation(["plugins", "verify"]).command, "plugin");
  });

  it("installs unified plugin + skills + hooks + MCP locally for both Claude and OpenAI Codex", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-plugin-home-"));
    const tmpAgent = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-plugin-agent-"));
    try {
      const res = installLiftoffPluginLocally({
        homeDir: tmpHome,
        agentRepoDir: tmpAgent,
        target: "all",
      });
      assert.equal(res.version, "0.9.0");
      assert.ok(res.claudePluginDir && fs.existsSync(path.join(res.claudePluginDir, ".claude-plugin", "plugin.json")));
      assert.ok(res.claudePluginDir && fs.existsSync(path.join(res.claudePluginDir, ".mcp.json")));
      assert.ok(res.claudePluginDir && fs.existsSync(path.join(res.claudePluginDir, "hooks", "hooks.json")));
      assert.ok(res.codexPluginDir && fs.existsSync(path.join(res.codexPluginDir, "plugin.json")));
      assert.ok(res.codexMarketplacePath && fs.existsSync(res.codexMarketplacePath));
      assert.ok(fs.existsSync(path.join(tmpHome, ".agents", "skills", "cloud-agent-migrate", "SKILL.md")));

      const codexCatalog = JSON.parse(fs.readFileSync(res.codexMarketplacePath!, "utf8")) as {
        plugins: Array<{ name: string; source: { path: string } }>;
      };
      assert.ok(codexCatalog.plugins.some((p) => p.name === "cloud-agent" && p.source.path === "./liftoff-cloud-agent"));
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
      fs.rmSync(tmpAgent, { recursive: true, force: true });
    }
  });

  it("exports a credential-free dual Claude + Codex/ChatGPT remote connector plugin and blocks unsafe URLs & remote HTTP writes", async () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-remote-plugin-"));
    try {
      const exported = exportRemoteDeskPlugin({
        remoteUrl: "https://retention.tntgrowth.com",
        outputDir: tmpOut,
        pluginName: "retention-desk",
        displayName: "TNT Retention Desk",
      });

      assert.equal(exported.mcpEndpointUrl, "https://retention.tntgrowth.com/mcp");
      assert.ok(fs.existsSync(exported.claudeMarketplacePath));
      assert.ok(fs.existsSync(exported.openaiMarketplacePath));
      assert.ok(fs.existsSync(exported.sourceManifestPath));

      const openaiManifest = JSON.parse(fs.readFileSync(exported.openaiPluginJsonPath, "utf8")) as {
        $schema: string;
        extensions: { "com.openai": { platforms: string[]; interface: { displayName: string } } };
      };
      assert.equal(openaiManifest.$schema, AGENT_PLUGINS_SCHEMA_V1);
      assert.deepEqual(openaiManifest.extensions["com.openai"].platforms, ["codex", "chatgpt"]);
      assert.equal(openaiManifest.extensions["com.openai"].interface.displayName, "TNT Retention Desk");

      const mcpJson = JSON.parse(fs.readFileSync(exported.mcpJsonPath, "utf8")) as {
        mcpServers: Record<string, { type: string; url: string; transport: string }>;
      };
      assert.equal(mcpJson.mcpServers["retention-desk"]?.type, "streamable-http");
      assert.equal(mcpJson.mcpServers["retention-desk"]?.url, "https://retention.tntgrowth.com/mcp");

      // Blocks private metadata SSRF, embedded basic-auth credentials, and query-string tokens
      assert.throws(() =>
        exportRemoteDeskPlugin({
          remoteUrl: "http://169.254.169.254/latest/meta-data",
          outputDir: path.join(tmpOut, "bad-ssrf"),
        }),
      );
      assert.throws(() =>
        exportRemoteDeskPlugin({
          remoteUrl: "https://user:secret@retention.tntgrowth.com/mcp",
          outputDir: path.join(tmpOut, "bad-creds"),
        }),
      );
      assert.throws(() =>
        exportRemoteDeskPlugin({
          remoteUrl: "https://retention.tntgrowth.com/mcp?token=leak123",
          outputDir: path.join(tmpOut, "bad-query"),
        }),
      );

      // MCP tool allows read-only 'verify' over HTTP /mcp, but blocks local disk 'install'/'export' over remote HTTP
      const verifyMcp = await executeLiftoffMcpTool(
        "liftoff_plugin_bundle",
        { action: "verify" },
        {
          cwd: process.cwd(),
          transport: "http",
          viewer: {
            email: "viewer@tntgrowth.com",
            role: "viewer",
            isAdmin: false,
            canEdit: false,
            via: "iap",
          },
        },
      );
      assert.ok(!verifyMcp.isError);
      assert.match(verifyMcp.content[0]!.text, /"valid": true/);

      const blockedExportMcp = await executeLiftoffMcpTool(
        "liftoff_plugin_bundle",
        { action: "export", remote_url: "https://retention.tntgrowth.com" },
        {
          cwd: process.cwd(),
          transport: "http",
          viewer: {
            email: "admin@tntgrowth.com",
            role: "admin",
            isAdmin: true,
            canEdit: true,
            via: "token",
          },
        },
      );
      assert.equal(blockedExportMcp.isError, true);
      assert.match(blockedExportMcp.content[0]!.text, /restricts liftoff_plugin_bundle/);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it("enforces PreToolUse safety hooks, stages risky MCP writes in /actions, auto-saves deliverables on Stop, renders /agents ledger & checks GCP billing", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-team-guardrails-"));
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-team-home-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Team Rubric\n", "utf8");

      const enrolled = enrollTeamGuardrails({
        repoDir: tmpRepo,
        role: "marketer",
        actorEmail: "cate@tntgrowth.com",
        homeDir: tmpHome,
      });
      assert.equal(enrolled.policy.role, "marketer");
      assert.ok(fs.existsSync(enrolled.policyPath));
      assert.ok(fs.existsSync(enrolled.claudeSettingsPath));
      assert.ok(enrolled.isolatedSandbox?.sandboxDir);

      // 1. PreToolUse blocks rm -rf, .env reads, and org-policy.json tampering
      const blockedRm = evaluatePreToolUseHook(
        {
          session_id: "sess-mkt-01",
          cwd: tmpRepo,
          tool_name: "Bash",
          tool_input: { command: "rm -rf ./clients" },
        },
        { repoDir: tmpRepo, homeDir: tmpHome },
      );
      assert.equal(blockedRm.decision, "block");
      assert.equal(blockedRm.claudeHookOutput.hookSpecificOutput.permissionDecision, "deny");

      const blockedEnvRead = evaluatePreToolUseHook(
        {
          session_id: "sess-mkt-01",
          cwd: tmpRepo,
          tool_name: "Read",
          tool_input: { file_path: ".env.production" },
        },
        { repoDir: tmpRepo, homeDir: tmpHome },
      );
      assert.equal(blockedEnvRead.decision, "block");

      const blockedPolicyTamper = evaluatePreToolUseHook(
        {
          session_id: "sess-mkt-01",
          cwd: tmpRepo,
          tool_name: "Write",
          tool_input: { file_path: "agent/org-policy.json" },
        },
        { repoDir: tmpRepo, homeDir: tmpHome },
      );
      assert.equal(blockedPolicyTamper.decision, "block");

      // 2. PreToolUse stages mutating external MCP calls into /actions for manager approval
      const stagedMcp = evaluatePreToolUseHook(
        {
          session_id: "sess-mkt-01",
          cwd: tmpRepo,
          tool_name: "mcp__hubspot__update_deal",
          tool_input: { dealId: "dl-99", stage: "closedwon" },
        },
        { repoDir: tmpRepo, homeDir: tmpHome },
      );
      assert.equal(stagedMcp.decision, "stage_approval");
      assert.ok(stagedMcp.stagedActionId?.startsWith("act-grd-"));

      const db = new AgentDatabase(path.join(tmpRepo, ".agent-data", "agent.db"), { readOnly: true });
      try {
        const pending = db.listStagedActions({ status: "pending" });
        assert.ok(pending.some((a) => a.id === stagedMcp.stagedActionId));
      } finally {
        db.close();
      }

      // 3. Session Stop hook saves clean deliverables with SHA-256 digest & quarantines leaked secrets
      const sbDir = enrolled.isolatedSandbox!.sandboxDir;
      fs.writeFileSync(path.join(sbDir, "deliverables", "q4-campaign-brief.md"), "# Q4 Brief\nApproved copy.\n", "utf8");
      fs.writeFileSync(path.join(sbDir, "deliverables", "accidental-key.txt"), "sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345\n", "utf8");

      const saved = runSessionStopProtectedSave(
        { session_id: "sess-mkt-01", cwd: tmpRepo },
        { repoDir: tmpRepo, homeDir: tmpHome },
      );
      assert.ok(saved);
      assert.equal(saved!.files.length, 1);
      assert.equal(saved!.files[0]!.relativePath, "deliverables/q4-campaign-brief.md");
      assert.deepEqual(saved!.quarantinedSecretFiles, ["deliverables/accidental-key.txt"]);

      const ledger = loadOrgGuardrailLedger(tmpRepo, { homeDir: tmpHome });
      assert.equal(ledger.totals.enrolledSeats, 1);
      assert.equal(ledger.totals.blockedCount, 3);
      assert.equal(ledger.totals.stagedApprovalsCount, 1);
      assert.equal(ledger.totals.protectedSavesCount, 1);

      // 4. /agents UI & /api/org-guardrails expose seat ledger cleanly
      const cfg = loadConfig({
        AGENT_SLUG: "grd-ui",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "tok_grd_12345",
      });
      const ui = await startUiServer({ config: cfg, host: "127.0.0.1", port: 0 });
      try {
        const apiRes = await fetch(`http://127.0.0.1:${ui.port}/api/org-guardrails`, {
          headers: { Authorization: "Bearer tok_grd_12345" },
        });
        assert.equal(apiRes.status, 200);
        const apiJson = z.object({
          totals: z.object({ blockedCount: z.int(), protectedSavesCount: z.int() }),
        }).parse(await apiRes.json());
        assert.equal(apiJson.totals.blockedCount, 3);
        assert.equal(apiJson.totals.protectedSavesCount, 1);

        const htmlRes = await fetch(`http://127.0.0.1:${ui.port}/agents`, {
          headers: { Authorization: "Bearer tok_grd_12345" },
        });
        assert.equal(htmlRes.status, 200);
        const html = await htmlRes.text();
        assert.ok(html.includes('id="team-guardrails-ledger"'));
        assert.ok(html.includes("cate@tntgrowth.com"));
        assert.ok(html.includes("sess-mkt-01"));
      } finally {
        await ui.close();
      }

      // 5. GCP Billing preflight detects unbilled project, surfaces already-billed sibling projects & Slack snippet
      const billReport = inspectGcpBillingReadiness({
        projectId: "tnt-retention-agent",
        execOverride: (_cmd, args) => {
          const joined = args.join(" ");
          if (joined.includes("billing projects describe tnt-retention-agent")) {
            return { ok: true, stdout: JSON.stringify({ billingEnabled: false }), stderr: "" };
          }
          if (joined.includes("billing accounts list")) {
            return {
              ok: true,
              stdout: JSON.stringify([
                { name: "billingAccounts/01E313-5B4F03-F81067", displayName: "Org Cloud Billing", open: true },
              ]),
              stderr: "",
            };
          }
          if (joined.startsWith("projects list")) {
            return { ok: true, stdout: "tnt-retention-agent\ntnt-retention-observer-prod\n", stderr: "" };
          }
          if (joined.includes("billing projects describe tnt-retention-observer-prod")) {
            return { ok: true, stdout: "True", stderr: "" };
          }
          return { ok: false, stdout: "", stderr: "denied" };
        },
      });
      assert.equal(billReport.billingEnabled, false);
      assert.deepEqual(billReport.alreadyBilledProjects, ["tnt-retention-observer-prod"]);
      assert.match(billReport.adminSlackSnippet, /gcloud billing projects link tnt-retention-agent --billing-account=01E313-5B4F03-F81067/);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
