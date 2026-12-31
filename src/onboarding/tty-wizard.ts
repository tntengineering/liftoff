import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { CURATED_BLUEPRINTS } from "./blueprints.ts";
import { selectRecommendedMachineForRam } from "./deployer.ts";
import { evaluateFreeTierFailsafe } from "./free-tier-guard.ts";
import { resolveOpenModelSpec } from "./open-models.ts";
import { STARTER_RECIPES } from "./recipes.ts";
import {
  parseVmToolpacks,
  VM_HARNESS_CATALOG,
  VM_TOOLPACK_CATALOG,
  type VmToolpackId,
} from "./vm-capabilities.ts";
import { execCrossPlatformSync } from "./windows-compat.ts";

const HOST_OPTIONS = [
  { value: "gcp", label: "Google Cloud", hint: "Public IPv4 plus compute and usage" },
  { value: "cloudflare", label: "Cloudflare", hint: "Containers require Workers Paid plus usage" },
  { value: "aws", label: "AWS Lightsail", hint: "Monthly server bundle plus usage" },
  { value: "azure", label: "Microsoft Azure", hint: "Compute, disk and network charges" },
] as const;

export type WizardGoalId =
  | "standalone-vm"
  | "starter-recipe"
  | "blueprint"
  | "browser-studio"
  | "fleet-status";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
}

export interface WizardPromptDriver {
  select<T extends string>(message: string, options: readonly SelectOption<T>[], initialIndex?: number): Promise<T>;
  multiSelect<T extends string>(
    message: string,
    options: readonly SelectOption<T>[],
    initialSelected?: readonly T[],
  ): Promise<T[]>;
  text(message: string, opts?: { defaultValue?: string; placeholder?: string }): Promise<string>;
  confirm(message: string, initialValue?: boolean): Promise<boolean>;
}

function hostingEstimate(repoDir: string, cloud: typeof HOST_OPTIONS[number]["value"] | "hetzner", model?: string): string {
  const ram = model ? resolveOpenModelSpec(model)?.recommendedHostRamMb : undefined;
  const estimate = evaluateFreeTierFailsafe({
    repoDir, cloud, requestedModel: model,
    requestedMachine: ram ? selectRecommendedMachineForRam(cloud, ram) : undefined,
  });
  return `${estimate.tierSummary} costs about $${estimate.estimatedMonthlyUsd.toFixed(2)}/month plus usage. ${estimate.freeTierWindowNote}`;
}

export interface WizardCollectedAnswers {
  goal: WizardGoalId;
  agentName: string;
  projectDir: string;
  harness?: string;
  model?: string;
  toolpacks?: VmToolpackId[];
  cloud?: string;
  gcpProject?: string;
  alwaysOn?: boolean;
  noSources?: boolean;
  noAlerts?: boolean;
  connectSubscription?: boolean;
  allowPaid?: boolean;
  dryRun?: boolean;
  recipeId?: string;
  blueprintId?: string;
}

export interface WizardExecutionPlan {
  goal: WizardGoalId;
  summaryLines: string[];
  cliEquivalent: string;
  answers: WizardCollectedAnswers;
}

export class WizardCancelledError extends Error {
  constructor() {
    super("Interactive wizard cancelled.");
    this.name = "WizardCancelledError";
  }
}

export function shouldLaunchInteractiveWizard(opts?: {
  explicitWizardCommand?: boolean;
  stdinIsTty?: boolean;
  stdoutIsTty?: boolean;
  env?: NodeJS.ProcessEnv;
}): boolean {
  const stdinTty = opts?.stdinIsTty ?? Boolean(process.stdin.isTTY);
  const stdoutTty = opts?.stdoutIsTty ?? Boolean(process.stdout.isTTY);
  const env = opts?.env ?? process.env;

  if (!stdinTty || !stdoutTty) return false;
  if (env.LIFTOFF_NO_TUI === "1" || env.TERM === "dumb") return false;
  if (opts?.explicitWizardCommand) return true;

  // Never auto-open interactive prompts inside CI or AI agent subshells when invoked with 0 args
  if (
    env.CI ||
    env.GITHUB_ACTIONS ||
    env.CLAUDE_CODE ||
    env.CODEX_SANDBOX ||
    env.ANTIGRAVITY_CLI ||
    env.CURSOR_TRACE_ID
  ) {
    return false;
  }
  return true;
}

