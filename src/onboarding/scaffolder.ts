import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEMPLATE_FILES = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "tsconfig.build.json",
  "Dockerfile",
  "docker-compose.yml",
  "render.yaml",
  "railway.json",
  "app.json",
  ".dockerignore",
  ".gitignore",
  ".editorconfig",
  "agent.config.env.example",
  ".env.example",
  "LICENSE",
  "README.md",
  "ONBOARDING.md",
  "DESIGN.md",
  "CLOUD_SHELL_TUTORIAL.md",
  "CLAUDE.md",
  "AGENTS.md",
] as const;

const TEMPLATE_DIRS = [
  "bin",
  "src",
  "dist",
  "agent",
  "deploy",
  "docs",
  "plugins",
  ".claude",
  ".agents",
  ".do",
] as const;

export function resolvePackageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (
      fs.existsSync(path.join(dir, "package.json")) &&
      fs.existsSync(path.join(dir, "agent.config.env.example"))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

function expandHome(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function readSimpleEnvMap(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const map: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

function registerScaffoldedAgentInFleetRegistry(destDir: string): void {
  if (
    process.env.NODE_TEST_CONTEXT &&
    !process.env.LIFTOFF_REGISTRY_PATH?.trim() &&
    !process.env.LIFTOFF_HOME_DIR?.trim()
  ) {
    return;
  }
  try {
    const absDir = path.resolve(destDir);
    const regPath = process.env.LIFTOFF_REGISTRY_PATH?.trim()
      ? path.resolve(process.env.LIFTOFF_REGISTRY_PATH.trim())
      : path.join(
          process.env.LIFTOFF_HOME_DIR?.trim()
            ? path.resolve(process.env.LIFTOFF_HOME_DIR.trim())
            : path.resolve(os.homedir()),
          ".liftoff",
          "agents.json",
        );

    const cfgPath = path.join(absDir, "agent.config.env");
    const exPath = path.join(absDir, "agent.config.env.example");
    const map = fs.existsSync(cfgPath) ? readSimpleEnvMap(cfgPath) : readSimpleEnvMap(exPath);
    const slug = (map.AGENT_SLUG || path.basename(absDir) || "my-agent").trim();
    const name = (map.AGENT_NAME || slug).trim();
    const nowIso = new Date().toISOString();

    let agents: Array<{
      slug: string;
      name: string;
      repoDir: string;
      addedAt: string;
      updatedAt: string;
    }> = [];
    if (fs.existsSync(regPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(regPath, "utf8")) as { agents?: typeof agents };
        if (Array.isArray(parsed.agents)) {
          agents = parsed.agents;
        }
      } catch {
        agents = [];
      }
    }

    const existingIdx = agents.findIndex(
      (a) => path.resolve(a.repoDir) === absDir || a.slug === slug,
    );
    const entry = {
      slug,
      name,
      repoDir: absDir,
      addedAt: existingIdx >= 0 ? agents[existingIdx]!.addedAt : nowIso,
      updatedAt: nowIso,
    };
    if (existingIdx >= 0) {
      agents[existingIdx] = entry;
    } else {
      agents.push(entry);
    }
    fs.mkdirSync(path.dirname(regPath), { recursive: true });
    fs.writeFileSync(regPath, JSON.stringify({ agents }, null, 2) + "\n", "utf8");
  } catch {
    // Non-fatal if home directory is read-only
  }
}

function copyTreeClean(srcDir: string, destDir: string, overwriteExisting = true): number {
  if (!fs.existsSync(srcDir)) return 0;
  let count = 0;

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (
      entry.name === ".DS_Store" ||
      entry.name === ".memory" ||
      entry.name === "__pycache__" ||
      entry.name.endsWith(".pyc") ||
      entry.name.startsWith("antislop") ||
      entry.name.includes(".cli-scratch")
    ) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      count += copyTreeClean(srcPath, destPath, overwriteExisting);
    } else if (entry.isFile()) {
      if (!overwriteExisting && fs.existsSync(destPath)) {
        continue;
      }
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(srcPath, destPath);
      if (
        entry.name.endsWith(".sh") ||
        entry.name === "cli.ts" ||
        entry.name === "cli.js" ||
        entry.name === "liftoff.mjs"
      ) {
        fs.chmodSync(destPath, 0o755);
      }
      count += 1;
    }
  }
  return count;
}

export interface ScaffoldResult {
  destDir: string;
  filesCopied: number;
}

