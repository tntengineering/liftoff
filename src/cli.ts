#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runAgentPipeline } from "./agent/pipeline.ts";
import { ProcessSubscriptionCliExecutor } from "./cli-runner/executor.ts";
import { type AgentExecutionMode, type CliProvider, loadConfig } from "./config.ts";
import { startUiServer } from "./server/serve.ts";
import type { PipelineTriggerRequest } from "./storage/db.ts";
import { createStorageAdapter, STORAGE_KEYS } from "./storage/index.ts";

const HELP_TEXT = `
Subscription Agent Starter CLI

Usage:
  agent-starter <command> [options]

Commands:
  init            Create local agent.config.env and .env from example templates
  doctor          Verify Node SQLite, subscription CLI auth, API-key safety, and storage access
  run             Execute the autonomous pipeline once (sync -> collect -> evaluate -> publish)
  serve           Start the optional HTTP dashboard & JSON API server
  trigger         Queue an immediate run request in object storage for the cloud runner
  watch-trigger   Daemon on the runner VM that polls status/trigger.json and launches runs

Options:
  --cli <name>            Override AGENT_CLI (claude | codex | agy | mock)
  --mode <mode>           Override AGENT_MODE (pipeline | workspace | hybrid)
  --port <number>         Override HTTP listen PORT for \`serve\`
  --interval-secs <num>   Poll interval in seconds for \`watch-trigger\` (default: 10)
  --dry-run               Skip uploading results to remote object storage
  -h, --help              Show this help message
`.trim();

async function cmdInit(repoDir: string): Promise<void> {
  const pairs: Array<[string, string]> = [
    ["agent.config.env.example", "agent.config.env"],
    [".env.example", ".env"],
  ];
  for (const [srcName, destName] of pairs) {
    const src = path.join(repoDir, srcName);
    const dest = path.join(repoDir, destName);
    if (fs.existsSync(dest)) {
      console.log(`[skip] ${destName} already exists`);
    } else if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
      console.log(`[ok]   Created ${destName} from ${srcName}`);
    }
  }
  console.log("\nNext steps:");
  console.log("  1. Edit `agent.config.env` with your AGENT_SLUG, AGENT_CLI (claude|codex), and GCP_PROJECT_ID.");
  console.log("  2. Run `npm run agent:doctor` to verify your local subscription login.");
  console.log("  3. Test locally with `AGENT_CLI=mock npm run agent:run` or `npm run agent:run`.");
}

