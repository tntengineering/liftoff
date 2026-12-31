import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildSubscriptionSafeEnv,
  type JsonSchema,
  type SubscriptionCliExecutor,
  validateJsonSchema,
} from "../cli-runner/index.ts";
import type { AgentConfig, CliProvider, SandboxMode } from "../config.ts";
import { assertNotInEmergencyLockdown } from "../security/defense-layers.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import { loadUnlockedVaultSecrets } from "../security/vault.ts";
import {
  type AgentDatabase,
  type AgentItemRecord,
  canonicalJson,
  sha256Hex,
  type StagedActionRecord,
} from "../storage/db.ts";
import { createStorageAdapter } from "../storage/index.ts";
import { collectSignals, type RawSignalItem } from "./collector.ts";
import { collectTableRowDiffSignals, type TableRowsSourceSpec } from "./table-rows.ts";
import { loadSharedTrustDialState } from "./trust-dial.ts";

export type WorkflowIsolationMode = "shared" | "temp-dir" | "git-worktree";

export interface WorkflowCollectStep {
  id: string;
  kind: "collect";
  table?: TableRowsSourceSpec;
  limit?: number;
}

export interface WorkflowScriptStep {
  id: string;
  kind: "script";
  command: string;
  args?: string[];
  cwd?: string;
  forEach?: string;
  concurrency?: number;
  timeoutMs?: number;
  parseJson?: boolean;
  cache?: boolean;
}

export interface WorkflowHttpStep {
  id: string;
  kind: "http";
  method?: "GET" | "POST" | "PUT" | "PATCH";
  url: string;
  authEnvVar?: string;
  headers?: Record<string, string>;
  body?: Record<string, unknown> | string;
  forEach?: string;
  concurrency?: number;
  timeoutMs?: number;
  cache?: boolean;
}

export interface WorkflowAgentStep {
  id: string;
  kind: "agent";
  cli?: CliProvider;
  model?: string;
  sandbox?: SandboxMode;
  mode?: "workspace" | "structured";
  prompt: string;
  outputSchema?: JsonSchema;
  forEach?: string;
  concurrency?: number;
  isolation?: WorkflowIsolationMode;
  repoPath?: string;
  baseRef?: string;
  branchTemplate?: string;
  cleanupWorktreeDir?: boolean;
  cache?: boolean;
}

export interface WorkflowGateStep {
  id: string;
  kind: "gate";
  gateType: "trust-dial" | "approval" | "condition" | "command";
  title?: string;
  rationale?: string;
  left?: string;
  operator?: "equals" | "not_equals" | "not_empty" | "contains";
  right?: string;
  command?: string;
  args?: string[];
  cwd?: string;
}

export interface WorkflowEmitStep {
  id: string;
  kind: "emit";
  sink: "summary" | "json-file" | "webhook" | "staged-action";
  template?: string;
  filePath?: string;
  webhookUrl?: string;
  actionTitle?: string;
  forEach?: string;
}

export type WorkflowStepSpec =
  | WorkflowCollectStep
  | WorkflowScriptStep
  | WorkflowHttpStep
  | WorkflowAgentStep
  | WorkflowGateStep
  | WorkflowEmitStep;

export interface WorkflowSpec {
  version: 1;
  name: string;
  description?: string;
  maxConcurrency?: number;
  steps: WorkflowStepSpec[];
}

export interface WorkflowStepOutcome {
  id: string;
  kind: WorkflowStepSpec["kind"];
  status: "completed" | "held" | "skipped";
  cacheHits: number;
  executedCount: number;
  output?: unknown;
  results?: unknown[];
  summaryText?: string;
  stagedActionIds?: string[];
}

export interface WorkflowRunResult {
  workflowName: string;
  status: "completed" | "held";
  stepOutcomes: WorkflowStepOutcome[];
  items: AgentItemRecord[];
  stagedActions: StagedActionRecord[];
  cacheHits: number;
  evaluatedCount: number;
  executiveSummary: string;
}

export type WorkflowStarterTemplateId =
  | "table-to-code"
  | "triage-and-enrich"
  | "competing-models";

const STEP_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

function sanitizeSlug(raw: string): string {
  const clean = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean.slice(0, 48) || "item";
}

function lookupDotPath(root: unknown, dotPath: string): unknown {
  let cur: unknown = root;
  for (const part of dotPath.split(".")) {
    if (!part) continue;
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function renderWorkflowTemplate(
  template: string,
  context: Record<string, unknown>,
): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, expr: string) => {
    const val = lookupDotPath(context, expr);
    if (val === undefined || val === null) return "";
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      return String(val);
    }
    return JSON.stringify(val);
  });
}

function resolveForEachCollection(
  forEachExpr: string | undefined,
  context: Record<string, unknown>,
): unknown[] | undefined {
  if (!forEachExpr?.trim()) return undefined;
  const trimmed = forEachExpr.trim();
  const inner = trimmed.startsWith("{{") && trimmed.endsWith("}}")
    ? trimmed.slice(2, -2).trim()
    : trimmed;
  const resolved = lookupDotPath(context, inner);
  if (Array.isArray(resolved)) return resolved;
  if (resolved === undefined || resolved === null) return [];
  return [resolved];
}

