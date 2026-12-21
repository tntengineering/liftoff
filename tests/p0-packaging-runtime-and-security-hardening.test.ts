import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ensureTeamBrainSchema,
  recordAtomicFact,
  upsertBrainEntity,
} from "../src/agent/team-brain.ts";
import { runCommandWithStdin } from "../src/cli-runner/executor.ts";
import { loadConfig } from "../src/config.ts";
import { resolveCliLaunchSpec } from "../src/mcp/install.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import { importShareableBlueprint } from "../src/onboarding/blueprints.ts";
import { resolveSafeAgentWorkspaceDir } from "../src/onboarding/deployer.ts";
import {
  assertSafeReauthEnvVarName,
  issueSignedReauthLink,
  verifyAndConsumeReauthLink,
} from "../src/onboarding/reauth-links.ts";
import { scaffoldAgentProject } from "../src/onboarding/scaffolder.ts";
import {
  isValidIanaTimezone,
  parseHumanSchedule,
  shouldRunScheduledTick,
} from "../src/onboarding/schedule.ts";
import { AuthFailureRateLimiter } from "../src/security/defense-layers.ts";
import { startUiServer } from "../src/server/serve.ts";
import {
  AgentDatabase,
  openReadOnlySqlite,
  publishDatabaseToStorage,
  withSingleWriterLock,
} from "../src/storage/db.ts";
import { LocalStorageAdapter } from "../src/storage/local.ts";