function createAnsiStyler(env: NodeJS.ProcessEnv = process.env) {
  const enabled = !env.NO_COLOR && env.TERM !== "dumb";
  const trueColor = enabled && /truecolor|24bit/i.test(env.COLORTERM ?? "");
  const wrap = (open: string, close: string) => (s: string) => (enabled ? `${open}${s}${close}` : s);
  return {
    accent: trueColor ? wrap("\x1b[38;2;227;42;1m", "\x1b[39m") : wrap("\x1b[31m", "\x1b[39m"),
    green: wrap("\x1b[32m", "\x1b[39m"),
    cyan: wrap("\x1b[36m", "\x1b[39m"),
    bold: wrap("\x1b[1m", "\x1b[22m"),
    dim: wrap("\x1b[2m", "\x1b[22m"),
  };
}

export function createTerminalPromptDriver(
  input: NodeJS.ReadStream = process.stdin,
  output: NodeJS.WriteStream = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): WizardPromptDriver {
  const c = createAnsiStyler(env);

  const withRawKeypress = async <R>(
    render: () => string[],
    onKey: (str: string, key: readline.Key) => { done: true; value: R } | { done: false } | "cancel",
  ): Promise<R> => {
    readline.emitKeypressEvents(input);
    const wasRaw = input.isRaw;
    if (typeof input.setRawMode === "function") {
      input.setRawMode(true);
    }
    input.resume();
    output.write("\x1b[?25l");

    let renderedLineCount = 0;
    const paint = () => {
      if (renderedLineCount > 0) {
        output.write(`\x1b[${renderedLineCount}A\r\x1b[J`);
      }
      const lines = render();
      renderedLineCount = lines.length;
      output.write(`${lines.join("\n")}\n`);
    };

    paint();

    return await new Promise<R>((resolve, reject) => {
      const cleanup = () => {
        input.removeListener("keypress", handler);
        if (typeof input.setRawMode === "function") {
          input.setRawMode(Boolean(wasRaw));
        }
        input.pause();
        output.write("\x1b[?25h");
      };

      const handler = (str: string, key: readline.Key = { sequence: str }) => {
        if ((key.ctrl && key.name === "c") || key.name === "escape") {
          if (renderedLineCount > 0) {
            output.write(`\x1b[${renderedLineCount}A\r\x1b[J`);
          }
          cleanup();
          reject(new WizardCancelledError());
          return;
        }
        const outcome = onKey(str ?? "", key);
        if (outcome === "cancel") {
          if (renderedLineCount > 0) {
            output.write(`\x1b[${renderedLineCount}A\r\x1b[J`);
          }
          cleanup();
          reject(new WizardCancelledError());
          return;
        }
        if (outcome.done) {
          if (renderedLineCount > 0) {
            output.write(`\x1b[${renderedLineCount}A\r\x1b[J`);
          }
          cleanup();
          resolve(outcome.value);
          return;
        }
        paint();
      };

      input.on("keypress", handler);
    });
  };

  return {
    async select<T extends string>(
      message: string,
      options: readonly SelectOption<T>[],
      initialIndex = 0,
    ): Promise<T> {
      let idx = Math.max(0, Math.min(options.length - 1, initialIndex));
      const chosen = await withRawKeypress<SelectOption<T>>(
        () => {
          const lines: string[] = [
            `${c.accent("◆")}  ${c.bold(message)} ${c.dim("(Use ↑/↓ arrows, Enter to confirm)")}`,
          ];
          options.forEach((opt, i) => {
            const active = i === idx;
            const dot = active ? c.accent("●") : c.dim("○");
            const label = active ? c.bold(opt.label) : opt.label;
            const hint = opt.hint ? ` ${c.dim(`(${opt.hint})`)}` : "";
            lines.push(`${c.dim("│")}  ${dot} ${label}${hint}`);
          });
          lines.push(c.dim("└"));
          return lines;
        },
        (str, key) => {
          if (key.name === "up" || str === "k") {
            idx = (idx - 1 + options.length) % options.length;
            return { done: false };
          }
          if (key.name === "down" || str === "j") {
            idx = (idx + 1) % options.length;
            return { done: false };
          }
          if (/^[1-9]$/.test(str)) {
            const numIdx = Number.parseInt(str, 10) - 1;
            if (numIdx >= 0 && numIdx < options.length) {
              idx = numIdx;
              return { done: true, value: options[idx]! };
            }
          }
          if (key.name === "return" || key.name === "enter") {
            return { done: true, value: options[idx]! };
          }
          return { done: false };
        },
      );
      output.write(`${c.green("◇")}  ${message}\n${c.dim("│")}  ${c.cyan(chosen.label)}\n${c.dim("│")}\n`);
      return chosen.value;
    },

    async multiSelect<T extends string>(
      message: string,
      options: readonly SelectOption<T>[],
      initialSelected: readonly T[] = [],
    ): Promise<T[]> {
      let idx = 0;
      const selected = new Set<T>(initialSelected);
      const chosenList = await withRawKeypress<T[]>(
        () => {
          const lines: string[] = [
            `${c.accent("◆")}  ${c.bold(message)} ${c.dim("(Space to toggle, 'a' for all, Enter to confirm)")}`,
          ];
          options.forEach((opt, i) => {
            const active = i === idx;
            const checked = selected.has(opt.value);
            const box = checked ? c.accent("◼") : c.dim("◻");
            const pointer = active ? c.accent("›") : " ";
            const label = active ? c.bold(opt.label) : opt.label;
            const hint = opt.hint ? ` ${c.dim(`(${opt.hint})`)}` : "";
            lines.push(`${c.dim("│")} ${pointer} ${box} ${label}${hint}`);
          });
          lines.push(c.dim("└"));
          return lines;
        },
        (str, key) => {
          if (key.name === "up" || str === "k") {
            idx = (idx - 1 + options.length) % options.length;
            return { done: false };
          }
          if (key.name === "down" || str === "j") {
            idx = (idx + 1) % options.length;
            return { done: false };
          }
          if (key.name === "space" || str === " ") {
            const val = options[idx]!.value;
            if (selected.has(val)) selected.delete(val);
            else selected.add(val);
            return { done: false };
          }
          if (str === "a" || str === "A") {
            if (selected.size === options.length) selected.clear();
            else for (const option of options) selected.add(option.value);
            return { done: false };
          }
          if (key.name === "return" || key.name === "enter") {
            return {
              done: true,
              value: options.map((o) => o.value).filter((v) => selected.has(v)),
            };
          }
          return { done: false };
        },
      );
      const summary = chosenList.length > 0 ? chosenList.join(", ") : "none";
      output.write(`${c.green("◇")}  ${message}\n${c.dim("│")}  ${c.cyan(summary)}\n${c.dim("│")}\n`);
      return chosenList;
    },

    async text(
      message: string,
      opts?: { defaultValue?: string; placeholder?: string },
    ): Promise<string> {
      const def = opts?.defaultValue ?? "";
      const hint = def ? ` ${c.dim(`[default: ${def}]`)}` : opts?.placeholder ? ` ${c.dim(`(${opts.placeholder})`)}` : "";
      output.write(`${c.accent("◆")}  ${c.bold(message)}${hint}\n${c.dim("│")}  `);
      const rl = readline.createInterface({ input, output });
      try {
        const raw = await new Promise<string>((resolve, reject) => {
          rl.once("SIGINT", () => reject(new WizardCancelledError()));
          rl.question("", (ans) => resolve(ans));
        });
        const finalVal = raw.trim() || def;
        output.write(`${c.dim("│")}\n`);
        return finalVal;
      } finally {
        rl.close();
      }
    },

    async confirm(message: string, initialValue = true): Promise<boolean> {
      const val = await this.select<"yes" | "no">(
        message,
        [
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
        ],
        initialValue ? 0 : 1,
      );
      return val === "yes";
    },
  };
}