export function validateWorkflowSpec(raw: unknown): WorkflowSpec {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Workflow definition must be a JSON object.");
  }
  const rec = raw as Record<string, unknown>;
  if (rec.version !== 1) {
    throw new Error(`Unsupported workflow version "${String(rec.version)}". Expected version: 1.`);
  }
  if (typeof rec.name !== "string" || !rec.name.trim()) {
    throw new Error("Workflow definition requires a non-empty \"name\".");
  }
  if (!Array.isArray(rec.steps) || rec.steps.length === 0 || rec.steps.length > 32) {
    throw new Error("Workflow definition requires between 1 and 32 steps.");
  }

  const seenIds = new Set<string>();
  const validKinds = new Set(["collect", "script", "http", "agent", "gate", "emit"]);

  for (const step of rec.steps) {
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      throw new Error("Each workflow step must be an object.");
    }
    const s = step as Record<string, unknown>;
    const id = typeof s.id === "string" ? s.id.trim() : "";
    if (!STEP_ID_RE.test(id)) {
      throw new Error(
        `Invalid workflow step id "${id}". Expected [A-Za-z][A-Za-z0-9_-]{0,63}.`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate workflow step id "${id}".`);
    }
    seenIds.add(id);

    const kind = typeof s.kind === "string" ? s.kind : "";
    if (!validKinds.has(kind)) {
      throw new Error(
        `Invalid kind "${kind}" on step "${id}". Expected collect | script | http | agent | gate | emit.`,
      );
    }

    if (kind === "script") {
      if (typeof s.command !== "string" || !s.command.trim()) {
        throw new Error(`Script step "${id}" requires a non-empty "command" executable.`);
      }
      if (s.args !== undefined && (!Array.isArray(s.args) || !s.args.every((a) => typeof a === "string"))) {
        throw new Error(`Script step "${id}" "args" must be an array of strings.`);
      }
    } else if (kind === "http") {
      if (typeof s.url !== "string" || !s.url.trim()) {
        throw new Error(`HTTP step "${id}" requires a non-empty "url".`);
      }
    } else if (kind === "agent") {
      if (typeof s.prompt !== "string" || !s.prompt.trim()) {
        throw new Error(`Agent step "${id}" requires a non-empty "prompt".`);
      }
      if (
        s.isolation !== undefined &&
        s.isolation !== "shared" &&
        s.isolation !== "temp-dir" &&
        s.isolation !== "git-worktree"
      ) {
        throw new Error(
          `Agent step "${id}" has invalid isolation "${String(s.isolation)}". Expected shared | temp-dir | git-worktree.`,
        );
      }
    } else if (kind === "gate") {
      if (
        s.gateType !== "trust-dial" &&
        s.gateType !== "approval" &&
        s.gateType !== "condition" &&
        s.gateType !== "command"
      ) {
        throw new Error(
          `Gate step "${id}" requires gateType: trust-dial | approval | condition | command.`,
        );
      }
      if (s.gateType === "command" && (typeof s.command !== "string" || !s.command.trim())) {
        throw new Error(`Command gate step "${id}" requires a non-empty "command".`);
      }
    } else if (kind === "emit") {
      if (
        s.sink !== "summary" &&
        s.sink !== "json-file" &&
        s.sink !== "webhook" &&
        s.sink !== "staged-action"
      ) {
        throw new Error(
          `Emit step "${id}" requires sink: summary | json-file | webhook | staged-action.`,
        );
      }
    }
  }

  return raw as WorkflowSpec;
}

export function resolveWorkflowFilePath(config: AgentConfig, explicitPath?: string): string {
  const raw = explicitPath?.trim() || process.env.AGENT_WORKFLOW_FILE?.trim() || "agent/workflow.json";
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(config.repoDir, raw);
}

export function loadWorkflowSpec(config: AgentConfig, explicitPath?: string): WorkflowSpec {
  const filePath = resolveWorkflowFilePath(config, explicitPath);
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `Workflow file not found at ${filePath}. Run \`liftoff workflow init\` to create one.`,
    );
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return validateWorkflowSpec(parsed);
}