describe("P0/P1 Packaging, CLI, HTTP /mcp RBAC, Subprocess & SQLite Hardening", () => {
  it("1. enforces lean npm tarball files, lockfile-independent Dockerfile, safe ~ redirection, blueprint hydration & _npx MCP resilience", async () => {
    const repoRoot = process.cwd();
    const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      files: string[];
    };
    assert.ok(pkgJson.files.includes("tsconfig.json"));
    assert.ok(pkgJson.files.includes("tsconfig.build.json"));
    assert.ok(pkgJson.files.includes("DESIGN.md"));
    assert.ok(pkgJson.files.includes("CLOUD_SHELL_TUTORIAL.md"));
    assert.ok(pkgJson.files.includes(".github/workflows/deploy.yml"));
    assert.ok(!pkgJson.files.includes(".github"), "package.json must not pack internal ci.yml / pages.yml");
    assert.ok(!pkgJson.files.includes(".agents"), "package.json must only pack runtime skills, not internal antislop");

    const tsBuild = JSON.parse(fs.readFileSync(path.join(repoRoot, "tsconfig.build.json"), "utf8")) as {
      compilerOptions: { declaration?: boolean; sourceMap?: boolean };
    };
    assert.equal(tsBuild.compilerOptions.declaration, false);
    assert.equal(tsBuild.compilerOptions.sourceMap, false);

    const dockerfile = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
    assert.match(dockerfile, /if \[ -f package-lock\.json \]/, "Dockerfile must build without package-lock.json");
    assert.match(dockerfile, /bubblewrap/, "Dockerfile runtime image must install bubblewrap");
    assert.match(dockerfile, /HEALTHCHECK/, "Dockerfile must define container HEALTHCHECK");

    // Safe workspace redirection away from os.homedir() and "/"
    const homeRedir = resolveSafeAgentWorkspaceDir(os.homedir(), "pr-reviewer");
    assert.equal(homeRedir.redirectedFromHome, true);
    assert.equal(homeRedir.repoDir, path.join(os.homedir(), "CloudAgents", "pr-reviewer"));

    // _npx ephemeral cache detection on POSIX & Windows
    const tmpEmptyAgent = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-npx-mcp-"));
    try {
      const posixSpec = resolveCliLaunchSpec(
        tmpEmptyAgent,
        "/usr/local/bin/node",
        "darwin",
        "/Users/alice/.npm/_npx/9a8b7c/node_modules/@tntgrowth/liftoff",
      );
      assert.equal(posixSpec.command, "npx");
      assert.deepEqual(posixSpec.args, ["--yes", "@tntgrowth/liftoff@latest", "mcp"]);

      const winSpec = resolveCliLaunchSpec(
        tmpEmptyAgent,
        "C:\\Program Files\\nodejs\\node.exe",
        "win32",
        "C:\\Users\\alice\\AppData\\Local\\npm-cache\\_npx\\9a8b7c\\node_modules\\@tntgrowth\\liftoff",
      );
      assert.match(winSpec.command, /cmd\.exe/i);
      assert.deepEqual(winSpec.args.slice(0, 3), ["/d", "/s", "/c"]);
      assert.match(winSpec.args[3]!, /npx --yes @tntgrowth\/liftoff@latest mcp/);
    } finally {
      fs.rmSync(tmpEmptyAgent, { recursive: true, force: true });
    }

    // Blueprint import must hydrate deployable Dockerfile + deploy/provision-gcp.sh without copying internal ci.yml
    const bpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-bp-hydrate-"));
    try {
      const target = path.join(bpDir, "paid-desk");
      await importShareableBlueprint({
        source: "paid-media-command-desk",
        targetDir: target,
      });
      assert.ok(fs.existsSync(path.join(target, "Dockerfile")));
      assert.ok(fs.existsSync(path.join(target, "deploy", "provision-gcp.sh")));
      assert.ok(fs.existsSync(path.join(target, "agent", "blueprint.manifest.json")));
      assert.ok(!fs.existsSync(path.join(target, ".github", "workflows", "ci.yml")));

      // Hydrating with overwriteExisting: false preserves customized RUBRIC.md
      fs.writeFileSync(path.join(target, "agent", "RUBRIC.md"), "# Custom Team Rubric\n", "utf8");
      scaffoldAgentProject(target, { initEnvFiles: false, overwriteExisting: false, registerFleet: false });
      assert.equal(
        fs.readFileSync(path.join(target, "agent", "RUBRIC.md"), "utf8"),
        "# Custom Team Rubric\n",
      );
    } finally {
      fs.rmSync(bpDir, { recursive: true, force: true });
    }
  });

  it("2. enforces HTTP /mcp RBAC + Client-ACLs, batch limits, XFF-spoof-proof rate limiting, open-redirect guard & safe /reauth", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-http-rbac-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Rules\n", "utf8");
      const dataDir = path.join(tmpRepo, ".agent-data");
      fs.mkdirSync(dataDir, { recursive: true });
      const dbPath = path.join(dataDir, "agent.db");

      ensureTeamBrainSchema(dbPath);
      upsertBrainEntity({
        dbPath,
        entityId: "client-secret-bank",
        kind: "client",
        name: "Secret Bank Corp",
        aclEmails: ["vip-owner@company.com"],
      });
      recordAtomicFact({
        dbPath,
        entityId: "client-secret-bank",
        provenance: "LIVE",
        claim: "Secret Bank Q4 M&A budget is $12M confidential.",
      });

      // Read-only HTTP /mcp viewer cannot mutate config, run SQL, spawn swarm, or read ACL-restricted client facts
      const viewerCtx = {
        cwd: tmpRepo,
        transport: "http" as const,
        viewer: {
          email: "contractor@external.com",
          role: "viewer" as const,
          isAdmin: false,
          canEdit: false,
          via: "iap" as const,
        },
      };

      const deniedConfig = await executeLiftoffMcpTool(
        "liftoff_configure_agent",
        { action: "set_schedule", schedule: "every 5m" },
        viewerCtx,
      );
      assert.equal(deniedConfig.isError, true);
      assert.match(deniedConfig.content[0]!.text, /read-only viewer/i);

      const deniedSql = await executeLiftoffMcpTool(
        "liftoff_sql_query",
        { sql: "SELECT * FROM atomic_facts" },
        viewerCtx,
      );
      assert.equal(deniedSql.isError, true);

      const aclScopedBrain = await executeLiftoffMcpTool(
        "liftoff_team_brain",
        { action: "query", query: "Secret Bank" },
        viewerCtx,
      );
      assert.ok(
        !aclScopedBrain.content[0]!.text.includes("$12M confidential"),
        "HTTP /mcp viewer must not bypass Team Brain acl_emails",
      );

      // Even HTTP admin is blocked from spawning heavy local swarm subprocesses inside HTTP handler
      const deniedRemoteSwarm = await executeLiftoffMcpTool(
        "liftoff_swarm",
        { items: [] },
        {
          cwd: tmpRepo,
          transport: "http",
          viewer: {
            email: "admin@company.com",
            role: "admin",
            isAdmin: true,
            canEdit: true,
            via: "token",
          },
        },
      );
      assert.equal(deniedRemoteSwarm.isError, true);

      // Bounded AuthFailureRateLimiter eviction + HTTP /mcp rate limiting immune to X-Forwarded-For spoofing
      const boundedLimiter = new AuthFailureRateLimiter({ maxFailures: 3, windowMs: 60_000, maxTrackedIps: 5 });
      for (let i = 0; i < 12; i += 1) {
        boundedLimiter.recordFailure(`198.51.100.${i}`, 1000 + i);
      }
      assert.ok(boundedLimiter.size <= 5, "AuthFailureRateLimiter must cap tracked IP buckets");

      const config = loadConfig({
        AGENT_SLUG: "sec-http",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "super_secret_mcp_bearer_token_999",
        UI_TRUST_PROXY_HEADERS: "false",
      });
      const ui = await startUiServer({ config, host: "127.0.0.1", port: 0 });
      const base = `http://127.0.0.1:${ui.port}`;
      try {
        const liveRes = await fetch(`${base}/livez`);
        assert.equal(liveRes.status, 200);
        const readyRes = await fetch(`${base}/readyz`);
        assert.equal(readyRes.status, 200);

        // GET /mcp with Accept: text/event-stream returns 405 so clients do not spin in EOF reconnect loops
        const sseProbe = await fetch(`${base}/mcp`, {
          headers: {
            Authorization: "Bearer super_secret_mcp_bearer_token_999",
            Accept: "text/event-stream",
          },
        });
        assert.equal(sseProbe.status, 405);

        // Oversized JSON-RPC batch (>20) is rejected with 400
        const bigBatch = Array.from({ length: 25 }, (_, i) => ({
          jsonrpc: "2.0",
          id: i + 1,
          method: "ping",
        }));
        const batchRes = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: {
            Authorization: "Bearer super_secret_mcp_bearer_token_999",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(bigBatch),
        });
        assert.equal(batchRes.status, 400);

        // Open redirect guard on POST /annotations blocks //evil.example
        const redirRes = await fetch(`${base}/annotations`, {
          method: "POST",
          headers: {
            Authorization: "Bearer super_secret_mcp_bearer_token_999",
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: "item_id=sig-1&status=reviewed&redirect_to=%2F%2Fevil.example%2Fphish",
          redirect: "manual",
        });
        assert.equal(redirRes.status, 303);
        const loc = redirRes.headers.get("location") ?? "";
        assert.ok(!loc.startsWith("//evil.example"), `Expected safe redirect, got ${loc}`);

        // Brute-forcing /mcp while rotating spoofed X-Forwarded-For headers still triggers 429 rate limit!
        let saw429 = false;
        for (let attempt = 0; attempt < 12; attempt += 1) {
          const badRes = await fetch(`${base}/mcp`, {
            method: "POST",
            headers: {
              Authorization: `Bearer wrong_guess_${attempt}`,
              "X-Forwarded-For": `203.0.113.${attempt + 1}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          });
          if (badRes.status === 429) {
            saw429 = true;
            break;
          }
        }
        assert.equal(saw429, true, "/mcp brute-force with spoofed X-Forwarded-For must hit 429");
      } finally {
        await ui.close();
      }

      // 1-Tap Reauth envVarName injection blocklist & reauth-vault path alignment
      for (const forbidden of [
        "NODE_OPTIONS",
        "LD_PRELOAD",
        "PATH",
        "ALLOW_API_KEY_BILLING",
        "AGENT_LOCKDOWN",
        "UI_AUTH_TOKEN",
      ]) {
        assert.throws(() => assertSafeReauthEnvVarName(forbidden));
      }
      const reauthSecret = "reauth-test-secret-0123456789abcdef";
      const link = issueSignedReauthLink({
        dbPath,
        provider: "claude",
        signingSecret: reauthSecret,
      });
      const parsedLink = new URL(link.url);
      const consumed = verifyAndConsumeReauthLink({
        dbPath,
        sessionId: link.sessionId,
        nonce: parsedLink.searchParams.get("nonce") ?? "",
        sig: parsedLink.searchParams.get("sig") ?? "",
        refreshedCredential: "renewed-claude-tok-xyz",
        signingSecret: reauthSecret,
        ramVaultDir: path.join(tmpRepo, "nonexistent-ram-tmpfs"),
      });
      assert.equal(consumed.ok, true);
      assert.match(consumed.writtenPath ?? "", /reauth-vault/);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("3. kills grandchild pipe-holders on timeout, caps stdout, guards EPIPE, reclaims stale bootId locks, prunes backups & enforces monthly schedules", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-runtime-hardening-"));
    try {
      // A. Timeout must terminate grandchild holding inherited stdout open without hanging
      const startMs = Date.now();
      await assert.rejects(
        () =>
          runCommandWithStdin(
            process.execPath,
            [
              "-e",
              'const { spawn } = require("node:child_process"); spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { stdio: "inherit" }); setInterval(()=>{}, 1000);',
            ],
            {
              cwd: tmpDir,
              timeoutMs: 300,
            },
          ),
        /timed out/i,
      );
      const elapsedMs = Date.now() - startMs;
      assert.ok(elapsedMs < 6_000, `Expected prompt timeout resolution without pipe hang, took ${elapsedMs}ms`);

      // B. Immediate child exit while flushing large stdinText must not throw uncaught EPIPE
      const quickExit = await runCommandWithStdin(process.execPath, ["-e", "process.exit(0)"], {
        cwd: tmpDir,
        stdinText: "x".repeat(512_000),
        timeoutMs: 5_000,
      });
      assert.equal(quickExit.exitCode, 0);

      // C. Hard maxStdoutBytes safety cap kills runaway output before OOM
      await assert.rejects(
        () =>
          runCommandWithStdin(
            process.execPath,
            ["-e", 'process.stdout.write("A".repeat(200_000));'],
            {
              cwd: tmpDir,
              timeoutMs: 5_000,
              maxStdoutBytes: 32_768,
            },
          ),
        /safety limit/i,
      );

      // D. openReadOnlySqlite configures busy_timeout = 5000 & query_only = 1
      const dbPath = path.join(tmpDir, "agent.db");
      const initDb = new AgentDatabase(dbPath);
      initDb.appendSecurityAuditEvent({
        eventType: "hardening_test",
        actor: "tester",
        summary: "Verify BEGIN IMMEDIATE audit chain",
        metadata: {},
      });
      assert.equal(initDb.verifySecurityAuditChain().valid, true);
      initDb.close();

      const ro = openReadOnlySqlite(dbPath);
      try {
        const busyRow = ro.prepare("PRAGMA busy_timeout").get() as { timeout?: number; busy_timeout?: number };
        assert.equal(busyRow.timeout ?? busyRow.busy_timeout, 5000);
        const qoRow = ro.prepare("PRAGMA query_only").get() as { query_only?: number };
        assert.equal(qoRow.query_only, 1);
      } finally {
        ro.close();
      }

      // E. Boot-ID single-writer lock reclaims stale Docker PID-1 locks across container restarts
      const lockDir = path.join(tmpDir, "lock-test");
      fs.mkdirSync(lockDir, { recursive: true });
      fs.writeFileSync(
        path.join(lockDir, ".liftoff-runner.lock"),
        JSON.stringify({
          pid: process.pid, // simulates PID 1 matching current process after container restart!
          bootId: "stale-previous-boot-id-0000",
          hostname: "old-container-id",
          startedAt: new Date().toISOString(),
        }),
        "utf8",
      );
      const reclaimed = await withSingleWriterLock(
        lockDir,
        async () => "reclaimed-ok",
        { bootId: "fresh-current-boot-id-1111", hostname: "new-container-id" },
      );
      assert.equal(reclaimed.executed, true);
      assert.equal(reclaimed.result, "reclaimed-ok");

      // F. publishDatabaseToStorage prunes old backups beyond maxBackupsToKeep
      const storageRoot = path.join(tmpDir, "storage");
      const storage = new LocalStorageAdapter(storageRoot);
      let latestVer: string | undefined;
      for (let i = 1; i <= 5; i += 1) {
        const pub = await publishDatabaseToStorage(dbPath, storage, `run-${i}`, latestVer, {
          maxBackupsToKeep: 2,
        });
        latestVer = pub.uploadedVersion;
      }
      const remainingBackups = await storage.listObjects("db/backups/");
      assert.equal(remainingBackups.length, 2, "Old DB backups must be pruned automatically");

      // G. Multi-day + ET shorthand ("Tue and Thu at 12:15 AM ET"), monthly OnCalendar & IANA timezone validation
      const tueThu = parseHumanSchedule("Tue and Thu at 12:15 AM ET", "UTC");
      assert.equal(tueThu.onCalendar, "Tue,Thu *-*-* 00:15:00 America/New_York");
      assert.equal(isValidIanaTimezone("America/New_York"), true);
      assert.equal(isValidIanaTimezone("Invalid/Not_A_Zone"), false);
      const janFirst = shouldRunScheduledTick("*-*-01 09:00:00 UTC", new Date("2026-05-01T09:00:10Z"), "");
      const janFifteenth = shouldRunScheduledTick("*-*-01 09:00:00 UTC", new Date("2026-05-15T09:00:10Z"), "");
      assert.equal(janFirst.due, true);
      assert.equal(janFifteenth.due, false, "Monthly *-*-01 schedule must not fire on day 15");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