function detectDefaultGcpProject(): string | undefined {
  try {
    const active = execCrossPlatformSync("gcloud", ["config", "get-value", "project"], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_500,
    }).trim();
    if (active && active !== "(unset)" && active !== "your-gcp-project-id") {
      return active;
    }
  } catch {
    // Ignore when gcloud is not installed
  }
  try {
    const firstListed = execCrossPlatformSync(
      "gcloud",
      ["projects", "list", "--limit=1", "--format=value(projectId)"],
      {
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3_500,
      },
    ).trim();
    if (firstListed && firstListed !== "your-gcp-project-id") {
      return firstListed;
    }
  } catch {
    // Ignore when gcloud is not authenticated
  }
  return undefined;
}

function slugifyWizardName(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "my-cloud-agent"
  );
}

const SUBSCRIPTION_HARNESSES = new Set(["claude", "codex", "gemini"]);

export async function collectInteractiveWizardAnswers(opts: {
  driver: WizardPromptDriver;
  cwd?: string;
  homeDir?: string;
  detectGcpProject?: () => string | undefined;
}): Promise<WizardExecutionPlan> {
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? os.homedir();
  const hasExistingProject = fs.existsSync(path.join(cwd, "agent.config.env"));

  const goal = await opts.driver.select<WizardGoalId>("What would you like to launch?", [
    {
      value: "browser-studio",
      label: "Try a guided example on this computer (recommended)",
      hint: "Open Setup Studio in your browser without a cloud account",
    },
    {
      value: "standalone-vm",
      label: "Standalone Always-On Cloud VM",
      hint: "PR code reviewer, Claude/Codex subscription, or self-hosted open-weight model",
    },
    {
      value: "starter-recipe",
      label: "Choose a starter recipe",
      hint: "Ad-Spend Guard, Lead Scorer, BigQuery + ClickUp Ops, VIP Inbox, Portal Browser",
    },
    {
      value: "blueprint",
      label: "Import a team blueprint (.liftoff.json)",
      hint: "Configure the first agent locally and save the rest of the plan for later",
    },
    {
      value: "fleet-status",
      label: "Inspect Existing Fleet, Status & Monthly Cost",
      hint: "Check running agents and estimated hosting costs",
    },
  ]);

  if (goal === "browser-studio") {
    const projectDir = hasExistingProject ? cwd : path.join(homeDir, "CloudAgents", "my-cloud-agent");
    return buildWizardExecutionPlan({
      goal,
      agentName: "My Cloud Agent",
      projectDir,
    });
  }

  if (goal === "fleet-status") {
    return buildWizardExecutionPlan({
      goal,
      agentName: "Fleet",
      projectDir: cwd,
    });
  }

  if (goal === "blueprint") {
    const blueprintId = await opts.driver.select(
      "Choose a team blueprint",
      CURATED_BLUEPRINTS.map((bp) => ({
        value: bp.id,
        label: bp.title,
        hint: `${bp.agents.length} agents in the plan. Start with ${bp.agents[0]?.title}.`,
      })),
    );
    const chosenBp = CURATED_BLUEPRINTS.find((b) => b.id === blueprintId);
    const projectDir = path.join(homeDir, "CloudAgents", blueprintId);
    return buildWizardExecutionPlan({
      goal,
      agentName: chosenBp?.title ?? blueprintId,
      projectDir,
      blueprintId,
    });
  }

  if (goal === "starter-recipe") {
    const recipeId = await opts.driver.select(
      "Choose a Starter Recipe:",
      STARTER_RECIPES.map((r) => ({
        value: r.id,
        label: r.title,
        hint: r.tagline,
      })),
    );
    const chosenRecipe = STARTER_RECIPES.find((r) => r.id === recipeId);
    const slug = slugifyWizardName(recipeId);
    const projectDir = hasExistingProject ? cwd : path.join(homeDir, "CloudAgents", slug);
    const cloud = await opts.driver.select("Where should this recipe run?", [
      { value: "local", label: "Preview on this computer (recommended)", hint: "No cloud account needed. Keep the computer awake for local jobs." },
      ...HOST_OPTIONS,
    ]);
    const allowPaid = cloud !== "local" &&
      await opts.driver.confirm(`${hostingEstimate(projectDir, cloud)} Approve and deploy now? Choose No for a local preview.`, false);
    let gcpProject: string | undefined;
    if (allowPaid && cloud === "gcp") {
      const detected = (opts.detectGcpProject ?? detectDefaultGcpProject)();
      gcpProject = await opts.driver.text("Google Cloud Project ID:", {
        defaultValue: detected,
      });
    }
    return buildWizardExecutionPlan({
      goal,
      agentName: chosenRecipe?.title ?? recipeId,
      projectDir,
      recipeId,
      cloud: allowPaid ? cloud : "local",
      allowPaid,
      gcpProject,
    });
  }

  // Standalone Always-On Cloud VM track
  const agentName = await opts.driver.text("Name your agent / VM:", {
    defaultValue: hasExistingProject ? path.basename(cwd) : "pr-code-reviewer",
  });
  const slug = slugifyWizardName(agentName);
  const projectDir = hasExistingProject ? cwd : path.join(homeDir, "CloudAgents", slug);

  const harness = await opts.driver.select(
    "Select primary AI harness ('the hands' on your VM):",
    VM_HARNESS_CATALOG.map((h) => ({
      value: h.id,
      label: `${h.label} (${h.binary})`,
      hint: h.summary,
    })),
  );

  const brainMode = await opts.driver.select<"subscription" | "qwen2.5-coder:7b" | "glm4:9b" | "qwen3:0.6b" | "custom">(
    "Select model brain:",
    [
      {
        value: "subscription",
        label: "Existing subscription login",
        hint: "Claude Pro/Max/Team, ChatGPT Plus/Pro, Gemini, GLM, or Kimi",
      },
      {
        value: "qwen3:0.6b",
        label: "Qwen 3 0.6B open-weight on VM",
        hint: "fits inside 1 GB RAM",
      },
      {
        value: "qwen2.5-coder:7b",
        label: "Qwen 2.5 Coder 7B open-weight on VM (8 GB RAM VM)",
        hint: "strong self-hosted PR code reviewer",
      },
      {
        value: "glm4:9b",
        label: "GLM-4 9B open-weight on VM (8 GB RAM VM)",
        hint: "loopback 127.0.0.1:11434, 0 public ports",
      },
      {
        value: "custom",
        label: "Enter any custom Ollama or HuggingFace GGUF tag",
        hint: "e.g. devstral:24b or hf.co/org/repo:Q4_K_M",
      },
    ],
  );

  let model: string | undefined;
  if (brainMode === "custom") {
    model = await opts.driver.text("Enter Ollama or GGUF model tag:", {
      defaultValue: "mistral:7b",
    });
  } else if (brainMode !== "subscription") {
    model = brainMode;
  }

  const toolpacks = await opts.driver.multiSelect<VmToolpackId>(
    "Pre-install VM workstation CLI toolpacks:",
    VM_TOOLPACK_CATALOG.map((tp) => ({
      value: tp.id,
      label: `${tp.label} [${tp.binaries.join(", ")}]`,
      hint: tp.summary,
    })),
    ["github", "devtools"],
  );

  const cloud = await opts.driver.select("Choose cloud target:", [
    ...HOST_OPTIONS,
    { value: "hetzner", label: "Hetzner Cloud (~$4.50/mo 4 GB CX22)", hint: "great value for open models" },
    { value: "docker", label: "Local / Self-Hosted Docker Compose", hint: "runs on current machine" },
    { value: "local", label: "Configure project files only (deploy later)", hint: "writes agent.config.env" },
  ]);

  let gcpProject: string | undefined;
  if (cloud === "gcp") {
    const detected = (opts.detectGcpProject ?? detectDefaultGcpProject)();
    gcpProject = await opts.driver.text("Google Cloud Project ID:", {
      defaultValue: detected,
    });
  }

  const needsPaidApproval = cloud !== "local" && cloud !== "docker";
  const allowPaid = needsPaidApproval
    ? await opts.driver.confirm(`${hostingEstimate(projectDir, cloud, model)} Approve hosting charges? Choose No to check costs only.`, false)
    : false;

  const canConnectSub =
    !model && SUBSCRIPTION_HARNESSES.has(harness) && cloud !== "local";
  const connectSubscription = canConnectSub
    ? await opts.driver.confirm(`Sign into your ${harness} subscription right after deploy?`, true)
    : false;

  const dryRun =
    cloud !== "local"
      ? (needsPaidApproval && !allowPaid) || !(await opts.driver.confirm(`Deploy to ${cloud} now? Choose No for a preview.`, false))
      : false;

  return buildWizardExecutionPlan({
    goal,
    agentName,
    projectDir,
    harness,
    model,
    toolpacks: parseVmToolpacks(toolpacks),
    cloud,
    gcpProject,
    alwaysOn: true,
    noSources: true,
    noAlerts: true,
    connectSubscription,
    allowPaid,
    dryRun,
  });
}

