import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ImportWorkspaceResult {
  sourceDir: string;
  destDir: string;
  copiedPaths: string[];
  skippedSecretFiles: string[];
  migratedFramework?: "openclaw" | "hermes-agent";
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "dist-test",
  ".next",
  ".agent-data",
  "logs",
  "sessions",
]);

const SECRET_FILE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.(pem|key|p12|pfx)$/i,
  /^id_(rsa|ed25519)/i,
  /credentials\.json$/i,
  /service[-_]?account.*\.json$/i,
  /^openclaw\.json$/i,
  /^auth[-_]?profiles\.json$/i,
];

function expandTilde(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Safely imports a user's existing local Claude Code / Codex agent folder into `agent/workspace/`,
 * skipping heavy build/virtualenv folders and refusing to copy raw credential/dotenv files.
 */
export function importLocalAgentFolder(
  rawSourceDir: string,
  destWorkspaceDir: string,
): ImportWorkspaceResult {
  const sourceDir = path.resolve(expandTilde(rawSourceDir));
  const destDir = path.resolve(destWorkspaceDir);

  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    throw new Error(`Folder not found: "${sourceDir}"`);
  }
  if (sourceDir === destDir) {
    throw new Error("Source folder is already the target agent/workspace directory.");
  }

  fs.mkdirSync(destDir, { recursive: true });
  const copiedPaths: string[] = [];
  const skippedSecretFiles: string[] = [];

  const copyRecursive = (currentSrc: string, currentDest: string): void => {
    for (const entry of fs.readdirSync(currentSrc, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const nextSrc = path.join(currentSrc, entry.name);
        // Guard against copying parent into subdirectory
        if (path.resolve(nextSrc) === destDir) continue;
        const nextDest = path.join(currentDest, entry.name);
        fs.mkdirSync(nextDest, { recursive: true });
        copyRecursive(nextSrc, nextDest);
      } else if (entry.isFile()) {
        if (SECRET_FILE_PATTERNS.some((re) => re.test(entry.name))) {
          skippedSecretFiles.push(path.relative(sourceDir, path.join(currentSrc, entry.name)));
          continue;
        }
        const srcFile = path.join(currentSrc, entry.name);
        const destFile = path.join(currentDest, entry.name);
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.copyFileSync(srcFile, destFile);
        copiedPaths.push(path.relative(destDir, destFile));
      }
    }
  };

  copyRecursive(sourceDir, destDir);

  // Auto-detect OpenClaw (SOUL.md / IDENTITY.md / openclaw.json) or Nous Hermes Agent (~/.hermes/skills)
  let migratedFramework: "openclaw" | "hermes-agent" | undefined;
  const soulPath = path.join(destDir, "SOUL.md");
  const identityPath = path.join(destDir, "IDENTITY.md");
  const agentsDest = path.join(destDir, "AGENTS.md");
  if (
    fs.existsSync(path.join(sourceDir, "openclaw.json")) ||
    fs.existsSync(soulPath) ||
    fs.existsSync(identityPath)
  ) {
    migratedFramework = "openclaw";
    if (!fs.existsSync(agentsDest)) {
      const blocks: string[] = [
        "# Migrated OpenClaw Workspace (Sandboxed LiftOff Runtime)",
        "",
        "> Migrated safely without port-18789 gateway exposure or raw credential files.",
      ];
      if (fs.existsSync(identityPath)) {
        blocks.push("", "## Identity", fs.readFileSync(identityPath, "utf8").trim());
      }
      if (fs.existsSync(soulPath)) {
        blocks.push("", "## Operating Principles", fs.readFileSync(soulPath, "utf8").trim());
      }
      fs.writeFileSync(agentsDest, `${blocks.join("\n")}\n`, "utf8");
      copiedPaths.push("AGENTS.md");
    }
  } else if (
    path.basename(sourceDir).toLowerCase().includes("hermes") ||
    fs.existsSync(path.join(sourceDir, "skills"))
  ) {
    const hasSkillMd = copiedPaths.some((p) => path.basename(p) === "SKILL.md");
    if (hasSkillMd) {
      migratedFramework = "hermes-agent";
    }
  }

  return {
    sourceDir,
    destDir,
    copiedPaths,
    skippedSecretFiles,
    migratedFramework,
  };
}
