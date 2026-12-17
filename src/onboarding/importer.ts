import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ImportWorkspaceResult {
  sourceDir: string;
  destDir: string;
  copiedPaths: string[];
  skippedSecretFiles: string[];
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
]);

const SECRET_FILE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.(pem|key|p12|pfx)$/i,
  /^id_(rsa|ed25519)/i,
  /credentials\.json$/i,
  /service[-_]?account.*\.json$/i,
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
  return {
    sourceDir,
    destDir,
    copiedPaths,
    skippedSecretFiles,
  };
}