export function buildWizardExecutionPlan(answers: WizardCollectedAnswers): WizardExecutionPlan {
  if (answers.goal === "browser-studio") {
    return {
      goal: answers.goal,
      answers,
      summaryLines: [
        `Target workspace: ${answers.projectDir}`,
        "Launching local Setup Studio at http://127.0.0.1:8080/setup",
      ],
      cliEquivalent: "npx --yes @tntgrowth/liftoff@latest setup",
    };
  }

  if (answers.goal === "fleet-status") {
    return {
      goal: answers.goal,
      answers,
      summaryLines: ["Inspecting configured agents, active schedules, and monthly infrastructure spend"],
      cliEquivalent: "npx --yes @tntgrowth/liftoff@latest cost --fleet",
    };
  }

  if (answers.goal === "blueprint") {
    const bpId = answers.blueprintId ?? "paid-media-command-desk";
    return {
      goal: answers.goal,
      answers,
      summaryLines: [
        `Blueprint: ${bpId}`,
        `Destination: ${answers.projectDir}`,
      ],
      cliEquivalent: `npx --yes @tntgrowth/liftoff@latest blueprint import ${bpId} --dir "${answers.projectDir}"`,
    };
  }

  if (answers.goal === "starter-recipe") {
    const recId = answers.recipeId ?? "ad-spend-guard";
    const deployPart =
      answers.cloud && answers.cloud !== "local"
        ? ` && npx --yes @tntgrowth/liftoff@latest deploy -c ${answers.cloud}${answers.gcpProject ? ` --project ${answers.gcpProject}` : ""}${answers.allowPaid ? " --allow-paid" : " --dry-run"}`
        : " && npx --yes @tntgrowth/liftoff@latest preview";
    return {
      goal: answers.goal,
      answers,
      summaryLines: [
        `Starter Recipe: ${recId}`,
        `Workspace: ${answers.projectDir}`,
        `Execution mode: ${answers.cloud === "local" || !answers.cloud ? "Read-only local practice preview" : `Deploy to ${answers.cloud}`}`,
      ],
      cliEquivalent: `npx --yes @tntgrowth/liftoff@latest recipes apply ${recId}${deployPart}`,
    };
  }

  const flags: string[] = [];
  if (answers.cloud && answers.cloud !== "local") {
    flags.push("deploy", "-c", answers.cloud);
    if (answers.gcpProject) flags.push("--project", answers.gcpProject);
  } else {
    flags.push("set-agent");
  }
  if (answers.harness) flags.push("--harness", answers.harness);
  if (answers.model) flags.push("--model", answers.model);
  if (answers.toolpacks && answers.toolpacks.length > 0) {
    flags.push("--tools", answers.toolpacks.join(","));
  }
  if (answers.alwaysOn) flags.push("--always-on");
  if (answers.noSources) flags.push("--no-sources");
  if (answers.noAlerts) flags.push("--no-alerts");
  if (answers.allowPaid) flags.push("--allow-paid");
  else if (!answers.model || answers.model === "qwen3:0.6b") flags.push("--strict-free");
  if (answers.connectSubscription) flags.push("--connect-subscription");
  if (answers.dryRun) flags.push("--dry-run");

  return {
    goal: answers.goal,
    answers,
    summaryLines: [
      `Workspace: ${answers.projectDir}`,
      `Harness: ${answers.harness ?? "claude"}${answers.model ? ` + open model ${answers.model}` : " (subscription)"}`,
      `VM toolpacks: ${answers.toolpacks?.length ? answers.toolpacks.join(", ") : "none"}`,
      `Cloud: ${answers.cloud ?? "local"}${answers.gcpProject ? ` (project: ${answers.gcpProject})` : ""}${answers.dryRun ? " [dry-run]" : ""}`,
      "Approval mode can send internal digests. For a silent evaluation, run liftoff trust set shadow in the agent folder before the first run.",
    ],
    cliEquivalent: `npx --yes @tntgrowth/liftoff@latest ${flags.join(" ")}`,
  };
}