export function createStarterWorkflowSpec(
  template: WorkflowStarterTemplateId = "table-to-code",
): WorkflowSpec {
  if (template === "triage-and-enrich") {
    return {
      version: 1,
      name: "Inbound Delta Triage & Guardrailed Action",
      description:
        "Collects new/changed records from any configured source, scores each item, gates on operator approval, and emits a summary.",
      maxConcurrency: 4,
      steps: [
        { id: "intake", kind: "collect", limit: 25 },
        {
          id: "triage",
          kind: "agent",
          mode: "structured",
          forEach: "{{steps.intake.items}}",
          concurrency: 4,
          prompt:
            "Evaluate this record and propose the next operator step:\nTitle: {{item.title}}\nSource: {{item.source}}",
          outputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["priority", "action_required", "next_step", "summary"],
            properties: {
              priority: { type: "string", enum: ["critical", "high", "medium", "low"] },
              action_required: { type: "boolean" },
              next_step: { type: "string" },
              summary: { type: "string" },
            },
          },
        },
        {
          id: "approval_gate",
          kind: "gate",
          gateType: "trust-dial",
          title: "Approve workflow batch execution",
          rationale: "Holds downstream side-effects when Trust Dial is shadow or approval.",
        },
        {
          id: "report",
          kind: "emit",
          sink: "summary",
          template: "Processed {{steps.intake.count}} changed record(s).",
        },
      ],
    };
  }

  if (template === "competing-models") {
    return {
      version: 1,
      name: "Dual-Model Isolated Implementation & Verification",
      description:
        "Runs two different AI harnesses in isolated git worktrees and gates on a deterministic check command.",
      maxConcurrency: 2,
      steps: [
        { id: "intake", kind: "collect", limit: 5 },
        {
          id: "candidate_a",
          kind: "agent",
          cli: "claude",
          sandbox: "workspace-write",
          isolation: "git-worktree",
          forEach: "{{steps.intake.items}}",
          prompt: "Implement the requested change cleanly:\n{{item.title}}",
        },
        {
          id: "candidate_b",
          kind: "agent",
          cli: "codex",
          sandbox: "workspace-write",
          isolation: "git-worktree",
          forEach: "{{steps.intake.items}}",
          prompt: "Implement the requested change cleanly:\n{{item.title}}",
        },
        {
          id: "summary",
          kind: "emit",
          sink: "summary",
          template: "Completed isolated candidate branches for {{steps.intake.count}} item(s).",
        },
      ],
    };
  }

  // Default: "table-to-code" (Google Sheets / Airtable / Excel / Notion -> Issue Tracker -> Isolated Worktree Coding Agents)
  return {
    version: 1,
    name: "Table Row Diff -> Issue Tracker -> Isolated Worktree Coding Fleet",
    description:
      "Watches any spreadsheet/database table for ready rows, opens a deduplicated tracker issue, runs coding agents in isolated git worktrees, and gates before pushing.",
    maxConcurrency: 3,
    steps: [
      {
        id: "rows",
        kind: "collect",
        limit: 20,
      },
      {
        id: "open_issue",
        kind: "script",
        forEach: "{{steps.rows.items}}",
        command: "gh",
        args: [
          "issue",
          "create",
          "--repo",
          "{{item.fields.repo}}",
          "--title",
          "{{item.title}}",
          "--body",
          "Automated from {{item.source}} ({{item.id}}):\n\n{{item.fields.description}}",
        ],
        cache: true,
      },
      {
        id: "implement",
        kind: "agent",
        sandbox: "workspace-write",
        isolation: "git-worktree",
        forEach: "{{steps.rows.items}}",
        concurrency: 3,
        branchTemplate: "liftoff/{{item.id}}",
        prompt:
          "Implement task '{{item.title}}' ({{item.fields.description}}) in this isolated git worktree and commit your changes on branch {{worktree.branch}}.",
        cache: true,
      },
      {
        id: "review_gate",
        kind: "gate",
        gateType: "trust-dial",
        title: "Review isolated worktree branches before opening PRs",
        rationale: "Stages approval in /actions unless Trust Dial is graduated to autopilot.",
      },
      {
        id: "summary",
        kind: "emit",
        sink: "summary",
        template:
          "Processed {{steps.rows.count}} changed table row(s) across isolated git worktrees.",
      },
    ],
  };
}

