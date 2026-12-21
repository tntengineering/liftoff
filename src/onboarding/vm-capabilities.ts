import { OPEN_MODEL_CATALOG } from "./open-models.ts";

export type VmToolpackId =
  | "github"
  | "gitlab"
  | "devtools"
  | "python"
  | "database"
  | "kubernetes"
  | "browser";

export interface VmToolpackSpec {
  id: VmToolpackId;
  label: string;
  aliases: readonly string[];
  binaries: readonly string[];
  authEnvVars: readonly string[];
  persistentRamMb: number;
  summary: string;
}

export const VM_TOOLPACK_CATALOG: readonly VmToolpackSpec[] = [
  {
    id: "github",
    label: "GitHub CLI & PR Diff Tools",
    aliases: ["gh", "git-pr", "github-cli", "pr-review"],
    binaries: ["gh", "rg", "diff", "patch"],
    authEnvVars: ["GITHUB_TOKEN", "GH_TOKEN"],
    persistentRamMb: 0,
    summary:
      "Official GitHub CLI (gh) plus ripgrep and diffutils so any agent harness can fetch PR diffs, inspect issues, and post reviews.",
  },
  {
    id: "gitlab",
    label: "GitLab CLI & MR Tools",
    aliases: ["glab", "gitlab-cli", "mr-review"],
    binaries: ["glab", "rg", "diff", "patch"],
    authEnvVars: ["GITLAB_TOKEN", "GITLAB_HOST"],
    persistentRamMb: 0,
    summary:
      "Official GitLab CLI (glab) plus ripgrep and diffutils for merge-request diffs, CI checks, and MR review notes.",
  },
  {
    id: "devtools",
    label: "Fast Code Search & Patch Utilities",
    aliases: ["rg", "ripgrep", "fd", "code-tools", "search"],
    binaries: ["rg", "fdfind", "patch", "diff", "tree"],
    authEnvVars: [],
    persistentRamMb: 0,
    summary:
      "Fast repository search and patch utilities (ripgrep, fd-find, diffutils, patch, tree) used by coding harnesses.",
  },
  {
    id: "python",
    label: "Python 3 & Astral uv Runner",
    aliases: ["py", "uv", "pipx", "python3", "data"],
    binaries: ["python3", "uv"],
    authEnvVars: [],
    persistentRamMb: 0,
    summary:
      "Python 3, venv, and Astral uv (`uvx` / `uv tool`) for Python MCP servers, dbt, data analysis, and Python agent harnesses.",
  },
  {
    id: "database",
    label: "SQL Client CLIs (Postgres, MySQL, SQLite)",
    aliases: ["db", "sql", "psql", "mysql", "sqlite", "sqlite3"],
    binaries: ["psql", "mysql", "sqlite3"],
    authEnvVars: ["DATABASE_URL", "MYSQL_URL"],
    persistentRamMb: 0,
    summary:
      "Command-line SQL clients (psql, mysql, sqlite3) for schema inspection and diagnostics alongside LiftOff connector-guard.",
  },
  {
    id: "kubernetes",
    label: "Kubernetes CLI (kubectl)",
    aliases: ["k8s", "kubectl", "cluster"],
    binaries: ["kubectl"],
    authEnvVars: ["KUBECONFIG"],
    persistentRamMb: 0,
    summary:
      "Official Kubernetes CLI (kubectl) for pod health checks, rollout inspection, and incident log diagnostics.",
  },
  {
    id: "browser",
    label: "Headless Browser Sandbox (Xvfb + Chromium)",
    aliases: ["computer-use", "playwright", "chromium", "xvfb"],
    binaries: ["xvfb-run", "chromium"],
    authEnvVars: [],
    persistentRamMb: 0,
    summary:
      "Isolated read-only Xvfb + Chromium computer-use sandbox for legacy dashboards and portals that have no API.",
  },
];