// ============================================================================
// Top-Level CLI Shortcuts, Plural Normalization & Fuzzy Typo Recovery
// ============================================================================

export const CANONICAL_CLI_COMMANDS: readonly string[] = [
  "wizard",
  "init",
  "bootstrap",
  "create",
  "setup",
  "deploy",
  "set-agent",
  "toolpacks",
  "handoff",
  "connect-subscription",
  "migrate-host",
  "blueprint",
  "autopilot",
  "brain",
  "proxy",
  "auth-link",
  "undo",
  "verify-actions",
  "replay",
  "eval",
  "telemetry",
  "context-slim",
  "wakeup",
  "quiet-hours",
  "roi",
  "models",
  "security-audit",
  "evidence",
  "pqc",
  "trust",
  "outbox",
  "share-link",
  "db-guard",
  "guard",
  "staging",
  "sandbox",
  "vault",
  "verify-live",
  "lockdown",
  "unlock",
  "skills",
  "install-skills",
  "prepare",
  "auth",
  "recipes",
  "preview",
  "persistence",
  "token-saver",
  "teamwork",
  "judge",
  "computer-use",
  "swarm",
  "reply",
  "connect",
  "import-artifact",
  "sync-artifact",
  "agents",
  "pause",
  "resume",
  "accounts",
  "switch-account",
  "cost",
  "install-mcp",
  "join",
  "mcp",
  "plugin",
  "upgrade",
  "workflow",
  "recommend",
  "request-connector",
  "import",
  "cloud",
  "status",
  "logs",
  "run-now",
  "preflight",
  "doctor",
  "db-sync",
  "run",
  "compact",
  "learn",
  "serve",
  "daemon",
  "trigger",
  "watch-trigger",
  "resolve-schedule",
];

