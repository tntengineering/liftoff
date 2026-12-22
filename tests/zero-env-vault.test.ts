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
import { controlEvidence, withRunnerEvidence } from "../src/security/control-evidence.ts";
import { storeCloudRuntimeSecret } from "../src/onboarding/cloud-ops.ts";
import {
  type CloudSecretSyncPlan,
  type CloudSyncExecRunner,
  detectConfiguredCloudVaultTarget,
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
      const unlocked = withRunnerEvidence(path.join(repoDir, ".agent-data"), () =>
        loadUnlockedVaultSecrets(repoDir, { keyDir, preferKeychain: false }),
      );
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
      const receipts = controlEvidence(path.join(repoDir, ".agent-data"));
      const sources = new Map(receipts.observations.map(row => [row.control, row.value]));
      assert.equal(sources.get("vaultUnlock"), "outside-repo-keyfile");
      assert.equal(sources.get("vaultWrite"), "outside-repo-keyfile");
      assert.equal(sources.get("vaultKeyRotation"), rotated.keySource);
      assert.equal(sources.get("vaultRemoval"), rotated.keySource);
      assert.ok(!JSON.stringify(receipts).includes("HUBSPOT_ACCESS_TOKEN"));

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
    const prevSlug = process.env.AGENT_SLUG;
    const prevUi = process.env.UI_ENABLED;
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
        assert.equal(plan.evidence, "preview");
        assert.equal(plan.providerVerified, false);
        assert.equal(plan.syncedCount, 0);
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
      if (prevSlug === undefined) delete process.env.AGENT_SLUG;
      else process.env.AGENT_SLUG = prevSlug;
      if (prevUi === undefined) delete process.env.UI_ENABLED;
      else process.env.UI_ENABLED = prevUi;
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("simulates cloud sync commands with an injected runner and writes Docker files locally", () => {
    function assertSimulated(plan: CloudSecretSyncPlan) {
      assert.equal(plan.evidence, "simulation");
      assert.equal(plan.providerVerified, false);
      assert.equal(plan.executed, false);
      assert.equal(plan.syncedCount, 0);
      assert.equal(plan.simulatedCount, plan.keyNames.length);
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-any-cloud-secrets-"));
    const repoDir = path.join(tmpRoot, "repo");
    const keyDir = path.join(tmpRoot, "keys");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "agent.config.env"), 'AGENT_SLUG="omni-agent"\n', "utf8");

    const secretA = "xoxb-omni-secret-alpha-987654321";
    const secretB = "whsec-omni-secret-bravo-123456789";
    const renderKey = "rnd_api_key_secret_token_99887766";
    const railwayKey = "rw_api_key_secret_token_55443322";

    try {
      setVaultSecrets(
        repoDir,
        {
          SLACK_READ_TOKEN: secretA,
          REPLY_WEBHOOK_SECRET: secretB,
        },
        { keyDir, preferKeychain: false },
      );
      const masterHex = fs.readFileSync(path.join(keyDir, "omni-agent.key"), "utf8").trim();

      const recordedCalls: Array<{ cmd: string; args: string[]; input: string }> = [];
      const mockExec: CloudSyncExecRunner = (cmd, args, execOpts) => {
        recordedCalls.push({ cmd, args: [...args], input: execOpts.input ?? "" });
        if (cmd === "doctl" && args[1] === "spec" && args[2] === "get") {
          return {
            status: 0,
            stdout: JSON.stringify({ name: "omni-agent", envs: [{ key: "PORT", value: "8080" }] }),
            stderr: "",
          };
        }
        return { status: 0, stdout: '{"data":{"variableCollectionUpsert":true}}', stderr: "" };
      };

      const assertZeroSecretsInArgv = () => {
        for (const call of recordedCalls) {
          const joinedArgs = call.args.join(" ");
          assert.ok(!joinedArgs.includes(secretA), `Secret A leaked into argv of ${call.cmd}`);
          assert.ok(!joinedArgs.includes(secretB), `Secret B leaked into argv of ${call.cmd}`);
          assert.ok(!joinedArgs.includes(renderKey), `Render API key leaked into argv of ${call.cmd}`);
          assert.ok(!joinedArgs.includes(railwayKey), `Railway token leaked into argv of ${call.cmd}`);
          assert.ok(!joinedArgs.includes(masterHex), `Vault master key leaked into argv of ${call.cmd}`);
        }
      };

      // 1. Cloudflare Workers/Containers KMS bulk secret upload over stdin
      const cfSync = syncVaultToCloudProvider(repoDir, "cloudflare", {
        keyDir,
        preferKeychain: false,
        execRunner: mockExec,
      });
      assertSimulated(cfSync);
      assert.ok(recordedCalls.some((c) => c.cmd === "npx" && c.input.includes(secretA)));

      // 2. AWS SSM Parameter Store Standard SecureString over --cli-input-json stdin
      const awsSync = syncVaultToCloudProvider(repoDir, "aws", {
        keyDir,
        preferKeychain: false,
        awsRegion: "us-east-1",
        execRunner: mockExec,
      });
      assertSimulated(awsSync);
      assert.ok(
        recordedCalls.some(
          (c) =>
            c.cmd === "aws" &&
            c.args.includes("file:///dev/stdin") &&
            c.input.includes("/liftoff/omni-agent/SLACK_READ_TOKEN"),
        ),
      );

      // 3. Google Cloud Secret Manager + GCP_RUNTIME_SECRETS update
      const gcpSync = syncVaultToCloudProvider(repoDir, "gcp", {
        keyDir,
        preferKeychain: false,
        gcpProjectId: "acme-cloud-123",
        execRunner: mockExec,
      });
      assertSimulated(gcpSync);
      assert.match(
        fs.readFileSync(path.join(repoDir, "agent.config.env"), "utf8"),
        /GCP_RUNTIME_SECRETS=".*SLACK_READ_TOKEN:omni-agent-slack-read-token/,
      );

      // 4a. Microsoft Azure Ubuntu 24.04 systemd-creds over SSH stdin ($0 mode)
      const azSshSync = syncVaultToCloudProvider(repoDir, "azure", {
        keyDir,
        preferKeychain: false,
        sshTarget: "azureuser@203.0.113.20",
        execRunner: mockExec,
      });
      assertSimulated(azSshSync);
      assert.equal(azSshSync.freeForever, true);

      // 4b. Microsoft Azure Key Vault over stdin (--vault-name mode)
      const azKvSync = syncVaultToCloudProvider(repoDir, "azure", {
        keyDir,
        preferKeychain: false,
        vaultName: "omni-kv",
        execRunner: mockExec,
      });
      assertSimulated(azKvSync);
      assert.match(
        fs.readFileSync(path.join(repoDir, "agent.config.env"), "utf8"),
        /AZURE_RUNTIME_SECRETS=".*SLACK_READ_TOKEN:omni-agent-slack-read-token/,
      );

      // 5a. DigitalOcean Droplet SSH systemd-creds
      const doSshSync = syncVaultToCloudProvider(repoDir, "digitalocean", {
        keyDir,
        preferKeychain: false,
        sshTarget: "root@203.0.113.30",
        execRunner: mockExec,
      });
      assertSimulated(doSshSync);

      // 5b. DigitalOcean App Platform KMS SECRET spec update over stdin
      const doAppSync = syncVaultToCloudProvider(repoDir, "digitalocean", {
        keyDir,
        preferKeychain: false,
        doAppId: "app-do-9988",
        execRunner: mockExec,
      });
      assertSimulated(doAppSync);
      assert.ok(
        recordedCalls.some(
          (c) =>
            c.cmd === "doctl" &&
            c.args.includes("update") &&
            c.input.includes('"type":"SECRET"') &&
            c.input.includes(masterHex),
        ),
      );

      // 6, 7, 8. Linode, Hetzner, and Oracle/SSH systemd-creds sealing
      for (const sshCloud of ["linode", "hetzner", "ssh"] as const) {
        const res = syncVaultToCloudProvider(repoDir, sshCloud, {
          keyDir,
          preferKeychain: false,
          sshTarget: "ubuntu@203.0.113.44",
          execRunner: mockExec,
        });
        assertSimulated(res);
      }

      // 9. Fly.io Encrypted App Secrets over stdin
      const flySync = syncVaultToCloudProvider(repoDir, "fly", {
        keyDir,
        preferKeychain: false,
        flyApp: "omni-fly-app",
        execRunner: mockExec,
      });
      assertSimulated(flySync);

      // 10. Docker Compose /run/secrets file mount + docker-compose.secrets.yml
      const dockerSync = syncVaultToCloudProvider(repoDir, "docker", {
        keyDir,
        preferKeychain: false,
        execRunner: mockExec,
      });
      assert.equal(dockerSync.evidence, "local-files");
      assert.equal(dockerSync.providerVerified, false);
      assert.equal(dockerSync.syncedCount, 0);
      assert.equal(dockerSync.executed, true);
      const composeSecrets = fs.readFileSync(path.join(repoDir, "docker-compose.secrets.yml"), "utf8");
      assert.ok(composeSecrets.includes("liftoff_vault_key"));
      assert.ok(!composeSecrets.includes(masterHex));
      assert.ok(fs.existsSync(path.join(keyDir, "docker-secrets", "omni-agent", "liftoff_vault_key")));

      // 11. Render REST API over curl -K - stdin
      const renderSync = syncVaultToCloudProvider(repoDir, "render", {
        keyDir,
        preferKeychain: false,
        renderApiKey: renderKey,
        renderServiceId: "srv-render123",
        execRunner: mockExec,
      });
      assertSimulated(renderSync);

      // 12. Railway GraphQL v2 over curl -K - stdin
      const railwaySync = syncVaultToCloudProvider(repoDir, "railway", {
        keyDir,
        preferKeychain: false,
        railwayToken: railwayKey,
        railwayProjectId: "proj-rw-1",
        railwayEnvironmentId: "env-rw-prod",
        execRunner: mockExec,
      });
      assertSimulated(railwaySync);

      // Verify zero secrets ever leaked into any process argv across all 12 clouds!
      assertZeroSecretsInArgv();

      // Verify storeCloudRuntimeSecret works on non-GCP clouds (e.g. Cloudflare & AWS) with zero GCP_PROJECT_ID!
      const nonGcpRepo = path.join(tmpRoot, "cf-only-repo");
      fs.mkdirSync(nonGcpRepo, { recursive: true });
      fs.writeFileSync(
        path.join(nonGcpRepo, "agent.config.env"),
        'AGENT_SLUG="cf-only"\nHOST_PROVIDER="cloudflare"\n',
        "utf8",
      );
      assert.equal(detectConfiguredCloudVaultTarget(nonGcpRepo), "cloudflare");
      const msg = storeCloudRuntimeSecret(nonGcpRepo, "LINEAR_API_KEY", "lin_api_cf_secret_776655", {
        keyDir,
        preferKeychain: false,
        execRunner: mockExec,
      });
      assert.ok(msg.includes("Simulated a sync to cloudflare"));
      const evidence = controlEvidence(path.join(nonGcpRepo, ".agent-data"));
      assert.equal(evidence.observations.find(row => row.control === "simulatedSync")?.value, "cloudflare");
      assert.equal(evidence.observations.find(row => row.control === "simulatedSync")?.source, "simulation");
      assert.equal(evidence.observations.find(row => row.control === "syncCommand")?.status, "unobserved");
      assert.equal(
        getVaultSecret(nonGcpRepo, "LINEAR_API_KEY", { keyDir, preferKeychain: false }),
        "lin_api_cf_secret_776655",
      );
    } finally {
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
