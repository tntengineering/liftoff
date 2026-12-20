import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  cloud: CloudVaultTarget;
  agentSlug: string;
  freeForever: boolean;
  mechanism: string;
  keyNames: string[];
  commandsPreview: string[];
  executed: boolean;
  syncedCount: number;
}

export interface VaultOptions {
  keyDir?: string;
  masterKeyHex?: string;
  passphrase?: string;
  preferKeychain?: boolean;
  dockerSecretsDir?: string;
  systemdCredsDir?: string;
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
  "HOST_PROVIDER",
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
  const envSlug = (process.env.AGENT_SLUG ?? "").trim();
  if (envSlug) {
    return envSlug.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 63) || "my-agent";
  }
  const cfgPath = path.join(repoDir, "agent.config.env");
  if (fs.existsSync(cfgPath)) {
    const map = parseSimpleEnvLines(fs.readFileSync(cfgPath, "utf8"));
    const fromCfg = (map.AGENT_SLUG ?? "").trim();
    if (fromCfg) {
      return fromCfg.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 63) || "my-agent";
    }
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
  const { envelope } = encryptVaultPayload(secrets, repoDir, opts);
  fs.writeFileSync(vaultPath, `${JSON.stringify(envelope, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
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
      if (relName === ".env" && NON_SECRET_CONFIG_KEYS.has(k)) {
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
      ([k, v]) => Boolean(v.trim()) && !NON_SECRET_CONFIG_KEYS.has(k),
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

function normalizeCloudVaultTarget(raw: string): CloudVaultTarget {
  const clean = raw.trim().toLowerCase();
  const aliases: Record<string, CloudVaultTarget> = {
    cf: "cloudflare",
    workers: "cloudflare",
    r2: "cloudflare",
    lightsail: "aws",
    ssm: "aws",
    gce: "gcp",
    "cloud-run": "gcp",
    do: "digitalocean",
    akamai: "linode",
    oci: "ssh",
    oracle: "ssh",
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

/**
 * Syncs unlocked vault secrets directly into the chosen cloud platform's $0 native encrypted
 * secret store (Cloudflare Wrangler KMS Secrets, AWS SSM Parameter Store Standard SecureString,
 * Google Secret Manager, Fly Secrets, Linux `systemd-creds`, or Docker `/run/secrets`) with
 * zero plaintext `.env` files created on disk or in remote containers.
 */
export function syncVaultToCloudProvider(
  repoDir: string,
  cloudRaw: string,
  opts?: VaultOptions & { dryRun?: boolean; sshTarget?: string },
): CloudSecretSyncPlan {
  const absRepo = path.resolve(repoDir);
  const cloud = normalizeCloudVaultTarget(cloudRaw);
  const slug = resolveAgentSlugForVault(absRepo);
  const dryRun = Boolean(opts?.dryRun);
  const secrets = loadUnlockedVaultSecrets(absRepo, opts);
  const keyNames = Object.keys(secrets).sort();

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
      label: "AWS Systems Manager Parameter Store Standard SecureString (AWS KMS encrypted, $0.00/mo forever)",
      preview: keyNames.length
        ? keyNames.map(
            (k) =>
              `aws ssm put-parameter --name "/liftoff/${slug}/${k}" --type SecureString --tier Standard --overwrite`,
          )
        : [`aws ssm put-parameter --name "/liftoff/${slug}/<KEY>" --type SecureString --tier Standard --overwrite`],
    },
    gcp: {
      free: true,
      label: "Google Secret Manager + RAM tmpfs /run/<slug> ($0.00/mo free tier: 6 versions + 10k ops/mo)",
      preview: keyNames.length
        ? keyNames.map((k) => `gcloud secrets versions add "${slug}-${k.toLowerCase().replace(/_/g, "-")}" --data-file=-`)
        : [`gcloud secrets versions add "${slug}-<secret>" --data-file=-`],
    },
    azure: {
      free: true,
      label: "Ubuntu 24.04 systemd-creds TPM2/host-encrypted /etc/credstore.encrypted ($0.00/mo on Standard_B1s)",
      preview: [
        "systemd-creds encrypt --with-key=auto - /etc/credstore.encrypted/liftoff-vault-key.cred",
      ],
    },
    fly: {
      free: true,
      label: "Fly.io Encrypted App Secrets Vault (fly secrets import over stdin, $0.00/mo)",
      preview: ["fly secrets import < <vault-stdin>"],
    },
    digitalocean: {
      free: true,
      label: "DigitalOcean App Platform SECRET envs or Droplet systemd-creds encrypted store ($0.00 secret storage)",
      preview: [
        "ssh <droplet> 'systemd-creds encrypt --with-key=auto - /etc/credstore.encrypted/liftoff-vault-key.cred'",
      ],
    },
    linode: {
      free: true,
      label: "Linode Ubuntu 24.04 systemd-creds encrypted credential store ($0.00 secret storage)",
      preview: [
        "ssh <linode> 'systemd-creds encrypt --with-key=auto - /etc/credstore.encrypted/liftoff-vault-key.cred'",
      ],
    },
    hetzner: {
      free: true,
      label: "Hetzner Ubuntu 24.04 systemd-creds encrypted credential store ($0.00 secret storage)",
      preview: [
        "ssh <hetzner> 'systemd-creds encrypt --with-key=auto - /etc/credstore.encrypted/liftoff-vault-key.cred'",
      ],
    },
    ssh: {
      free: true,
      label: "Linux systemd-creds kernel ramfs ($CREDENTIALS_DIRECTORY, non-swappable, $0.00)",
      preview: [
        `ssh ${opts?.sshTarget || "ubuntu@<vm-ip>"} 'sudo systemd-creds encrypt --with-key=auto - /etc/credstore.encrypted/liftoff-vault-key.cred'`,
      ],
    },
    docker: {
      free: true,
      label: "Docker Compose /run/secrets file mount + AES-256-GCM agent/secrets.vault.enc ($0.00)",
      preview: [
        "Mount ~/.config/liftoff/keys/<slug>.key at /run/secrets/liftoff_vault_key:ro (zero .env files)",
      ],
    },
    render: {
      free: true,
      label: "Render Secret Environment Binding (LIFTOFF_VAULT_KEY unlocking agent/secrets.vault.enc, $0.00)",
      preview: [
        "Set single LIFTOFF_VAULT_KEY secret in Render Dashboard; agent/secrets.vault.enc unlocks in memory",
      ],
    },
    railway: {
      free: true,
      label: "Railway Sealed Variables (LIFTOFF_VAULT_KEY unlocking agent/secrets.vault.enc, $0.00)",
      preview: [
        "railway variables --set LIFTOFF_VAULT_KEY=<64-hex> (unlocks agent/secrets.vault.enc in memory)",
      ],
    },
  };

  const spec = mechanisms[cloud];
  if (dryRun || keyNames.length === 0) {
    return {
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

  let syncedCount = 0;
  if (cloud === "cloudflare") {
    const wranglerArgs = ["--yes", "wrangler", "secret", "bulk"];
    const containersToml = path.join(absRepo, "wrangler.containers.toml");
    if (fs.existsSync(containersToml)) {
      wranglerArgs.push("--config", containersToml);
    }
    const res = spawnSync("npx", wranglerArgs, {
      cwd: absRepo,
      input: JSON.stringify(secrets),
      encoding: "utf8",
      timeout: 45_000,
    });
    if (res.status !== 0) {
      throw new Error(
        `Cloudflare wrangler secret bulk failed: ${scrubSecrets(res.stderr || res.stdout || "unknown error")}`,
      );
    }
    syncedCount = keyNames.length;
  } else if (cloud === "aws") {
    for (const k of keyNames) {
      const paramName = `/liftoff/${slug}/${k}`;
      const res = spawnSync(
        "aws",
        [
          "ssm",
          "put-parameter",
          "--name",
          paramName,
          "--value",
          secrets[k]!,
          "--type",
          "SecureString",
          "--tier",
          "Standard",
          "--overwrite",
        ],
        { encoding: "utf8", timeout: 20_000 },
      );
      if (res.status !== 0) {
        throw new Error(
          `AWS SSM SecureString upload failed for ${k}: ${scrubSecrets(res.stderr || res.stdout || "")}`,
        );
      }
      syncedCount += 1;
    }
  } else if (cloud === "gcp") {
    for (const k of keyNames) {
      const secretId = `${slug}-${k.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      spawnSync(
        "gcloud",
        ["secrets", "create", secretId, "--replication-policy=automatic", "--quiet"],
        { encoding: "utf8", timeout: 15_000 },
      );
      const addRes = spawnSync(
        "gcloud",
        ["secrets", "versions", "add", secretId, "--data-file=-", "--quiet"],
        { input: secrets[k]!, encoding: "utf8", timeout: 20_000 },
      );
      if (addRes.status !== 0) {
        throw new Error(
          `GCP Secret Manager upload failed for ${k}: ${scrubSecrets(addRes.stderr || addRes.stdout || "")}`,
        );
      }
      syncedCount += 1;
    }
  } else if (cloud === "fly") {
    const kvBody = keyNames.map((k) => `${k}=${secrets[k]!.replace(/\r?\n/g, "")}`).join("\n");
    const res = spawnSync("fly", ["secrets", "import"], {
      cwd: absRepo,
      input: kvBody,
      encoding: "utf8",
      timeout: 30_000,
    });
    if (res.status !== 0) {
      throw new Error(
        `Fly secrets import failed: ${scrubSecrets(res.stderr || res.stdout || "")}`,
      );
    }
    syncedCount = keyNames.length;
  } else {
    return {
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

  return {
    cloud,
    agentSlug: slug,
    freeForever: spec.free,
    mechanism: spec.label,
    keyNames,
    commandsPreview: spec.preview,
    executed: true,
    syncedCount,
  };
}