const COMMAND_SYNONYM_MAP: Readonly<
  Record<string, { command: string; prependPositionals?: readonly string[] }>
> = {
  tui: { command: "wizard" },
  interactive: { command: "wizard" },
  launch: { command: "wizard" },
  status: { command: "cloud", prependPositionals: ["status"] },
  logs: { command: "cloud", prependPositionals: ["logs"] },
  "run-now": { command: "cloud", prependPositionals: ["run-now"] },
  runnow: { command: "cloud", prependPositionals: ["run-now"] },
  preflight: { command: "cloud", prependPositionals: ["preflight"] },
  blueprints: { command: "blueprint" },
  connectors: { command: "connect" },
  judges: { command: "judge" },
  guards: { command: "guard" },
  stagings: { command: "staging" },
  "draft-twin": { command: "staging" },
  draft: { command: "staging" },
  "post-quantum": { command: "pqc" },
  quantum: { command: "pqc" },
  "trust-dial": { command: "trust" },
  "outbox-quarantine": { command: "outbox" },
  "share-links": { command: "share-link" },
  "client-share": { command: "share-link" },
  update: { command: "upgrade" },
  "self-update": { command: "upgrade" },
  workflows: { command: "workflow" },
  sandboxes: { command: "sandbox" },
  evals: { command: "eval" },
  skill: { command: "skills" },
  plugins: { command: "plugin" },
  stitch: { command: "recommend" },
  advisor: { command: "recommend" },
  "flag-connector": { command: "request-connector" },
  "request-integration": { command: "request-connector" },
  recipe: { command: "recipes" },
  agent: { command: "agents" },
  account: { command: "accounts" },
  model: { command: "models" },
  toolpack: { command: "toolpacks" },
  "hand-off": { command: "handoff" },
  "connect-sub": { command: "connect-subscription" },
};

