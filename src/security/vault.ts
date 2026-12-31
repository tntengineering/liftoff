import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { controlDataDir, observeRunnerControl, recordControl } from "./control-evidence.ts";
import { registerRuntimeSecrets, scrubSecrets } from "./redact.ts";

export interface EncryptedVaultEnvelope {
  schemaVersion: "liftoff.vault.v1";
  algorithm: "aes-256-gcm";
  kdf: "raw-key-256" | "scrypt-n16384-r8-p1";
  saltHex?: string;
  ivHex: string;
  authTagHex: string;
  ciphertextBase64: string;
  keyCount: number;
  keyNames: string[];
  updatedAt: string;
}

export type VaultKeySource =
  | "env-master-key"
  | "env-passphrase"
  | "systemd-creds"
  | "docker-run-secrets"
  | "macos-keychain"
  | "linux-secret-service"
  | "outside-repo-keyfile";

export interface VaultStatusReport {
  repoDir: string;
  agentSlug: string;
  vaultPath: string;
  encryptedVaultExists: boolean;
  unlocked: boolean;
  keySource: VaultKeySource | "none";
  keyCount: number;
  keyNames: string[];
  systemdCredsActive: boolean;
  dockerSecretsActive: boolean;
  legacyPlaintextSecretFiles: string[];
  recommendations: string[];
}

export type CloudVaultTarget =
  | "cloudflare"
  | "aws"
  | "gcp"
  | "azure"
  | "fly"
  | "digitalocean"
  | "linode"
  | "hetzner"
  | "ssh"
  | "docker"
  | "render"
  | "railway";

export interface CloudSecretSyncPlan {
  evidence: "preview" | "no-secrets" | "simulation" | "local-files" | "command-completed";
  simulatedCount: number;
  providerVerified: false;
  cloud: CloudVaultTarget;
  agentSlug: string;
  freeForever: boolean;
  mechanism: string;
  keyNames: string[];
  commandsPreview: string[];
  executed: boolean;
  syncedCount: number;
}

export interface CloudSyncExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type CloudSyncExecRunner = (
  command: string,
  args: string[],
  opts: { cwd?: string; input?: string; timeout?: number },
) => CloudSyncExecResult;

export interface VaultOptions {
  keyDir?: string;
  masterKeyHex?: string;
  passphrase?: string;
  preferKeychain?: boolean;
  dockerSecretsDir?: string;
  systemdCredsDir?: string;
}

export interface CloudVaultSyncOptions extends VaultOptions {
  dryRun?: boolean;
  sshTarget?: string;
  vaultName?: string;
  gcpProjectId?: string;
  awsRegion?: string;
  flyApp?: string;
  doAppId?: string;
  renderServiceId?: string;
  renderApiKey?: string;
  railwayToken?: string;
  railwayProjectId?: string;
  railwayEnvironmentId?: string;
  railwayServiceId?: string;
  execRunner?: CloudSyncExecRunner;
}

const VAULT_REL_PATH = path.join("agent", "secrets.vault.enc");

const NON_SECRET_CONFIG_KEYS = new Set([
  "AGENT_SLUG",
  "AGENT_NAME",
  "AGENT_PAUSED",
  "AGENT_TIMEZONE",
  "AGENT_CLI",
  "AGENT_ACCOUNT_PROFILE",
  "AGENT_FALLBACK_CLIS",
  "ACCOUNT_FAILOVER_CHAIN",
  "QUOTA_EXHAUSTION_POLICY",
  "AGENT_MODEL",
  "AGENT_MODE",
  "AGENT_SANDBOX",
  "AGENT_SANDBOX_DRIVER",
  "AGENT_SANDBOX_WRITE_DIRS",
  "AGENT_CLI_ADD_DIRS",
  "AGENT_WORKSPACE_CHOWN",
  "AGENT_WORKSPACE_STORAGE_ACCESS",
  "AGENT_WORKSPACE_STORAGE_PREFIXES",
  "AGENT_STORAGE_EXTRA_PREFIXES",
  "AGENT_UPDATE_ALERTS",
  "AGENT_WORKSPACE_TIMEOUT_MS",
  "AGENT_WORKSPACE_PROMPT",
  "AGENT_WORKSPACE_PROMPT_FILE",
  "AGENT_CLI_KEEP_ENV",
  "AGENT_WORKFLOW_FILE",
  "AGENT_CLI_SETTINGS_FILE",
  "AGENT_APPROVAL_MODE",
  "AGENT_PERMISSION_MODE",
  "AGENT_ALLOWED_TOOLS",
  "AGENT_CLI_EXTRA_ARGS",
  "AGENT_CLAUDE_SETTINGS_FILE",
  "AGENT_CLAUDE_PERMISSION_MODE",
  "AGENT_CLAUDE_ALLOWED_TOOLS",
  "AGENT_SCHEDULE",
  "STORAGE_BACKEND",
  "GCS_BUCKET",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_FORCE_PATH_STYLE",
  "BACKUP_RETENTION_DAYS",
  "EXTERNAL_DB_ENGINE",
  "EXTERNAL_DB_COLLECTION",
  "TURSO_DATABASE_URL",
  "UI_ENABLED",
  "PORT",
  "UI_AUTH_MODE",
  "UI_ADMIN_EMAILS",
  "UI_LOCAL_DEV_EMAIL",
  "DEPLOY_TARGET",
  "DEPLOY_SSH_HOST",
  "HOST_PROVIDER",
  "VPS_PROVIDER",
  "AZURE_KEYVAULT_NAME",
  "AZURE_RUNTIME_SECRETS",
  "AZURE_RESOURCE_GROUP",
  "AZURE_LOCATION",
  "AZURE_VM_SIZE",
  "FLY_APP",
  "DO_APP_ID",
  "RENDER_SERVICE_ID",
  "RAILWAY_PROJECT_ID",
  "RAILWAY_ENVIRONMENT_ID",
  "RAILWAY_SERVICE_ID",
  "DATABRICKS_HOST",
  "DATABRICKS_WAREHOUSE_ID",
  "DATABRICKS_CATALOG",
  "DATABRICKS_SCHEMA",
  "CLICKHOUSE_URL",
  "CLICKHOUSE_USER",
  "CLICKHOUSE_DATABASE",
  "DBT_CLOUD_ACCOUNT_ID",
  "DBT_ENVIRONMENT_ID",
  "DBT_JOB_ID",
  "DBT_CLOUD_HOST",
  "DBT_SEMANTIC_LAYER_URL",
  "POSTHOG_PROJECT_ID",
  "POSTHOG_HOST",
  "POSTHOG_LLM_ANALYTICS",
  "AGENT_MEMORY_SCOPED_TOP_K",
  "AGENT_MEMORY_DECAY_HALF_LIFE_DAYS",
  "AGENT_CONTEXT_SLIMMER",
  "AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS",
  "TELEMETRY_PROVIDER",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_SERVICE_NAME",
  "LANGFUSE_BASE_URL",
  "LANGFUSE_PUBLIC_KEY",
  "PHOENIX_COLLECTOR_ENDPOINT",
  "ALLOW_LOCAL_OTEL_COLLECTOR",
  "OLLAMA_HOST",
  "ACTIVE_RECIPE_ID",
  "TOKEN_SAVER_MODE",
  "AGENT_TOKEN_SAVER",
  "ACTION_QUEUE_ENABLED",
  "AUTOPILOT_MODE",
  "AUTOPILOT_CONSENSUS_GATE",
  "AUTOPILOT_QUIET_HOURS",
  "AUTOPILOT_DELTA_CURSOR_SKIPS",
  "AUTOPILOT_AUTO_BACKTEST_ON_LEARN",
  "AUTOPILOT_ZERO_KNOWLEDGE_MCP_PROXY",
  "AUTOPILOT_STREAMABLE_HTTP_MCP",
  "COMPUTER_USE_ENABLED",
  "COMPUTER_USE_VISION",
  "COMPUTER_USE_MAX_STEPS",
  "AGENT_JUDGE_MODEL",
  "AGENT_JUDGE_THRESHOLD",
]);

function isNonSecretVaultConfigKey(key: string): boolean {
  return (
    NON_SECRET_CONFIG_KEYS.has(key) ||
    /^AGENT_[A-Z0-9_]+_(?:SETTINGS_FILE|APPROVAL_MODE|PERMISSION_MODE|ALLOWED_TOOLS|EXTRA_ARGS)$/i.test(
      key,
    )
  );
}

function parseSimpleEnvLines(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const cleaned = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = cleaned.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    let val = cleaned.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeEnvKeyName(rawKey: string): string {
  const clean = rawKey.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(clean)) {
    throw new Error(
      `Invalid secret variable name "${rawKey}". Expected uppercase identifier like SLACK_READ_TOKEN.`,
    );
  }
  return clean;
}

export function resolveVaultFilePath(repoDir: string): string {
  return path.join(path.resolve(repoDir), VAULT_REL_PATH);
}

