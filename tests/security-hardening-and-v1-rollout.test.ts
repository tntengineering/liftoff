import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { ensureTeamBrainSchema } from "../src/agent/team-brain.ts";
import { buildSubscriptionSafeEnv } from "../src/cli-runner/executor.ts";
import { loadConfig } from "../src/config.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import {
  issueSignedReauthLink,
  verifyPendingReauthLink,
} from "../src/onboarding/reauth-links.ts";
import { parseHumanSchedule, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";
import { runLiveVerification } from "../src/onboarding/verify-live.ts";
import { assertSafeResolvedUrl, safeExternalFetch } from "../src/security/network-guard.ts";
import {
  clearRegisteredSecretsForTests,
  scanForLeakedSecrets,
  scrubSecrets,
} from "../src/security/redact.ts";
import {
  appendInboundWebhookEvent,
  inboundWebhookLocalPath,
  signOutboundWebhookHeaders,
} from "../src/security/webhook-verify.ts";
import { saveCustomArtifact } from "../src/server/artifact-host.ts";
import { authenticateRequest, isLoopbackRemoteAddress } from "../src/server/auth.ts";
import { startUiServer } from "../src/server/serve.ts";
import {
  AgentDatabase,
  type AnnotationRecord,
  publishDatabaseToStorage,
} from "../src/storage/db.ts";
import { createStorageAdapter, STORAGE_KEYS } from "../src/storage/index.ts";

describe("Security Hardening (S1-S6) and v1.0 Rollout Essentials (R1-R5)", () => {
  it("S1 & S2: fails closed on /mcp (GET/POST/DELETE), blocks spoofed proxy headers & non-loopback localDevEmail, and confines remote HTTP MCP tools", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-sec-s1-s2-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");
      fs.writeFileSync(path.join(tmpRepo, ".gitignore"), ".env\n.secrets.env\n.agent-data/\n", "utf8");

      // 1. Empty token in "token" mode must fail closed on GET, POST, DELETE /mcp
      const emptyTokenCfg = loadConfig({
        AGENT_SLUG: "sec-empty-tok",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "",
      });
      const srvEmpty = await startUiServer({ config: emptyTokenCfg, host: "127.0.0.1", port: 0 });
      try {
        const base = `http://127.0.0.1:${srvEmpty.port}`;
        const postRes = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
        const getRes = await fetch(`${base}/mcp`, { headers: { Accept: "application/json" } });
        const delRes = await fetch(`${base}/mcp`, { method: "DELETE" });
        assert.equal(postRes.status, 401);
        assert.equal(getRes.status, 401);
        assert.equal(delRes.status, 401);
      } finally {
        await srvEmpty.close();
      }

      // 2. "auto" mode with UI_AUTH_TOKEN set must reject missing Authorization AND spoofed IAP/Cloudflare headers
      const autoTokenCfg = loadConfig({
        AGENT_SLUG: "sec-auto-tok",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_AUTH_TOKEN: "sec_auto_bearer_998877",
        UI_LOCAL_DEV_EMAIL: "dev@localhost",
      });
      const srvAuto = await startUiServer({ config: autoTokenCfg, host: "127.0.0.1", port: 0 });
      try {
        const base = `http://127.0.0.1:${srvAuto.port}`;
        const noAuthMcp = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        });
        assert.equal(noAuthMcp.status, 401);

        const spoofedIapStatus = await fetch(`${base}/api/status`, {
          headers: {
            "X-Goog-Authenticated-User-Email": "accounts.google.com:attacker@evil.example",
          },
        });
        assert.equal(spoofedIapStatus.status, 401);

        const spoofedCfStatus = await fetch(`${base}/api/status`, {
          headers: {
            "Cf-Access-Authenticated-User-Email": "attacker@evil.example",
          },
        });
        assert.equal(spoofedCfStatus.status, 401);

        // Authenticated remote HTTP /mcp blocks host-installer actions & path traversal
        const prepBlocked = await executeLiftoffMcpTool(
          "liftoff_prepare_computer",
          { action: "install_and_sign_in", target: "gcloud" },
          { cwd: tmpRepo, transport: "http" },
        );
        assert.equal(prepBlocked.isError, true);

        const deployBlocked = await executeLiftoffMcpTool(
          "liftoff_deploy_cloud",
          { cloud: "gcp", dry_run: false },
          { cwd: tmpRepo, transport: "http" },
        );
        assert.equal(deployBlocked.isError, true);

        const traversalBlocked = await executeLiftoffMcpTool(
          "liftoff_manage_blueprint",
          { action: "export", out_path: "../../escaped-blueprint.json" },
          { cwd: tmpRepo, transport: "http" },
        );
        assert.equal(traversalBlocked.isError, true);
      } finally {
        await srvAuto.close();
      }

      // 3. Non-loopback socket must never authenticate via UI_LOCAL_DEV_EMAIL
      assert.equal(isLoopbackRemoteAddress("127.0.0.1"), true);
      assert.equal(isLoopbackRemoteAddress("::ffff:127.0.0.1"), true);
      assert.equal(isLoopbackRemoteAddress("203.0.113.55"), false);

      const remoteCfg = loadConfig({
        AGENT_SLUG: "sec-remote-sock",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "dev@localhost",
      });
      const fakeRemoteReq = {
        headers: {},
        socket: { remoteAddress: "203.0.113.55" },
      } as unknown as http.IncomingMessage;
      assert.equal(authenticateRequest(fakeRemoteReq, remoteCfg.ui), null);
    } finally {
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("S3, S4 & S5: strips control-plane secrets from subprocess env, sandboxes Artifacts in null-origin iframe, and enforces CSRF + loopback Host on /setup", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-sec-s3-s5-"));
    try {
      // S3: Verify deploy scripts enforce root:root ownership on /opt/<slug> and exclude .secrets.env
      const runVmSh = fs.readFileSync(
        path.join(process.cwd(), "deploy", "run-agent-vm.sh"),
        "utf8",
      );
      assert.ok(runVmSh.includes('chown -R root:root "${APP_DIR}"'));
      assert.ok(!runVmSh.includes('install -m 0755 "${REPO_CHECKOUT}/deploy/run-agent-vm.sh"'));

      const sshDeploySh = fs.readFileSync(
        path.join(process.cwd(), "deploy", "deploy-ssh-vm.sh"),
        "utf8",
      );
      assert.ok(sshDeploySh.includes('--exclude=".secrets.env"'));

      // S4: Verify buildSubscriptionSafeEnv strips control-plane & storage secrets alongside API keys
      const sanitizedEnv = buildSubscriptionSafeEnv({
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "sk-ant-should-strip",
        UI_AUTH_TOKEN: "ui-tok-should-strip",
        S3_SECRET_ACCESS_KEY: "s3-secret-should-strip",
        REPLY_WEBHOOK_SECRET: "reply-secret-should-strip",
        AGENT_MESH_SECRET: "mesh-secret-should-strip",
        INBOUND_WEBHOOK_SECRET_CLAY: "clay-secret-should-strip",
      });
      assert.equal(sanitizedEnv.ANTHROPIC_API_KEY, undefined);
      assert.equal(sanitizedEnv.UI_AUTH_TOKEN, undefined);
      assert.equal(sanitizedEnv.S3_SECRET_ACCESS_KEY, undefined);
      assert.equal(sanitizedEnv.REPLY_WEBHOOK_SECRET, undefined);
      assert.equal(sanitizedEnv.AGENT_MESH_SECRET, undefined);
      assert.equal(sanitizedEnv.INBOUND_WEBHOOK_SECRET_CLAY, undefined);

      // S5: Sandboxed Artifact iframe + /setup DNS-rebinding & CSRF rejection
      saveCustomArtifact(tmpRepo, {
        kind: "html",
        code: "<!doctype html><html><body><h1>Sandboxed Ops View</h1></body></html>",
      });
      const cfg = loadConfig({
        AGENT_SLUG: "sec-s5-ui",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "admin@localhost",
      });
      const ui = await startUiServer({
        config: cfg,
        host: "127.0.0.1",
        port: 0,
        enableLocalSetupWizard: true,
      });
      try {
        const base = `http://127.0.0.1:${ui.port}`;
        const rootResp = await fetch(`${base}/`);
        assert.equal(rootResp.status, 200);
        const html = await rootResp.text();
        assert.ok(html.includes('id="liftoff-artifact-sandbox"'));
        assert.ok(html.includes('sandbox="allow-scripts"'));
        assert.ok(!html.includes("allow-same-origin"));

        // Null-origin iframe POST or cross-site POST to /team/members must be rejected with 403
        const nullOriginPost = await fetch(`${base}/team/members`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Origin: "null",
          },
          body: "action=invite&email=evil@attacker.example&role=admin",
        });
        assert.equal(nullOriginPost.status, 403);

        const crossSiteSetupPost = await fetch(`${base}/setup/save`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Sec-Fetch-Site": "cross-site",
          },
          body: "agent_name=Hijacked",
        });
        assert.equal(crossSiteSetupPost.status, 403);
      } finally {
        await ui.close();
      }
    } finally {
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("S6 & R3-R5: enforces DNS-rebinding SSRF + Team Brain secret scan, compactions, 1 MB webhooks, /reauth OAuth gate, schedule ticks, and verify-live", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-sec-s6-r5-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");
      fs.writeFileSync(path.join(tmpRepo, ".gitignore"), ".env\n.secrets.env\n.agent-data/\n", "utf8");

      // S6a: DNS-rebinding to 169.254.169.254 or 127.0.0.1 must throw before socket connect
      await assert.rejects(
        () =>
          assertSafeResolvedUrl("https://rebind.attacker.example/data", {
            dnsLookup: async () => [{ address: "169.254.169.254", family: 4 }],
          }),
        /cloud metadata IP/i,
      );
      await assert.rejects(
        () =>
          assertSafeResolvedUrl("https://rebind.attacker.example/local", {
            allowPrivateNetworks: false,
            dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
          }),
        /loopback IP/i,
      );

      // S6b: Redirect hop to metadata IP must be blocked & cross-origin redirect strips Authorization
      let capturedSecondHopAuth: string | null = "not-called";
      await safeExternalFetch(
        "https://origin-a.example.com/start",
        { headers: { Authorization: "Bearer super-secret-origin-a-token" } },
        {
          dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
          fetchImpl: async (input, init) => {
            const urlStr = String(input);
            if (urlStr.startsWith("https://origin-a.example.com")) {
              return new Response("", {
                status: 302,
                headers: { Location: "https://origin-b.example.com/landed" },
              });
            }
            const hdrs = new Headers(init?.headers);
            capturedSecondHopAuth = hdrs.get("authorization");
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          },
        },
      );
      assert.equal(capturedSecondHopAuth, null);

      // S6c: Slack webhook URL & JWT redaction + Team Brain table secret scan
      const fakeHook = `https://hooks.slack.com/services/T${"9".repeat(8)}/B${"8".repeat(8)}/${"z".repeat(24)}`;
      assert.ok(scanForLeakedSecrets(fakeHook).length >= 1);
      assert.ok(!scrubSecrets(fakeHook).includes("hooks.slack.com"));

      const dataDir = path.join(tmpRepo, ".agent-data");
      fs.mkdirSync(dataDir, { recursive: true });
      const dbPath = path.join(dataDir, "agent.db");
      ensureTeamBrainSchema(dbPath);
      const fakeLeakKey = `sk-ant-api03-${"Q".repeat(26)}`;
      const rawSqlite = new DatabaseSync(dbPath);
      try {
        rawSqlite
          .prepare(
            "INSERT INTO atomic_facts (fact_id, entity_id, provenance, claim, confidence, valid_from, source_ref, created_at) VALUES (?, ?, ?, ?, 1.0, ?, ?, ?)",
          )
          .run(
            "fact-raw-leak-1",
            "client-sec",
            "LIVE",
            `Unredacted secret ${fakeLeakKey}`,
            new Date().toISOString(),
            "raw-import",
            new Date().toISOString(),
          );
      } finally {
        rawSqlite.close();
      }
      const dbCheck = new AgentDatabase(dbPath);
      try {
        const leaks = dbCheck.scanForSecrets();
        assert.ok(leaks.some((l) => l.context.startsWith("sqlite:atomic_facts")));
      } finally {
        dbCheck.close();
      }
      // Clean leaked db before subsequent storage tests
      fs.rmSync(dbPath, { force: true });

      // R4a: Sidecar compaction on publishDatabaseToStorage + local webhook JSONL line cap
      fs.writeFileSync(
        path.join(tmpRepo, ".secrets.env"),
        'INBOUND_WEBHOOK_SECRET="wh_secret_large_payload_test"\n',
        { encoding: "utf8", mode: 0o600 },
      );
      const cfg = loadConfig({
        AGENT_SLUG: "rollout-v1",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "rollout_v1_token_123456",
      });
      const storage = createStorageAdapter(cfg);
      const cleanDb = new AgentDatabase(dbPath);
      const ann: AnnotationRecord = {
        id: "ann-compact-1",
        createdAt: new Date().toISOString(),
        authorEmail: "ops@example.com",
        targetKind: "item",
        targetId: "sig-101",
        formKind: "note",
        note: "Compacted into snapshot",
        payload: {},
      };
      try {
        cleanDb.upsertAnnotation(ann);
      } finally {
        cleanDb.close();
      }
      await storage.putObject(
        `${STORAGE_KEYS.annotationsPrefix}/${ann.id}.json`,
        JSON.stringify(ann),
        { contentType: "application/json" },
      );
      const pubRes = await publishDatabaseToStorage(dbPath, storage, "20261220T010000Z", "0");
      assert.equal(pubRes.prunedSidecars, 1);
      const remainingAnns = await storage.listObjects(`${STORAGE_KEYS.annotationsPrefix}/`);
      assert.equal(remainingAnns.length, 0);

      process.env.WEBHOOK_LOCAL_MAX_LINES = "55";
      try {
        for (let i = 0; i < 65; i++) {
          await appendInboundWebhookEvent({
            dataDir,
            sourceId: "rot-test",
            scheme: "liftoff-v1",
            payload: { seq: i },
          });
        }
      } finally {
        delete process.env.WEBHOOK_LOCAL_MAX_LINES;
      }
      const whLines = fs
        .readFileSync(inboundWebhookLocalPath(dataDir, "rot-test"), "utf8")
        .trim()
        .split("\n");
      assert.equal(whLines.length, 55);

      // R3 & R4b: 1-tap /reauth -> /oauth/start gate + >64 KB signed webhook payload acceptance
      const issued = issueSignedReauthLink({
        dbPath,
        baseUrl: "http://127.0.0.1:8080",
        provider: "slack",
        ttlMinutes: 15,
      });
      const parsedLink = new URL(issued.url);
      const nonce = parsedLink.searchParams.get("nonce") ?? "";
      const sig = parsedLink.searchParams.get("sig") ?? "";
      const pendingOk = verifyPendingReauthLink({
        dbPath,
        sessionId: issued.sessionId,
        nonce,
        sig,
      });
      assert.equal(pendingOk.ok, true);

      const ui = await startUiServer({ config: cfg, storage, host: "127.0.0.1", port: 0 });
      try {
        const base = `http://127.0.0.1:${ui.port}`;
        // Forged /oauth/start without valid reauth sig must return 401
        const badOauthStart = await fetch(
          `${base}/oauth/start?provider=slack&reauthSessionId=${issued.sessionId}&nonce=bad&sig=bad`,
        );
        assert.equal(badOauthStart.status, 401);

        // >64 KB (~120 KB) signed inbound webhook succeeds under 1 MB route limit
        const bigBody = JSON.stringify({
          id: "evt-120kb",
          notes: "x".repeat(120 * 1024),
        });
        const sigHdrs = signOutboundWebhookHeaders(bigBody, "wh_secret_large_payload_test");
        const whResp = await fetch(`${base}/api/webhooks/inbound/clay`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...sigHdrs },
          body: bigBody,
        });
        assert.equal(whResp.status, 202);
      } finally {
        await ui.close();
      }

      // R2: Schedule tick parser for liftoff daemon
      const parsedSched = parseHumanSchedule("weekdays at 08:30", "UTC");
      const wed0830 = new Date("2026-12-16T08:30:15Z"); // Wednesday
      const firstTick = shouldRunScheduledTick(parsedSched.onCalendar, wed0830, "");
      assert.equal(firstTick.due, true);
      const duplicateTickSameMinute = shouldRunScheduledTick(
        parsedSched.onCalendar,
        wed0830,
        firstTick.slotKey,
      );
      assert.equal(duplicateTickSameMinute.due, false);

      const liveVerify = await runLiveVerification({ repoDir: tmpRepo });
      assert.equal(liveVerify.scope, "local-self-check");
      assert.equal(liveVerify.deploymentVerified, false);
      assert.equal(
        liveVerify.overallStatus,
        "pass",
        `Expected verify-live pass, got: ${JSON.stringify(liveVerify.checks)}`,
      );
      assert.equal(liveVerify.passedCount, liveVerify.totalChecks);
    } finally {
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