export function normalizeCliInvocation(positionals: readonly string[]): {
  command: string | undefined;
  positionals: string[];
} {
  const first = positionals[0]?.trim().toLowerCase();
  if (!first) {
    return { command: undefined, positionals: [...positionals] };
  }
  const mapped = COMMAND_SYNONYM_MAP[first];
  if (!mapped) {
    return { command: first, positionals: [first, ...positionals.slice(1)] };
  }
  return {
    command: mapped.command,
    positionals: [
      mapped.command,
      ...(mapped.prependPositionals ?? []),
      ...positionals.slice(1),
    ],
  };
}

function damerauLevenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i]![0] = i;
  for (let j = 0; j <= n; j += 1) dp[0]![j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i]![j] = Math.min(dp[i]![j]!, dp[i - 2]![j - 2]! + 1);
      }
    }
  }
  return dp[m]![n]!;
}

export function suggestClosestCliCommands(unknownRaw: string, maxResults = 3): string[] {
  const q = unknownRaw.trim().toLowerCase();
  if (!q) return [];

  const scored: Array<{ cmd: string; score: number }> = [];
  for (const candidate of CANONICAL_CLI_COMMANDS) {
    if (q.length >= 3 && (candidate.startsWith(q) || candidate.includes(q))) {
      scored.push({ cmd: candidate, score: 0.5 + Math.abs(candidate.length - q.length) * 0.05 });
      continue;
    }
    const dist = damerauLevenshteinDistance(q, candidate);
    const threshold = q.length <= 4 ? 2 : 3;
    if (dist <= threshold) {
      scored.push({ cmd: candidate, score: dist });
    }
  }

  scored.sort((x, y) => x.score - y.score || x.cmd.localeCompare(y.cmd));
  return scored.slice(0, maxResults).map((s) => s.cmd);
}