function resolveAgentSlugForVault(repoDir: string): string {
  const cfgPath = path.join(repoDir, "agent.config.env");
  let fromCfg = "";
  if (fs.existsSync(cfgPath)) {
    const map = parseSimpleEnvLines(fs.readFileSync(cfgPath, "utf8"));
    fromCfg = (map.AGENT_SLUG ?? "").trim();
    if (fromCfg && fromCfg !== "my-agent") {
      return fromCfg.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 63) || "my-agent";
    }
  }
  const envSlug = (process.env.AGENT_SLUG ?? "").trim();
  if (envSlug) {
    return envSlug.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 63) || "my-agent";
  }
  if (fromCfg) {
    return fromCfg.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 63) || "my-agent";
  }
  const folder = path.basename(path.resolve(repoDir)).toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  return folder || "my-agent";
}

function resolveOutsideRepoKeyDir(opts?: VaultOptions): string {
  if (opts?.keyDir?.trim()) {
    return path.resolve(opts.keyDir.trim());
  }
  if (process.env.LIFTOFF_KEY_DIR?.trim()) {
    return path.resolve(process.env.LIFTOFF_KEY_DIR.trim());
  }
  const home = process.env.LIFTOFF_HOME_DIR?.trim() || os.homedir();
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config");
  return path.join(xdgConfig, "liftoff", "keys");
}

function parseMasterKeyMaterial(raw: string): Buffer | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  try {
    const decoded = Buffer.from(trimmed, "base64");
    if (decoded.byteLength === 32) {
      return decoded;
    }
  } catch {
    // Ignore malformed base64
  }
  return undefined;
}

function canUseOsKeychain(opts?: VaultOptions): boolean {
  if (opts?.keyDir || process.env.LIFTOFF_KEY_DIR) return false;
  const mode = (process.env.LIFTOFF_KEYSTORE ?? "").trim().toLowerCase();
  if (mode === "file" || mode === "none") return false;
  if (mode === "keychain") return true;
  if (process.env.CI || process.env.NODE_TEST_CONTEXT) return false;
  return opts?.preferKeychain ?? true;
}

function tryReadMacKeychainKey(slug: string): Buffer | undefined {
  if (process.platform !== "darwin") return undefined;
  const service = `liftoff-vault/${slug}`;
  const res = spawnSync(
    "security",
    ["find-generic-password", "-s", service, "-a", "master-key", "-w"],
    { encoding: "utf8", timeout: 3_000 },
  );
  if (res.status !== 0 || !res.stdout) return undefined;
  return parseMasterKeyMaterial(res.stdout);
}

function tryWriteMacKeychainKey(slug: string, keyHex: string): boolean {
  if (process.platform !== "darwin") return false;
  const service = `liftoff-vault/${slug}`;
  const res = spawnSync(
    "security",
    ["add-generic-password", "-U", "-s", service, "-a", "master-key", "-w", keyHex],
    { encoding: "utf8", timeout: 3_000 },
  );
  return res.status === 0;
}

function tryReadLinuxSecretServiceKey(slug: string): Buffer | undefined {
  if (process.platform !== "linux" || !process.env.DBUS_SESSION_BUS_ADDRESS) return undefined;
  const res = spawnSync(
    "secret-tool",
    ["lookup", "service", "liftoff-vault", "account", slug],
    { encoding: "utf8", timeout: 3_000 },
  );
  if (res.status !== 0 || !res.stdout) return undefined;
  return parseMasterKeyMaterial(res.stdout);
}

function tryWriteLinuxSecretServiceKey(slug: string, keyHex: string): boolean {
  if (process.platform !== "linux" || !process.env.DBUS_SESSION_BUS_ADDRESS) return false;
  const res = spawnSync(
    "secret-tool",
    [
      "store",
      `--label=LiftOff Vault (${slug})`,
      "service",
      "liftoff-vault",
      "account",
      slug,
    ],
    { input: keyHex, encoding: "utf8", timeout: 3_000 },
  );
  return res.status === 0;
}

function readEphemeralMountedFiles(dirPath: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!dirPath || !fs.existsSync(dirPath)) return out;
  try {
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) return out;
    for (const entry of fs.readdirSync(dirPath)) {
      if (entry.startsWith(".")) continue;
      const full = path.join(dirPath, entry);
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.size > 64 * 1024) continue;
      const val = fs.readFileSync(full, "utf8").replace(/[\r\n]+$/, "");
      if (!val) continue;
      if (/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(entry)) {
        out[entry.toUpperCase()] = val;
        out[entry] = val;
      }
    }
  } catch {
    // Unreadable mount directory
  }
  return out;
}

