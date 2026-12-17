#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  enableMcpPreset,
  loadConnectorsConfig,
  saveConnectorsConfig,
} from "./agent/connectors.ts";
import {
  isSafeLearnedRule,
  recordRunMemoryAndCompact,
  runSelfImprovementPass,
} from "./agent/memory.ts";
import { runAgentPipeline } from "./agent/pipeline.ts";
import { ProcessSubscriptionCliExecutor } from "./cli-runner/executor.ts";
import { type AgentExecutionMode, type CliProvider, loadConfig } from "./config.ts";
import {
  deployDirectToGcp,
  getCloudDeploymentSummary,
  loadDeploymentTarget,
  runOnboardingPreflight,
  shareCloudUiAccess,
  storeCloudRuntimeSecret,
} from "./onboarding/cloud-ops.ts";
import { importLocalAgentFolder } from "./onboarding/importer.ts";
import { installGlobalSkills, scaffoldAgentProject } from "./onboarding/scaffolder.ts";
import { parseHumanSchedule } from "./onboarding/schedule.ts";
import { saveCustomArtifact } from "./server/artifact-host.ts";
import { startUiServer } from "./server/serve.ts";
import {
  AgentDatabase,
  type PipelineTriggerRequest,
  publishDatabaseToStorage,
  syncDatabaseFromStorage,
} from "./storage/db.ts";
import { createStorageAdapter, STORAGE_KEYS } from "./storage/index.ts";

const HELP_TEXT = `
LiftOff CLI — Autonomous Subscription Cloud Agents

Usage:
  liftoff <command> [options]

Easy Onboarding & Day-2 Commands:
  install-skills        Install self-contained Claude & Codex skills (~/.claude/skills & ~/.agents/skills)
  create <folder>       Create a standalone local agent project (zero GitHub account or git required!)
  setup                 Launch the point-and-click Browser Setup Wizard (http://127.0.0.1:8080/setup)
  connect <provider>    Add a zero-code connector, Slack/webhook alert, or MCP server (--target ..., --mcp)
  import-artifact <f>   Drop in an HTML or React (.jsx/.tsx) Claude Artifact to host live at /
  import <folder>       Copy an existing local Claude/Codex agent folder into agent/workspace/
  cloud <subcommand>    Zero-console cloud helpers:
                          preflight              Check laptop logins & list GCP projects (JSON)
                          deploy                 Push code/rubric/schedule updates directly to GCP (no GitHub needed!)
                          switch-account         Switch subscription account (e.g. personal -> work) or switch AI provider
                          status                 Check cloud VM & dashboard URL status
                          run-now                Trigger an immediate cloud run & stream live logs
                          logs                   Show recent cloud runner logs
                          share <email>          Grant a colleague Google Sign-In dashboard access
                          revoke <email>         Remove a colleague's dashboard access
                          add-secret <ENV_NAME>  Read secret value from stdin & store in Secret Manager

Core Runtime Commands:
  init                  Create local agent.config.env and .env from example templates
  doctor                Verify Node SQLite, subscription CLI auth, API-key safety, and storage
  run                   Execute the autonomous pipeline once (sync -> collect -> evaluate -> publish)
  compact               Compact cross-run memory in SQLite and sync to cloud storage
  learn                 Teach a new rule (--rule "...") or synthesize learned rules from overrides
  serve                 Start the optional HTTP dashboard & JSON API server
  trigger               Queue an immediate run request in object storage
  watch-trigger         Daemon on the runner VM that polls status/trigger.json and launches runs
  resolve-schedule      Convert a plain-English schedule into a systemd OnCalendar string
`.trim();

function tryOpenBrowser(url: string): void {
  if (process.env.CI || process.env.NO_OPEN_BROWSER === "1") return;
  const opener =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(opener, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // Ignore if headless environment has no browser opener
  }
}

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
  console.log("\nTip: Run `npm run setup` for the visual browser wizard, or type `/launch` in Claude Code / Codex!");
}