export interface ScaffoldAgentProjectOptions {
  templateRoot?: string;
  initEnvFiles?: boolean;
  overwriteExisting?: boolean;
  registerFleet?: boolean;
}

/**
 * Scaffolds a standalone agent project into `rawDestDir` directly from local template files -
 * requiring zero GitHub account, zero `git`, and zero network access.
 */
export function scaffoldAgentProject(
  rawDestDir: string,
  options?: ScaffoldAgentProjectOptions,
): ScaffoldResult {
  const templateRoot = path.resolve(options?.templateRoot ?? resolvePackageRoot());
  const destDir = path.resolve(expandHome(rawDestDir));
  const initEnvFiles = options?.initEnvFiles ?? true;
  const overwriteExisting = options?.overwriteExisting ?? true;

  if (destDir === templateRoot) {
    throw new Error("Destination directory cannot be the template source directory itself.");
  }

  fs.mkdirSync(destDir, { recursive: true });
  let filesCopied = 0;

  for (const fileName of TEMPLATE_FILES) {
    const src = path.join(templateRoot, fileName);
    const dst = path.join(destDir, fileName);
    if (fs.existsSync(src) && (overwriteExisting || !fs.existsSync(dst))) {
      fs.copyFileSync(src, dst);
      filesCopied += 1;
    }
  }

  for (const dirName of TEMPLATE_DIRS) {
    const src = path.join(templateRoot, dirName);
    if (fs.existsSync(src)) {
      filesCopied += copyTreeClean(src, path.join(destDir, dirName), overwriteExisting);
    }
  }

  const deployWorkflowRel = path.join(".github", "workflows", "deploy.yml");
  const deployWorkflowSrc = path.join(templateRoot, deployWorkflowRel);
  const deployWorkflowDst = path.join(destDir, deployWorkflowRel);
  if (fs.existsSync(deployWorkflowSrc) && (overwriteExisting || !fs.existsSync(deployWorkflowDst))) {
    fs.mkdirSync(path.dirname(deployWorkflowDst), { recursive: true });
    fs.copyFileSync(deployWorkflowSrc, deployWorkflowDst);
    filesCopied += 1;
  }

  if (initEnvFiles) {
    const configEx = path.join(destDir, "agent.config.env.example");
    const configOut = path.join(destDir, "agent.config.env");
    if (fs.existsSync(configEx) && !fs.existsSync(configOut)) {
      fs.copyFileSync(configEx, configOut);
    }
  }

  if (options?.registerFleet ?? initEnvFiles) {
    registerScaffoldedAgentInFleetRegistry(destDir);
  }

  return { destDir, filesCopied };
}

export const PORTABLE_SCAFFOLD_SH = `#!/usr/bin/env bash
# Self-contained offline project scaffolder bundled inside the skill/plugin.
# Works with ZERO GitHub access - copies either ./template/ or the enclosing plugin repo root.
set -euo pipefail

DEST_DIR="\${1:-}"
if [[ -z "\${DEST_DIR}" ]]; then
  echo "Usage: scaffold.sh <destination-folder>" >&2
  exit 1
fi

# Expand leading ~
if [[ "\${DEST_DIR}" == "~/"* ]]; then
  DEST_DIR="\${HOME}/\${DEST_DIR:2}"
fi

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

# Locate bundled template directory (installed skill layout vs marketplace plugin repo layout)
if [[ -f "\${SCRIPT_DIR}/template/package.json" ]]; then
  SRC_ROOT="\${SCRIPT_DIR}/template"
elif [[ -f "\${SCRIPT_DIR}/../template/package.json" ]]; then
  SRC_ROOT="$(cd "\${SCRIPT_DIR}/../template" && pwd)"
elif [[ -f "\${SCRIPT_DIR}/../../package.json" ]]; then
  SRC_ROOT="$(cd "\${SCRIPT_DIR}/../.." && pwd)"
elif [[ -f "\${SCRIPT_DIR}/../../../package.json" ]]; then
  SRC_ROOT="$(cd "\${SCRIPT_DIR}/../../.." && pwd)"
else
  echo "ERROR: Could not locate bundled starter template relative to \${SCRIPT_DIR}" >&2
  exit 1
fi

mkdir -p "\${DEST_DIR}"

for f in package.json package-lock.json tsconfig.json tsconfig.build.json Dockerfile docker-compose.yml render.yaml railway.json app.json .dockerignore .gitignore .editorconfig agent.config.env.example .env.example LICENSE README.md ONBOARDING.md DESIGN.md CLOUD_SHELL_TUTORIAL.md CLAUDE.md AGENTS.md; do
  if [[ -f "\${SRC_ROOT}/\${f}" ]]; then
    cp "\${SRC_ROOT}/\${f}" "\${DEST_DIR}/\${f}"
  fi
done

for d in bin src dist agent deploy docs plugins .claude .agents .do; do
  if [[ -d "\${SRC_ROOT}/\${d}" ]]; then
    mkdir -p "\${DEST_DIR}/\${d}"
    cp -R "\${SRC_ROOT}/\${d}/." "\${DEST_DIR}/\${d}/"
  fi
done

rm -rf "\${DEST_DIR}"/.agents/skills/antislop* "\${DEST_DIR}"/.claude/skills/antislop* 2>/dev/null || true

if [[ -f "\${SRC_ROOT}/.github/workflows/deploy.yml" ]]; then
  mkdir -p "\${DEST_DIR}/.github/workflows"
  cp "\${SRC_ROOT}/.github/workflows/deploy.yml" "\${DEST_DIR}/.github/workflows/deploy.yml"
fi

chmod +x "\${DEST_DIR}"/deploy/*.sh 2>/dev/null || true
[[ -f "\${DEST_DIR}/agent.config.env" ]] || cp "\${DEST_DIR}/agent.config.env.example" "\${DEST_DIR}/agent.config.env"

echo "\${DEST_DIR}"
`;

