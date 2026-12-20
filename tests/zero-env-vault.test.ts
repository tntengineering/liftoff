import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveBotBridgeSecrets } from "../src/agent/bot-bridges.ts";
import { buildSubscriptionSafeEnv } from "../src/cli-runner/executor.ts";
import { loadConfig } from "../src/config.ts";
import { assertWorkspacePathConfined } from "../src/security/defense-layers.ts";
import { clearRegisteredSecretsForTests, scrubSecrets } from "../src/security/redact.ts";
import {
  getVaultSecret,
  inspectVaultStatus,
  loadUnlockedVaultSecrets,
  migratePlaintextEnvToVault,
  removeVaultSecret,
  resolveVaultFilePath,
  rotateVaultKey,
  setVaultSecrets,
  syncVaultToCloudProvider,
  withScopedVaultSecrets,
} from "../src/security/vault.ts";

describe("Zero-.env Cloud-Agnostic Encrypted Vault (src/security/vault.ts)", () => {
  it("encrypts secrets with AEAD AES-256-GCM, keeps master key outside repo, rejects tampering, and rotates keys", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-vault-test-"));
    const repoDir = path.join(tmpRoot, "repo");
    const keyDir = path.join(tmpRoot, "outside-keys");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "agent.config.env"), 'AGENT_SLUG="cf-growth-agent"\n', "utf8");

    try {
      const saved = setVaultSecrets(
        repoDir,
        {
          SLACK_READ_TOKEN: "xoxb-vault-secret-token-99887766",
          S3_SECRET_ACCESS_KEY: "r2_secret_access_key_abcdef1234567890",
          HUBSPOT_ACCESS_TOKEN: "pat-na1-hubspot-vault-token-123456",
        },
        { keyDir, preferKeychain: false },
      );

      assert.equal(saved.keySource, "outside-repo-keyfile");
      assert.equal(saved.totalKeys, 3);
      assert.ok(!fs.existsSync(path.join(repoDir, ".env")));
      assert.ok(!fs.existsSync(path.join(repoDir, ".secrets.env")));

      // Verify raw vault file on disk contains zero plaintext secret substrings
      const vaultPath = resolveVaultFilePath(repoDir);
      const rawVaultJson = fs.readFileSync(vaultPath, "utf8");
      assert.ok(!rawVaultJson.includes("xoxb-vault-secret-token-99887766"));
      assert.ok(!rawVaultJson.includes("r2_secret_access_key_abcdef1234567890"));

      // Verify master key lives outside repoDir with 0600 mode
      const keyFile = path.join(keyDir, "cf-growth-agent.key");
      assert.ok(fs.existsSync(keyFile));
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
        assert.equal(fs.statSync(vaultPath).mode & 0o777, 0o600);
      }

      // Unlock and verify decrypted values + automatic redaction registration
      const unlocked = loadUnlockedVaultSecrets(repoDir, { keyDir, preferKeychain: false });
      assert.equal(unlocked.SLACK_READ_TOKEN, "xoxb-vault-secret-token-99887766");
      assert.equal(
        getVaultSecret(repoDir, "HUBSPOT_ACCESS_TOKEN", { keyDir, preferKeychain: false }),
        "pat-na1-hubspot-vault-token-123456",
      );
      assert.ok(
        scrubSecrets("leaked xoxb-vault-secret-token-99887766").includes("[REDACTED"),
      );

      // Scoped host I/O injects into process.env ONLY inside callback and cleans up in finally
      assert.equal(process.env.HUBSPOT_ACCESS_TOKEN, undefined);
      await withScopedVaultSecrets(
        repoDir,
        async () => {
          assert.equal(process.env.HUBSPOT_ACCESS_TOKEN, "pat-na1-hubspot-vault-token-123456");
        },
        { keyDir, preferKeychain: false },
      );
      assert.equal(process.env.HUBSPOT_ACCESS_TOKEN, undefined);

      // Rotate 256-bit master key and confirm secrets decrypt cleanly under the new key
      const oldKeyHex = fs.readFileSync(keyFile, "utf8").trim();
      const rotated = rotateVaultKey(repoDir, { keyDir, preferKeychain: false });
      assert.equal(rotated.rotatedKeys, 3);
      const newKeyHex = fs.readFileSync(keyFile, "utf8").trim();
      assert.notEqual(newKeyHex, oldKeyHex);
      assert.equal(
        getVaultSecret(repoDir, "S3_SECRET_ACCESS_KEY", { keyDir, preferKeychain: false }),
        "r2_secret_access_key_abcdef1234567890",
      );

      // Remove a key
      const removed = removeVaultSecret(repoDir, "HUBSPOT_ACCESS_TOKEN", {
        keyDir,
        preferKeychain: false,
      });
      assert.equal(removed.removed, true);
      assert.equal(removed.remainingKeys, 2);

      // Tampering with AAD keyNames must fail GCM authentication (fail closed)
      const parsedEnv = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as { keyNames: string[] };
      parsedEnv.keyNames = ["TAMPERED_KEY", "S3_SECRET_ACCESS_KEY"];
      fs.writeFileSync(vaultPath, JSON.stringify(parsedEnv, null, 2), "utf8");
      const statusAfterTamper = inspectVaultStatus(repoDir, { keyDir, preferKeychain: false });
      assert.equal(statusAfterTamper.unlocked, false);
    } finally {
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("migrates & shreds plaintext .env / .secrets.env, supports systemd-creds & Cloudflare/AWS/GCP/Fly sync plans, and strips child CLI env", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-vault-migrate-"));
    const repoDir = path.join(tmpRoot, "repo");
    const keyDir = path.join(tmpRoot, "keys");
    const systemdDir = path.join(tmpRoot, "systemd-creds");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(systemdDir, { recursive: true });

    const prevKeyDir = process.env.LIFTOFF_KEY_DIR;
    process.env.LIFTOFF_KEY_DIR = keyDir;

    try {
      fs.writeFileSync(
        path.join(repoDir, ".env"),
        'AGENT_SLUG="cloudflare-desk"\nUI_ENABLED="true"\nUI_AUTH_TOKEN="tok_super_secret_ui_auth_12345678"\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(repoDir, ".secrets.env"),
        'REPLY_WEBHOOK_SECRET="whsec_reply_bridge_secret_987654"\nCLOUDFLARE_API_TOKEN="cf_tok_1234567890abcdefghij"\n',
        "utf8",
      );

      const migrated = migratePlaintextEnvToVault(repoDir, {
        keyDir,
        preferKeychain: false,
        shredPlaintext: true,
      });

      assert.deepEqual(migrated.movedConfigKeys, ["AGENT_SLUG", "UI_ENABLED"]);
      assert.deepEqual(migrated.migratedSecretKeys, [
        "CLOUDFLARE_API_TOKEN",
        "REPLY_WEBHOOK_SECRET",
        "UI_AUTH_TOKEN",
      ]);
      assert.deepEqual(migrated.shreddedFiles.sort(), [".env", ".secrets.env"]);
      assert.ok(!fs.existsSync(path.join(repoDir, ".env")));
      assert.ok(!fs.existsSync(path.join(repoDir, ".secrets.env")));

      // Verify loadConfig & resolveBotBridgeSecrets read from encrypted vault with zero .env files on disk
      const cfg = loadConfig({ AGENT_REPO_DIR: repoDir });
      assert.equal(cfg.slug, "cloudflare-desk");
      assert.equal(cfg.ui.authToken, "tok_super_secret_ui_auth_12345678");
      const bridgeSecrets = resolveBotBridgeSecrets("claude-duet", repoDir, {});
      assert.ok(bridgeSecrets.includes("whsec_reply_bridge_secret_987654"));

      // Verify systemd-creds ($CREDENTIALS_DIRECTORY) non-swappable ramfs secret loading
      fs.writeFileSync(path.join(systemdDir, "LINEAR_API_KEY"), "lin_api_systemd_ramfs_secret\n", "utf8");
      const withSystemd = loadUnlockedVaultSecrets(repoDir, {
        keyDir,
        preferKeychain: false,
        systemdCredsDir: systemdDir,
      });
      assert.equal(withSystemd.LINEAR_API_KEY, "lin_api_systemd_ramfs_secret");

      // Verify multi-cloud $0 sync plans across Cloudflare, AWS, GCP, Azure, Fly, and Docker
      for (const cloud of ["cloudflare", "aws", "gcp", "azure", "fly", "docker"] as const) {
        const plan = syncVaultToCloudProvider(repoDir, cloud, {
          keyDir,
          preferKeychain: false,
          dryRun: true,
        });
        assert.equal(plan.cloud, cloud);
        assert.equal(plan.freeForever, true);
        assert.equal(plan.keyNames.length, 3);
        assert.ok(plan.commandsPreview.length >= 1);
      }

      // Verify child AI CLI environment strips vault keys, cloud tokens, and SaaS OAuth secrets
      const childEnv = buildSubscriptionSafeEnv({
        PATH: "/usr/bin:/bin",
        CLAUDE_CODE_OAUTH_TOKEN: "claude-sub-oauth-ok",
        LIFTOFF_VAULT_KEY: crypto.randomBytes(32).toString("hex"),
        CREDENTIALS_DIRECTORY: systemdDir,
        HUBSPOT_ACCESS_TOKEN: "pat-na1-secret",
        SLACK_READ_TOKEN: "xoxb-secret",
        CLOUDFLARE_API_TOKEN: "cf-secret",
        UI_AUTH_TOKEN: "ui-secret",
      });
      assert.equal(childEnv.CLAUDE_CODE_OAUTH_TOKEN, "claude-sub-oauth-ok");
      assert.equal(childEnv.LIFTOFF_VAULT_KEY, undefined);
      assert.equal(childEnv.CREDENTIALS_DIRECTORY, undefined);
      assert.equal(childEnv.HUBSPOT_ACCESS_TOKEN, undefined);
      assert.equal(childEnv.SLACK_READ_TOKEN, undefined);
      assert.equal(childEnv.CLOUDFLARE_API_TOKEN, undefined);
      assert.equal(childEnv.UI_AUTH_TOKEN, undefined);

      // Verify workspace path confinement blocks writes to secrets.vault.enc
      const wsDir = path.join(repoDir, "agent", "workspace");
      fs.mkdirSync(wsDir, { recursive: true });
      assert.throws(() => assertWorkspacePathConfined(wsDir, "secrets.vault.enc"), /control-plane/i);
    } finally {
      if (prevKeyDir === undefined) delete process.env.LIFTOFF_KEY_DIR;
      else process.env.LIFTOFF_KEY_DIR = prevKeyDir;
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
