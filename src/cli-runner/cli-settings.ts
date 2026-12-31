import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CliProvider, SandboxMode } from "../config.ts";

export type NormalizedApprovalCategory = "read-only" | "auto-edit" | "full-auto" | "custom";

export interface ClassifiedApprovalMode {
  category: NormalizedApprovalCategory;
  raw: string;
}

export interface ProviderCliSettingsInput {
  cliSettingsFile?: string;
  claudeSettingsFile?: string;
  approvalMode?: string;
  allowedTools?: string[];
  cliExtraArgs?: string[];
  sandboxWriteDirs?: string[];
}

export interface PreparedProviderCliConfig {
  env: NodeJS.ProcessEnv;
  settingsArgs: string[];
  extraArgs: string[];
  addDirArgs: string[];
  resolvedSettingsFileOrJson?: string;
  stagedPathsToBindReadOnly: string[];
  stagedPathsToBindReadWrite: string[];
}

const KNOWN_CLI_ENVELOPE_KEYS = new Set([
  "$schema",
  "default",
  "claude",
  "codex",
  "gemini",
  "grok",
  "muse",
  "glm",
  "kimi",
  "ergo",
  "copilot",
  "kiro",
  "droid",
  "hermes",
  "pi",
  "prime",
  "qwen",
  "ollama",
  "openai-compat",
  "opencode",
  "agy",
  "mock",
]);

let stagedConfigSeq = 0;