export interface InstallSkillsOptions {
  homeDir?: string;
  templateRoot?: string;
  includeSystemCodex?: boolean;
}

export interface InstallSkillsResult {
  installedSkillDirs: string[];
}

/**
 * Installs self-contained `cloud-agent-launch` and `cloud-agent-manage` skills
 * (complete with offline `template/` payload and `scaffold.sh`) into:
 *   - ~/.claude/skills/   (Claude Code)
 *   - ~/.agents/skills/   (OpenAI Codex & Google Antigravity)
 *   - ~/.gemini/skills/   (Google Gemini CLI)
 *   - ~/.codex/skills/    (Codex legacy compatibility)
 * so users can launch cloud agents from ANY folder without ever visiting GitHub!
 */
export function installGlobalSkills(options?: InstallSkillsOptions): InstallSkillsResult {
  const homeDir = path.resolve(options?.homeDir ?? os.homedir());
  const templateRoot = path.resolve(options?.templateRoot ?? resolvePackageRoot());

  const launchSkillSrc = path.join(templateRoot, "plugins", "cloud-agent", "skills", "launch", "SKILL.md");
  const manageSkillSrc = path.join(templateRoot, ".agents", "skills", "cloud-manage", "SKILL.md");

  if (!fs.existsSync(launchSkillSrc) || !fs.existsSync(manageSkillSrc)) {
    throw new Error(`Missing skill markdown files under ${templateRoot}`);
  }

  const targetRoots = [
    path.join(homeDir, ".claude", "skills"),
    path.join(homeDir, ".agents", "skills"),
    path.join(homeDir, ".gemini", "skills"),
    path.join(homeDir, ".codex", "skills"),
  ];
  if (options?.includeSystemCodex) {
    targetRoots.push("/etc/codex/skills");
  }

  const installedSkillDirs: string[] = [];

  for (const base of targetRoots) {
    const launchDir = path.join(base, "cloud-agent-launch");
    const manageDir = path.join(base, "cloud-agent-manage");
    fs.mkdirSync(launchDir, { recursive: true });
    fs.mkdirSync(manageDir, { recursive: true });

    fs.copyFileSync(launchSkillSrc, path.join(launchDir, "SKILL.md"));
    fs.copyFileSync(manageSkillSrc, path.join(manageDir, "SKILL.md"));

    const scaffoldPath = path.join(launchDir, "scaffold.sh");
    fs.writeFileSync(scaffoldPath, PORTABLE_SCAFFOLD_SH, "utf8");
    fs.chmodSync(scaffoldPath, 0o755);

    // Embed full clean starter template right inside the skill so offline scaffolding needs zero GitHub
    const embeddedTemplateDir = path.join(launchDir, "template");
    if (fs.existsSync(embeddedTemplateDir)) {
      fs.rmSync(embeddedTemplateDir, { recursive: true, force: true });
    }
    scaffoldAgentProject(embeddedTemplateDir, {
      templateRoot,
      initEnvFiles: false,
      registerFleet: false,
    });

    installedSkillDirs.push(launchDir, manageDir);
  }

  return { installedSkillDirs };
}
