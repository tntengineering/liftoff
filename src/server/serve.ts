import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  enableMcpPreset,
  loadConnectorsConfig,
  saveConnectorsConfig,
} from "../agent/connectors.ts";
import { runAgentPipeline } from "../agent/pipeline.ts";
import {
  addTeamRole,
  loadTeamSpec,
  removeTeamRole,
  type RoleCliSetting,
  setTeamRolePaused,
} from "../agent/team.ts";
import { type AgentConfig, type CliProvider, loadConfig } from "../config.ts";
import { runOnboardingPreflight, saveWizardSettings } from "../onboarding/cloud-ops.ts";
import { estimateAgentInfraCost, estimateFleetInfraCost } from "../onboarding/cost.ts";
import {
  addFleetAgent,
  discoverFleetDirectories,
  listFleetAgents,
  removeFleetAgent,
  setAgentPausedState,
} from "../onboarding/fleet.ts";
import { importLocalAgentFolder } from "../onboarding/importer.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import {
  AgentDatabase,
  type AnnotationRecord,
  type PipelineStatus,
  type PipelineTriggerRequest,
} from "../storage/db.ts";
import { createStorageAdapter, STORAGE_KEYS, type StorageAdapter } from "../storage/index.ts";
import {
  detectCustomArtifact,
  renderHostedArtifactPage,
  saveCustomArtifact,
} from "./artifact-host.ts";
import { authenticateRequest } from "./auth.ts";
import { renderSetupWizardPage } from "./setup-wizard.ts";
import {
  formatItemsCsv,
  renderAgentsAndCostPage,
  renderItemDetailPage,
  renderItemsExplorerPage,
  renderMemoryPage,
  renderOverviewPage,
} from "./views.ts";

const CACHE_TTL_MS = 60_000;
const MAX_POST_BYTES = 64 * 1024;

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_POST_BYTES) {
        reject(new Error("Request body exceeded 64 KB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendHtml(res: http.ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(html);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  corsOrigin?: string,
): void {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload, null, 2));
}

function redirect(res: http.ServerResponse, location: string): void {
  res.writeHead(303, { Location: location });
  res.end();
}

