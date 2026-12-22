import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { loadConfig } from "../src/config.ts";
import { parseAccountCandidateTarget } from "../src/cli-runner/accounts.ts";
import { installLiftoffMcpToLocalClients } from "../src/mcp/install.ts";
import { handleMcpJsonRpcMessage } from "../src/mcp/server.ts";
import { registerAgentDirectory } from "../src/onboarding/fleet.ts";

describe("Built-in LiftOff MCP server & 1-click multi-client installer", () => {
  it("auto-installs into Claude Desktop, Claude Code, Gemini & Codex while preserving existing config", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-mcp-install-"));
    try {
      // Seed existing settings so we verify zero clobbering
      const claudeCodePath = path.join(tmpHome, ".claude.json");
      fs.writeFileSync(
        claudeCodePath,
        JSON.stringify({ theme: "dark", mcpServers: { existing: { command: "echo", args: [] } } }),
        "utf8",
      );
      const codexTomlPath = path.join(tmpHome, ".codex", "config.toml");
      fs.mkdirSync(path.dirname(codexTomlPath), { recursive: true });
      fs.writeFileSync(codexTomlPath, 'model = "gpt-5-codex"\n', "utf8");

      const first = installLiftoffMcpToLocalClients({
        homeDir: tmpHome,
        agentRepoDir: process.cwd(),
        platform: "darwin",
      });
      assert.equal(first.length, 4);

      // Run a second time to verify idempotent TOML & JSON updates
      installLiftoffMcpToLocalClients({
        homeDir: tmpHome,
        agentRepoDir: process.cwd(),
        platform: "darwin",
      });

      const desktopJson = JSON.parse(
        fs.readFileSync(
          path.join(
            tmpHome,
            "Library",
            "Application Support",
            "Claude",
            "claude_desktop_config.json",
          ),
          "utf8",
        ),
      ) as { mcpServers: Record<string, { command: string; args: string[] }> };
      assert.ok(desktopJson.mcpServers.liftoff?.args.includes("mcp"));

      const claudeCodeJson = JSON.parse(fs.readFileSync(claudeCodePath, "utf8")) as {
        theme: string;
        mcpServers: Record<string, unknown>;
      };
      assert.equal(claudeCodeJson.theme, "dark");
      assert.ok(claudeCodeJson.mcpServers.existing);
      assert.ok(claudeCodeJson.mcpServers.liftoff);

      const geminiJson = JSON.parse(
        fs.readFileSync(path.join(tmpHome, ".gemini", "settings.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      assert.ok(geminiJson.mcpServers.liftoff);

      const codexToml = fs.readFileSync(codexTomlPath, "utf8");
      assert.ok(codexToml.includes('model = "gpt-5-codex"'));
      assert.equal((codexToml.match(/\[mcp_servers\.liftoff\]/g) ?? []).length, 1);
      // Extended local coding harnesses (Copilot, Antigravity, Kiro, Factory Droid, Qwen/QM) + CLI aliases
      const extInstalled = installLiftoffMcpToLocalClients({
        homeDir: tmpHome,
        agentRepoDir: process.cwd(),
        platform: "darwin",
        includeExtendedClients: true,
      });
      assert.equal(extInstalled.length, 9);
      assert.equal(parseAccountCandidateTarget("antigravity").cli, "agy");
      assert.equal(parseAccountCandidateTarget("github-copilot:work").cli, "copilot");
      assert.equal(parseAccountCandidateTarget("kiro-cli").cli, "kiro");
      assert.equal(parseAccountCandidateTarget("factory-droid").cli, "droid");
      assert.equal(parseAccountCandidateTarget("hermes-agent").cli, "hermes");
      assert.equal(parseAccountCandidateTarget("pi-coding-agent").cli, "pi");
      assert.equal(parseAccountCandidateTarget("prime-agent").cli, "prime");
      assert.equal(parseAccountCandidateTarget("qm").cli, "qwen");
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("syncs pre-analyzed cloud SQLite data, serves briefings & read-only SQL, and saves two-way updates via MCP JSON-RPC", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-mcp-rpc-"));
    const tmpHome = path.join(tmpRoot, "home");
    const tmpRepo = path.join(tmpRoot, "eng-desk");
    const prevReg = process.env.LIFTOFF_REGISTRY_PATH;
    const prevHome = process.env.LIFTOFF_HOME_DIR;
    process.env.LIFTOFF_REGISTRY_PATH = path.join(tmpHome, ".liftoff", "agents.json");
    process.env.LIFTOFF_HOME_DIR = tmpHome;

    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, "agent.config.env"),
        [
          'AGENT_SLUG="eng-desk"',
          'AGENT_NAME="Engineering Desk"',
          'AGENT_CLI="mock"',
          'AGENT_MODE="hybrid"',
          'STORAGE_BACKEND="local"',
        ].join("\n") + "\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "RUBRIC.md"),
        "# Engineering Desk Rubric\nFlag late or blocked PRs and ClickUp tasks.\n",
        "utf8",
      );
      fs.copyFileSync(
        path.join(process.cwd(), "agent", "sample-signals.json"),
        path.join(tmpRepo, "agent", "sample-signals.json"),
      );
      registerAgentDirectory(tmpRepo, tmpHome);

      const config = loadConfig({
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        AGENT_CLI: "mock",
        STORAGE_BACKEND: "local",
      });

      const runRes = await runAgentPipeline({
        config,
        runId: "20261218T070000Z",
      });
      assert.equal(runRes.status, "completed");

      const ctx = { cwd: tmpHome, homeDir: tmpHome }; // Simulate Claude opened in user's Home folder (outside repo!)

      // 1. MCP initialize handshake
      const initRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05" },
        },
        ctx,
      );
      const initPayload = initRes?.result as { serverInfo: { name: string }; instructions: string };
      assert.equal(initPayload.serverInfo.name, "liftoff");
      assert.ok(initPayload.instructions.includes("BEFORE re-querying raw Slack/ClickUp"));

      // 2. tools/list
      const listRes = await handleMcpJsonRpcMessage(
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        ctx,
      );
      const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools;
      assert.equal(tools.length, 42);
      assert.ok(tools.some((t) => t.name === "liftoff_recommend_stack"));
      assert.ok(tools.some((t) => t.name === "liftoff_pqc"));
      assert.ok(tools.some((t) => t.name === "liftoff_trust_dial"));
      assert.ok(tools.some((t) => t.name === "liftoff_staging_twin"));
      assert.ok(tools.some((t) => t.name === "liftoff_plugin_bundle"));
      assert.ok(tools.some((t) => t.name === "liftoff_vm_handoff"));
      assert.ok(tools.some((t) => t.name === "liftoff_manage_skills"));
      assert.ok(tools.some((t) => t.name === "liftoff_manage_telemetry"));
      assert.ok(tools.some((t) => t.name === "liftoff_golden_eval"));
      assert.ok(tools.some((t) => t.name === "liftoff_db_guard"));
      assert.ok(tools.some((t) => t.name === "liftoff_sandbox"));
      assert.ok(tools.some((t) => t.name === "liftoff_team_brain"));
      assert.ok(tools.some((t) => t.name === "liftoff_mcp_proxy"));
      assert.ok(tools.some((t) => t.name === "liftoff_autopilot"));
      assert.ok(tools.some((t) => t.name === "liftoff_manage_accounts"));
      assert.ok(tools.some((t) => t.name === "liftoff_configure_agent"));
      assert.ok(tools.some((t) => t.name === "liftoff_deploy_cloud"));
      assert.ok(tools.some((t) => t.name === "liftoff_security_audit"));
      assert.ok(tools.some((t) => t.name === "liftoff_prepare_computer"));
      assert.ok(tools.some((t) => t.name === "liftoff_starter_recipes"));
      assert.ok(tools.some((t) => t.name === "liftoff_handle_reply"));
      assert.ok(tools.some((t) => t.name === "liftoff_oauth_connect"));
      assert.ok(tools.some((t) => t.name === "liftoff_manage_persistence"));
      assert.ok(tools.some((t) => t.name === "liftoff_token_saver"));
      assert.ok(tools.some((t) => t.name === "liftoff_teamwork"));
      assert.ok(tools.some((t) => t.name === "liftoff_configure_judge"));
      assert.ok(tools.some((t) => t.name === "liftoff_computer_use"));
      assert.ok(tools.some((t) => t.name === "liftoff_swarm"));
      assert.ok(tools.some((t) => t.name === "liftoff_create_reauth_link"));
      assert.ok(tools.some((t) => t.name === "liftoff_undo_action"));
      assert.ok(tools.some((t) => t.name === "liftoff_backtest_rule"));
      assert.ok(tools.some((t) => t.name === "liftoff_configure_wakeup"));
      assert.ok(tools.some((t) => t.name === "liftoff_manage_blueprint"));
      assert.ok(tools.some((t) => t.name === "liftoff_get_roi_ledger"));

      // 3. liftoff_get_briefing (auto-discovers eng-desk from Home dir & syncs bucket SQLite!)
      const briefRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "liftoff_get_briefing", arguments: {} },
        },
        ctx,
      );
      const briefJson = JSON.parse(
        ((briefRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as {
        agent: { slug: string };
        latestRun: { runId: string; itemsTotal: number };
      };
      assert.equal(briefJson.agent.slug, "eng-desk");
      assert.equal(briefJson.latestRun.runId, "20261218T070000Z");
      assert.equal(briefJson.latestRun.itemsTotal, 3);

      // 4. liftoff_sql_query (SELECT succeeds; mutating SQL is blocked!)
      const sqlOk = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "liftoff_sql_query",
            arguments: { sql: "SELECT item_id, priority FROM items ORDER BY item_id" },
          },
        },
        ctx,
      );
      const sqlRows = JSON.parse(
        ((sqlOk?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as { rowCount: number };
      assert.equal(sqlRows.rowCount, 3);

      const sqlBlocked = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "liftoff_sql_query",
            arguments: { sql: "DROP TABLE items" },
          },
        },
        ctx,
      );
      assert.equal((sqlBlocked?.result as { isError?: boolean }).isError, true);

      // 5. Two-way write-back from local Claude (`liftoff_save_update`) syncs straight to shared cloud state!
      const saveRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "liftoff_save_update",
            arguments: {
              item_id: "sig-101",
              owner: "alex@company.com",
              action_required: false,
              note: "Handled in local Claude session: merged PR #88",
            },
          },
        },
        ctx,
      );
      assert.ok(!(saveRes?.result as { isError?: boolean }).isError);

      // Next briefing call (`refresh: true`) merges the new cloud annotation into the synced SQLite view!
      const refreshedBrief = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "liftoff_get_briefing", arguments: { refresh: true } },
        },
        ctx,
      );
      const refreshedText =
        (refreshedBrief?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
      assert.ok(refreshedText.includes("Handled in local Claude session"));

      // 6. Plain-English account chain + rotation via MCP (`liftoff_manage_accounts`) from Home folder!
      const setChainRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: {
            name: "liftoff_manage_accounts",
            arguments: {
              action: "set_chain",
              fallback_chain: "codex:seat2,codex:seat3,claude",
              quota_policy: "pause",
            },
          },
        },
        ctx,
      );
      const chainPayload = JSON.parse(
        ((setChainRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as { fallbackChain: string[]; quotaPolicy: string };
      assert.deepEqual(chainPayload.fallbackChain, ["codex:seat2", "codex:seat3", "claude"]);
      assert.equal(chainPayload.quotaPolicy, "pause");

      const rotateRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "liftoff_manage_accounts",
            arguments: {
              action: "rotate_next",
              resume: true,
            },
          },
        },
        ctx,
      );
      const rotatePayload = JSON.parse(
        ((rotateRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as { newActiveAccount: string; queuedImmediateResume: boolean };
      assert.equal(rotatePayload.newActiveAccount, "codex:seat2");
      assert.equal(rotatePayload.queuedImmediateResume, true);

      // 7. Full Setup Wizard replacement from Claude Desktop / Codex MCP (`liftoff_configure_agent`)!
      const cfgSaveRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "liftoff_configure_agent",
            arguments: {
              action: "save_settings",
              agent_name: "Engineering Desk",
              cli: "claude",
              schedule: "Weekdays at 7:30am",
              rubric: "# Updated from Claude Desktop MCP\nPrioritize critical incidents.",
            },
          },
        },
        ctx,
      );
      const cfgSavePayload = JSON.parse(
        ((cfgSaveRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as { scheduleSummary: string };
      assert.ok(cfgSavePayload.scheduleSummary.toLowerCase().includes("7:30"));

      // 8. Computer-Use sandbox check + dry-run session via MCP (`liftoff_computer_use`)
      const cuCheckRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "liftoff_computer_use",
            arguments: { action: "check" },
          },
        },
        ctx,
      );
      assert.ok(!(cuCheckRes?.result as { isError?: boolean }).isError);
      const cuCheckPayload = JSON.parse(
        ((cuCheckRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as {
        agent: string;
        sandbox: { xvfbAvailable: boolean; displayArgs: string[] };
      };
      assert.equal(cuCheckPayload.agent, "engineering-desk");
      assert.equal(typeof cuCheckPayload.sandbox.xvfbAvailable, "boolean");
      assert.ok(cuCheckPayload.sandbox.displayArgs.includes("--auto-servernum"));

      const cuRunRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 12,
          method: "tools/call",
          params: {
            name: "liftoff_computer_use",
            arguments: {
              action: "run",
              url: "https://portal.example.com/campaigns",
              goal: "Inspect active campaign status in read-only mode",
              dry_run: true,
            },
          },
        },
        ctx,
      );
      assert.ok(!(cuRunRes?.result as { isError?: boolean }).isError);
      const cuRunPayload = JSON.parse(
        ((cuRunRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as {
        status: string;
        displayServer: string;
        initialUrl: string;
      };
      assert.equal(cuRunPayload.status, "completed");
      assert.equal(cuRunPayload.displayServer, "simulated");
      assert.equal(cuRunPayload.initialUrl, "https://portal.example.com/campaigns");

      // 9. Bounded Map-Reduce Swarm via MCP (`liftoff_swarm`)
      const swarmRes = await handleMcpJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 13,
          method: "tools/call",
          params: {
            name: "liftoff_swarm",
            arguments: {
              count: 20,
              concurrency: 10,
              judge: "gemini-decision-2",
              dry_run: true,
            },
          },
        },
        ctx,
      );
      assert.ok(!(swarmRes?.result as { isError?: boolean }).isError);
      const swarmPayload = JSON.parse(
        ((swarmRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
      ) as {
        status: string;
        itemsTotal: number;
        concurrency: number;
        peakActiveWorkers: number;
        judgeModel: string;
      };
      assert.equal(swarmPayload.status, "completed");
      assert.equal(swarmPayload.itemsTotal, 20);
      assert.equal(swarmPayload.concurrency, 10);
      assert.ok(swarmPayload.peakActiveWorkers <= 10 && swarmPayload.peakActiveWorkers >= 1);
      assert.equal(swarmPayload.judgeModel, "gemini-decision-2");
    } finally {
      if (prevReg === undefined) {
        delete process.env.LIFTOFF_REGISTRY_PATH;
      } else {
        process.env.LIFTOFF_REGISTRY_PATH = prevReg;
      }
      if (prevHome === undefined) {
        delete process.env.LIFTOFF_HOME_DIR;
      } else {
        process.env.LIFTOFF_HOME_DIR = prevHome;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
