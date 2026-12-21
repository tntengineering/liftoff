import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AGENT_PLUGINS_SCHEMA_V1,
  exportRemoteDeskPlugin,
  installLiftoffPluginLocally,
  verifyRepoPluginPackage,
} from "../src/mcp/plugin-pack.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import { normalizeCliInvocation } from "../src/onboarding/tty-wizard.ts";

describe("Unified Claude (.claude-plugin) & OpenAI Codex/ChatGPT (agent-plugins.org) Plugins", () => {
  it("verifies version parity, agent-plugins.org schema, .mcp.json binding, and all 13 skills in repo", () => {
    const report = verifyRepoPluginPackage();
    assert.equal(report.valid, true, `Unexpected plugin issues: ${report.issues.join("; ")}`);
    assert.equal(report.pluginName, "cloud-agent");
    assert.equal(report.version, "0.9.0");
    assert.equal(report.skillCount, 13);
    assert.equal(report.hasMcpConfig, true);
    assert.ok(report.platforms.includes("codex"));
    assert.ok(report.platforms.includes("chatgpt"));
    assert.match(report.contentDigest, /^[0-9a-f]{64}$/);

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

  it("installs unified plugin + skills + MCP locally for both Claude and OpenAI Codex", () => {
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
});