export function normalizeCliEnvToken(cli: string): string {
  return cli
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function parseCliExtraArgs(raw: string | undefined): string[] {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(
        `Invalid JSON array in CLI extra args: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      throw new Error("CLI extra args JSON must be an array of strings.");
    }
    return parsed.filter((item) => item.length > 0);
  }

  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && i + 1 < trimmed.length) {
        const next = trimmed[i + 1]!;
        if (next === '"' || next === "\\" || next === "$") {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    if (ch === "\\" && i + 1 < trimmed.length) {
      current += trimmed[i + 1]!;
      inToken = true;
      i += 1;
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    throw new Error(`Unterminated ${quote} quote in CLI extra args "${trimmed}".`);
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

export function classifyApprovalMode(raw: string | undefined): ClassifiedApprovalMode | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.toLowerCase();
  if (normalized === "read-only" || normalized === "readonly" || normalized === "plan") {
    return { category: "read-only", raw: trimmed };
  }
  if (
    normalized === "auto-edit" ||
    normalized === "auto_edit" ||
    normalized === "acceptedits"
  ) {
    return { category: "auto-edit", raw: trimmed };
  }
  if (
    normalized === "full-auto" ||
    normalized === "full_auto" ||
    normalized === "autonomous" ||
    normalized === "headless" ||
    normalized === "headless-shell" ||
    normalized === "bypass" ||
    normalized === "bypasspermissions" ||
    normalized === "yolo" ||
    normalized === "always-approve" ||
    normalized === "trust-all" ||
    normalized === "trust-all-tools" ||
    normalized === "allow-all" ||
    normalized === "allow-all-tools"
  ) {
    return { category: "full-auto", raw: trimmed };
  }
  return { category: "custom", raw: trimmed };
}

export function resolveEffectiveApprovalMode(
  cli: CliProvider | string,
  explicitApprovalMode: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ClassifiedApprovalMode | undefined {
  const tok = normalizeCliEnvToken(cli);
  const perCli =
    env[`AGENT_${tok}_APPROVAL_MODE`]?.trim() ||
    env[`AGENT_${tok}_PERMISSION_MODE`]?.trim() ||
    ((cli === "glm" || cli === "kimi")
      ? env.AGENT_CLAUDE_APPROVAL_MODE?.trim() || env.AGENT_CLAUDE_PERMISSION_MODE?.trim()
      : undefined);
  const chosen =
    perCli ||
    explicitApprovalMode?.trim() ||
    env.AGENT_APPROVAL_MODE?.trim() ||
    env.AGENT_PERMISSION_MODE?.trim();
  return classifyApprovalMode(chosen);
}

export function resolveEffectiveAllowedTools(
  cli: CliProvider | string,
  explicitAllowedTools: readonly string[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (explicitAllowedTools && explicitAllowedTools.length > 0) {
    return explicitAllowedTools.map((t) => t.trim()).filter(Boolean);
  }
  const tok = normalizeCliEnvToken(cli);
  const raw =
    env[`AGENT_${tok}_ALLOWED_TOOLS`]?.trim() ||
    ((cli === "glm" || cli === "kimi") ? env.AGENT_CLAUDE_ALLOWED_TOOLS?.trim() : undefined) ||
    env.AGENT_ALLOWED_TOOLS?.trim() ||
    "";
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function resolveEffectiveCliExtraArgs(
  cli: CliProvider | string,
  explicitExtraArgs: readonly string[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const tok = normalizeCliEnvToken(cli);
  const perCliRaw = env[`AGENT_${tok}_EXTRA_ARGS`]?.trim();
  if (perCliRaw) {
    return parseCliExtraArgs(perCliRaw);
  }
  if (explicitExtraArgs && explicitExtraArgs.length > 0) {
    return [...explicitExtraArgs];
  }
  return parseCliExtraArgs(env.AGENT_CLI_EXTRA_ARGS);
}

export function resolveSettingsLocationOrInline(
  raw: string | undefined,
  env: NodeJS.ProcessEnv,
  workspaceDir: string,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{")) return trimmed;
  if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
  const repoDir = env.AGENT_REPO_DIR?.trim();
  if (repoDir) {
    const repoCandidate = path.resolve(repoDir, trimmed);
    if (fs.existsSync(repoCandidate)) return repoCandidate;
  }
  const wsCandidate = path.resolve(workspaceDir, trimmed);
  if (fs.existsSync(wsCandidate)) return wsCandidate;
  return path.resolve(repoDir || workspaceDir, trimmed);
}

export function resolveRawSettingsForCli(
  cli: CliProvider | string,
  input: ProviderCliSettingsInput,
  env: NodeJS.ProcessEnv,
  workspaceDir: string,
): string | undefined {
  const tok = normalizeCliEnvToken(cli);
  const perCliEnv = env[`AGENT_${tok}_SETTINGS_FILE`]?.trim();
  if (perCliEnv) {
    return resolveSettingsLocationOrInline(perCliEnv, env, workspaceDir);
  }
  if (cli === "claude" || cli === "glm" || cli === "kimi") {
    const claudeSpecific = input.claudeSettingsFile?.trim() || env.AGENT_CLAUDE_SETTINGS_FILE?.trim();
    if (claudeSpecific) {
      return resolveSettingsLocationOrInline(claudeSpecific, env, workspaceDir);
    }
  }
  const universal = input.cliSettingsFile?.trim() || env.AGENT_CLI_SETTINGS_FILE?.trim();
  return resolveSettingsLocationOrInline(universal, env, workspaceDir);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function tryParseJsonRecord(rawJsonText: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(rawJsonText);
    return isPlainRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function extractMultiCliEnvelopeSlice(
  parsed: Record<string, unknown>,
  cli: CliProvider | string,
): { isEnvelope: boolean; slice?: Record<string, unknown> } {
  const keys = Object.keys(parsed);
  if (keys.length === 0) return { isEnvelope: false };
  let hasProviderObject = false;
  for (const key of keys) {
    if (!KNOWN_CLI_ENVELOPE_KEYS.has(key)) {
      return { isEnvelope: false };
    }
    if (key !== "$schema" && isPlainRecord(parsed[key])) {
      hasProviderObject = true;
    }
  }
  if (!hasProviderObject) return { isEnvelope: false };

  const direct = parsed[cli];
  if (isPlainRecord(direct)) {
    return { isEnvelope: true, slice: direct };
  }
  if ((cli === "glm" || cli === "kimi") && isPlainRecord(parsed.claude)) {
    return { isEnvelope: true, slice: parsed.claude };
  }
  if (isPlainRecord(parsed.default)) {
    return { isEnvelope: true, slice: parsed.default };
  }
  return { isEnvelope: true, slice: undefined };
}

function tomlFormatValue(val: unknown): string | undefined {
  if (typeof val === "string") {
    return JSON.stringify(val);
  }
  if (typeof val === "number") {
    return Number.isFinite(val) ? String(val) : undefined;
  }
  if (typeof val === "boolean") {
    return val ? "true" : "false";
  }
  if (Array.isArray(val)) {
    const rendered: string[] = [];
    for (const item of val) {
      const formatted = tomlFormatValue(item);
      if (formatted === undefined) return undefined;
      rendered.push(formatted);
    }
    return `[${rendered.join(", ")}]`;
  }
  return undefined;
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

export function serializeJsonRecordToToml(record: Record<string, unknown>): string {
  const scalarLines: string[] = [];
  const tableBlocks: string[] = [];

  const emitTable = (pathParts: string[], tableObj: Record<string, unknown>): void => {
    const localScalars: string[] = [];
    const childTables: Array<[string, Record<string, unknown>]> = [];
    for (const [k, v] of Object.entries(tableObj)) {
      if (v === undefined || v === null) continue;
      if (isPlainRecord(v)) {
        childTables.push([k, v]);
      } else {
        const rendered = tomlFormatValue(v);
        if (rendered !== undefined) {
          localScalars.push(`${formatTomlKey(k)} = ${rendered}`);
        }
      }
    }
    if (localScalars.length > 0 || childTables.length === 0) {
      const header = pathParts.map(formatTomlKey).join(".");
      tableBlocks.push(`[${header}]\n${localScalars.join("\n")}`.trimEnd());
    }
    for (const [childKey, childObj] of childTables) {
      emitTable([...pathParts, childKey], childObj);
    }
  };

  for (const [k, v] of Object.entries(record)) {
    if (v === undefined || v === null) continue;
    if (isPlainRecord(v)) {
      emitTable([k], v);
    } else {
      const rendered = tomlFormatValue(v);
      if (rendered !== undefined) {
        scalarLines.push(`${formatTomlKey(k)} = ${rendered}`);
      }
    }
  }

  return [...scalarLines, ...tableBlocks].filter(Boolean).join("\n\n") + "\n";
}

function copyFileIfPresent(srcDir: string, dstDir: string, fileName: string): void {
  const src = path.join(srcDir, fileName);
  if (!fs.existsSync(src)) return;
  try {
    if (fs.statSync(src).isFile()) {
      fs.copyFileSync(src, path.join(dstDir, fileName));
      fs.chmodSync(path.join(dstDir, fileName), 0o600);
    }
  } catch {
    // Non-fatal if source auth file cannot be copied
  }
}

export function prepareProviderCliConfig(opts: {
  cli: CliProvider;
  sandbox: SandboxMode;
  workspaceDir: string;
  baseEnv: NodeJS.ProcessEnv;
  input: ProviderCliSettingsInput;
  getScratchDir: () => string;
}): PreparedProviderCliConfig {
  const env: NodeJS.ProcessEnv = { ...opts.baseEnv };
  const settingsArgs: string[] = [];
  const addDirArgs: string[] = [];
  const stagedPathsToBindReadOnly: string[] = [];
  const stagedPathsToBindReadWrite: string[] = [];

  const extraArgs = resolveEffectiveCliExtraArgs(opts.cli, opts.input.cliExtraArgs, env);
  const writeDirs = opts.input.sandboxWriteDirs ?? [];
  if (opts.sandbox === "workspace-write" && (opts.cli === "claude" || opts.cli === "glm" || opts.cli === "kimi" || opts.cli === "codex")) {
    for (const dir of writeDirs) {
      addDirArgs.push("--add-dir", dir);
    }
  }

  const rawSettings = resolveRawSettingsForCli(opts.cli, opts.input, env, opts.workspaceDir);
  if (!rawSettings) {
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  const isInlineJson = rawSettings.startsWith("{");
  let isDirectory = false;
  let fileContent: string | undefined;
  if (!isInlineJson && fs.existsSync(rawSettings)) {
    try {
      const st = fs.statSync(rawSettings);
      isDirectory = st.isDirectory();
      if (st.isFile()) {
        fileContent = fs.readFileSync(rawSettings, "utf8");
      }
    } catch {
      // Unreadable path handled gracefully by downstream CLI or path pass-through
    }
  }

  const rawJsonCandidate = isInlineJson ? rawSettings : fileContent;
  const parsedJson = rawJsonCandidate ? tryParseJsonRecord(rawJsonCandidate) : undefined;
  let effectiveJsonRecord = parsedJson;
  let slicedFromEnvelope = false;

  if (parsedJson) {
    const envelopeCheck = extractMultiCliEnvelopeSlice(parsedJson, opts.cli);
    if (envelopeCheck.isEnvelope) {
      slicedFromEnvelope = true;
      if (!envelopeCheck.slice) {
        return {
          env,
          settingsArgs,
          extraArgs,
          addDirArgs,
          stagedPathsToBindReadOnly,
          stagedPathsToBindReadWrite,
        };
      }
      effectiveJsonRecord = envelopeCheck.slice;
    }
  }

  const materializeJsonSettingsFile = (prefix: string): string => {
    if (!isInlineJson && !slicedFromEnvelope && !isDirectory) {
      stagedPathsToBindReadOnly.push(rawSettings);
      return rawSettings;
    }
    const scratch = opts.getScratchDir();
    stagedConfigSeq += 1;
    const stagedFile = path.join(scratch, `${prefix}-${process.pid}-${stagedConfigSeq}.json`);
    const payload = effectiveJsonRecord
      ? `${JSON.stringify(effectiveJsonRecord, null, 2)}\n`
      : `${rawSettings}\n`;
    fs.writeFileSync(stagedFile, payload, { encoding: "utf8", mode: 0o600 });
    stagedPathsToBindReadOnly.push(stagedFile);
    return stagedFile;
  };

  if (opts.cli === "claude" || opts.cli === "glm" || opts.cli === "kimi") {
    const resolvedSettingsFileOrJson = slicedFromEnvelope && effectiveJsonRecord
      ? JSON.stringify(effectiveJsonRecord)
      : rawSettings;
    if (!resolvedSettingsFileOrJson.startsWith("{")) {
      stagedPathsToBindReadOnly.push(resolvedSettingsFileOrJson);
    }
    settingsArgs.push("--settings", resolvedSettingsFileOrJson);
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  if (opts.cli === "gemini") {
    const settingsFile = materializeJsonSettingsFile("gemini-settings");
    env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsFile;
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson: settingsFile,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  if (opts.cli === "qwen") {
    const settingsFile = materializeJsonSettingsFile("qwen-settings");
    env.QWEN_CODE_SYSTEM_SETTINGS_PATH = settingsFile;
    env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsFile;
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson: settingsFile,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  if (opts.cli === "opencode") {
    const settingsFile = materializeJsonSettingsFile("opencode-settings");
    env.OPENCODE_CONFIG = settingsFile;
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson: settingsFile,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  if (opts.cli === "codex") {
    if (isDirectory) {
      env.CODEX_HOME = rawSettings;
      stagedPathsToBindReadWrite.push(rawSettings);
      return {
        env,
        settingsArgs,
        extraArgs,
        addDirArgs,
        resolvedSettingsFileOrJson: rawSettings,
        stagedPathsToBindReadOnly,
        stagedPathsToBindReadWrite,
      };
    }

    // Skip injecting Claude-only {"permissions": ...} objects when failing over from Claude to Codex
    if (
      effectiveJsonRecord &&
      !slicedFromEnvelope &&
      Object.keys(effectiveJsonRecord).every((k) => k === "permissions" || k === "$schema")
    ) {
      return {
        env,
        settingsArgs,
        extraArgs,
        addDirArgs,
        stagedPathsToBindReadOnly,
        stagedPathsToBindReadWrite,
      };
    }

    const scratch = opts.getScratchDir();
    stagedConfigSeq += 1;
    const stagedCodexHome = path.join(scratch, `codex-home-${process.pid}-${stagedConfigSeq}`);
    fs.mkdirSync(stagedCodexHome, { recursive: true, mode: 0o700 });
    const homeDir = env.HOME?.trim() || os.homedir();
    const sourceCodexHome = env.CODEX_HOME?.trim() || path.join(homeDir, ".codex");
    for (const preservedFile of ["auth.json", "version.json", ".personality_migration"]) {
      copyFileIfPresent(sourceCodexHome, stagedCodexHome, preservedFile);
    }

    let tomlText = "";
    if (effectiveJsonRecord) {
      tomlText = serializeJsonRecordToToml(effectiveJsonRecord);
    } else if (fileContent !== undefined) {
      tomlText = fileContent;
    }
    const configTomlPath = path.join(stagedCodexHome, "config.toml");
    fs.writeFileSync(configTomlPath, tomlText, { encoding: "utf8", mode: 0o600 });
    env.CODEX_HOME = stagedCodexHome;
    stagedPathsToBindReadWrite.push(stagedCodexHome);
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson: configTomlPath,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  if (opts.cli === "copilot") {
    if (isDirectory) {
      settingsArgs.push("--config-dir", rawSettings);
      stagedPathsToBindReadOnly.push(rawSettings);
      return {
        env,
        settingsArgs,
        extraArgs,
        addDirArgs,
        resolvedSettingsFileOrJson: rawSettings,
        stagedPathsToBindReadOnly,
        stagedPathsToBindReadWrite,
      };
    }
    const settingsFile = materializeJsonSettingsFile("copilot-settings");
    env.COPILOT_SETTINGS_FILE = settingsFile;
    if (effectiveJsonRecord && isPlainRecord(effectiveJsonRecord.mcpServers)) {
      settingsArgs.push("--additional-mcp-config", `@${settingsFile}`);
    }
    if (effectiveJsonRecord) {
      const rawTools = Array.isArray(effectiveJsonRecord.allowedTools)
        ? effectiveJsonRecord.allowedTools
        : isPlainRecord(effectiveJsonRecord.permissions) &&
            Array.isArray(effectiveJsonRecord.permissions.allow)
          ? effectiveJsonRecord.permissions.allow
          : [];
      for (const tool of rawTools) {
        if (typeof tool === "string" && tool.trim()) {
          settingsArgs.push("--allow-tool", tool.trim());
        }
      }
    }
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson: settingsFile,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  if (opts.cli === "grok" || opts.cli === "muse") {
    const isGrok = opts.cli === "grok";
    const homeEnvVar = isGrok ? "GROK_HOME" : "MUSE_HOME";
    const fileEnvVar = isGrok ? "GROK_SETTINGS_FILE" : "MUSE_SETTINGS_FILE";
    if (isDirectory) {
      env[homeEnvVar] = rawSettings;
      stagedPathsToBindReadWrite.push(rawSettings);
      return {
        env,
        settingsArgs,
        extraArgs,
        addDirArgs,
        resolvedSettingsFileOrJson: rawSettings,
        stagedPathsToBindReadOnly,
        stagedPathsToBindReadWrite,
      };
    }
    const scratch = opts.getScratchDir();
    stagedConfigSeq += 1;
    const stagedHome = path.join(scratch, `${opts.cli}-home-${process.pid}-${stagedConfigSeq}`);
    fs.mkdirSync(stagedHome, { recursive: true, mode: 0o700 });
    const homeDir = env.HOME?.trim() || os.homedir();
    const existingHome =
      env[homeEnvVar]?.trim() || path.join(homeDir, isGrok ? ".grok" : ".muse");
    for (const authFile of ["auth.json", "credentials.json", "session.json"]) {
      copyFileIfPresent(existingHome, stagedHome, authFile);
    }
    const ext = !isInlineJson && rawSettings.endsWith(".toml") ? "config.toml" : "settings.json";
    const destPath = path.join(stagedHome, ext);
    const body = effectiveJsonRecord
      ? `${JSON.stringify(effectiveJsonRecord, null, 2)}\n`
      : (fileContent ?? `${rawSettings}\n`);
    fs.writeFileSync(destPath, body, { encoding: "utf8", mode: 0o600 });
    env[homeEnvVar] = stagedHome;
    env[fileEnvVar] = destPath;
    stagedPathsToBindReadWrite.push(stagedHome);
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson: destPath,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  if (opts.cli === "hermes") {
    const settingsFile = materializeJsonSettingsFile("hermes-settings");
    env.HERMES_CONFIG = settingsFile;
    return {
      env,
      settingsArgs,
      extraArgs,
      addDirArgs,
      resolvedSettingsFileOrJson: settingsFile,
      stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite,
    };
  }

  const genericFile = materializeJsonSettingsFile(`${opts.cli}-settings`);
  const tok = normalizeCliEnvToken(opts.cli);
  env[`${tok}_SETTINGS_FILE`] = genericFile;
  if (opts.cli === "kiro") env.KIRO_CONFIG_PATH = genericFile;
  if (opts.cli === "droid") env.FACTORY_SETTINGS_PATH = genericFile;
  return {
    env,
    settingsArgs,
    extraArgs,
    addDirArgs,
    resolvedSettingsFileOrJson: genericFile,
    stagedPathsToBindReadOnly,
    stagedPathsToBindReadWrite,
  };
}
