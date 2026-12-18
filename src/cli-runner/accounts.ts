import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CliProvider } from "../config.ts";
import { parseEnvFileContent } from "../config.ts";

export interface AccountCandidateTarget {
  cli: CliProvider;
  accountProfile?: string;
}

const VALID_CLIS: readonly CliProvider[] = [
  "claude",
  "codex",
  "gemini",
  "ollama",
  "openai-compat",
  "opencode",
  "agy",
  "mock",
];

export function formatAccountTarget(target: AccountCandidateTarget): string {
  return target.accountProfile ? `${target.cli}:${target.accountProfile}` : target.cli;
}

/**
 * Parses a provider or provider+account target string such as:
 * - `"codex"` -> `{ cli: "codex" }`
 * - `"codex:work"` / `"codex:seat2"` -> `{ cli: "codex", accountProfile: "work" }`
 * - `"claude:team"` -> `{ cli: "claude", accountProfile: "team" }`
 */
export function parseAccountCandidateTarget(raw: string): AccountCandidateTarget {
  const trimmed = raw.trim().toLowerCase();
  const colonIdx = trimmed.indexOf(":");
  const cliPart = colonIdx > 0 ? trimmed.slice(0, colonIdx).trim() : trimmed;
  const profilePart = colonIdx > 0 ? trimmed.slice(colonIdx + 1).trim() : "";

  if (!(VALID_CLIS as readonly string[]).includes(cliPart)) {
    throw new Error(
      `Invalid CLI provider "${cliPart}" in "${raw}". Expected one of: ${VALID_CLIS.join(", ")}`,
    );
  }
  const cleanProfile = profilePart.replace(/[^a-z0-9_-]/g, "");
  return {
    cli: cliPart as CliProvider,
    accountProfile: cleanProfile && cleanProfile !== "default" ? cleanProfile : undefined,
  };
}

export function resolveAccountsRootDir(homeDir?: string): string {
  const base = homeDir?.trim() || process.env.LIFTOFF_HOME_DIR?.trim() || os.homedir();
  return path.join(path.resolve(base), ".liftoff", "accounts");
}

export function resolveAccountProfileDir(
  cli: CliProvider,
  accountProfile: string,
  homeDir?: string,
): string {
  const clean = accountProfile.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return path.join(resolveAccountsRootDir(homeDir), cli, clean || "default");
}

export function listSavedAccountProfiles(homeDir?: string): Array<{
  cli: string;
  profile: string;
  dirPath: string;
}> {
  const root = resolveAccountsRootDir(homeDir);
  if (!fs.existsSync(root)) return [];
  const out: Array<{ cli: string; profile: string; dirPath: string }> = [];
  for (const cliEntry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!cliEntry.isDirectory()) continue;
    const cliDir = path.join(root, cliEntry.name);
    for (const profEntry of fs.readdirSync(cliDir, { withFileTypes: true })) {
      if (!profEntry.isDirectory()) continue;
      out.push({
        cli: cliEntry.name,
        profile: profEntry.name,
        dirPath: path.join(cliDir, profEntry.name),
      });
    }
  }
  return out;
}

/**
 * Updates `AGENT_CLI` and `AGENT_ACCOUNT_PROFILE` in `agent.config.env` so the next or resumed
 * run executes on the newly selected account (either another account on the same model like
 * `codex:seat2` or a different model entirely like `claude` / `gemini` / `ollama`).
 */
export function switchConfiguredAgentAccount(
  repoDir: string,
  targetSpec: string,
): { target: AccountCandidateTarget; configPath: string } {
  const target = parseAccountCandidateTarget(targetSpec);
  const configPath = path.join(repoDir, "agent.config.env");
  const examplePath = path.join(repoDir, "agent.config.env.example");

  let content = fs.existsSync(configPath)
    ? fs.readFileSync(configPath, "utf8")
    : fs.existsSync(examplePath)
      ? fs.readFileSync(examplePath, "utf8")
      : "";

  const upsert = (key: string, val: string) => {
    const re = new RegExp(`^${key}=.*$`, "m");
    if (re.test(content)) {
      content = content.replace(re, `${key}="${val}"`);
    } else {
      content = `${content.trimEnd()}\n${key}="${val}"\n`;
    }
  };

  // Preserve previous active account in AGENT_FALLBACK_CLIS if not already listed
  const existingMap = parseEnvFileContent(content);
  upsert("AGENT_CLI", target.cli);
  upsert("AGENT_ACCOUNT_PROFILE", target.accountProfile ?? "");

  if (target.accountProfile) {
    const profileDir = resolveAccountProfileDir(target.cli, target.accountProfile);
    fs.mkdirSync(profileDir, { recursive: true });
  }

  // Keep existing model override cleared if switching across different CLI engines
  if (existingMap.AGENT_CLI && existingMap.AGENT_CLI !== target.cli && existingMap.AGENT_MODEL) {
    upsert("AGENT_MODEL", "");
  }

  fs.writeFileSync(configPath, content, "utf8");
  return { target, configPath };
}