export interface RunningServer {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

/**
 * Starts the stateless portable UI & JSON API server (`agent-starter serve`).
 * Can run on GCP Cloud Run (behind IAP), Fly.io, Render, Railway, Docker, or localhost,
 * or act solely as a JSON API backend for an external Vercel/Cloudflare frontend.
 */
export async function startUiServer(opts: {
  config: AgentConfig;
  storage?: StorageAdapter;
  port?: number;
  host?: string;
  enableLocalSetupWizard?: boolean;
}): Promise<RunningServer> {
  const { config, enableLocalSetupWizard = false } = opts;
  const storage = opts.storage ?? createStorageAdapter(config);
  const listenPort = opts.port ?? config.ui.port;
  const listenHost = opts.host ?? "0.0.0.0";
  const corsOrigin = process.env.UI_CORS_ORIGIN?.trim();

  const serveDbPath =
    storage.kind === "none"
      ? path.join(config.dataDir, "agent.db")
      : path.join(os.tmpdir(), `agent-serve-${config.slug}-${process.pid}.db`);

  let cachedVersion = "";
  let lastCheckedMs = 0;

  const ensureSyncedDb = async (forceRefresh: boolean): Promise<boolean> => {
    if (storage.kind === "none") {
      return fs.existsSync(serveDbPath);
    }
    const now = Date.now();
    if (!forceRefresh && fs.existsSync(serveDbPath) && now - lastCheckedMs < CACHE_TTL_MS) {
      return true;
    }
    lastCheckedMs = now;
    const meta = await storage.statObject(STORAGE_KEYS.db);
    if (!meta) {
      // Fallback to local agent.db if running locally before first bucket publish
      const localDb = path.join(config.dataDir, "agent.db");
      if (fs.existsSync(localDb)) {
        fs.copyFileSync(localDb, serveDbPath);
        return true;
      }
      return fs.existsSync(serveDbPath);
    }

    if (!fs.existsSync(serveDbPath) || meta.version !== cachedVersion) {
      const obj = await storage.getObject(STORAGE_KEYS.db);
      if (obj) {
        const tmp = `${serveDbPath}.tmp.${Date.now()}`;
        fs.writeFileSync(tmp, obj.data);
        fs.renameSync(tmp, serveDbPath);
        cachedVersion = obj.meta.version;
      }
    }
    return fs.existsSync(serveDbPath);
  };

  const readPipelineStatus = async (): Promise<PipelineStatus | null> => {
    if (storage.kind === "none") return null;
    try {
      const obj = await storage.getObject(STORAGE_KEYS.pipelineStatus);
      if (!obj) return null;
      return JSON.parse(obj.data.toString("utf8")) as PipelineStatus;
    } catch {
      return null;
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const pathname = reqUrl.pathname;

      if (req.method === "OPTIONS" && corsOrigin) {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": corsOrigin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
        });
        res.end();
        return;
      }

      // Unauthenticated container readiness probe
      if (req.method === "GET" && pathname === "/healthz") {
        sendJson(res, 200, { ok: true, slug: config.slug, storage: storage.kind });
        return;
      }

      // Local-only Point-and-Click Setup Wizard (strictly disabled unless launched via `npm run setup`)
      if (enableLocalSetupWizard && (pathname === "/setup" || pathname.startsWith("/setup/"))) {
        if (req.method === "GET" && pathname === "/setup") {
          const preflight = await runOnboardingPreflight();
          sendHtml(
            res,
            200,
            renderSetupWizardPage({
              repoDir: config.repoDir,
              preflight,
              flashMessage: reqUrl.searchParams.get("flash") ?? undefined,
              errorMessage: reqUrl.searchParams.get("error") ?? undefined,
            }),
          );
          return;
        }

        if (req.method === "POST" && pathname === "/setup/import") {
          const params = new URLSearchParams(await readRequestBody(req));
          const sourceDir = (params.get("source_dir") ?? "").trim();
          try {
            const imported = importLocalAgentFolder(sourceDir, config.workspaceDir);
            const msg = `Imported ${imported.copiedPaths.length} file(s) into agent/workspace/${
              imported.skippedSecretFiles.length > 0
                ? ` (safely skipped ${imported.skippedSecretFiles.length} secret/dotenv file(s))`
                : ""
            }.`;
            redirect(res, `/setup?flash=${encodeURIComponent(msg)}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/add-connector") {
          const params = new URLSearchParams(await readRequestBody(req));
          const kind = (params.get("connector_kind") ?? "").trim();
          const target = (params.get("connector_target") ?? "").trim();
          try {
            if (kind.startsWith("mcp:")) {
              const presetId = kind.slice(4);
              const { preset } = enableMcpPreset(config.repoDir, config.workspaceDir, presetId);
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  `Enabled ${preset.label} in agent/workspace/.mcp.json! Required secret(s): ${preset.requiredEnvVars.join(", ")}`,
                )}`,
              );
              return;
            }

            const connCfg = loadConnectorsConfig(config.repoDir);
            if (kind === "slack-digest") {
              connCfg.notifications.push({
                id: `slack-digest-${Date.now()}`,
                type: "slack-webhook",
                webhookEnvVar: "SLACK_WEBHOOK_URL",
              });
              saveConnectorsConfig(config.repoDir, connCfg);
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  "Added outbound Slack digest! Set SLACK_WEBHOOK_URL via /secrets or .env.",
                )}`,
              );
              return;
            }
            if (kind === "webhook-out") {
              connCfg.notifications.push({
                id: `webhook-${Date.now()}`,
                type: "webhook",
                url: target || undefined,
                urlEnvVar: target ? undefined : "OUTBOUND_WEBHOOK_URL",
              });
              saveConnectorsConfig(config.repoDir, connCfg);
              redirect(res, `/setup?flash=${encodeURIComponent("Added outbound webhook notification!")}`);
              return;
            }

            const id = `${kind}-${connCfg.sources.length + 1}`;
            if (kind === "slack") {
              connCfg.sources.push({
                id,
                type: "slack",
                channels: target.split(",").map((s) => s.trim()).filter(Boolean),
              });
            } else if (kind === "clickup") {
              connCfg.sources.push({
                id,
                type: "clickup",
                listIds: target.split(",").map((s) => s.trim()).filter(Boolean),
              });
            } else if (kind === "hubspot") {
              const objType =
                target === "deals" || target === "contacts" ? target : "tickets";
              connCfg.sources.push({ id, type: "hubspot", objectType: objType });
            } else if (kind === "linear") {
              connCfg.sources.push({ id, type: "linear", teamKey: target || undefined });
            } else if (kind === "github") {
              connCfg.sources.push({ id, type: "github", repo: target || "owner/repo" });
            } else if (kind === "http-json") {
              connCfg.sources.push({ id, type: "http-json", url: target });
            } else {
              throw new Error(`Unknown connector kind "${kind}"`);
            }
            saveConnectorsConfig(config.repoDir, connCfg);
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(`Added zero-code "${kind}" connector to agent/connectors.json!`)}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/save-artifact") {
          const params = new URLSearchParams(await readRequestBody(req));
          const artifactKind = params.get("artifact_kind") === "react" ? "react" : "html";
          const code = (params.get("artifact_code") ?? "").trim();
          try {
            if (!code) {
              throw new Error("Paste your Claude Artifact HTML or React JSX code first.");
            }
            const savedPath = saveCustomArtifact(config.repoDir, { kind: artifactKind, code });
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(
                `Saved custom Claude Artifact (${path.basename(savedPath)})! Click "View Dashboard" to preview it live.`,
              )}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/save") {
          const params = new URLSearchParams(await readRequestBody(req));
          try {
            const cliRaw = (params.get("cli") ?? "claude") as
              | "claude"
              | "codex"
              | "gemini"
              | "agy"
              | "mock";
            const modeRaw = (params.get("mode") ?? "hybrid") as
              | "pipeline"
              | "workspace"
              | "hybrid"
              | "team";
            const saved = saveWizardSettings(config.repoDir, {
              agentName: params.get("agent_name") ?? "My Autonomous Agent",
              cli: cliRaw,
              mode: modeRaw,
              selfImproveMode:
                (params.get("self_improve_mode") as "off" | "propose" | "autonomous" | null) ??
                "propose",
              scheduleInput: params.get("schedule") ?? "weekdays at 8:00am",
              timezone: params.get("timezone") ?? "America/New_York",
              uiEnabled: params.get("ui_enabled") === "true",
              adminEmails: params.get("admin_emails") ?? "",
              gcpProjectId: params.get("gcp_project_id") ?? "",
              rubricContent: params.get("rubric_content") ?? undefined,
            });
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(
                `Saved settings (${saved.scheduleSummary}). Click "Run a Practice Test Now" below to try it!`,
              )}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/test-run") {
          try {
            const freshConfig = loadConfig({
              AGENT_REPO_DIR: config.repoDir,
              AGENT_DATA_DIR: config.dataDir,
              STORAGE_BACKEND: "local",
            });
            const preflight = await runOnboardingPreflight();
            const cliToRun =
              (freshConfig.cli === "claude" && !preflight.claudeAuthenticated) ||
              (freshConfig.cli === "codex" && !preflight.codexAuthenticated) ||
              (freshConfig.cli === "gemini" && !preflight.geminiAuthenticated)
                ? "mock"
                : freshConfig.cli;
            const runRes = await runAgentPipeline({
              config: { ...freshConfig, cli: cliToRun },
            });
            lastCheckedMs = 0;
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(
                `Practice run ${runRes.runId} finished (${runRes.itemsTotal} items evaluated via ${cliToRun})!`,
              )}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }
      }

      if (!config.ui.enabled) {
        sendJson(res, 404, { error: "UI is disabled (UI_ENABLED=false)" }, corsOrigin);
        return;
      }

      const viewer = authenticateRequest(req, config.ui);
      if (!viewer) {
        if (config.ui.authMode === "token") {
          res.writeHead(401, {
            "WWW-Authenticate": 'Basic realm="Agent UI", charset="UTF-8"',
            "Content-Type": "application/json; charset=utf-8",
          });
          res.end(JSON.stringify({ error: "Unauthorized — valid UI_AUTH_TOKEN required" }));
          return;
        }
        sendJson(
          res,
          401,
          { error: `Unauthorized — ${config.ui.authMode} identity header missing or invalid` },
          corsOrigin,
        );
        return;
      }

      const forceRefresh = reqUrl.searchParams.get("refresh") === "1";

      // --- JSON API Routes (supports custom external UIs on Vercel / Cloudflare / etc.) ---
      if (req.method === "GET" && pathname === "/api/status") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        const pipelineStatus = await readPipelineStatus();
        let latestRun = null;
        if (hasDb) {
          const db = new AgentDatabase(serveDbPath, { readOnly: true });
          try {
            latestRun = db.getRun() ?? null;
          } finally {
            db.close();
          }
        }
        sendJson(
          res,
          200,
          {
            agent: { slug: config.slug, name: config.name, cli: config.cli, mode: config.mode },
            storage: { backend: storage.kind, dbVersion: cachedVersion || null },
            viewer,
            pipelineStatus,
            latestRun,
          },
          corsOrigin,
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/cost") {
        const currentCost = estimateAgentInfraCost(config.repoDir);
        const fleetDirs = discoverFleetDirectories({ cwd: config.repoDir, includeCwd: true });
        const fleetCost = estimateFleetInfraCost(fleetDirs);
        sendJson(
          res,
          200,
          {
            agent: currentCost,
            fleet: fleetCost,
          },
          corsOrigin,
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/data") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        const pipelineStatus = await readPipelineStatus();
        if (!hasDb) {
          sendJson(
            res,
            200,
            {
              agentName: config.name,
              viewer,
              run: null,
              runs: [],
              items: [],
              annotations: [],
              pipelineStatus,
            },
            corsOrigin,
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const runs = db.listRuns(30);
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId) ?? runs[0] ?? null;
          const items = activeRun ? db.queryItems({ runId: activeRun.runId }) : [];
          const annotations = db.listAnnotations(undefined, undefined, 30);
          sendJson(
            res,
            200,
            {
              agentName: config.name,
              viewer,
              run: activeRun,
              runs,
              items,
              annotations,
              pipelineStatus,
            },
            corsOrigin,
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/memory") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        if (!hasDb) {
          sendJson(
            res,
            200,
            { compactedSummary: "", recentMemory: [], activeRules: [], proposedRules: [] },
            corsOrigin,
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          sendJson(
            res,
            200,
            {
              selfImproveMode: config.memory.selfImproveMode,
              compactedSummary: db.getCompactedMemorySummary(),
              recentMemory: db.listMemoryEntries({ includeCompacted: false, limit: 15 }),
              activeRules: db.listLearnedRules("active", 50),
              proposedRules: db.listLearnedRules("proposed", 50),
            },
            corsOrigin,
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/runs") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        if (!hasDb) {
          sendJson(res, 200, { runs: [] }, corsOrigin);
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          sendJson(res, 200, { runs: db.listRuns(30) }, corsOrigin);
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/runs/")) {
        const runId = decodeURIComponent(pathname.slice("/api/runs/".length));
        const hasDb = await ensureSyncedDb(forceRefresh);
        if (!hasDb) {
          sendJson(res, 404, { error: "No database initialized yet" }, corsOrigin);
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const run = db.getRun(runId);
          if (!run) {
            sendJson(res, 404, { error: `Run "${runId}" not found` }, corsOrigin);
            return;
          }
          const items = db.queryItems({ runId: run.runId });
          sendJson(res, 200, { run, items }, corsOrigin);
        } finally {
          db.close();
        }
        return;
      }

      // --- Write Routes: On-Demand Run Trigger & Concurrency-Safe Annotations ---
      if (req.method === "POST" && pathname === "/trigger") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Forbidden — operator admin email required" }, corsOrigin);
          return;
        }
        const triggerReq: PipelineTriggerRequest = {
          requestId: `trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          requestedAt: new Date().toISOString(),
          requestedBy: viewer.email,
          handled: false,
        };
        if (storage.kind !== "none") {
          await storage.putObject(
            STORAGE_KEYS.pipelineTrigger,
            JSON.stringify(triggerReq, null, 2),
            { contentType: "application/json" },
          );
        }
        if (req.headers.accept?.includes("application/json")) {
          sendJson(res, 202, { queued: true, trigger: triggerReq }, corsOrigin);
        } else {
          redirect(res, "/?flash=Run+trigger+queued+for+runner");
        }
        return;
      }