export function formatUnknownCommandMessage(unknownRaw: string): string {
  const suggestions = suggestClosestCliCommands(unknownRaw);
  const lines: string[] = [`Unknown command "${unknownRaw}".`];
  if (suggestions.length === 1) {
    lines.push(`\nDid you mean:\n  liftoff ${suggestions[0]}`);
  } else if (suggestions.length > 1) {
    lines.push(`\nDid you mean one of these?\n${suggestions.map((s) => `  liftoff ${s}`).join("\n")}`);
  }
  lines.push(
    "",
    "Run `liftoff` in a terminal for the interactive launcher, `liftoff setup` for the browser studio, or `liftoff --help` to list all commands.",
  );
  return lines.join("\n");
}

export function formatHumanBootstrapCard(payload: {
  agentName: string;
  agentSlug: string;
  projectDir: string;
  persistenceBackend?: string;
  connectedMcpClients: readonly string[];
}): string {
  const mcpList =
    payload.connectedMcpClients.length > 0
      ? payload.connectedMcpClients.join(", ")
      : "none detected yet (run `liftoff install-mcp` anytime)";
  return [
    `=== LiftOff Agent Ready: ${payload.agentName} (${payload.agentSlug}) ===`,
    `  Workspace:    ${payload.projectDir}`,
    `  Persistence:  ${payload.persistenceBackend ?? "sqlite"} (zero-dependency node:sqlite)`,
    `  Local MCP:    ${mcpList}`,
    "",
    "Next steps (pick one):",
    `  1. Interactive cloud deploy:  cd "${payload.projectDir}" && npx @tntgrowth/liftoff wizard`,
    `  2. Direct 1-command deploy:   cd "${payload.projectDir}" && npx @tntgrowth/liftoff deploy -c gcp --connect-subscription`,
    `  3. Visual browser studio:     cd "${payload.projectDir}" && npm run setup`,
  ].join("\n");
}