function resolveOrCreateMasterKey(
  repoDir: string,
  createIfMissing: boolean,
  opts?: VaultOptions,
): {
  key?: Buffer;
  source: VaultKeySource | "none";
  kdf: "raw-key-256" | "scrypt-n16384-r8-p1";
  passphrase?: string;
} {
  const explicitHex = opts?.masterKeyHex ?? process.env.LIFTOFF_VAULT_KEY ?? "";
  const fromEnvKey = parseMasterKeyMaterial(explicitHex);
  if (fromEnvKey) {
    registerRuntimeSecrets([explicitHex.trim()]);
    return { key: fromEnvKey, source: "env-master-key", kdf: "raw-key-256" };
  }

  const passphrase = (opts?.passphrase ?? process.env.LIFTOFF_VAULT_PASSPHRASE ?? "").trim();
  if (passphrase) {
    registerRuntimeSecrets([passphrase]);
    return { source: "env-passphrase", kdf: "scrypt-n16384-r8-p1", passphrase };
  }

  const credsDir = opts?.systemdCredsDir ?? process.env.CREDENTIALS_DIRECTORY;
  if (credsDir) {
    for (const candidateName of ["liftoff-vault-key", "LIFTOFF_VAULT_KEY", "liftoff-vault.cred"]) {
      const credFile = path.join(credsDir, candidateName);
      if (fs.existsSync(credFile)) {
        const parsed = parseMasterKeyMaterial(fs.readFileSync(credFile, "utf8"));
        if (parsed) {
          return { key: parsed, source: "systemd-creds", kdf: "raw-key-256" };
        }
      }
    }
  }

  const dockerDir =
    opts?.dockerSecretsDir ?? process.env.LIFTOFF_DOCKER_SECRETS_DIR ?? "/run/secrets";
  if (fs.existsSync(dockerDir)) {
    for (const candidateName of ["liftoff_vault_key", "LIFTOFF_VAULT_KEY", "liftoff-vault-key"]) {
      const secFile = path.join(dockerDir, candidateName);
      if (fs.existsSync(secFile)) {
        try {
          const parsed = parseMasterKeyMaterial(fs.readFileSync(secFile, "utf8"));
          if (parsed) {
            return { key: parsed, source: "docker-run-secrets", kdf: "raw-key-256" };
          }
        } catch {
          // Ignore unreadable /run/secrets file
        }
      }
    }
  }

  const slug = resolveAgentSlugForVault(repoDir);
  if (canUseOsKeychain(opts)) {
    const macKey = tryReadMacKeychainKey(slug);
    if (macKey) {
      return { key: macKey, source: "macos-keychain", kdf: "raw-key-256" };
    }
    const linuxKey = tryReadLinuxSecretServiceKey(slug);
    if (linuxKey) {
      return { key: linuxKey, source: "linux-secret-service", kdf: "raw-key-256" };
    }
  }

  const keyDir = resolveOutsideRepoKeyDir(opts);
  const keyFilePath = path.join(keyDir, `${slug}.key`);
  if (fs.existsSync(keyFilePath)) {
    const parsed = parseMasterKeyMaterial(fs.readFileSync(keyFilePath, "utf8"));
    if (parsed) {
      return { key: parsed, source: "outside-repo-keyfile", kdf: "raw-key-256" };
    }
  }

  if (!createIfMissing) {
    return { source: "none", kdf: "raw-key-256" };
  }

  const generated = crypto.randomBytes(32);
  const generatedHex = generated.toString("hex");
  registerRuntimeSecrets([generatedHex]);

  if (canUseOsKeychain(opts)) {
    if (tryWriteMacKeychainKey(slug, generatedHex)) {
      return { key: generated, source: "macos-keychain", kdf: "raw-key-256" };
    }
    if (tryWriteLinuxSecretServiceKey(slug, generatedHex)) {
      return { key: generated, source: "linux-secret-service", kdf: "raw-key-256" };
    }
  }

  // Ensure the fallback keyfile NEVER resides inside the git/project workspace
  const absRepo = path.resolve(repoDir);
  const absKeyDir = path.resolve(keyDir);
  if (absKeyDir === absRepo || absKeyDir.startsWith(`${absRepo}${path.sep}`)) {
    throw new Error(
      `Refusing to store vault master key inside repository directory (${absRepo}).`,
    );
  }
  fs.mkdirSync(absKeyDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFilePath, `${generatedHex}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(absKeyDir, 0o700);
    fs.chmodSync(keyFilePath, 0o600);
  } catch {
    // Windows filesystems ignore POSIX chmod
  }
  return { key: generated, source: "outside-repo-keyfile", kdf: "raw-key-256" };
}

function buildVaultAad(keyNames: readonly string[]): Buffer {
  const sorted = [...keyNames].sort();
  return Buffer.from(`liftoff.vault.v1|${sorted.join(",")}`, "utf8");
}

function encryptVaultPayload(
  secretsMap: Record<string, string>,
  repoDir: string,
  opts?: VaultOptions,
): { envelope: EncryptedVaultEnvelope; keySource: VaultKeySource } {
  const cleanMap: Record<string, string> = {};
  for (const [rawK, rawV] of Object.entries(secretsMap)) {
    if (rawV === undefined) continue;
    const k = sanitizeEnvKeyName(rawK);
    cleanMap[k] = String(rawV);
  }
  const keyNames = Object.keys(cleanMap).sort();
  const resolved = resolveOrCreateMasterKey(repoDir, true, opts);
  if (resolved.source === "none") {
    throw new Error("Unable to initialize a master key for LiftOff Vault.");
  }

  let key32: Buffer;
  let saltHex: string | undefined;
  if (resolved.kdf === "scrypt-n16384-r8-p1" && resolved.passphrase) {
    const salt = crypto.randomBytes(16);
    saltHex = salt.toString("hex");
    key32 = crypto.scryptSync(resolved.passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  } else if (resolved.key) {
    key32 = resolved.key;
  } else {
    throw new Error("Missing vault encryption key material.");
  }

  const iv = crypto.randomBytes(12);
  const aad = buildVaultAad(keyNames);
  const cipher = crypto.createCipheriv("aes-256-gcm", key32, iv);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(cleanMap), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const envelope: EncryptedVaultEnvelope = {
    schemaVersion: "liftoff.vault.v1",
    algorithm: "aes-256-gcm",
    kdf: resolved.kdf,
    ...(saltHex ? { saltHex } : {}),
    ivHex: iv.toString("hex"),
    authTagHex: authTag.toString("hex"),
    ciphertextBase64: ciphertext.toString("base64"),
    keyCount: keyNames.length,
    keyNames,
    updatedAt: new Date().toISOString(),
  };

  return { envelope, keySource: resolved.source };
}

function decryptVaultEnvelope(
  envelope: EncryptedVaultEnvelope,
  repoDir: string,
  opts?: VaultOptions,
): { secrets: Record<string, string>; keySource: VaultKeySource } {
  if (envelope.schemaVersion !== "liftoff.vault.v1" || envelope.algorithm !== "aes-256-gcm") {
    throw new Error(`Unsupported vault schema "${String(envelope.schemaVersion)}".`);
  }

  const resolved = resolveOrCreateMasterKey(repoDir, false, opts);
  let key32: Buffer | undefined;
  let keySource: VaultKeySource;

  if (envelope.kdf === "scrypt-n16384-r8-p1") {
    const pass = (opts?.passphrase ?? process.env.LIFTOFF_VAULT_PASSPHRASE ?? "").trim();
    if (!pass || !envelope.saltHex) {
      throw new Error(
        "Vault is passphrase-protected; set LIFTOFF_VAULT_PASSPHRASE to unlock.",
      );
    }
    key32 = crypto.scryptSync(pass, Buffer.from(envelope.saltHex, "hex"), 32, {
      N: 16384,
      r: 8,
      p: 1,
    });
    keySource = "env-passphrase";
  } else {
    if (!resolved.key || resolved.source === "none") {
      throw new Error(
        "Vault master key not found in OS Keychain, systemd-creds, /run/secrets, LIFTOFF_VAULT_KEY, or ~/.config/liftoff/keys.",
      );
    }
    key32 = resolved.key;
    keySource = resolved.source;
  }

  const iv = Buffer.from(envelope.ivHex, "hex");
  const authTag = Buffer.from(envelope.authTagHex, "hex");
  const ciphertext = Buffer.from(envelope.ciphertextBase64, "base64");
  const aad = buildVaultAad(envelope.keyNames ?? []);

  const decipher = crypto.createDecipheriv("aes-256-gcm", key32, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const parsed = JSON.parse(decrypted.toString("utf8")) as Record<string, unknown>;

  const secrets: Record<string, string> = {};
  const toScrub: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === "string") {
      secrets[k] = v;
      if (v.length >= 8) {
        toScrub.push(v);
      }
    }
  }
  if (toScrub.length > 0) {
    registerRuntimeSecrets(toScrub);
  }

  return { secrets, keySource };
}

/**
 * Loads all runtime secrets in memory (from `systemd-creds`, Docker `/run/secrets`, and
 * AES-256-GCM `agent/secrets.vault.enc`) without creating any plaintext `.env` file on disk
 * and without mutating global `process.env`.
 */
export function loadUnlockedVaultSecrets(
  repoDir: string,
  opts?: VaultOptions,
): Record<string, string> {
  const merged: Record<string, string> = {};

  // 1. Docker / Compose / Swarm /run/secrets/<KEY>
  const dockerDir =
    opts?.dockerSecretsDir ?? process.env.LIFTOFF_DOCKER_SECRETS_DIR ?? "/run/secrets";
  const dockerSecrets = readEphemeralMountedFiles(dockerDir);
  Object.assign(merged, dockerSecrets);

  // 2. Linux systemd-creds $CREDENTIALS_DIRECTORY/<KEY>
  const credsDir = opts?.systemdCredsDir ?? process.env.CREDENTIALS_DIRECTORY;
  const systemdSecrets = readEphemeralMountedFiles(credsDir);
  Object.assign(merged, systemdSecrets);

  // 3. Portable AES-256-GCM encrypted vault (agent/secrets.vault.enc)
  const vaultPath = resolveVaultFilePath(repoDir);
  if (fs.existsSync(vaultPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as EncryptedVaultEnvelope;
      const unlocked = decryptVaultEnvelope(raw, repoDir, opts);
      Object.assign(merged, unlocked.secrets);
      observeRunnerControl("vaultUnlock", unlocked.keySource);
    } catch {
      // Fail closed (leave locked secrets unavailable rather than crashing unrelated read-only CLI commands)
    }
  }

  const secretValues = Object.values(merged).filter((v) => v && v.length >= 8);
  if (secretValues.length > 0) {
    registerRuntimeSecrets(secretValues);
  }
  return merged;
}

export function getVaultSecret(
  repoDir: string,
  key: string,
  opts?: VaultOptions,
): string | undefined {
  const fromEnv = (process.env[key] ?? "").trim();
  if (fromEnv) return fromEnv;
  const unlocked = loadUnlockedVaultSecrets(repoDir, opts);
  const fromVault = (unlocked[key] ?? "").trim();
  return fromVault || undefined;
}

/**
 * Temporarily scopes unlocked vault secrets into `process.env` ONLY for the duration of trusted
 * host-side I/O (e.g. `collectConfiguredConnectorSignals` or `dispatchConfiguredNotifications`),
 * and unconditionally deletes any injected keys in `finally` before any LLM subprocess runs.
 */
export async function withScopedVaultSecrets<T>(
  repoDir: string,
  fn: () => Promise<T>,
  opts?: VaultOptions,
): Promise<T> {
  const unlocked = loadUnlockedVaultSecrets(repoDir, opts);
  const injectedKeys: string[] = [];
  for (const [k, v] of Object.entries(unlocked)) {
    if (process.env[k] === undefined && v) {
      process.env[k] = v;
      injectedKeys.push(k);
    }
  }
  try {
    return await fn();
  } finally {
    for (const k of injectedKeys) {
      delete process.env[k];
    }
  }
}

function observeVault(repoDir: string, action: "vaultWrite" | "vaultRemoval" | "vaultKeyRotation", source: VaultKeySource) {
  try {
    const file = path.join(repoDir, "agent.config.env");
    const config = fs.existsSync(file) ? parseSimpleEnvLines(fs.readFileSync(file, "utf8")) : {};
    recordControl(controlDataDir(repoDir, config.AGENT_DATA_DIR), action, source);
  } catch {
    console.warn("LiftOff could not locate the vault observation directory.");
  }
}

export function setVaultSecrets(
  repoDir: string,
  entries: Record<string, string>,
  opts?: VaultOptions,
): { vaultPath: string; keySource: VaultKeySource; savedKeys: string[]; totalKeys: number } {
  const vaultPath = resolveVaultFilePath(repoDir);
  let current: Record<string, string> = {};
  if (fs.existsSync(vaultPath)) {
    const raw = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as EncryptedVaultEnvelope;
    current = decryptVaultEnvelope(raw, repoDir, opts).secrets;
  }

  const savedKeys: string[] = [];
  for (const [rawK, rawV] of Object.entries(entries)) {
    const k = sanitizeEnvKeyName(rawK);
    const cleanV = String(rawV).replace(/[\r\n]+$/, "");
    current[k] = cleanV;
    savedKeys.push(k);
    if (cleanV.length >= 8) {
      registerRuntimeSecrets([cleanV]);
    }
  }

  const { envelope, keySource } = encryptVaultPayload(current, repoDir, opts);
  fs.mkdirSync(path.dirname(vaultPath), { recursive: true });
  fs.writeFileSync(vaultPath, `${JSON.stringify(envelope, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(vaultPath, 0o600);
  } catch {
    // Windows fallback
  }

  observeVault(repoDir, "vaultWrite", keySource);
  return {
    vaultPath,
    keySource,
    savedKeys,
    totalKeys: envelope.keyCount,
  };
}

export function removeVaultSecret(
  repoDir: string,
  keyRaw: string,
  opts?: VaultOptions,
): { removed: boolean; key: string; remainingKeys: number } {
  const key = sanitizeEnvKeyName(keyRaw);
  const vaultPath = resolveVaultFilePath(repoDir);
  if (!fs.existsSync(vaultPath)) {
    return { removed: false, key, remainingKeys: 0 };
  }
  const raw = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as EncryptedVaultEnvelope;
  const { secrets } = decryptVaultEnvelope(raw, repoDir, opts);
  if (!(key in secrets)) {
    return { removed: false, key, remainingKeys: Object.keys(secrets).length };
  }
  delete secrets[key];
  const { envelope, keySource } = encryptVaultPayload(secrets, repoDir, opts);
  fs.writeFileSync(vaultPath, `${JSON.stringify(envelope, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  observeVault(repoDir, "vaultRemoval", keySource);
  return { removed: true, key, remainingKeys: envelope.keyCount };
}

export function rotateVaultKey(
  repoDir: string,
  opts?: VaultOptions,
): { vaultPath: string; keySource: VaultKeySource; rotatedKeys: number } {
  const vaultPath = resolveVaultFilePath(repoDir);
  const current = fs.existsSync(vaultPath)
    ? decryptVaultEnvelope(
        JSON.parse(fs.readFileSync(vaultPath, "utf8")) as EncryptedVaultEnvelope,
        repoDir,
        opts,
      ).secrets
    : {};

  const slug = resolveAgentSlugForVault(repoDir);
  const freshKey = crypto.randomBytes(32);
  const freshHex = freshKey.toString("hex");
  registerRuntimeSecrets([freshHex]);

  let keySource: VaultKeySource = "outside-repo-keyfile";
  if (canUseOsKeychain(opts) && tryWriteMacKeychainKey(slug, freshHex)) {
    keySource = "macos-keychain";
  } else if (canUseOsKeychain(opts) && tryWriteLinuxSecretServiceKey(slug, freshHex)) {
    keySource = "linux-secret-service";
  } else {
    const keyDir = resolveOutsideRepoKeyDir(opts);
    fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
    const keyFilePath = path.join(keyDir, `${slug}.key`);
    fs.writeFileSync(keyFilePath, `${freshHex}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(keyFilePath, 0o600);
    } catch {
      // Windows fallback
    }
  }

  const { envelope } = encryptVaultPayload(current, repoDir, {
    ...opts,
    masterKeyHex: freshHex,
  });
  fs.mkdirSync(path.dirname(vaultPath), { recursive: true });
  fs.writeFileSync(vaultPath, `${JSON.stringify(envelope, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });

  observeVault(repoDir, "vaultKeyRotation", keySource);
  return { vaultPath, keySource, rotatedKeys: envelope.keyCount };
}

function shredFileOnDisk(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const st = fs.statSync(filePath);
  if (st.isFile() && st.size > 0) {
    const fd = fs.openSync(filePath, "r+");
    try {
      const noise = crypto.randomBytes(Math.max(st.size, 256));
      fs.writeSync(fd, noise, 0, noise.byteLength, 0);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  fs.unlinkSync(filePath);
}

/**
 * Migrates any plaintext `.env` and `.secrets.env` files into `agent/secrets.vault.enc`
 * (moving non-secret configuration variables into `agent.config.env`) and optionally
 * overwrites & deletes (shreds) the plaintext `.env` / `.secrets.env` files.
 */
export function migratePlaintextEnvToVault(
  repoDir: string,
  opts?: VaultOptions & { shredPlaintext?: boolean },
): {
  vaultPath: string;
  keySource: VaultKeySource | "none";
  migratedSecretKeys: string[];
  movedConfigKeys: string[];
  shreddedFiles: string[];
} {
  const absRepo = path.resolve(repoDir);
  const shred = opts?.shredPlaintext ?? true;
  const candidateFiles = [".env", ".secrets.env"];
  const secretEntries: Record<string, string> = {};
  const configEntries: Record<string, string> = {};
  const touchedFiles: string[] = [];

  for (const relName of candidateFiles) {
    const full = path.join(absRepo, relName);
    if (!fs.existsSync(full)) continue;
    touchedFiles.push(full);
    const parsed = parseSimpleEnvLines(fs.readFileSync(full, "utf8"));
    for (const [k, v] of Object.entries(parsed)) {
      if (!v) continue;
      if (relName === ".env" && isNonSecretVaultConfigKey(k)) {
        configEntries[k] = v;
      } else {
        secretEntries[k] = v;
      }
    }
  }

  const movedConfigKeys = Object.keys(configEntries).sort();
  if (movedConfigKeys.length > 0) {
    const cfgPath = path.join(absRepo, "agent.config.env");
    let cfgTxt = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, "utf8") : "";
    for (const k of movedConfigKeys) {
      const re = new RegExp(`^#?\\s*${k}=.*$`, "m");
      const cleanVal = configEntries[k]!.replace(/[\r\n"]/g, "");
      if (!re.test(cfgTxt)) {
        cfgTxt = `${cfgTxt.trimEnd()}\n${k}="${cleanVal}"\n`.trimStart();
      }
    }
    fs.writeFileSync(cfgPath, cfgTxt, "utf8");
  }

  const migratedSecretKeys = Object.keys(secretEntries).sort();
  let keySource: VaultKeySource | "none" = "none";
  const vaultPath = resolveVaultFilePath(absRepo);
  if (migratedSecretKeys.length > 0) {
    const saved = setVaultSecrets(absRepo, secretEntries, opts);
    keySource = saved.keySource;
  }

  const shreddedFiles: string[] = [];
  if (shred) {
    for (const f of touchedFiles) {
      shredFileOnDisk(f);
      shreddedFiles.push(path.basename(f));
    }
  }

  return {
    vaultPath,
    keySource,
    migratedSecretKeys,
    movedConfigKeys,
    shreddedFiles,
  };
}

export function inspectVaultStatus(repoDir: string, opts?: VaultOptions): VaultStatusReport {
  const absRepo = path.resolve(repoDir);
  const slug = resolveAgentSlugForVault(absRepo);
  const vaultPath = resolveVaultFilePath(absRepo);
  const encryptedVaultExists = fs.existsSync(vaultPath);
  const credsDir = opts?.systemdCredsDir ?? process.env.CREDENTIALS_DIRECTORY;
  const dockerDir =
    opts?.dockerSecretsDir ?? process.env.LIFTOFF_DOCKER_SECRETS_DIR ?? "/run/secrets";

  let unlocked = false;
  let keySource: VaultKeySource | "none" = "none";
  let keyNames: string[] = [];

  if (encryptedVaultExists) {
    try {
      const envObj = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as EncryptedVaultEnvelope;
      keyNames = Array.isArray(envObj.keyNames) ? [...envObj.keyNames] : [];
      const dec = decryptVaultEnvelope(envObj, absRepo, opts);
      unlocked = true;
      keySource = dec.keySource;
    } catch {
      unlocked = false;
    }
  } else {
    const probe = resolveOrCreateMasterKey(absRepo, false, opts);
    keySource = probe.source;
  }

  const legacyPlaintextSecretFiles: string[] = [];
  for (const name of [".env", ".secrets.env"]) {
    const p = path.join(absRepo, name);
    if (!fs.existsSync(p)) continue;
    const parsed = parseSimpleEnvLines(fs.readFileSync(p, "utf8"));
    const hasSecret = Object.entries(parsed).some(
      ([k, v]) => Boolean(v.trim()) && !isNonSecretVaultConfigKey(k),
    );
    if (hasSecret) {
      legacyPlaintextSecretFiles.push(name);
    }
  }

  const recommendations: string[] = [];
  if (legacyPlaintextSecretFiles.length > 0) {
    recommendations.push(
      `Found plaintext secrets in ${legacyPlaintextSecretFiles.join(" & ")}. Run 'liftoff vault migrate --shred' to encrypt into agent/secrets.vault.enc and shred plaintext .env files.`,
    );
  }
  if (!encryptedVaultExists && legacyPlaintextSecretFiles.length === 0) {
    recommendations.push(
      "Store tokens with 'liftoff vault set <KEY> <VALUE>' (zero .env files; unlocked via OS Keychain locally or systemd-creds / Cloudflare KMS / AWS SSM in the cloud).",
    );
  }

  return {
    repoDir: absRepo,
    agentSlug: slug,
    vaultPath,
    encryptedVaultExists,
    unlocked,
    keySource,
    keyCount: keyNames.length,
    keyNames,
    systemdCredsActive: Boolean(credsDir && fs.existsSync(credsDir)),
    dockerSecretsActive: Object.keys(readEphemeralMountedFiles(dockerDir)).length > 0,
    legacyPlaintextSecretFiles,
    recommendations,
  };
}

export function normalizeCloudVaultTarget(raw: string): CloudVaultTarget {
  const clean = raw.trim().toLowerCase();
  const aliases: Record<string, CloudVaultTarget> = {
    cf: "cloudflare",
    workers: "cloudflare",
    r2: "cloudflare",
    lightsail: "aws",
    ssm: "aws",
    s3: "aws",
    gce: "gcp",
    "cloud-run": "gcp",
    "google-cloud": "gcp",
    az: "azure",
    keyvault: "azure",
    do: "digitalocean",
    akamai: "linode",
    oci: "ssh",
    oracle: "ssh",
    vps: "ssh",
    compose: "docker",
  };
  const resolved = (aliases[clean] ?? clean) as CloudVaultTarget;
  const allowed: readonly CloudVaultTarget[] = [
    "cloudflare",
    "aws",
    "gcp",
    "azure",
    "fly",
    "digitalocean",
    "linode",
    "hetzner",
    "ssh",
    "docker",
    "render",
    "railway",
  ];
  if (!allowed.includes(resolved)) {
    throw new Error(
      `Unsupported cloud target "${raw}". Expected one of: ${allowed.join(", ")}.`,
    );
  }
  return resolved;
}

export function detectConfiguredCloudVaultTarget(repoDir: string): CloudVaultTarget | undefined {
  const absRepo = path.resolve(repoDir);
  const cfgPath = path.join(absRepo, "agent.config.env");
  const cfgMap = fs.existsSync(cfgPath)
    ? parseSimpleEnvLines(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const candidates = [
    cfgMap.HOST_PROVIDER,
    process.env.HOST_PROVIDER,
    cfgMap.VPS_PROVIDER,
    process.env.VPS_PROVIDER,
    cfgMap.DEPLOY_TARGET,
    process.env.DEPLOY_TARGET,
  ];
  for (const c of candidates) {
    const trimmed = (c ?? "").trim().toLowerCase();
    if (!trimmed || trimmed === "local") continue;
    try {
      return normalizeCloudVaultTarget(trimmed);
    } catch {
      // Check next candidate
    }
  }
  const gcpProject = (process.env.GCP_PROJECT_ID ?? cfgMap.GCP_PROJECT_ID ?? "").trim();
  if (gcpProject && gcpProject !== "your-gcp-project-id") {
    return "gcp";
  }
  if ((process.env.AZURE_KEYVAULT_NAME ?? cfgMap.AZURE_KEYVAULT_NAME ?? "").trim()) {
    return "azure";
  }
  if (fs.existsSync(path.join(absRepo, "wrangler.containers.toml"))) {
    return "cloudflare";
  }
  if (fs.existsSync(path.join(absRepo, "fly.toml"))) {
    return "fly";
  }
  if ((process.env.RENDER_SERVICE_ID ?? cfgMap.RENDER_SERVICE_ID ?? "").trim()) {
    return "render";
  }
  if ((process.env.RAILWAY_PROJECT_ID ?? cfgMap.RAILWAY_PROJECT_ID ?? "").trim()) {
    return "railway";
  }
  return undefined;
}

const defaultCloudSyncExecRunner: CloudSyncExecRunner = (command, args, execOpts) => {
  const res = spawnSync(command, args, {
    cwd: execOpts.cwd,
    input: execOpts.input,
    encoding: "utf8",
    timeout: execOpts.timeout ?? 30_000,
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? (res.error ? res.error.message : ""),
  };
};

function escapeCurlQuoted(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function upsertConfigKeyInRepo(absRepo: string, key: string, value: string): void {
  const cfgPath = path.join(absRepo, "agent.config.env");
  if (!fs.existsSync(cfgPath)) return;
  let txt = fs.readFileSync(cfgPath, "utf8");
  const cleanVal = value.replace(/[\r\n"]/g, "").trim();
  const re = new RegExp(`^#?\\s*${key}=.*$`, "m");
  if (re.test(txt)) {
    txt = txt.replace(re, `${key}="${cleanVal}"`);
  } else {
    txt = `${txt.trimEnd()}\n${key}="${cleanVal}"\n`;
  }
  fs.writeFileSync(cfgPath, txt, "utf8");
}

function readFlyAppFromToml(absRepo: string): string | undefined {
  const flyPath = path.join(absRepo, "fly.toml");
  if (!fs.existsSync(flyPath)) return undefined;
  const match = /^\s*app\s*=\s*["']?([A-Za-z0-9_-]+)["']?/m.exec(
    fs.readFileSync(flyPath, "utf8"),
  );
  return match?.[1]?.trim() || undefined;
}

function readRailwayLinkedConfig(absRepo: string): {
  token?: string;
  projectId?: string;
  environmentId?: string;
  serviceId?: string;
} {
  const home = process.env.LIFTOFF_HOME_DIR?.trim() || os.homedir();
  const rwCfgPath = path.join(home, ".railway", "config.json");
  if (!fs.existsSync(rwCfgPath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(rwCfgPath, "utf8")) as {
      user?: { token?: string };
      projects?: Record<
        string,
        { project?: string; environment?: string; service?: string }
      >;
    };
    const projEntry = raw.projects?.[absRepo] ?? Object.values(raw.projects ?? {})[0];
    return {
      token: raw.user?.token?.trim(),
      projectId: projEntry?.project?.trim(),
      environmentId: projEntry?.environment?.trim(),
      serviceId: projEntry?.service?.trim(),
    };
  } catch {
    return {};
  }
}

function preparePortableRawKeyVault(
  absRepo: string,
  secrets: Record<string, string>,
  opts?: VaultOptions,
): { masterKeyHex: string; envelopeJson: string } {
  const vaultPath = resolveVaultFilePath(absRepo);
  if (fs.existsSync(vaultPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as EncryptedVaultEnvelope;
      const resolved = resolveOrCreateMasterKey(absRepo, false, opts);
      if (existing.kdf === "raw-key-256" && resolved.key && resolved.key.byteLength === 32) {
        const hex = resolved.key.toString("hex");
        registerRuntimeSecrets([hex]);
        return {
          masterKeyHex: hex,
          envelopeJson: `${JSON.stringify(existing, null, 2)}\n`,
        };
      }
    } catch {
      // Fall through to mint a portable raw-key-256 envelope in memory
    }
  }
  const hostKeyHex = crypto.randomBytes(32).toString("hex");
  registerRuntimeSecrets([hostKeyHex]);
  const { envelope } = encryptVaultPayload(secrets, absRepo, {
    ...opts,
    masterKeyHex: hostKeyHex,
    passphrase: "",
  });
  return {
    masterKeyHex: hostKeyHex,
    envelopeJson: `${JSON.stringify(envelope, null, 2)}\n`,
  };
}

const REMOTE_SYSTEMD_CREDS_SEAL_SCRIPT = [
  "set -euo pipefail",
  'SLUG="$1"',
  "IFS= read -r KEY_HEX",
  'VAULT_B64="$(cat)"',
  'APP_AGENT_DIR="/opt/${SLUG}/agent"',
  'install -d -m 0755 "/opt/${SLUG}" "${APP_AGENT_DIR}"',
  "umask 077",
  'printf "%s" "${VAULT_B64}" | base64 -d > "${APP_AGENT_DIR}/secrets.vault.enc"',
  "if getent group agent >/dev/null 2>&1; then",
  '  chown root:agent "${APP_AGENT_DIR}/secrets.vault.enc"',
  '  chmod 0640 "${APP_AGENT_DIR}/secrets.vault.enc"',
  "else",
  '  chmod 0600 "${APP_AGENT_DIR}/secrets.vault.enc"',
  "fi",
  'CRED_OK="false"',
  "if command -v systemd-creds >/dev/null 2>&1; then",
  "  install -d -m 0700 /etc/credstore.encrypted",
  '  if printf "%s" "${KEY_HEX}" | systemd-creds encrypt --name=liftoff-vault-key --with-key=auto - "/etc/credstore.encrypted/${SLUG}-vault-key.cred" 2>/dev/null; then',
  '    chmod 0600 "/etc/credstore.encrypted/${SLUG}-vault-key.cred"',
  '    for unit in "${SLUG}-run.service" "${SLUG}-poll.service" "${SLUG}-ui.service"; do',
  '      install -d -m 0755 "/etc/systemd/system/${unit}.d"',
  '      printf "[Service]\\nLoadCredentialEncrypted=liftoff-vault-key:/etc/credstore.encrypted/%s-vault-key.cred\\n" "${SLUG}" > "/etc/systemd/system/${unit}.d/credstore.conf"',
  "    done",
  '    CRED_OK="true"',
  "  fi",
  "fi",
  'if [[ "${CRED_OK}" != "true" ]]; then',
  '  RAM_DIR="/run/${SLUG}-vault"',
  "  if getent group agent >/dev/null 2>&1; then",
  '    install -d -m 0750 -o root -g agent "${RAM_DIR}"',
  '    printf "%s\\n" "${KEY_HEX}" > "${RAM_DIR}/liftoff_vault_key"',
  '    chown root:agent "${RAM_DIR}/liftoff_vault_key"',
  '    chmod 0640 "${RAM_DIR}/liftoff_vault_key"',
  "  else",
  '    install -d -m 0700 "${RAM_DIR}"',
  '    printf "%s\\n" "${KEY_HEX}" > "${RAM_DIR}/liftoff_vault_key"',
  '    chmod 0600 "${RAM_DIR}/liftoff_vault_key"',
  "  fi",
  '  for unit in "${SLUG}-run.service" "${SLUG}-poll.service" "${SLUG}-ui.service"; do',
  '    install -d -m 0755 "/etc/systemd/system/${unit}.d"',
  '    printf "[Service]\\nEnvironment=\\"LIFTOFF_DOCKER_SECRETS_DIR=%s\\"\\n" "${RAM_DIR}" > "/etc/systemd/system/${unit}.d/credstore.conf"',
  "  done",
  "fi",
  "systemctl daemon-reload >/dev/null 2>&1 || true",
  'if systemctl is-active --quiet "${SLUG}-ui.service" 2>/dev/null; then',
  '  systemctl restart "${SLUG}-ui.service" >/dev/null 2>&1 || true',
  "fi",
].join("\n");

function assertSafeSshTarget(sshTarget: string): string {
  const clean = sshTarget.trim();
  if (!clean || clean.startsWith("-") || !/^[A-Za-z0-9._-]+(@[A-Za-z0-9._:-]+)?$/.test(clean)) {
    throw new Error(`Invalid SSH target "${sshTarget}". Expected user@hostname-or-ip.`);
  }
  return clean;
}

/**
 * Syncs unlocked vault secrets directly into ANY supported cloud platform's $0 native encrypted
 * secret store (Cloudflare Wrangler KMS Secrets, AWS SSM Parameter Store Standard SecureString,
 * Google Secret Manager, Azure Key Vault / systemd-creds, DigitalOcean App Platform / Droplet
 * systemd-creds, Linode/Hetzner/SSH systemd-creds, Fly Secrets, Docker `/run/secrets`, Render,
 * and Railway) with zero plaintext `.env` files on disk and zero secrets in `ps`-visible argv.
 */
export function syncVaultToCloudProvider(
  repoDir: string,
  cloudRaw: string,
  opts?: CloudVaultSyncOptions,
): CloudSecretSyncPlan {
  const absRepo = path.resolve(repoDir);
  const cloud = normalizeCloudVaultTarget(cloudRaw);
  const slug = resolveAgentSlugForVault(absRepo);
  const dryRun = Boolean(opts?.dryRun);
  const runExec = opts?.execRunner ?? defaultCloudSyncExecRunner;
  const secrets = loadUnlockedVaultSecrets(absRepo, opts);
  const keyNames = Object.keys(secrets).sort();

  const cfgPath = path.join(absRepo, "agent.config.env");
  const cfgMap = fs.existsSync(cfgPath)
    ? parseSimpleEnvLines(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const cfgVal = (k: string): string => (process.env[k] ?? cfgMap[k] ?? "").trim();

  const azVaultName = (opts?.vaultName ?? cfgVal("AZURE_KEYVAULT_NAME")).trim();
  const resolvedSshTarget = (opts?.sshTarget ?? cfgVal("DEPLOY_SSH_HOST")).trim();
  const resolvedDoAppId = (opts?.doAppId ?? cfgVal("DO_APP_ID")).trim();

  const mechanisms: Record<CloudVaultTarget, { free: boolean; label: string; preview: string[] }> = {
    cloudflare: {
      free: true,
      label: "Cloudflare KMS Encrypted Worker/Container Secrets (npx wrangler secret bulk over stdin, $0.00/mo)",
      preview: [
        fs.existsSync(path.join(absRepo, "wrangler.containers.toml"))
          ? "npx --yes wrangler secret bulk --config wrangler.containers.toml < <vault-json-stdin>"
          : "npx --yes wrangler secret bulk < <vault-json-stdin>",
      ],
    },
    aws: {
      free: true,
      label: "AWS Systems Manager Parameter Store Standard SecureString (AWS KMS encrypted over stdin, $0.00/mo forever)",
      preview: keyNames.length
        ? keyNames.map(
            (k) =>
              `aws ssm put-parameter --cli-input-json file:///dev/stdin # /liftoff/${slug}/${k} (SecureString)`,
          )
        : [`aws ssm put-parameter --cli-input-json file:///dev/stdin # /liftoff/${slug}/<KEY> (SecureString)`],
    },
    gcp: {
      free: true,
      label: "Google Secret Manager + RAM tmpfs /run/<slug> ($0.00/mo free tier: 6 versions + 10k ops/mo)",
      preview: keyNames.length
        ? keyNames.map((k) => `gcloud secrets versions add "${slug}-${k.toLowerCase().replace(/_/g, "-")}" --data-file=-`)
        : [`gcloud secrets versions add "${slug}-<secret>" --data-file=-`],
    },
    azure: {
      free: !azVaultName,
      label: azVaultName
        ? `Azure Key Vault (${azVaultName}) over stdin + Managed Identity RAM tmpfs`
        : "Ubuntu 24.04 systemd-creds TPM2/host-encrypted /etc/credstore.encrypted ($0.00/mo on Standard_B1s)",
      preview: azVaultName
        ? [`az keyvault secret set --vault-name ${azVaultName} --name ${slug}-<secret> --file /dev/stdin`]
        : [
            `ssh ${resolvedSshTarget || "azureuser@<vm-ip>"} 'sudo systemd-creds encrypt --name=liftoff-vault-key --with-key=auto - /etc/credstore.encrypted/${slug}-vault-key.cred'`,
          ],
    },
    fly: {
      free: true,
      label: "Fly.io Encrypted App Secrets Vault (flyctl secrets import over stdin, $0.00/mo)",
      preview: ["flyctl secrets import < <vault-stdin>"],
    },
    digitalocean: {
      free: true,
      label: resolvedDoAppId && !resolvedSshTarget
        ? `DigitalOcean App Platform KMS SECRET env (${resolvedDoAppId}, $0.00 secret storage)`
        : "DigitalOcean Droplet Ubuntu 24.04 systemd-creds encrypted credential store ($0.00 secret storage)",
      preview: resolvedDoAppId && !resolvedSshTarget
        ? [`doctl apps update ${resolvedDoAppId} --spec - # injects KMS SECRET LIFTOFF_VAULT_KEY`]
        : [
            `ssh ${resolvedSshTarget || "root@<droplet-ip>"} 'sudo systemd-creds encrypt --name=liftoff-vault-key --with-key=auto - /etc/credstore.encrypted/${slug}-vault-key.cred'`,
          ],
    },
    linode: {
      free: true,
      label: "Linode Ubuntu 24.04 systemd-creds encrypted credential store ($0.00 secret storage)",
      preview: [
        `ssh ${resolvedSshTarget || "root@<linode-ip>"} 'sudo systemd-creds encrypt --name=liftoff-vault-key --with-key=auto - /etc/credstore.encrypted/${slug}-vault-key.cred'`,
      ],
    },
    hetzner: {
      free: true,
      label: "Hetzner Ubuntu 24.04 systemd-creds encrypted credential store ($0.00 secret storage)",
      preview: [
        `ssh ${resolvedSshTarget || "root@<hetzner-ip>"} 'sudo systemd-creds encrypt --name=liftoff-vault-key --with-key=auto - /etc/credstore.encrypted/${slug}-vault-key.cred'`,
      ],
    },
    ssh: {
      free: true,
      label: "Linux systemd-creds kernel ramfs ($CREDENTIALS_DIRECTORY, non-swappable, $0.00)",
      preview: [
        `ssh ${resolvedSshTarget || "ubuntu@<vm-ip>"} 'sudo systemd-creds encrypt --name=liftoff-vault-key --with-key=auto - /etc/credstore.encrypted/${slug}-vault-key.cred'`,
      ],
    },
    docker: {
      free: true,
      label: "Docker Compose /run/secrets file mount + AES-256-GCM agent/secrets.vault.enc ($0.00)",
      preview: [
        "docker compose -f docker-compose.yml -f docker-compose.secrets.yml up -d # mounts /run/secrets/liftoff_vault_key:ro",
      ],
    },
    render: {
      free: true,
      label: "Render Encrypted Environment API over stdin (zero argv exposure, $0.00)",
      preview: [
        "curl -fsSL -X PUT -K - https://api.render.com/v1/services/<RENDER_SERVICE_ID>/env-vars/<KEY>",
      ],
    },
    railway: {
      free: true,
      label: "Railway Sealed Variables GraphQL v2 upsert over stdin (zero argv exposure, $0.00)",
      preview: [
        "curl -fsSL -X POST -K - https://backboard.railway.com/graphql/v2 # variableCollectionUpsert",
      ],
    },
  };

  const spec = mechanisms[cloud];
  if (dryRun || keyNames.length === 0) {
    return {
      evidence: dryRun ? "preview" : "no-secrets",
      simulatedCount: 0,
      providerVerified: false,
      cloud,
      agentSlug: slug,
      freeForever: spec.free,
      mechanism: spec.label,
      keyNames,
      commandsPreview: spec.preview,
      executed: false,
      syncedCount: 0,
    };
  }

  const sealOverSsh = (rawTarget: string): number => {
    const safeTarget = assertSafeSshTarget(rawTarget);
    const { masterKeyHex, envelopeJson } = preparePortableRawKeyVault(absRepo, secrets, opts);
    const stdinPayload = `${masterKeyHex}\n${Buffer.from(envelopeJson, "utf8").toString("base64")}\n`;
    const res = runExec(
      "ssh",
      [
        "-o",
        "StrictHostKeyChecking=accept-new",
        "--",
        safeTarget,
        "sudo",
        "bash",
        "-c",
        REMOTE_SYSTEMD_CREDS_SEAL_SCRIPT,
        "_",
        slug,
      ],
      { cwd: absRepo, input: stdinPayload, timeout: 45_000 },
    );
    if (res.status !== 0) {
      throw new Error(
        `${cloud} SSH systemd-creds seal failed on ${safeTarget}: ${scrubSecrets(res.stderr || res.stdout || "unknown error")}`,
      );
    }
    return keyNames.length;
  };

  let syncedCount = 0;
  if (cloud === "cloudflare") {
    const wranglerArgs = ["--yes", "wrangler", "secret", "bulk"];
    const containersToml = path.join(absRepo, "wrangler.containers.toml");
    if (fs.existsSync(containersToml)) {
      wranglerArgs.push("--config", containersToml);
    }
    const res = runExec("npx", wranglerArgs, {
      cwd: absRepo,
      input: JSON.stringify(secrets),
      timeout: 45_000,
    });
    if (res.status !== 0) {
      throw new Error(
        `Cloudflare wrangler secret bulk failed: ${scrubSecrets(res.stderr || res.stdout || "unknown error")}`,
      );
    }
    syncedCount = keyNames.length;
  } else if (cloud === "aws") {
    const awsRegion = (opts?.awsRegion ?? cfgVal("AWS_REGION")) || cfgVal("S3_REGION");
    for (const k of keyNames) {
      const paramName = `/liftoff/${slug}/${k}`;
      const ssmArgs = ["ssm", "put-parameter", "--cli-input-json", "file:///dev/stdin"];
      if (awsRegion && awsRegion !== "auto") {
        ssmArgs.push("--region", awsRegion);
      }
      const stdinJson = JSON.stringify({
        Name: paramName,
        Value: secrets[k]!,
        Type: "SecureString",
        Tier: "Standard",
        Overwrite: true,
      });
      const res = runExec("aws", ssmArgs, {
        cwd: absRepo,
        input: stdinJson,
        timeout: 20_000,
      });
      if (res.status !== 0) {
        throw new Error(
          `AWS SSM SecureString upload failed for ${k}: ${scrubSecrets(res.stderr || res.stdout || "")}`,
        );
      }
      syncedCount += 1;
    }
  } else if (cloud === "gcp") {
    const projectId = (opts?.gcpProjectId ?? cfgVal("GCP_PROJECT_ID")).trim();
    const validProj = projectId && projectId !== "your-gcp-project-id" ? projectId : "";
    const projArgs = validProj ? [`--project=${validProj}`] : [];
    const mappedPairs: string[] = [];

    for (const k of keyNames) {
      const secretId = `${slug}-${k.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      runExec(
        "gcloud",
        ["secrets", "create", secretId, "--replication-policy=automatic", "--quiet", ...projArgs],
        { cwd: absRepo, timeout: 15_000 },
      );
      if (validProj) {
        runExec(
          "gcloud",
          [
            "secrets",
            "add-iam-policy-binding",
            secretId,
            `--project=${validProj}`,
            `--member=serviceAccount:${slug}-runner@${validProj}.iam.gserviceaccount.com`,
            "--role=roles/secretmanager.secretAccessor",
            "--quiet",
          ],
          { cwd: absRepo, timeout: 15_000 },
        );
      }
      const addRes = runExec(
        "gcloud",
        ["secrets", "versions", "add", secretId, "--data-file=-", "--quiet", ...projArgs],
        { cwd: absRepo, input: secrets[k]!, timeout: 20_000 },
      );
      if (addRes.status !== 0) {
        throw new Error(
          `GCP Secret Manager upload failed for ${k}: ${scrubSecrets(addRes.stderr || addRes.stdout || "")}`,
        );
      }
      mappedPairs.push(`${k}:${secretId}`);
      syncedCount += 1;
    }

    if (fs.existsSync(cfgPath) && mappedPairs.length > 0) {
      const existing = (cfgMap.GCP_RUNTIME_SECRETS ?? "")
        .split(/\s+/)
        .filter(Boolean)
        .filter((pair) => !mappedPairs.some((mp) => pair.startsWith(`${mp.split(":")[0]}:`)));
      upsertConfigKeyInRepo(absRepo, "GCP_RUNTIME_SECRETS", [...existing, ...mappedPairs].join(" "));
    }
  } else if (cloud === "azure") {
    if (azVaultName) {
      const azPairs: string[] = [];
      for (const k of keyNames) {
        const secName = `${slug}-${k.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.replace(/^-+|-+$/g, "").slice(0, 127);
        const res = runExec(
          "az",
          [
            "keyvault",
            "secret",
            "set",
            "--vault-name",
            azVaultName,
            "--name",
            secName,
            "--file",
            "/dev/stdin",
            "--output",
            "none",
          ],
          { cwd: absRepo, input: secrets[k]!, timeout: 25_000 },
        );
        if (res.status !== 0) {
          throw new Error(
            `Azure Key Vault upload failed for ${k}: ${scrubSecrets(res.stderr || res.stdout || "")}`,
          );
        }
        azPairs.push(`${k}:${secName}`);
        syncedCount += 1;
      }
      if (fs.existsSync(cfgPath)) {
        upsertConfigKeyInRepo(absRepo, "AZURE_KEYVAULT_NAME", azVaultName);
        const existing = (cfgMap.AZURE_RUNTIME_SECRETS ?? "")
          .split(/\s+/)
          .filter(Boolean)
          .filter((pair) => !azPairs.some((ap) => pair.startsWith(`${ap.split(":")[0]}:`)));
        upsertConfigKeyInRepo(absRepo, "AZURE_RUNTIME_SECRETS", [...existing, ...azPairs].join(" "));
      }
    } else {
      let sshTarget = resolvedSshTarget;
      if (!sshTarget) {
        const rg = cfgVal("AZURE_RESOURCE_GROUP");
        if (rg) {
          const ipRes = runExec(
            "az",
            [
              "vm",
              "show",
              "--show-details",
              "--resource-group",
              rg,
              "--name",
              `${slug}-runner`,
              "--query",
              "publicIps",
              "--output",
              "tsv",
            ],
            { cwd: absRepo, timeout: 15_000 },
          );
          const ip = ipRes.stdout.trim();
          if (ipRes.status === 0 && ip) {
            sshTarget = `azureuser@${ip}`;
          }
        }
      }
      if (!sshTarget) {
        throw new Error(
          "Azure secret sync requires DEPLOY_SSH_HOST (--target azureuser@<vm-ip>), AZURE_RESOURCE_GROUP, or AZURE_KEYVAULT_NAME (--vault-name <kv>).",
        );
      }
      syncedCount = sealOverSsh(sshTarget);
    }
  } else if (cloud === "fly") {
    const kvBody = keyNames.map((k) => `${k}=${secrets[k]!.replace(/\r?\n/g, "")}`).join("\n");
    const flyApp = (opts?.flyApp ?? cfgVal("FLY_APP")) || readFlyAppFromToml(absRepo) || "";
    const flyArgs = ["secrets", "import", ...(flyApp ? ["--app", flyApp] : [])];
    let res = runExec("flyctl", flyArgs, { cwd: absRepo, input: kvBody, timeout: 30_000 });
    if (res.status !== 0 && /ENOENT|not found/i.test(res.stderr)) {
      res = runExec("fly", flyArgs, { cwd: absRepo, input: kvBody, timeout: 30_000 });
    }
    if (res.status !== 0) {
      throw new Error(
        `Fly secrets import failed: ${scrubSecrets(res.stderr || res.stdout || "")}`,
      );
    }
    syncedCount = keyNames.length;
  } else if (cloud === "digitalocean") {
    if (resolvedSshTarget) {
      syncedCount = sealOverSsh(resolvedSshTarget);
    } else if (resolvedDoAppId) {
      const { masterKeyHex, envelopeJson } = preparePortableRawKeyVault(absRepo, secrets, opts);
      const vaultPath = resolveVaultFilePath(absRepo);
      if (!fs.existsSync(vaultPath)) {
        fs.mkdirSync(path.dirname(vaultPath), { recursive: true });
        fs.writeFileSync(vaultPath, envelopeJson, { encoding: "utf8", mode: 0o600 });
      }
      const specRes = runExec(
        "doctl",
        ["apps", "spec", "get", resolvedDoAppId, "--format", "json"],
        { cwd: absRepo, timeout: 20_000 },
      );
      if (specRes.status !== 0 || !specRes.stdout.trim()) {
        throw new Error(
          `DigitalOcean App Platform spec lookup failed: ${scrubSecrets(specRes.stderr || specRes.stdout || "")}`,
        );
      }
      const appSpec = JSON.parse(specRes.stdout) as {
        envs?: Array<Record<string, unknown>>;
      };
      const envs = Array.isArray(appSpec.envs) ? appSpec.envs.filter((e) => e.key !== "LIFTOFF_VAULT_KEY") : [];
      envs.push({
        key: "LIFTOFF_VAULT_KEY",
        value: masterKeyHex,
        scope: "RUN_AND_BUILD_TIME",
        type: "SECRET",
      });
      appSpec.envs = envs;
      const updRes = runExec(
        "doctl",
        ["apps", "update", resolvedDoAppId, "--spec", "-"],
        { cwd: absRepo, input: JSON.stringify(appSpec), timeout: 30_000 },
      );
      if (updRes.status !== 0) {
        throw new Error(
          `DigitalOcean App Platform secret update failed: ${scrubSecrets(updRes.stderr || updRes.stdout || "")}`,
        );
      }
      syncedCount = keyNames.length;
    } else {
      throw new Error(
        "DigitalOcean secret sync requires DEPLOY_SSH_HOST (--target root@<droplet-ip>) or DO_APP_ID for App Platform.",
      );
    }
  } else if (cloud === "linode" || cloud === "hetzner" || cloud === "ssh") {
    if (!resolvedSshTarget) {
      throw new Error(
        `${cloud} secret sync requires --target <user@server-ip> or DEPLOY_SSH_HOST in agent.config.env.`,
      );
    }
    syncedCount = sealOverSsh(resolvedSshTarget);
  } else if (cloud === "docker") {
    const { masterKeyHex, envelopeJson } = preparePortableRawKeyVault(absRepo, secrets, opts);
    const vaultPath = resolveVaultFilePath(absRepo);
    if (!fs.existsSync(vaultPath)) {
      fs.mkdirSync(path.dirname(vaultPath), { recursive: true });
      fs.writeFileSync(vaultPath, envelopeJson, { encoding: "utf8", mode: 0o600 });
    }
    const dockerSecDir = path.join(resolveOutsideRepoKeyDir(opts), "docker-secrets", slug);
    fs.mkdirSync(dockerSecDir, { recursive: true, mode: 0o700 });
    const dockerKeyFile = path.join(dockerSecDir, "liftoff_vault_key");
    fs.writeFileSync(dockerKeyFile, `${masterKeyHex}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(dockerSecDir, 0o700);
      fs.chmodSync(dockerKeyFile, 0o600);
    } catch {
      // Windows fallback
    }
    const composeSecretsPath = path.join(absRepo, "docker-compose.secrets.yml");
    const normalizedKeyPath = dockerKeyFile.replace(/\\/g, "/");
    const composeContent = [
      "# Auto-generated by `liftoff vault sync -c docker` (zero plaintext .env files)",
      "services:",
      "  liftoff:",
      "    secrets:",
      "      - liftoff_vault_key",
      "    volumes:",
      "      - ./agent/secrets.vault.enc:/app/agent/secrets.vault.enc:ro",
      "secrets:",
      "  liftoff_vault_key:",
      `    file: "${normalizedKeyPath}"`,
      "",
    ].join("\n");
    fs.writeFileSync(composeSecretsPath, composeContent, { encoding: "utf8", mode: 0o600 });
    syncedCount = keyNames.length;
  } else if (cloud === "render") {
    const renderApiKey = (
      opts?.renderApiKey ??
      secrets.RENDER_API_KEY ??
      cfgVal("RENDER_API_KEY")
    ).trim();
    const renderServiceId = (opts?.renderServiceId ?? cfgVal("RENDER_SERVICE_ID")).trim();
    if (!renderApiKey || !renderServiceId) {
      throw new Error(
        "Render secret sync requires RENDER_SERVICE_ID in agent.config.env and RENDER_API_KEY (via 'liftoff vault set RENDER_API_KEY <key>').",
      );
    }
    if (!/^[A-Za-z0-9_-]+$/.test(renderServiceId)) {
      throw new Error(`Invalid RENDER_SERVICE_ID "${renderServiceId}".`);
    }
    registerRuntimeSecrets([renderApiKey]);
    for (const k of keyNames) {
      if (k === "RENDER_API_KEY") continue;
      const endpoint = `https://api.render.com/v1/services/${renderServiceId}/env-vars/${encodeURIComponent(k)}`;
      const bodyJson = JSON.stringify({ value: secrets[k]! });
      const curlCfg = [
        `header = "Authorization: Bearer ${escapeCurlQuoted(renderApiKey)}"`,
        'header = "Accept: application/json"',
        'header = "Content-Type: application/json"',
        `data-raw = "${escapeCurlQuoted(bodyJson)}"`,
      ].join("\n");
      const res = runExec("curl", ["-fsSL", "-X", "PUT", "-K", "-", endpoint], {
        cwd: absRepo,
        input: curlCfg,
        timeout: 20_000,
      });
      if (res.status !== 0) {
        throw new Error(
          `Render secret sync failed for ${k}: ${scrubSecrets(res.stderr || res.stdout || "")}`,
        );
      }
      syncedCount += 1;
    }
    if (syncedCount === 0 && keyNames.includes("RENDER_API_KEY")) {
      syncedCount = 1;
    }
  } else if (cloud === "railway") {
    const linked = readRailwayLinkedConfig(absRepo);
    const rwToken = (
      opts?.railwayToken ??
      secrets.RAILWAY_TOKEN ??
      secrets.RAILWAY_API_TOKEN ??
      cfgVal("RAILWAY_TOKEN") ??
      cfgVal("RAILWAY_API_TOKEN") ??
      linked.token ??
      ""
    ).trim();
    const rwProject = (
      opts?.railwayProjectId ??
      cfgVal("RAILWAY_PROJECT_ID") ??
      linked.projectId ??
      ""
    ).trim();
    const rwEnv = (
      opts?.railwayEnvironmentId ??
      cfgVal("RAILWAY_ENVIRONMENT_ID") ??
      linked.environmentId ??
      ""
    ).trim();
    const rwService = (
      opts?.railwayServiceId ??
      cfgVal("RAILWAY_SERVICE_ID") ??
      linked.serviceId ??
      ""
    ).trim();

    if (!rwToken || !rwProject || !rwEnv) {
      throw new Error(
        "Railway secret sync requires either 'railway login && railway link' (~/.railway/config.json) or RAILWAY_TOKEN + RAILWAY_PROJECT_ID + RAILWAY_ENVIRONMENT_ID.",
      );
    }
    registerRuntimeSecrets([rwToken]);
    const varsToPush: Record<string, string> = {};
    for (const k of keyNames) {
      if (k === "RAILWAY_TOKEN" || k === "RAILWAY_API_TOKEN") continue;
      varsToPush[k] = secrets[k]!;
    }
    const gqlPayload = JSON.stringify({
      query:
        "mutation UpsertLiftOffSecrets($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }",
      variables: {
        input: {
          projectId: rwProject,
          environmentId: rwEnv,
          ...(rwService ? { serviceId: rwService } : {}),
          variables: varsToPush,
        },
      },
    });
    const curlCfg = [
      `header = "Authorization: Bearer ${escapeCurlQuoted(rwToken)}"`,
      'header = "Accept: application/json"',
      'header = "Content-Type: application/json"',
      `data-raw = "${escapeCurlQuoted(gqlPayload)}"`,
    ].join("\n");
    const res = runExec(
      "curl",
      ["-fsSL", "-X", "POST", "-K", "-", "https://backboard.railway.com/graphql/v2"],
      { cwd: absRepo, input: curlCfg, timeout: 25_000 },
    );
    if (res.status !== 0 || /"errors"\s*:/.test(res.stdout)) {
      throw new Error(
        `Railway secret sync failed: ${scrubSecrets(res.stderr || res.stdout || "")}`,
      );
    }
    syncedCount = keyNames.length;
  }

  const localFiles = cloud === "docker";
  const simulated = !localFiles && opts?.execRunner !== undefined;
  const observation = localFiles ? "syncLocalFiles" : simulated ? "simulatedSync" : "syncCommand";
  recordControl(controlDataDir(absRepo, cfgMap.AGENT_DATA_DIR), observation, cloud);
  return {
    evidence: localFiles ? "local-files" : simulated ? "simulation" : "command-completed",
    simulatedCount: simulated ? syncedCount : 0,
    providerVerified: false,
    cloud,
    agentSlug: slug,
    freeForever: spec.free,
    mechanism: spec.label,
    keyNames,
    commandsPreview: spec.preview,
    executed: !simulated,
    syncedCount: simulated || localFiles ? 0 : syncedCount,
  };
}