async function cmdDoctor(overrides: Partial<NodeJS.ProcessEnv>): Promise<void> {
  const config = loadConfig(overrides);
  console.log(`=== Agent Doctor: ${config.name} (${config.slug}) ===\n`);

  // 1. Node & SQLite check
  console.log(`[ok] Node.js ${process.version} (built-in node:sqlite available)`);

  // 2. Per-token API key warning
  const apiKeysPresent = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].filter(
    (k) => Boolean(process.env[k]?.trim()),
  );
  if (apiKeysPresent.length > 0) {
    console.log(
      `[info] Detected ${apiKeysPresent.join(", ")} in shell environment — automatically stripped during CLI invocation so runs use your flat-rate subscription (set ALLOW_API_KEY_BILLING=true to override).`,
    );
  } else {
    console.log("[ok] Zero per-token LLM API keys in environment (subscription-only billing)");
  }

  // 3. Subscription CLI check
  const executor = new ProcessSubscriptionCliExecutor();
  const auth = await executor.checkAuthStatus(config.cli);
  if (auth.authenticated) {
    console.log(`[ok] Subscription CLI "${config.cli}" authenticated (${auth.detail})`);
  } else {
    console.error(`[FAIL] Subscription CLI "${config.cli}" not ready: ${auth.detail}`);
    console.error(`       Hint: ${auth.loginHint}`);
  }

  // 4. Storage adapter check
  const storage = createStorageAdapter(config);
  try {
    const meta = await storage.statObject(STORAGE_KEYS.db);
    console.log(
      `[ok] Storage backend "${storage.describe()}" reachable (${
        meta ? `remote db version=${meta.version}, ${meta.size} bytes` : "no remote db uploaded yet"
      })`,
    );
  } catch (err) {
    console.error(
      `[FAIL] Storage backend "${storage.describe()}" check failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    process.exitCode = 1;
  }

  // 5. Rubric & workspace check
  console.log(
    `[${fs.existsSync(config.rubricPath) ? "ok" : "warn"}] Rubric path: ${config.rubricPath}`,
  );
  console.log(
    `[${fs.existsSync(config.workspaceDir) ? "ok" : "warn"}] Workspace dir: ${config.workspaceDir}`,
  );

  if (!auth.authenticated) {
    process.exitCode = 2;
  }
}

async function cmdWatchTrigger(
  overrides: Partial<NodeJS.ProcessEnv>,
  intervalSecs: number,
): Promise<void> {
  const config = loadConfig(overrides);
  const storage = createStorageAdapter(config);
  if (storage.kind === "none") {
    throw new Error("watch-trigger requires STORAGE_BACKEND=local, gcs, or s3");
  }

  console.log(
    `Watching ${storage.describe()} -> ${STORAGE_KEYS.pipelineTrigger} every ${intervalSecs}s...`,
  );

  let running = false;
  const pollOnce = async (): Promise<void> => {
    if (running) return;
    try {
      const obj = await storage.getObject(STORAGE_KEYS.pipelineTrigger);
      if (!obj) return;
      const req = JSON.parse(obj.data.toString("utf8")) as PipelineTriggerRequest;
      if (req.handled || !req.requestId) return;

      running = true;
      console.log(
        `[${new Date().toISOString()}] Handling trigger ${req.requestId} requested by ${req.requestedBy}`,
      );
      const ack: PipelineTriggerRequest = {
        ...req,
        handled: true,
        handledAt: new Date().toISOString(),
      };
      await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(ack, null, 2), {
        contentType: "application/json",
      });

      const res = await runAgentPipeline({ config, storage });
      console.log(
        `[${new Date().toISOString()}] Triggered run ${res.runId} finished with status=${res.status}`,
      );
    } catch (err) {
      console.error(
        `[${new Date().toISOString()}] watch-trigger error: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      running = false;
    }
  };

  await pollOnce();
  setInterval(() => {
    void pollOnce();
  }, Math.max(2, intervalSecs) * 1000);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cli: { type: "string" },
      mode: { type: "string" },
      port: { type: "string" },
      "interval-secs": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const command = positionals[0];
  if (values.help || !command) {
    console.log(HELP_TEXT);
    return;
  }

  const overrides: Partial<NodeJS.ProcessEnv> = {};
  if (values.cli) overrides.AGENT_CLI = values.cli as CliProvider;
  if (values.mode) overrides.AGENT_MODE = values.mode as AgentExecutionMode;
  if (values.port) overrides.PORT = values.port;

  switch (command) {
    case "init": {
      await cmdInit(process.cwd());
      break;
    }
    case "doctor": {
      await cmdDoctor(overrides);
      break;
    }
    case "run": {
      const config = loadConfig(overrides);
      const res = await runAgentPipeline({
        config,
        dryRun: values["dry-run"] ?? false,
      });
      console.log(
        JSON.stringify(
          {
            runId: res.runId,
            status: res.status,
            itemsTotal: res.itemsTotal,
            itemsActionRequired: res.itemsActionRequired,
            cacheHits: res.cacheHits,
            evaluatedCount: res.evaluatedCount,
            retriedCount: res.retriedCount,
            publishedDbVersion: res.publishedDbVersion ?? null,
            runDir: res.runDir,
          },
          null,
          2,
        ),
      );
      if (res.status !== "completed") {
        process.exitCode = 3;
      }
      break;
    }
    case "serve": {
      const config = loadConfig(overrides);
      const running = await startUiServer({ config });
      console.log(
        `${config.name} UI & API listening on http://127.0.0.1:${running.port} (storage=${config.storage.backend}, auth=${config.ui.authMode})`,
      );
      const shutdown = () => {
        void running.close().finally(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      break;
    }
    case "trigger": {
      const config = loadConfig(overrides);
      const storage = createStorageAdapter(config);
      const req: PipelineTriggerRequest = {
        requestId: `trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        requestedAt: new Date().toISOString(),
        requestedBy: process.env.USER ?? "cli",
        handled: false,
      };
      await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(req, null, 2), {
        contentType: "application/json",
      });
      console.log(`Queued trigger ${req.requestId} in ${storage.describe()}`);
      break;
    }
    case "watch-trigger": {
      const intervalSecs = Number.parseInt(values["interval-secs"] ?? "10", 10) || 10;
      await cmdWatchTrigger(overrides, intervalSecs);
      break;
    }
    default: {
      console.error(`Unknown command "${command}".\n\n${HELP_TEXT}`);
      process.exitCode = 1;
    }
  }
}

export { main };

const invokedScript = process.argv[1];
const isDirectEntry =
  Boolean(invokedScript) &&
  fs.existsSync(invokedScript!) &&
  pathToFileURL(fs.realpathSync(invokedScript!)).href === import.meta.url;

if (isDirectEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
