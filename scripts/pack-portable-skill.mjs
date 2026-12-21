#!/usr/bin/env node
/**
 * Builds self-contained, GitHub-free distributable skill archives in `release/`:
 *   - `release/cloud-agent-skill.tar.gz` (ready to extract into ~/.claude/skills or ~/.agents/skills)
 *   - `release/cloud-agent-skill.zip`    (if `zip` utility is present; ready to drag into Claude Desktop -> Settings -> Skills!)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const distCli = path.join(repoRoot, "dist", "cli.js");

if (!fs.existsSync(distCli)) {
  execFileSync("npm", ["run", "build"], { cwd: repoRoot, stdio: "inherit" });
}

const { installGlobalSkills } = await import(path.join(repoRoot, "dist", "onboarding", "scaffolder.js"));

const stagingHome = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-agent-skill-pack-"));
try {
  installGlobalSkills({
    homeDir: stagingHome,
    templateRoot: repoRoot,
  });

  const skillsDir = path.join(stagingHome, ".agents", "skills");
  const releaseDir = path.join(repoRoot, "release");
  fs.mkdirSync(releaseDir, { recursive: true });

  const tarPath = path.join(releaseDir, "cloud-agent-skill.tar.gz");
  execFileSync("tar", ["-czf", tarPath, "-C", skillsDir, "cloud-agent-launch", "cloud-agent-manage"], {
    stdio: "inherit",
  });
  console.log(`[ok] Built portable archive: ${tarPath}`);

  // Also pack the unified Claude (.claude-plugin) + OpenAI Codex/ChatGPT (.agents/plugins + agent-plugins.org) plugin bundle
  const pluginBundleTar = path.join(releaseDir, "liftoff-claude-codex-plugin.tar.gz");
  execFileSync(
    "tar",
    ["-czf", pluginBundleTar, "-C", repoRoot, ".claude-plugin", ".agents/plugins", "plugins/cloud-agent"],
    { stdio: "inherit" },
  );
  console.log(`[ok] Built unified Claude + Codex plugin bundle: ${pluginBundleTar}`);

  try {
    const zipPath = path.join(releaseDir, "cloud-agent-skill.zip");
    if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    execFileSync("zip", ["-rq", zipPath, "cloud-agent-launch", "cloud-agent-manage"], {
      cwd: skillsDir,
      stdio: "inherit",
    });
    console.log(`[ok] Built Claude Desktop uploadable zip: ${zipPath}`);

    const pluginZip = path.join(releaseDir, "liftoff-claude-codex-plugin.zip");
    if (fs.existsSync(pluginZip)) fs.unlinkSync(pluginZip);
    execFileSync(
      "zip",
      ["-rq", pluginZip, ".claude-plugin", ".agents/plugins", "plugins/cloud-agent"],
      { cwd: repoRoot, stdio: "inherit" },
    );
    console.log(`[ok] Built unified Claude + Codex uploadable plugin zip: ${pluginZip}`);
  } catch {
    console.log("[info] 'zip' binary not found; skipped .zip archive (tar.gz created).");
  }
} finally {
  fs.rmSync(stagingHome, { recursive: true, force: true });
}