const TOOLPACK_LOOKUP: ReadonlyMap<string, VmToolpackId> = (() => {
  const map = new Map<string, VmToolpackId>();
  for (const spec of VM_TOOLPACK_CATALOG) {
    map.set(spec.id, spec.id);
    for (const alias of spec.aliases) {
      map.set(alias.toLowerCase(), spec.id);
    }
  }
  return map;
})();

export function parseVmToolpacks(
  raw?: string | readonly string[] | null,
): VmToolpackId[] {
  if (!raw) return [];
  const tokens = (Array.isArray(raw) ? raw : [raw])
    .flatMap((entry) => String(entry).split(/[,\s]+/))
    .map((tok) => tok.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length === 0) return [];
  if (tokens.length === 1 && (tokens[0] === "none" || tokens[0] === "off")) {
    return [];
  }

  const seen = new Set<VmToolpackId>();
  const ordered: VmToolpackId[] = [];
  for (const tok of tokens) {
    if (tok === "none" || tok === "off") continue;
    const resolved = TOOLPACK_LOOKUP.get(tok);
    if (!resolved) {
      const validList = VM_TOOLPACK_CATALOG.map(
        (t) => `${t.id} (${t.aliases.slice(0, 2).join("/")})`,
      ).join(", ");
      throw new Error(
        `Unknown VM toolpack "${tok}". Supported (--tools / --toolpacks): ${validList}, or "none".`,
      );
    }
    if (!seen.has(resolved)) {
      seen.add(resolved);
      ordered.push(resolved);
    }
  }
  return ordered;
}

export function resolveVmToolpackSpecs(ids: readonly VmToolpackId[]): VmToolpackSpec[] {
  const specMap = new Map(VM_TOOLPACK_CATALOG.map((s) => [s.id, s]));
  return ids.map((id) => specMap.get(id)!).filter(Boolean);
}

export interface VmHarnessSpec {
  id: string;
  label: string;
  binary: string;
  installMethod: "npm" | "uv" | "builtin" | "manual";
  packageName?: string;
  supportsLocalOllamaBrain: boolean;
  summary: string;
}

export const VM_HARNESS_CATALOG: readonly VmHarnessSpec[] = [
  {
    id: "claude",
    label: "Claude Code CLI",
    binary: "claude",
    installMethod: "npm",
    packageName: "@anthropic-ai/claude-code@latest",
    supportsLocalOllamaBrain: true,
    summary:
      "Anthropic agent harness (shell, git, gh, MCP); runs on Claude subscription or local loopback Ollama via ANTHROPIC_BASE_URL.",
  },
  {
    id: "codex",
    label: "OpenAI Codex CLI",
    binary: "codex",
    installMethod: "npm",
    packageName: "@openai/codex@latest",
    supportsLocalOllamaBrain: true,
    summary:
      "OpenAI coding & ops agent harness; runs on ChatGPT/Codex subscription or local loopback Ollama.",
  },
  {
    id: "gemini",
    label: "Google Gemini CLI",
    binary: "gemini",
    installMethod: "npm",
    packageName: "@google/gemini-cli@latest",
    supportsLocalOllamaBrain: false,
    summary: "Google Gemini CLI agent harness authenticated via Google OAuth.",
  },
  {
    id: "opencode",
    label: "OpenCode Agent Harness",
    binary: "opencode",
    installMethod: "npm",
    packageName: "opencode-ai@latest",
    supportsLocalOllamaBrain: true,
    summary:
      "Open-source terminal & workspace agent harness (`opencode run -m ollama/<tag>`) ideal for pairing with self-hosted models.",
  },
  {
    id: "hermes",
    label: "Nous Hermes Agent",
    binary: "hermes",
    installMethod: "uv",
    packageName: "hermes-agent",
    supportsLocalOllamaBrain: true,
    summary:
      "Open-source tool-calling agent harness from Nous Research (`hermes chat -q ...`) compatible with local Ollama endpoints.",
  },
  {
    id: "qwen",
    label: "Qwen Code CLI",
    binary: "qwen",
    installMethod: "npm",
    packageName: "@qwen-code/qwen-code@latest",
    supportsLocalOllamaBrain: true,
    summary:
      "Open-source coding agent harness (`@qwen-code/qwen-code`) compatible with Qwen Coder and OpenAI-compatible Ollama endpoints.",
  },
  {
    id: "pi",
    label: "Pi Coding Agent",
    binary: "pi",
    installMethod: "npm",
    packageName: "@mariozechner/pi-coding-agent@latest",
    supportsLocalOllamaBrain: true,
    summary:
      "Lightweight open-source coding agent (`@mariozechner/pi-coding-agent`) with MCP and local model support.",
  },
  {
    id: "copilot",
    label: "GitHub Copilot CLI",
    binary: "copilot",
    installMethod: "npm",
    packageName: "@github/copilot@latest",
    supportsLocalOllamaBrain: false,
    summary: "GitHub Copilot agent CLI (`@github/copilot`).",
  },
  {
    id: "ollama",
    label: "Loopback Ollama Engine (Direct API)",
    binary: "ollama",
    installMethod: "builtin",
    supportsLocalOllamaBrain: true,
    summary:
      "Direct loopback Ollama inference daemon (`127.0.0.1:11434`) without an external shell harness.",
  },
];