async function cmdDoctor(overrides: Partial<NodeJS.ProcessEnv>): Promise<void> {
  const config = loadConfig(overrides);
  console.log(`=== Agent Doctor: ${config.name} (${config.slug}) ===\n`);

  console.log(`[ok] Node.js ${process.version} (built-in node:sqlite available)`);

  const apiKeysPresent = [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
  ].filter((k) => Boolean(process.env[k]?.trim()));
  if (apiKeysPresent.length > 0) {
    console.log(
      `[info] Detected ${apiKeysPresent.join(", ")} in shell environment — automatically stripped during CLI invocation so runs use your flat-rate subscription.`,
    );
  } else {
    console.log("[ok] Zero per-token LLM API keys in environment (subscription-only billing)");
  }

  const executor = new ProcessSubscriptionCliExecutor();
  const auth = await executor.checkAuthStatus(config.cli);
  if (auth.authenticated) {
    console.log(`[ok] Subscription CLI "${config.cli}" authenticated (${auth.detail})`);
  } else {
    console.error(`[FAIL] Subscription CLI "${config.cli}" not ready: ${auth.detail}`);
    console.error(`       Hint: ${auth.loginHint}`);
  }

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

async function cmdCloud(
  repoDir: string,
  args: string[],
  cliOverride?: CliProvider,
): Promise<void> {
  const sub = args[0];
  switch (sub) {
    case "preflight": {
      const report = await runOnboardingPreflight();
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    case "deploy": {
      console.log(deployDirectToGcp(repoDir));
      return;
    }
    case "switch-account": {
      const scriptPath = path.join(repoDir, "deploy", "connect-subscription.sh");
      const scriptArgs = ["--switch"];
      const targetCli = cliOverride ?? (args[1] as CliProvider | undefined);
      if (targetCli) {
        scriptArgs.push("--cli", targetCli);
      }
      execFileSync(scriptPath, scriptArgs, { cwd: repoDir, stdio: "inherit" });
      return;
    }
    case "status": {
      const summary = getCloudDeploymentSummary(repoDir);
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    case "share": {
      const email = args[1];
      if (!email) throw new Error("Usage: agent-starter cloud share <email>");
      console.log(shareCloudUiAccess(repoDir, email, false));
      return;
    }
    case "revoke": {
      const email = args[1];
      if (!email) throw new Error("Usage: agent-starter cloud revoke <email>");
      console.log(shareCloudUiAccess(repoDir, email, true));
      return;
    }
    case "add-secret": {
      const envName = args[1];
      if (!envName) throw new Error("Usage: printf '%s' \"$VAL\" | agent-starter cloud add-secret <ENV_NAME>");
      const val = fs.readFileSync(0, "utf8");
      console.log(storeCloudRuntimeSecret(repoDir, envName, val));
      return;
    }
    case "run-now": {
      const { slug, projectId, zone } = loadDeploymentTarget(repoDir);
      execFileSync(
        "gcloud",
        [
          "compute",
          "ssh",
          `${slug}-runner`,
          `--project=${projectId}`,
          `--zone=${zone}`,
          `--command=sudo systemctl start ${slug}-run.service && sudo journalctl -u ${slug}-run.service -n 40 --no-pager`,
        ],
        { stdio: "inherit" },
      );
      return;
    }
    case "logs": {
      const { slug, projectId, zone } = loadDeploymentTarget(repoDir);
      execFileSync(
        "gcloud",
        [
          "compute",
          "ssh",
          `${slug}-runner`,
          `--project=${projectId}`,
          `--zone=${zone}`,
          `--command=sudo journalctl -u ${slug}-run.service -n 80 --no-pager`,
        ],
        { stdio: "inherit" },
      );
      return;
    }
    default:
      throw new Error(
        `Unknown cloud subcommand "${sub ?? ""}". Expected: preflight | deploy | switch-account | status | run-now | logs | share | revoke | add-secret`,
      );
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cli: { type: "string" },
      mode: { type: "string" },
      port: { type: "string" },
      schedule: { type: "string" },
      timezone: { type: "string" },
      rule: { type: "string" },
      target: { type: "string" },
      mcp: { type: "boolean", default: false },
      system: { type: "boolean", default: false },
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
    case "install-skills": {
      const res = installGlobalSkills({
        includeSystemCodex: values.system ?? false,
      });
      console.log("Installed self-contained Cloud Agent skills (offline template included):");
      for (const dir of res.installedSkillDirs) {
        console.log(`  - ${dir}`);
      }
      console.log(
        '\nOpen Claude Code or OpenAI Codex in ANY folder and say: "Put my agent in the cloud" (zero GitHub needed!).',
      );
      break;
    }
    case "create": {
      const destArg = positionals[1] ?? path.join(process.env.HOME ?? ".", "CloudAgents", "my-agent");
      const res = scaffoldAgentProject(destArg);
      console.log(`Created standalone cloud agent project at: ${res.destDir} (${res.filesCopied} files)`);
      console.log(`\nNext:\n  cd "${res.destDir}"\n  npm run setup   # or open claude / codex and type /launch`);
      break;
    }
    case "setup": {
      const config = loadConfig({
        ...overrides,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "setup@localhost",
        UI_ADMIN_EMAILS: "setup@localhost",
      });
      const running = await startUiServer({
        config,
        host: "127.0.0.1",
        enableLocalSetupWizard: true,
      });
      const wizardUrl = `http://127.0.0.1:${running.port}/setup`;
      console.log(`\nSetup Wizard running at: ${wizardUrl}\n(Press Ctrl+C when finished)\n`);
      tryOpenBrowser(wizardUrl);
      const shutdown = () => {
        void running.close().finally(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      break;
    }
    case "import": {
      const sourceFolder = positionals[1];
      if (!sourceFolder) {
        throw new Error("Usage: liftoff import <path-to-local-agent-folder>");
      }
      const config = loadConfig(overrides);
      const res = importLocalAgentFolder(sourceFolder, config.workspaceDir);
      console.log(
        JSON.stringify(
          {
            importedCount: res.copiedPaths.length,
            destination: res.destDir,
            skippedSecretFiles: res.skippedSecretFiles,
          },
          null,
          2,
        ),
      );
      break;
    }
    case "import-artifact": {
      const srcFile = positionals[1];
      if (!srcFile || !fs.existsSync(srcFile)) {
        throw new Error("Usage: liftoff import-artifact <path-to-artifact.html-or-artifact.jsx>");
      }
      const ext = path.extname(srcFile).toLowerCase();
      const kind = ext === ".jsx" || ext === ".tsx" ? "react" : "html";
      const savedPath = saveCustomArtifact(process.cwd(), {
        kind,
        code: fs.readFileSync(srcFile, "utf8"),
      });
      console.log(`Hosted Claude Artifact (${kind}) at: ${savedPath}`);
      break;
    }
    case "connect": {
      const provider = (positionals[1] ?? "").trim().toLowerCase();
      if (!provider) {
        throw new Error(
          "Usage: liftoff connect <slack|clickup|hubspot|linear|github|notion|http-json|slack-digest|webhook> [--target <id/url>] [--mcp]",
        );
      }
      const config = loadConfig(overrides);
      const targetVal = (values.target ?? positionals[2] ?? "").trim();
      if (values.mcp || provider === "notion") {
        const { mcpJsonPath, preset } = enableMcpPreset(
          config.repoDir,
          config.workspaceDir,
          provider,
        );
        console.log(
          JSON.stringify(
            {
              mode: "mcp",
              preset: preset.id,
              mcpJsonPath,
              requiredSecrets: preset.requiredEnvVars,
            },
            null,
            2,
          ),
        );
        break;
      }

      const connCfg = loadConnectorsConfig(config.repoDir);
      if (provider === "slack-digest") {
        connCfg.notifications.push({
          id: `slack-digest-${connCfg.notifications.length + 1}`,
          type: "slack-webhook",
          webhookEnvVar: "SLACK_WEBHOOK_URL",
        });
      } else if (provider === "webhook") {
        connCfg.notifications.push({
          id: `webhook-${connCfg.notifications.length + 1}`,
          type: "webhook",
          url: targetVal || undefined,
          urlEnvVar: targetVal ? undefined : "OUTBOUND_WEBHOOK_URL",
        });
      } else if (provider === "slack") {
        connCfg.sources.push({
          id: `slack-${connCfg.sources.length + 1}`,
          type: "slack",
          channels: targetVal ? targetVal.split(",").map((s) => s.trim()) : ["C00000000"],
        });
      } else if (provider === "clickup") {
        connCfg.sources.push({
          id: `clickup-${connCfg.sources.length + 1}`,
          type: "clickup",
          listIds: targetVal ? targetVal.split(",").map((s) => s.trim()) : ["000000"],
        });
      } else if (provider === "hubspot") {
        const objType =
          targetVal === "deals" || targetVal === "contacts" ? targetVal : "tickets";
        connCfg.sources.push({
          id: `hubspot-${connCfg.sources.length + 1}`,
          type: "hubspot",
          objectType: objType,
        });
      } else if (provider === "linear") {
        connCfg.sources.push({
          id: `linear-${connCfg.sources.length + 1}`,
          type: "linear",
          teamKey: targetVal || undefined,
        });
      } else if (provider === "github") {
        connCfg.sources.push({
          id: `github-${connCfg.sources.length + 1}`,
          type: "github",
          repo: targetVal || "owner/repo",
        });
      } else if (provider === "http-json") {
        if (!targetVal) {
          throw new Error("liftoff connect http-json requires --target <https://...>");
        }
        connCfg.sources.push({
          id: `http-${connCfg.sources.length + 1}`,
          type: "http-json",
          url: targetVal,
        });
      } else {
        throw new Error(
          `Unknown connector "${provider}". Supported: slack, clickup, hubspot, linear, github, notion, http-json, slack-digest, webhook`,
        );
      }

      const savedFile = saveConnectorsConfig(config.repoDir, connCfg);
      console.log(`Updated zero-code connectors in: ${savedFile}`);
      break;
    }
    case "resolve-schedule": {
      const raw = values.schedule ?? positionals.slice(1).join(" ");
      const parsed = parseHumanSchedule(raw, values.timezone ?? "America/New_York");
      console.log(parsed.onCalendar);
      break;
    }
    case "cloud": {
      await cmdCloud(process.cwd(), positionals.slice(1), overrides.AGENT_CLI as CliProvider | undefined);
      break;
    }
    case "doctor": {
      await cmdDoctor(overrides);
      break;
    }
    case "compact": {
      const config = loadConfig(overrides);
      const storage = createStorageAdapter(config);
      const dbPath = path.join(config.dataDir, "agent.db");
      const syncInfo = await syncDatabaseFromStorage(dbPath, storage);
      const db = new AgentDatabase(dbPath);
      const executor = new ProcessSubscriptionCliExecutor();
      try {
        const res = await recordRunMemoryAndCompact({
          db,
          config,
          executor,
          workDir: config.dataDir,
          runId: "",
          items: [],
          summaryMarkdown: "",
          forceCompact: true,
        });
        console.log(JSON.stringify(res, null, 2));
      } finally {
        db.close();
      }
      if (!(values["dry-run"] ?? false) && storage.kind !== "none") {
        await publishDatabaseToStorage(dbPath, storage, `compact-${Date.now()}`, syncInfo.remoteVersion);
      }
      break;
    }
    case "learn": {
      const config = loadConfig(overrides);
      const storage = createStorageAdapter(config);
      const dbPath = path.join(config.dataDir, "agent.db");
      const syncInfo = await syncDatabaseFromStorage(dbPath, storage);
      const db = new AgentDatabase(dbPath);
      const executor = new ProcessSubscriptionCliExecutor();
      const manualRule = (values.rule ?? positionals.slice(1).join(" ")).trim();
      try {
        if (manualRule) {
          if (!isSafeLearnedRule(manualRule)) {
            throw new Error("Rule rejected by safety scanner (check length or prohibited patterns).");
          }
          const nowIso = new Date().toISOString();
          db.upsertLearnedRule({
            id: `rule-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "active",
            source: "operator",
            ruleText: manualRule,
            rationale: "Taught directly via CLI /learn",
            approvedBy: process.env.USER ?? "cli",
          });
          console.log(`Added active learned rule: "${manualRule}"`);
        } else {
          const res = await runSelfImprovementPass({
            db,
            config,
            executor,
            workDir: config.dataDir,
            force: true,
          });
          console.log(JSON.stringify(res, null, 2));
        }
      } finally {
        db.close();
      }
      if (!(values["dry-run"] ?? false) && storage.kind !== "none") {
        await publishDatabaseToStorage(dbPath, storage, `learn-${Date.now()}`, syncInfo.remoteVersion);
      }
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