function execSpawnNoShell(opts: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdinText: string;
  timeoutMs: number;
}): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`Workflow command "${opts.command}" timed out after ${opts.timeoutMs}ms.`));
    }, Math.min(2_147_483_647, Math.max(100, opts.timeoutMs)));

    child.stdout.on("data", (c: Buffer) => outChunks.push(c));
    child.stderr.on("data", (c: Buffer) => errChunks.push(c));
    child.stdin.on("error", () => {});

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Failed launching "${opts.command}": ${err.message}`));
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });

    child.stdin.write(opts.stdinText, "utf8");
    child.stdin.end();
  });
}

async function mapBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(16, Math.floor(concurrency)));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}

interface IsolatedExecutionHandle {
  workDir: string;
  branch?: string;
  finalize: () => { branch?: string; headSha?: string; changedFiles: string[] };
}

function prepareAgentIsolation(opts: {
  isolation: WorkflowIsolationMode;
  step: WorkflowAgentStep;
  config: AgentConfig;
  runDir: string;
  itemSlug: string;
  templateCtx: Record<string, unknown>;
}): IsolatedExecutionHandle {
  if (opts.isolation === "shared") {
    const targetDir = opts.step.repoPath
      ? path.resolve(opts.config.repoDir, opts.step.repoPath)
      : opts.config.workspaceDir;
    fs.mkdirSync(targetDir, { recursive: true });
    return {
      workDir: targetDir,
      finalize: () => ({ changedFiles: [] }),
    };
  }

  if (opts.isolation === "temp-dir") {
    const srcDir = opts.step.repoPath
      ? path.resolve(opts.config.repoDir, opts.step.repoPath)
      : opts.config.workspaceDir;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `liftoff-wf-${opts.step.id}-`));
    if (fs.existsSync(srcDir)) {
      fs.cpSync(srcDir, tempDir, {
        recursive: true,
        filter: (src) => {
          const base = path.basename(src);
          return base !== ".git" && base !== "node_modules" && base !== ".env" && base !== ".secrets.env";
        },
      });
    }
    return {
      workDir: tempDir,
      finalize: () => {
        const files = fs.existsSync(tempDir) ? fs.readdirSync(tempDir) : [];
        if (opts.step.cleanupWorktreeDir !== false) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
        return { changedFiles: files };
      },
    };
  }

  // git-worktree isolation
  const repoCandidate = opts.step.repoPath
    ? path.resolve(opts.config.repoDir, renderWorkflowTemplate(opts.step.repoPath, opts.templateCtx))
    : opts.config.workspaceDir;
  const gitEnv = { ...buildSubscriptionSafeEnv(), GIT_TERMINAL_PROMPT: "0" };
  const topLevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: repoCandidate,
    encoding: "utf8",
    env: gitEnv,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

  const rawBranch = opts.step.branchTemplate
    ? renderWorkflowTemplate(opts.step.branchTemplate, opts.templateCtx)
    : `liftoff/${opts.step.id}-${opts.itemSlug}`;
  const safeBranch = rawBranch
    .trim()
    .replace(/[^A-Za-z0-9/_.-]+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/^[-/]+|[-/]+$/g, "") || `liftoff/${opts.step.id}-${opts.itemSlug}`;
  const baseRef = opts.step.baseRef?.trim() || "HEAD";
  const worktreeParent = path.join(opts.runDir, "worktrees", opts.step.id);
  fs.mkdirSync(worktreeParent, { recursive: true });
  const worktreeDir = path.join(worktreeParent, `${opts.itemSlug}-${Date.now().toString(36)}`);

  execFileSync("git", ["worktree", "add", "-B", safeBranch, worktreeDir, baseRef], {
    cwd: topLevel,
    encoding: "utf8",
    env: gitEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  return {
    workDir: worktreeDir,
    branch: safeBranch,
    finalize: () => {
      let headSha: string | undefined;
      let changedFiles: string[] = [];
      try {
        headSha = execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: worktreeDir,
          encoding: "utf8",
          env: gitEnv,
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
        const porcelain = execFileSync("git", ["status", "--porcelain"], {
          cwd: worktreeDir,
          encoding: "utf8",
          env: gitEnv,
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
        changedFiles = porcelain
          ? porcelain.split(/\r?\n/).map((line) => line.slice(3).trim()).filter(Boolean)
          : [];
      } catch {
        // Ignore git status failures if directory was already cleaned
      }

      // Remove clean/committed worktree checkout directory if cleanupWorktreeDir !== false (branch stays in repo!)
      if (opts.step.cleanupWorktreeDir === true || (opts.step.cleanupWorktreeDir !== false && changedFiles.length === 0)) {
        try {
          execFileSync("git", ["worktree", "remove", "--force", worktreeDir], {
            cwd: topLevel,
            encoding: "utf8",
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          });
        } catch {
          fs.rmSync(worktreeDir, { recursive: true, force: true });
        }
      }

      return { branch: safeBranch, headSha, changedFiles };
    },
  };
}

export async function runComposableWorkflow(opts: {
  config: AgentConfig;
  spec?: WorkflowSpec;
  workflowFilePath?: string;
  initialSignals?: RawSignalItem[];
  runId: string;
  runDir: string;
  db: AgentDatabase;
  executor: SubscriptionCliExecutor;
  dryRun?: boolean;
  shadowRun?: boolean;
  force?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<WorkflowRunResult> {
  assertNotInEmergencyLockdown("runComposableWorkflow");
  const spec = opts.spec ?? loadWorkflowSpec(opts.config, opts.workflowFilePath);
  validateWorkflowSpec(spec);

  const defaultConcurrency = Math.max(1, Math.min(16, spec.maxConcurrency ?? 3));
  const stepsState: Record<string, Record<string, unknown>> = {};
  const stepOutcomes: WorkflowStepOutcome[] = [];
  const stagedActions: StagedActionRecord[] = [];
  let activeSignals: RawSignalItem[] = opts.initialSignals ?? [];
  let totalCacheHits = 0;
  let totalEvaluated = 0;
  let workflowStatus: "completed" | "held" = "completed";
  const summaryParts: string[] = [];

  const buildContext = (extra?: Record<string, unknown>): Record<string, unknown> => ({
    run: { id: opts.runId, dir: opts.runDir },
    agent: { slug: opts.config.slug, name: opts.config.name, cli: opts.config.cli },
    steps: stepsState,
    ...extra,
  });

  for (const step of spec.steps) {
    if (workflowStatus === "held") {
      stepOutcomes.push({
        id: step.id,
        kind: step.kind,
        status: "skipped",
        cacheHits: 0,
        executedCount: 0,
      });
      continue;
    }

    if (step.kind === "collect") {
      let collected: RawSignalItem[];
      if (step.table) {
        collected = await collectTableRowDiffSignals({
          repoDir: opts.config.repoDir,
          source: step.table,
          db: opts.db,
          fetchImpl: opts.fetchImpl,
        });
      } else if (opts.initialSignals !== undefined) {
        collected = opts.initialSignals;
      } else {
        collected = await collectSignals(opts.config, opts.db);
      }
      if (step.limit && step.limit > 0) {
        collected = collected.slice(0, step.limit);
      }
      activeSignals = collected;
      stepsState[step.id] = {
        items: collected,
        count: collected.length,
      };
      stepOutcomes.push({
        id: step.id,
        kind: "collect",
        status: "completed",
        cacheHits: 0,
        executedCount: collected.length,
        output: { count: collected.length },
      });
      continue;
    }

    if (step.kind === "script") {
      const baseCtx = buildContext();
      const targets = resolveForEachCollection(step.forEach, baseCtx) ?? [null];
      let stepCacheHits = 0;
      let stepExecCount = 0;

      const results = await mapBoundedConcurrency(
        targets,
        step.concurrency ?? defaultConcurrency,
        async (targetItem, idx) => {
          const itemRec =
            targetItem && typeof targetItem === "object"
              ? (targetItem as Record<string, unknown>)
              : undefined;
          const itemId = typeof itemRec?.id === "string" ? itemRec.id : `idx-${idx}`;
          const ctx = buildContext(targetItem !== null ? { item: targetItem } : undefined);
          const renderedCmd = renderWorkflowTemplate(step.command, ctx).trim();
          const renderedArgs = (step.args ?? []).map((a) => renderWorkflowTemplate(a, ctx));
          const execCwd = step.cwd
            ? path.resolve(opts.config.repoDir, renderWorkflowTemplate(step.cwd, ctx))
            : opts.config.workspaceDir;

          const cacheKey = `wf-script:${spec.name}:${step.id}:${itemId}`;
          const inputHash = sha256Hex(
            canonicalJson({ command: renderedCmd, args: renderedArgs, cwd: execCwd }),
          );

          if (step.cache !== false && !opts.force) {
            const cached = opts.db.getCachedStep<Record<string, unknown>>(cacheKey, inputHash);
            if (cached) {
              stepCacheHits += 1;
              return cached;
            }
          }

          if (opts.dryRun || opts.shadowRun) {
            return {
              dryRun: true,
              command: renderedCmd,
              args: renderedArgs,
              itemId,
            };
          }

          const safeEnv: NodeJS.ProcessEnv = {
            ...buildSubscriptionSafeEnv(),
            LIFTOFF_RUN_ID: opts.runId,
            LIFTOFF_STEP_ID: step.id,
            ...(targetItem !== null ? { LIFTOFF_ITEM_JSON: JSON.stringify(targetItem) } : {}),
          };
          fs.mkdirSync(execCwd, { recursive: true });
          const res = await execSpawnNoShell({
            command: renderedCmd,
            args: renderedArgs,
            cwd: execCwd,
            env: safeEnv,
            stdinText: JSON.stringify(targetItem ?? {}),
            timeoutMs: step.timeoutMs ?? 120_000,
          });
          if (res.exitCode !== 0) {
            throw new Error(
              `Workflow script step "${step.id}" failed (exit ${res.exitCode}): ${(res.stderr || res.stdout).trim().slice(0, 300)}`,
            );
          }
          stepExecCount += 1;
          const stdoutTrimmed = scrubSecrets(res.stdout.trim());
          const parsedJson = step.parseJson
            ? (scrubJsonValue(JSON.parse(stdoutTrimmed || "{}")) as unknown)
            : undefined;
          const record: Record<string, unknown> = {
            itemId,
            output: stdoutTrimmed,
            ...(parsedJson !== undefined ? { json: parsedJson } : {}),
          };
          if (step.cache !== false) {
            opts.db.setCachedStep(cacheKey, inputHash, record);
          }
          return record;
        },
      );

      totalCacheHits += stepCacheHits;
      const single = step.forEach ? undefined : results[0];
      stepsState[step.id] = step.forEach
        ? { results, count: results.length }
        : { ...(single ?? {}), results };
      stepOutcomes.push({
        id: step.id,
        kind: "script",
        status: "completed",
        cacheHits: stepCacheHits,
        executedCount: stepExecCount,
        results,
        output: single?.output,
      });
      continue;
    }

    if (step.kind === "http") {
      const baseCtx = buildContext();
      const targets = resolveForEachCollection(step.forEach, baseCtx) ?? [null];
      const fetchFn = opts.fetchImpl ?? fetch;
      const vault = loadUnlockedVaultSecrets(opts.config.repoDir);
      let stepCacheHits = 0;
      let stepExecCount = 0;

      const results = await mapBoundedConcurrency(
        targets,
        step.concurrency ?? defaultConcurrency,
        async (targetItem, idx) => {
          const itemRec =
            targetItem && typeof targetItem === "object"
              ? (targetItem as Record<string, unknown>)
              : undefined;
          const itemId = typeof itemRec?.id === "string" ? itemRec.id : `idx-${idx}`;
          const ctx = buildContext(targetItem !== null ? { item: targetItem } : undefined);
          const renderedUrl = renderWorkflowTemplate(step.url, ctx).trim();
          const safeUrl = assertSafeExternalUrl(renderedUrl);
          const method = step.method ?? "POST";
          const renderedBody =
            typeof step.body === "string"
              ? renderWorkflowTemplate(step.body, ctx)
              : step.body
                ? renderWorkflowTemplate(JSON.stringify(step.body), ctx)
                : undefined;

          const cacheKey = `wf-http:${spec.name}:${step.id}:${itemId}`;
          const inputHash = sha256Hex(
            canonicalJson({ method, url: safeUrl.toString(), body: renderedBody ?? "" }),
          );
          if (step.cache !== false && !opts.force) {
            const cached = opts.db.getCachedStep<Record<string, unknown>>(cacheKey, inputHash);
            if (cached) {
              stepCacheHits += 1;
              return cached;
            }
          }

          if (opts.dryRun || opts.shadowRun) {
            return { dryRun: true, method, url: safeUrl.toString(), itemId };
          }

          const headers: Record<string, string> = {
            Accept: "application/json",
            ...(renderedBody ? { "Content-Type": "application/json" } : {}),
          };
          for (const [hk, hv] of Object.entries(step.headers ?? {})) {
            headers[hk] = renderWorkflowTemplate(hv, ctx);
          }
          if (step.authEnvVar) {
            const token = (vault[step.authEnvVar] ?? process.env[step.authEnvVar] ?? "").trim();
            if (!token) {
              throw new Error(`HTTP step "${step.id}" requires ${step.authEnvVar} to be configured.`);
            }
            headers.Authorization = `Bearer ${token}`;
          }

          const resp = await fetchFn(safeUrl.toString(), {
            method,
            headers,
            ...(renderedBody && method !== "GET" ? { body: renderedBody } : {}),
            signal: AbortSignal.timeout(step.timeoutMs ?? 30_000),
          });
          const rawRespText = await resp.text();
          if (!resp.ok) {
            throw new Error(
              `Workflow HTTP step "${step.id}" returned HTTP ${resp.status}: ${scrubSecrets(rawRespText.slice(0, 240))}`,
            );
          }
          stepExecCount += 1;
          let jsonOut: unknown;
          try {
            jsonOut = scrubJsonValue(JSON.parse(rawRespText));
          } catch {
            jsonOut = undefined;
          }
          const outRecord: Record<string, unknown> = {
            itemId,
            status: resp.status,
            output: scrubSecrets(rawRespText.slice(0, 4_000)),
            ...(jsonOut !== undefined ? { json: jsonOut } : {}),
          };
          if (step.cache !== false) {
            opts.db.setCachedStep(cacheKey, inputHash, outRecord);
          }
          return outRecord;
        },
      );

      totalCacheHits += stepCacheHits;
      const single = step.forEach ? undefined : results[0];
      stepsState[step.id] = step.forEach
        ? { results, count: results.length }
        : { ...(single ?? {}), results };
      stepOutcomes.push({
        id: step.id,
        kind: "http",
        status: "completed",
        cacheHits: stepCacheHits,
        executedCount: stepExecCount,
        results,
        output: single?.json ?? single?.output,
      });
      continue;
    }

    if (step.kind === "agent") {
      const baseCtx = buildContext();
      const targets = resolveForEachCollection(step.forEach, baseCtx) ?? [null];
      const effectiveCli = step.cli ?? opts.config.cli;
      const effectiveSandbox: SandboxMode = opts.shadowRun
        ? "read-only"
        : (step.sandbox ?? opts.config.sandbox);
      const isolation: WorkflowIsolationMode = step.isolation ?? "shared";
      let stepCacheHits = 0;
      let stepExecCount = 0;

      const results = await mapBoundedConcurrency(
        targets,
        step.concurrency ?? defaultConcurrency,
        async (targetItem, idx) => {
          const itemRec =
            targetItem && typeof targetItem === "object"
              ? (targetItem as Record<string, unknown>)
              : undefined;
          const itemId = typeof itemRec?.id === "string" ? itemRec.id : `item-${idx + 1}`;
          const itemSlug = sanitizeSlug(itemId);
          const prelimCtx = buildContext(targetItem !== null ? { item: targetItem } : undefined);

          const cacheKey = `wf-agent:${spec.name}:${step.id}:${itemId}`;
          const promptPreview = renderWorkflowTemplate(step.prompt, prelimCtx);
          const inputHash = sha256Hex(
            canonicalJson({
              cli: effectiveCli,
              model: step.model ?? opts.config.model ?? "",
              mode: step.mode ?? (step.outputSchema ? "structured" : "workspace"),
              isolation,
              prompt: promptPreview,
              schema: step.outputSchema ?? null,
            }),
          );

          if (step.cache !== false && !opts.force) {
            const cached = opts.db.getCachedStep<Record<string, unknown>>(cacheKey, inputHash);
            if (cached) {
              stepCacheHits += 1;
              return cached;
            }
          }

          if (opts.dryRun) {
            return {
              dryRun: true,
              itemId,
              cli: effectiveCli,
              isolation,
              prompt: promptPreview,
            };
          }

          const handle = prepareAgentIsolation({
            isolation,
            step,
            config: opts.config,
            runDir: opts.runDir,
            itemSlug,
            templateCtx: prelimCtx,
          });

          try {
            const fullCtx = buildContext({
              ...(targetItem !== null ? { item: targetItem } : {}),
              worktree: { dir: handle.workDir, branch: handle.branch ?? "" },
            });
            const renderedPrompt = renderWorkflowTemplate(step.prompt, fullCtx);

            if (step.mode === "structured" || (step.outputSchema && step.mode !== "workspace")) {
              const schema = step.outputSchema ?? {
                type: "object",
                additionalProperties: false,
                required: ["summary"],
                properties: { summary: { type: "string" } },
              };
              const rawOut = await opts.executor.executeStructured({
                cli: effectiveCli,
                model: step.model ?? opts.config.model,
                prompt: renderedPrompt,
                schema,
                workDir: handle.workDir,
                timeoutMs: opts.config.workspaceTimeoutMs,
              });
              const schemaErrors = validateJsonSchema(rawOut, schema);
              if (schemaErrors.length > 0) {
                throw new Error(
                  `Workflow structured step "${step.id}" failed schema validation: ${schemaErrors.join("; ")}`,
                );
              }
              stepExecCount += 1;
              const isoMeta = handle.finalize();
              const outRec: Record<string, unknown> = {
                itemId,
                json: scrubJsonValue(rawOut),
                output: JSON.stringify(scrubJsonValue(rawOut)),
                ...(isoMeta.branch ? { branch: isoMeta.branch } : {}),
                ...(isoMeta.headSha ? { headSha: isoMeta.headSha } : {}),
                changedFiles: isoMeta.changedFiles,
              };
              if (step.cache !== false) {
                opts.db.setCachedStep(cacheKey, inputHash, outRec);
              }
              return outRec;
            }

            const effectiveWsStorageAccess =
              opts.shadowRun && opts.config.workspaceStorageAccess !== "none"
                ? "read-only"
                : opts.config.workspaceStorageAccess;
            const wsRes = await opts.executor.executeWorkspaceAgent({
              cli: effectiveCli,
              model: step.model ?? opts.config.model,
              workspaceDir: handle.workDir,
              sandbox: effectiveSandbox,
              prompt: renderedPrompt,
              outputSchema: step.outputSchema,
              timeoutMs: opts.config.workspaceTimeoutMs,
              cliSettingsFile: opts.config.cliSettingsFile,
              claudeSettingsFile: opts.config.claudeSettingsFile,
              approvalMode: opts.config.approvalMode,
              allowedTools: opts.config.allowedTools.length > 0 ? opts.config.allowedTools : undefined,
              cliExtraArgs: opts.config.cliExtraArgs.length > 0 ? opts.config.cliExtraArgs : undefined,
              cliAddDirs: opts.config.cliAddDirs.length > 0 ? opts.config.cliAddDirs : undefined,
              sandboxWriteDirs: opts.config.sandboxWriteDirs,
              workspaceStorageAccess: effectiveWsStorageAccess,
              workspaceStoragePrefixes: opts.config.workspaceStoragePrefixes,
            });
            stepExecCount += 1;
            const isoMeta = handle.finalize();
            const outRec: Record<string, unknown> = {
              itemId,
              output: scrubSecrets(wsRes.summaryText),
              ...(wsRes.structuredOutput !== undefined
                ? { json: scrubJsonValue(wsRes.structuredOutput) }
                : {}),
              ...(isoMeta.branch ? { branch: isoMeta.branch } : {}),
              ...(isoMeta.headSha ? { headSha: isoMeta.headSha } : {}),
              changedFiles: isoMeta.changedFiles,
            };
            if (step.cache !== false) {
              opts.db.setCachedStep(cacheKey, inputHash, outRec);
            }
            return outRec;
          } catch (err) {
            try {
              handle.finalize();
            } catch {
              // Ignore cleanup error on failed agent run
            }
            throw err;
          }
        },
      );

      totalCacheHits += stepCacheHits;
      totalEvaluated += stepExecCount;
      const single = step.forEach ? undefined : results[0];
      stepsState[step.id] = step.forEach
        ? { results, count: results.length }
        : { ...(single ?? {}), results };
      stepOutcomes.push({
        id: step.id,
        kind: "agent",
        status: "completed",
        cacheHits: stepCacheHits,
        executedCount: stepExecCount,
        results,
        summaryText: typeof single?.output === "string" ? single.output : undefined,
      });
      continue;
    }

    if (step.kind === "gate") {
      const ctx = buildContext();
      if (step.gateType === "condition") {
        const leftVal = renderWorkflowTemplate(step.left ?? "", ctx).trim();
        const rightVal = renderWorkflowTemplate(step.right ?? "", ctx).trim();
        const op = step.operator ?? "not_empty";
        const passed =
          op === "equals"
            ? leftVal === rightVal
            : op === "not_equals"
              ? leftVal !== rightVal
              : op === "contains"
                ? leftVal.includes(rightVal)
                : leftVal.length > 0;
        stepsState[step.id] = { passed };
        if (!passed) {
          workflowStatus = "held";
          summaryParts.push(`Gate "${step.id}" held run (condition ${op} not met).`);
          stepOutcomes.push({
            id: step.id,
            kind: "gate",
            status: "held",
            cacheHits: 0,
            executedCount: 1,
          });
          continue;
        }
        stepOutcomes.push({
          id: step.id,
          kind: "gate",
          status: "completed",
          cacheHits: 0,
          executedCount: 1,
        });
        continue;
      }

      if (step.gateType === "command") {
        const cmd = renderWorkflowTemplate(step.command ?? "", ctx).trim();
        const cmdArgs = (step.args ?? []).map((a) => renderWorkflowTemplate(a, ctx));
        const cmdCwd = step.cwd
          ? path.resolve(opts.config.repoDir, renderWorkflowTemplate(step.cwd, ctx))
          : opts.config.workspaceDir;
        if (!opts.dryRun) {
          const res = await execSpawnNoShell({
            command: cmd,
            args: cmdArgs,
            cwd: cmdCwd,
            env: buildSubscriptionSafeEnv(),
            stdinText: "",
            timeoutMs: 120_000,
          });
          if (res.exitCode !== 0) {
            workflowStatus = "held";
            summaryParts.push(
              `Gate "${step.id}" held run (${cmd} exited ${res.exitCode}).`,
            );
            stepsState[step.id] = { passed: false, exitCode: res.exitCode };
            stepOutcomes.push({
              id: step.id,
              kind: "gate",
              status: "held",
              cacheHits: 0,
              executedCount: 1,
            });
            continue;
          }
        }
        stepsState[step.id] = { passed: true };
        stepOutcomes.push({
          id: step.id,
          kind: "gate",
          status: "completed",
          cacheHits: 0,
          executedCount: 1,
        });
        continue;
      }

      // approval or trust-dial gate
      const sharedTrust = await loadSharedTrustDialState({
        repoDir: opts.config.repoDir,
        dbPath: path.join(opts.config.dataDir, "agent.db"),
        storage: createStorageAdapter(opts.config),
        trustMode: opts.config.trustMode,
      });
      const requiresHold =
        step.gateType === "approval" ||
        opts.shadowRun === true ||
        sharedTrust.stage === "shadow" ||
        sharedTrust.stage === "approval";
      if (requiresHold) {
        const nowIso = new Date().toISOString();
        const actId = `act-wf-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
        const staged: StagedActionRecord = {
          id: actId,
          runId: opts.runId,
          itemId: activeSignals[0]?.id ?? step.id,
          createdAt: nowIso,
          updatedAt: nowIso,
          status: "pending",
          kind: "webhook_post",
          title: scrubSecrets(renderWorkflowTemplate(step.title || `Approve workflow step ${step.id}`, ctx)),
          rationale: scrubSecrets(
            renderWorkflowTemplate(
              step.rationale || `Workflow "${spec.name}" paused at gate "${step.id}" for human approval.`,
              ctx,
            ),
          ),
          target: "",
          payload: { workflow: spec.name, gateStepId: step.id },
        };
        if (!opts.dryRun) {
          opts.db.upsertStagedAction(staged);
        }
        stagedActions.push(staged);
        workflowStatus = "held";
        stepsState[step.id] = { passed: false, stagedActionId: actId };
        summaryParts.push(`Workflow paused at gate "${step.id}" pending approval (${actId}).`);
        stepOutcomes.push({
          id: step.id,
          kind: "gate",
          status: "held",
          cacheHits: 0,
          executedCount: 1,
          stagedActionIds: [actId],
        });
        continue;
      }

      stepsState[step.id] = { passed: true };
      stepOutcomes.push({
        id: step.id,
        kind: "gate",
        status: "completed",
        cacheHits: 0,
        executedCount: 1,
      });
      continue;
    }

    // step.kind === "emit"
    const baseCtx = buildContext();
    const renderedText = scrubSecrets(
      renderWorkflowTemplate(
        step.template ?? `Completed workflow "${spec.name}".`,
        baseCtx,
      ),
    );
    const leaked = scanForLeakedSecrets(renderedText, `workflow-emit:${step.id}`);
    if (leaked.length > 0) {
      throw new Error(
        `Workflow emit step "${step.id}" blocked due to leaked secret (${leaked.map((f) => f.kind).join(", ")}).`,
      );
    }

    if (step.sink === "summary") {
      summaryParts.push(renderedText);
    } else if (step.sink === "json-file") {
      const rel = step.filePath || path.join(opts.runDir, `emit-${step.id}.json`);
      const targetPath = path.resolve(opts.config.repoDir, renderWorkflowTemplate(rel, baseCtx));
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(
          targetPath,
          `${JSON.stringify({ summary: renderedText, steps: scrubJsonValue(stepsState) }, null, 2)}\n`,
          "utf8",
        );
      }
      summaryParts.push(`Wrote workflow artifact ${path.basename(targetPath)}.`);
    } else if (step.sink === "staged-action") {
      const nowIso = new Date().toISOString();
      const actId = `act-emit-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
      const staged: StagedActionRecord = {
        id: actId,
        runId: opts.runId,
        itemId: activeSignals[0]?.id ?? step.id,
        createdAt: nowIso,
        updatedAt: nowIso,
        status: "pending",
        kind: "slack_message",
        title: scrubSecrets(renderWorkflowTemplate(step.actionTitle || `Workflow deliverable: ${spec.name}`, baseCtx)),
        rationale: renderedText,
        target: step.webhookUrl ?? "",
        payload: { text: renderedText },
      };
      if (!opts.dryRun) {
        opts.db.upsertStagedAction(staged);
      }
      stagedActions.push(staged);
      summaryParts.push(`Staged deliverable ${actId} in /actions.`);
    } else if (step.sink === "webhook" && step.webhookUrl) {
      const safeWebhook = assertSafeExternalUrl(renderWorkflowTemplate(step.webhookUrl, baseCtx));
      if (!opts.dryRun && !opts.shadowRun) {
        const fetchFn = opts.fetchImpl ?? fetch;
        const resp = await fetchFn(safeWebhook.toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: renderedText, workflow: spec.name, runId: opts.runId }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!resp.ok) {
          throw new Error(`Workflow webhook emit "${step.id}" failed with HTTP ${resp.status}.`);
        }
      }
      summaryParts.push(renderedText);
    }

    stepsState[step.id] = { emitted: renderedText };
    stepOutcomes.push({
      id: step.id,
      kind: "emit",
      status: "completed",
      cacheHits: 0,
      executedCount: 1,
      summaryText: renderedText,
    });
  }

  const nowIso = new Date().toISOString();
  const items: AgentItemRecord[] = activeSignals.map((sig) => ({
    runId: opts.runId,
    itemId: sig.id,
    title: sig.title,
    source: sig.source,
    status: workflowStatus === "held" ? "pending_approval" : "processed",
    priority: "medium",
    actionRequired: workflowStatus === "held",
    nextStep:
      workflowStatus === "held"
        ? "Review and approve staged workflow gate in /actions."
        : `Completed workflow "${spec.name}".`,
    owner: sig.ownerHint || "workflow",
    summary: `Processed via workflow "${spec.name}".`,
    citations: sig.evidence.map((e) => e.id),
    raw: { ...(sig as unknown as Record<string, unknown>) },
    updatedAt: sig.updatedAt || nowIso,
  }));

  const executiveSummary =
    summaryParts.join(" ").trim() ||
    `Workflow "${spec.name}" ${workflowStatus} (${stepOutcomes.filter((s) => s.status === "completed").length}/${spec.steps.length} step(s), ${totalCacheHits} cached).`;

  return {
    workflowName: spec.name,
    status: workflowStatus,
    stepOutcomes,
    items,
    stagedActions,
    cacheHits: totalCacheHits,
    evaluatedCount: totalEvaluated,
    executiveSummary,
  };
}