const OPEN_MODEL_SHORTCUT_KEYS = new Set([
  "glm-vm",
  "glm4",
  "glm-4",
  "glm4-9b",
  "glm-4-9b",
  "deepseek-r1",
  "qwen-coder",
  "qwen2.5-coder",
  "hermes3",
  "hermes-3",
  "gemma3",
  "llama3.2",
  "mistral",
  "phi4",
  "phi-4",
  "codestral",
  "devstral",
]);

const CATALOG_MODEL_IDS = new Set(OPEN_MODEL_CATALOG.map((m) => m.id.toLowerCase()));

/**
 * Determines whether a `--model` argument passed alongside an agent harness
 * (e.g. `--harness opencode --model qwen2.5-coder:7b` or `--cli claude --model ollama:glm4:9b`)
 * refers to a self-hosted open-weight Ollama/GGUF model that should be pulled onto the VM,
 * rather than a hosted vendor API/subscription model ID (such as `claude-sonnet-4-6` or `gpt-5.4`).
 */
export function isSelfHostedOpenModelInput(rawModel?: string, cli?: string): boolean {
  const cleanCli = (cli ?? "").trim().toLowerCase();
  if (cleanCli === "ollama") return true;
  const clean = (rawModel ?? "").trim().toLowerCase();
  if (!clean) return false;
  if (
    clean.startsWith("ollama:") ||
    clean.startsWith("ollama/") ||
    clean.startsWith("hf.co/") ||
    clean.startsWith("huggingface.co/")
  ) {
    return true;
  }
  if (OPEN_MODEL_SHORTCUT_KEYS.has(clean) || CATALOG_MODEL_IDS.has(clean)) {
    return true;
  }
  // Standard Ollama tags include a colon quant/size suffix (e.g. `codellama:13b`, `yi-coder:9b`, `llama3.3:latest`)
  if (/^[a-z0-9._-]+:[a-z0-9._-]+$/i.test(clean)) {
    return true;
  }
  return false;
}

export function normalizeOpenModelPullInput(rawModel: string): string {
  const trimmed = rawModel.trim();
  if (trimmed.toLowerCase().startsWith("ollama/")) {
    return trimmed.slice("ollama/".length);
  }
  if (trimmed.toLowerCase().startsWith("ollama:")) {
    return trimmed.slice("ollama:".length);
  }
  return trimmed;
}

/**
 * Formats the `-m` / `AGENT_MODEL` value expected by a specific agent harness when backed
 * by a local loopback Ollama model (`127.0.0.1:11434`).
 */
export function formatHarnessModelForOpenBrain(cli: string, openModelId: string): string {
  const cleanCli = cli.trim().toLowerCase();
  if (cleanCli === "opencode") {
    return openModelId.startsWith("ollama/") ? openModelId : `ollama/${openModelId}`;
  }
  return openModelId;
}
