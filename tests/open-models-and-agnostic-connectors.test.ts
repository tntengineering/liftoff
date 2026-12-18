import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { saveConnectorsConfig } from "../src/agent/connectors.ts";
import { ITEM_EVALUATION_SCHEMA, runAgentPipeline } from "../src/agent/pipeline.ts";
import { ProcessSubscriptionCliExecutor } from "../src/cli-runner/executor.ts";
import { loadConfig } from "../src/config.ts";

describe("Open-source model engines (Ollama & OpenAI-compatible) + Jira & Microsoft Teams connectors", () => {
  it("runs end-to-end hybrid pipeline on Ollama with Jira JQL inbound signals and Microsoft Teams MessageCard digests", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-ollama-jira-teams-"));
    const ollamaChatCalls: Array<Record<string, unknown>> = [];
    const teamsPayloads: Array<Record<string, unknown>> = [];
    let jiraAuthHeader = "";

    const mockServer = http.createServer((req, res) => {
      const reqUrl = req.url ?? "/";

      // 1. Mock Ollama /api/tags
      if (req.method === "GET" && reqUrl === "/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            models: [{ name: "qwen3:8b" }, { name: "llama3.3:latest" }],
          }),
        );
        return;
      }

      // 2. Mock Ollama /api/chat (structured JSON schema pass + workspace briefing pass)
      if (req.method === "POST" && reqUrl === "/api/chat") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
            string,
            unknown
          >;
          ollamaChatCalls.push(parsed);
          const hasSchemaFormat = Boolean(parsed.format);
          const content = hasSchemaFormat
            ? JSON.stringify({
                evaluations: [
                  {
                    id: "OPS-204",
                    priority: "high",
                    action_required: true,
                    owner: "dana@example.com",
                    next_step: "Unblock vendor webhook retry queue and confirm recovery.",
                    summary: "Open-source Qwen3 model triaged Jira issue OPS-204.",
                    citations: ["ev-OPS-204"],
                  },
                ],
              })
            : "- **[HIGH] OPS-204:** Unblock vendor webhook retry queue (`dana@example.com`).";

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              model: parsed.model ?? "qwen3:8b",
              message: { role: "assistant", content },
            }),
          );
        });
        return;
      }

      // 3. Mock Jira Cloud REST API (/rest/api/3/search)
      if (req.method === "GET" && reqUrl.startsWith("/rest/api/3/search")) {
        jiraAuthHeader = String(req.headers.authorization ?? "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issues: [
              {
                key: "OPS-204",
                fields: {
                  summary: "Vendor webhook queue backed up in production",
                  updated: "2026-12-17T14:00:00.000Z",
                  status: { name: "In Progress" },
                  assignee: {
                    displayName: "Dana Rivera",
                    emailAddress: "dana@example.com",
                  },
                },
              },
            ],
          }),
        );
        return;
      }

      // 4. Mock Microsoft Teams Incoming Webhook
      if (req.method === "POST" && reqUrl === "/teams-webhook") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          teamsPayloads.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          );
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("1");
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const port = (mockServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const prevEnv = {
      OLLAMA_HOST: process.env.OLLAMA_HOST,
      JIRA_BASE_URL: process.env.JIRA_BASE_URL,
      JIRA_EMAIL: process.env.JIRA_EMAIL,
      JIRA_API_TOKEN: process.env.JIRA_API_TOKEN,
      TEAMS_WEBHOOK_URL: process.env.TEAMS_WEBHOOK_URL,
    };

    process.env.OLLAMA_HOST = baseUrl;
    process.env.JIRA_BASE_URL = baseUrl;
    process.env.JIRA_EMAIL = "bot@example.com";
    process.env.JIRA_API_TOKEN = "jira-test-token-xyz";
    process.env.TEAMS_WEBHOOK_URL = `${baseUrl}/teams-webhook`;

    try {
      const workspaceDir = path.join(tmpRepo, "agent", "workspace");
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(
        path.join(workspaceDir, "AGENTS.md"),
        "# Universal Team Agent\nKeep briefings concise and action-oriented.\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "RUBRIC.md"),
        "# Triage Rubric\nMark production queue backups as high priority.\n",
        "utf8",
      );

      saveConnectorsConfig(tmpRepo, {
        useSampleSignalsWhenEmpty: false,
        sources: [
          {
            id: "jira-prod",
            type: "jira",
            jql: "project = OPS AND statusCategory != Done",
          },
        ],
        notifications: [
          {
            id: "teams-ops-channel",
            type: "teams-webhook",
            onlyWhenActionRequired: true,
          },
        ],
      });

      const config = loadConfig({
        AGENT_SLUG: "open-model-ops",
        AGENT_NAME: "Open Model Team Agent",
        AGENT_CLI: "ollama",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
      });
      assert.equal(config.cli, "ollama");

      const executor = new ProcessSubscriptionCliExecutor();
      const auth = await executor.checkAuthStatus("ollama");
      assert.equal(auth.authenticated, true);
      assert.ok(auth.detail.includes("qwen3:8b"));

      const runRes = await runAgentPipeline({
        config,
        executor,
        runId: "20261217T180000Z",
      });
      assert.equal(runRes.status, "completed");
      assert.equal(runRes.itemsTotal, 1);
      assert.equal(runRes.itemsActionRequired, 1);

      // Verify Jira Basic Auth header was sent and Ollama auto-selected the first installed model (qwen3:8b)
      assert.ok(jiraAuthHeader.startsWith("Basic "));
      assert.equal(ollamaChatCalls.length, 2);
      assert.equal(ollamaChatCalls[0]?.model, "qwen3:8b");

      // Verify workspace pass included local AGENTS.md instructions
      const wsMessages = ollamaChatCalls[1]?.messages as Array<{ content?: string }> | undefined;
      assert.ok(wsMessages?.[0]?.content?.includes("Universal Team Agent"));

      // Verify Microsoft Teams received a formatted MessageCard
      assert.equal(teamsPayloads.length, 1);
      assert.equal(teamsPayloads[0]?.["@type"], "MessageCard");
      assert.ok(String(teamsPayloads[0]?.title ?? "").includes("Open Model Team Agent"));
      assert.ok(String(teamsPayloads[0]?.text ?? "").includes("OPS-204"));
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("supports OpenAI-compatible open-source servers (vLLM / LM Studio / llama.cpp) with automatic json_schema -> json_object fallback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-openai-compat-"));
    const observedFormats: string[] = [];
    let observedAuth = "";

    const mockVllm = http.createServer((req, res) => {
      const reqUrl = req.url ?? "/";
      observedAuth = String(req.headers.authorization ?? "");

      if (req.method === "GET" && reqUrl === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "deepseek-ai/DeepSeek-R1-Distill-Qwen-32B" }],
          }),
        );
        return;
      }

      if (req.method === "POST" && reqUrl === "/v1/chat/completions") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            model?: string;
            response_format?: { type?: string };
          };
          const fmtType = body.response_format?.type ?? "none";
          observedFormats.push(fmtType);

          // Simulate local open-source server rejecting strict json_schema with HTTP 400 so fallback triggers
          if (fmtType === "json_schema") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "json_schema not supported by this backend" }));
            return;
          }

          const content =
            fmtType === "json_object"
              ? JSON.stringify({
                  id: "SIG-1",
                  priority: "medium",
                  action_required: false,
                  owner: "team",
                  next_step: "Monitor on next scheduled check.",
                  summary: "Evaluated via OpenAI-compatible DeepSeek endpoint.",
                  citations: ["ev-1"],
                })
              : "Workspace summary from self-hosted DeepSeek server.";

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content } }],
            }),
          );
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockVllm.listen(0, "127.0.0.1", resolve));
    const port = (mockVllm.address() as AddressInfo).port;

    const prevBase = process.env.OPENAI_COMPAT_BASE_URL;
    const prevKey = process.env.OPENAI_COMPAT_API_KEY;
    const prevModel = process.env.AGENT_MODEL;
    process.env.OPENAI_COMPAT_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.OPENAI_COMPAT_API_KEY = "local-vllm-token";
    delete process.env.AGENT_MODEL;

    try {
      const config = loadConfig({ AGENT_CLI: "openai-compat" });
      assert.equal(config.cli, "openai-compat");

      const executor = new ProcessSubscriptionCliExecutor();
      const auth = await executor.checkAuthStatus("openai-compat");
      assert.equal(auth.authenticated, true);
      assert.equal(observedAuth, "Bearer local-vllm-token");

      const structured = (await executor.executeStructured({
        cli: "openai-compat",
        prompt: "Evaluate item SIG-1 with citation [ev-1].",
        schema: ITEM_EVALUATION_SCHEMA,
        workDir: tmpDir,
      })) as { id: string; summary: string };

      assert.equal(structured.id, "SIG-1");
      assert.deepEqual(observedFormats, ["json_schema", "json_object"]);

      const wsRes = await executor.executeWorkspaceAgent({
        cli: "openai-compat",
        prompt: "Summarize operational status.",
        workspaceDir: tmpDir,
        sandbox: "read-only",
      });
      assert.ok(wsRes.summaryText.includes("DeepSeek"));
    } finally {
      if (prevBase === undefined) delete process.env.OPENAI_COMPAT_BASE_URL;
      else process.env.OPENAI_COMPAT_BASE_URL = prevBase;
      if (prevKey === undefined) delete process.env.OPENAI_COMPAT_API_KEY;
      else process.env.OPENAI_COMPAT_API_KEY = prevKey;
      if (prevModel === undefined) delete process.env.AGENT_MODEL;
      else process.env.AGENT_MODEL = prevModel;
      await new Promise<void>((resolve) => mockVllm.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