      if (req.method === "POST" && pathname === "/pause") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Forbidden — operator admin email required" }, corsOrigin);
          return;
        }
        const rawBody = await readRequestBody(req);
        const params = new URLSearchParams(rawBody);
        const desiredPaused = params.get("paused") !== "false";
        const updated = setAgentPausedState(config.repoDir, desiredPaused, {
          cwd: config.repoDir,
          applyCloud: false,
        });
        config.paused = updated.paused;
        if (req.headers.accept?.includes("application/json")) {
          sendJson(res, 200, updated, corsOrigin);
        } else {
          redirect(
            res,
            `/?flash=${encodeURIComponent(
              updated.paused
                ? `Paused ${config.name} (scheduled runs skipped until resumed).`
                : `Resumed ${config.name}.`,
            )}`,
          );
        }
        return;
      }

      if (req.method === "POST" && pathname === "/agents/action") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Forbidden — operator admin email required" }, corsOrigin);
          return;
        }
        const params = new URLSearchParams(await readRequestBody(req));
        const action = (params.get("action") ?? "").trim();
        try {
          let flash = "Updated agent settings.";
          if (action === "add") {
            const name = (params.get("agent_name") ?? "").trim();
            const cli = ((params.get("cli") ?? "claude").trim() || "claude") as CliProvider;
            const schedule = (params.get("schedule") ?? "Weekdays at 8:30am").trim();
            const shareHost = params.get("share_host") === "true";
            const added = addFleetAgent({
              name,
              cli,
              schedule,
              shareHostFromDir: shareHost ? config.repoDir : undefined,
            });
            flash = `Created new agent "${added.name}" (${added.destDir})${
              added.sharedHostSummary ? ` — ${added.sharedHostSummary}` : ""
            }!`;
          } else if (action === "pause" || action === "resume") {
            const targetSlug = (params.get("slug") ?? config.slug).trim();
            const resState = setAgentPausedState(targetSlug, action === "pause", {
              cwd: config.repoDir,
            });
            if (targetSlug === config.slug) {
              config.paused = resState.paused;
            }
            flash = `${resState.paused ? "Paused" : "Resumed"} ${resState.slug} (${resState.cloudActionTaken}).`;
          } else if (action === "remove") {
            const targetSlug = (params.get("slug") ?? "").trim();
            const rm = removeFleetAgent(targetSlug, {
              cwd: config.repoDir,
              decommissionCloud: false,
              purgeLocal: false,
            });
            flash = `Removed "${rm.slug}" from your active fleet list.`;
          } else if (action === "add-role") {
            const roleName = (params.get("role_name") ?? "").trim();
            const cli = ((params.get("cli") ?? "inherit").trim() || "inherit") as RoleCliSetting;
            const instructions = (params.get("instructions") ?? "").trim();
            const addedRole = addTeamRole(config.repoDir, {
              roleName,
              cli,
              instructions: instructions || undefined,
            });
            flash = `Added specialist sub-agent "${addedRole.roleName}"!`;
          } else if (action === "pause-role" || action === "resume-role") {
            const roleName = (params.get("role_name") ?? "").trim();
            setTeamRolePaused(config.repoDir, roleName, action === "pause-role");
            flash = `${action === "pause-role" ? "Paused" : "Resumed"} sub-agent "${roleName}".`;
          } else if (action === "remove-role") {
            const roleName = (params.get("role_name") ?? "").trim();
            removeTeamRole(config.repoDir, roleName);
            flash = `Removed sub-agent "${roleName}".`;
          }
          redirect(res, `/agents?flash=${encodeURIComponent(flash)}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirect(res, `/agents?flash=${encodeURIComponent(`Note: ${msg}`)}`);
        }
        return;
      }

      if (req.method === "POST" && pathname === "/annotations") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Forbidden — operator admin email required" }, corsOrigin);
          return;
        }
        const rawBody = await readRequestBody(req);
        const contentType = req.headers["content-type"] ?? "";
        const fields: Record<string, string> = {};
        if (contentType.includes("application/json")) {
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          for (const [k, v] of Object.entries(parsed)) {
            if (v !== undefined && v !== null) fields[k] = String(v);
          }
        } else {
          const params = new URLSearchParams(rawBody);
          params.forEach((v, k) => {
            fields[k] = v;
          });
        }

        const targetKindRaw = fields.target_kind ?? "item";
        const targetKind: AnnotationRecord["targetKind"] =
          targetKindRaw === "run" || targetKindRaw === "config" || targetKindRaw === "rule"
            ? targetKindRaw
            : "item";
        const targetId = scrubSecrets((fields.target_id ?? "").trim());
        const formKind = scrubSecrets((fields.form_kind ?? "note").trim());
        const note = scrubSecrets((fields.note ?? "").trim());

        const payload: Record<string, unknown> = {};
        if (fields.priority) payload.priority = fields.priority;
        if (fields.action_required === "true") payload.actionRequired = true;
        if (fields.action_required === "false") payload.actionRequired = false;
        if (fields.owner) payload.owner = scrubSecrets(fields.owner.trim());
        if (fields.status) payload.status = scrubSecrets(fields.status.trim());

        const ann: AnnotationRecord = {
          id: `ann-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
          createdAt: new Date().toISOString(),
          authorEmail: viewer.email,
          targetKind,
          targetId,
          formKind,
          note,
          payload: scrubJsonValue(payload),
        };

        // 1. Durable append-only write to object storage guarantees zero lost edits
        if (storage.kind !== "none") {
          await storage.putObject(
            `${STORAGE_KEYS.annotationsPrefix}/${ann.id}.json`,
            JSON.stringify(ann, null, 2),
            { contentType: "application/json" },
          );
        }

        // 2. Immediately reflect annotation in local read replica if present
        if (fs.existsSync(serveDbPath)) {
          const db = new AgentDatabase(serveDbPath);
          try {
            db.upsertAnnotation(ann);
          } finally {
            db.close();
          }
        }

        if (contentType.includes("application/json")) {
          sendJson(res, 201, { annotation: ann }, corsOrigin);
        } else {
          const redirectTarget =
            fields.redirect_to && fields.redirect_to.startsWith("/") ? fields.redirect_to : "/";
          const sep = redirectTarget.includes("?") ? "&" : "?";
          redirect(res, `${redirectTarget}${sep}flash=Saved+annotation`);
        }
        return;
      }

      // --- HTML Dashboard Routes ---
      const flashMessage = reqUrl.searchParams.get("flash") ?? undefined;
      const hasDb = await ensureSyncedDb(forceRefresh);

      if (req.method === "GET" && pathname === "/") {
        const pipelineStatus = await readPipelineStatus();
        const forceNativeView = reqUrl.searchParams.get("native") === "1";
        const chromeless = reqUrl.searchParams.get("chromeless") === "1";
        const customArtifact = !forceNativeView ? detectCustomArtifact(config.repoDir) : null;

        if (!hasDb) {
          if (customArtifact) {
            sendHtml(
              res,
              200,
              renderHostedArtifactPage({
                artifact: customArtifact,
                agentName: config.name,
                viewer,
                runs: [],
                items: [],
                annotations: [],
                pipelineStatus,
                chromeless,
              }),
            );
            return;
          }
          sendHtml(
            res,
            200,
            renderOverviewPage({
              agentName: config.name,
              viewer,
              runs: [],
              items: [],
              annotations: [],
              paused: config.paused,
              costSummary: estimateAgentInfraCost(config.repoDir),
              pipelineStatus,
              flashMessage,
            }),
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const runs = db.listRuns(30);
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId) ?? runs[0];
          const items = activeRun ? db.queryItems({ runId: activeRun.runId }) : [];
          const annotations = db.listAnnotations(undefined, undefined, 15);

          if (customArtifact) {
            sendHtml(
              res,
              200,
              renderHostedArtifactPage({
                artifact: customArtifact,
                agentName: config.name,
                viewer,
                runs,
                activeRun,
                items,
                annotations,
                pipelineStatus,
                chromeless,
              }),
            );
            return;
          }

          const proposedRulesCount = db.listLearnedRules("proposed", 50).length;
          sendHtml(
            res,
            200,
            renderOverviewPage({
              agentName: config.name,
              viewer,
              runs,
              activeRun,
              items,
              annotations,
              paused: config.paused,
              costSummary: estimateAgentInfraCost(config.repoDir),
              proposedRulesCount,
              pipelineStatus,
              flashMessage,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/agents") {
        const fleet = listFleetAgents({ cwd: config.repoDir, includeCwd: true });
        const teamSpec = loadTeamSpec(config.repoDir);
        sendHtml(
          res,
          200,
          renderAgentsAndCostPage({
            agentName: config.name,
            currentSlug: config.slug,
            viewer,
            fleetAgents: fleet.agents,
            costReport: fleet.costReport,
            teamSpec,
            flashMessage,
          }),
        );
        return;
      }

      if (req.method === "GET" && pathname === "/memory") {
        if (!hasDb) {
          sendHtml(
            res,
            200,
            renderMemoryPage({
              agentName: config.name,
              viewer,
              selfImproveMode: config.memory.selfImproveMode,
              compactedSummary: "",
              recentMemory: [],
              proposedRules: [],
              activeRules: [],
              flashMessage,
            }),
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          sendHtml(
            res,
            200,
            renderMemoryPage({
              agentName: config.name,
              viewer,
              selfImproveMode: config.memory.selfImproveMode,
              compactedSummary: db.getCompactedMemorySummary(),
              recentMemory: db.listMemoryEntries({ includeCompacted: false, limit: 15 }),
              proposedRules: db.listLearnedRules("proposed", 50),
              activeRules: db.listLearnedRules("active", 50),
              flashMessage,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/items") {
        if (!hasDb) {
          sendHtml(
            res,
            200,
            renderItemsExplorerPage({
              agentName: config.name,
              viewer,
              items: [],
              filters: { query: "", priority: "", actionOnly: false, source: "" },
            }),
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId);
          const filters = {
            query: reqUrl.searchParams.get("q") ?? "",
            priority: reqUrl.searchParams.get("priority") ?? "",
            actionOnly: reqUrl.searchParams.get("action_only") === "1",
            source: reqUrl.searchParams.get("source") ?? "",
          };
          const items = activeRun
            ? db.queryItems({
                runId: activeRun.runId,
                query: filters.query,
                priority: filters.priority,
                actionOnly: filters.actionOnly,
                source: filters.source,
              })
            : [];

          if (reqUrl.searchParams.get("format") === "csv") {
            const csv = formatItemsCsv(items);
            res.writeHead(200, {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": `attachment; filename="${config.slug}-items-${activeRun?.runId ?? "latest"}.csv"`,
            });
            res.end(csv);
            return;
          }

          sendHtml(
            res,
            200,
            renderItemsExplorerPage({
              agentName: config.name,
              viewer,
              activeRun,
              items,
              filters,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/items/")) {
        const itemId = decodeURIComponent(pathname.slice("/items/".length));
        if (!hasDb) {
          sendHtml(res, 404, "<h1>Not Found</h1>");
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId);
          const history = db.getItemHistory(itemId, 15);
          const item =
            (activeRun
              ? history.find((h) => h.runId === activeRun.runId)
              : undefined) ?? history[0];
          if (!item) {
            sendHtml(res, 404, "<h1>Item Not Found</h1>");
            return;
          }
          const annotations = db.listAnnotations("item", itemId, 25);
          sendHtml(
            res,
            200,
            renderItemDetailPage({
              agentName: config.name,
              viewer,
              item,
              history,
              annotations,
              flashMessage,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      sendJson(res, 404, { error: "Not found" }, corsOrigin);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: scrubSecrets(msg) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, listenHost, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : listenPort;

  return {
    server,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
