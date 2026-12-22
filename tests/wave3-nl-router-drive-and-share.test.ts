import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  executeInboundReply,
  extractInboundReplyEnvelope,
  FORWARDED_INTAKE_STATE_KEY,
  type ForwardedIntakeRecord,
  parseNaturalReplyIntent,
} from "../src/agent/reply-router.ts";
import {
  collectWatchedFolderSignals,
  resolveWatchedFolderMode,
  WATCHED_FOLDER_CURSOR_PREFIX,
} from "../src/agent/watched-folder.ts";
import { loadConfig, parseEnvFileContent } from "../src/config.ts";
import { scanForLeakedSecrets } from "../src/security/redact.ts";
import { setVaultSecrets } from "../src/security/vault.ts";
import {
  CLIENT_SHARE_LINKS_STATE_KEY,
  filterItemsForClientScope,
  issueClientShareLink,
  listClientShareLinks,
  renderClientScopedShareHtml,
  revokeClientShareLink,
  verifyClientShareToken,
} from "../src/server/client-share.ts";
import { STORAGE_KEYS } from "../src/storage/adapter.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type PipelineTriggerRequest,
  sha256Hex,
} from "../src/storage/db.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Wave 3: Natural-Language Router, Watched Folder Connector, and Client-Safe Scoped Share Links", () => {
  it("parses and executes NL operator intents (run_now, pause_schedule, resume_schedule, ask_status, forwarded_intake) while preserving existing intents", async () => {
    // 1. Existing intents remain 100% backward-compatible
    assert.deepEqual(parseNaturalReplyIntent("Approve act-42"), {
      kind: "approve_action",
      actionId: "act-42",
      note: "Approve act-42",
    });
    assert.deepEqual(parseNaturalReplyIntent("Dismiss act-42"), {
      kind: "dismiss_action",
      actionId: "act-42",
      note: "Dismiss act-42",
    });
    assert.deepEqual(parseNaturalReplyIntent("Undo act-42"), {
      kind: "undo_action",
      actionId: "act-42",
      note: "Undo act-42",
    });
    assert.equal(parseNaturalReplyIntent("Assign sig-9 to @maya").kind, "assign_item");
    assert.equal(
      parseNaturalReplyIntent("Learn: Always route VIP renewals to @maya").kind,
      "learn_rule",
    );

    // 2. New NL intent parsing
    assert.deepEqual(parseNaturalReplyIntent("Run a fresh check right now"), {
      kind: "run_now",
      note: "Run a fresh check right now",
    });
    assert.deepEqual(parseNaturalReplyIntent("Run now"), {
      kind: "run_now",
      note: "Run now",
    });
    assert.deepEqual(parseNaturalReplyIntent("Trigger a run on Acme"), {
      kind: "run_now",
      focusQuery: "Acme",
      note: "Trigger a run on Acme",
    });
    assert.deepEqual(parseNaturalReplyIntent("Check retention desk now"), {
      kind: "run_now",
      focusQuery: "retention desk",
      note: "Check retention desk now",
    });

    assert.equal(
      parseNaturalReplyIntent("Pause runs on Monday for the holiday").kind,
      "pause_schedule",
    );
    assert.equal(parseNaturalReplyIntent("Pause scheduled runs").kind, "pause_schedule");
    assert.equal(parseNaturalReplyIntent("Snooze runs until tomorrow").kind, "pause_schedule");
    assert.equal(parseNaturalReplyIntent("Resume runs").kind, "resume_schedule");
    assert.equal(parseNaturalReplyIntent("Unpause agent").kind, "resume_schedule");

    assert.equal(parseNaturalReplyIntent("What's urgent today?").kind, "ask_status");
    assert.equal(parseNaturalReplyIntent("What needs attention?").kind, "ask_status");
    assert.equal(parseNaturalReplyIntent("Status check").kind, "ask_status");
    assert.equal(parseNaturalReplyIntent("How many actions are waiting?").kind, "ask_status");

    // Forwarded intake via chat prefixes and inbound email Subject headers
    const fwdDirect = parseNaturalReplyIntent(
      "Analyze this: Acme VP requested custom SSO SLA before renewal.",
    );
    assert.equal(fwdDirect.kind, "forwarded_intake");
    if (fwdDirect.kind === "forwarded_intake") {
      assert.ok(fwdDirect.subject.includes("Acme VP"));
      assert.ok(fwdDirect.bodyText.includes("SSO SLA"));
    }

    const emailEnv = extractInboundReplyEnvelope({
      From: "founder@company.com",
      Subject: "Fwd: Q4 Churn Escalation - Orbit SaaS",
      TextBody: "---------- Forwarded message ---------\nCustomer needs updated DPA by Thursday.",
    });
    assert.equal(emailEnv.channel, "email");
    const parsedEmailFwd = parseNaturalReplyIntent(emailEnv.text);
    assert.deepEqual(parsedEmailFwd, {
      kind: "forwarded_intake",
      subject: "Q4 Churn Escalation - Orbit SaaS",
      bodyText: "---------- Forwarded message ---------\nCustomer needs updated DPA by Thursday.",
    });

    const fwEnv = extractInboundReplyEnvelope({
      from: "csm@company.com",
      subject: "FW: Expansion quote",
      "stripped-text": "Please review 50-seat pricing tier.",
    });
    const parsedFw = parseNaturalReplyIntent(fwEnv.text);
    assert.equal(parsedFw.kind, "forwarded_intake");

    // 3. End-to-end execution against SQLite, fleet config, and storage
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-wave3-router-"));
    const prevReg = process.env.LIFTOFF_REGISTRY_PATH;
    process.env.LIFTOFF_REGISTRY_PATH = path.join(tmpDir, "registry", "agents.json");

    try {
      const repoDir = path.join(tmpDir, "repo");
      const dataDir = path.join(repoDir, ".agent-data");
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(
        path.join(repoDir, "agent.config.env"),
        ['AGENT_SLUG="retention-desk"', 'AGENT_NAME="Retention Desk"', 'AGENT_PAUSED="false"', ""].join(
          "\n",
        ),
        "utf8",
      );

      const config = loadConfig({
        AGENT_SLUG: "retention-desk",
        AGENT_NAME: "Retention Desk",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: repoDir,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
      });
      const storage = createStorageAdapter(config);
      const dbPath = path.join(dataDir, "agent.db");

      const seedDb = new AgentDatabase(dbPath);
      try {
        seedDb.recordRun(
          {
            runId: "20261221T120000Z",
            startedAt: "2026-12-21T12:00:00Z",
            finishedAt: "2026-12-21T12:00:08Z",
            status: "completed",
            cli: "mock",
            mode: "hybrid",
            itemsTotal: 2,
            itemsActionRequired: 1,
            summaryMarkdown: "Checked 2 accounts.",
            metrics: {},
            data: {},
          },
          [
            {
              runId: "20261221T120000Z",
              itemId: "acme-renewal-1",
              title: "Acme Enterprise Renewal Risk",
              source: "hubspot",
              status: "open",
              priority: "critical",
              actionRequired: true,
              nextStep: "Send revised SLA terms",
              owner: "@maya",
              summary: "Usage dipped 28% ahead of renewal.",
              citations: [],
              raw: {},
              updatedAt: "2026-12-21T12:00:00Z",
            },
            {
              runId: "20261221T120000Z",
              itemId: "orbit-healthy-2",
              title: "Orbit Weekly Usage Healthy",
              source: "hubspot",
              status: "ok",
              priority: "low",
              actionRequired: false,
              nextStep: "",
              owner: "@alex",
              summary: "Active seats steady.",
              citations: [],
              raw: {},
              updatedAt: "2026-12-21T12:00:00Z",
            },
          ],
        );
        seedDb.upsertStagedAction({
          id: "act-701",
          runId: "20261221T120000Z",
          itemId: "acme-renewal-1",
          createdAt: "2026-12-21T12:00:08Z",
          updatedAt: "2026-12-21T12:00:08Z",
          status: "pending",
          kind: "slack_message",
          title: "Notify #renewals about Acme",
          rationale: "Renewal closes in 5 days",
          target: "https://example.com/webhook",
          payload: { text: "Acme renewal needs review" },
        });
      } finally {
        seedDb.close();
      }

      // Execute run_now with focusQuery
      const runRes = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText: "Trigger a run on Acme",
        actor: "maya@company.com",
        channel: "slack",
      });
      assert.equal(runRes.ok, true);
      assert.equal(runRes.intent, "run_now");
      assert.ok(runRes.replyMessage.includes("Acme"));
      assert.ok(!runRes.replyMessage.includes("\u2014"));
      const triggerObj = await storage.getObject(STORAGE_KEYS.pipelineTrigger);
      assert.ok(triggerObj);
      const parsedTrig = JSON.parse(triggerObj.data.toString("utf8")) as PipelineTriggerRequest;
      assert.equal(parsedTrig.handled, false);
      assert.ok(parsedTrig.reason?.includes("Acme"));

      // Execute pause_schedule & resume_schedule
      const pauseRes = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText: "Pause runs on Monday for the holiday",
        actor: "maya@company.com",
        channel: "slack",
      });
      assert.equal(pauseRes.ok, true);
      assert.equal(pauseRes.intent, "pause_schedule");
      assert.equal(pauseRes.paused, true);
      assert.equal(
        parseEnvFileContent(fs.readFileSync(path.join(repoDir, "agent.config.env"), "utf8"))
          .AGENT_PAUSED,
        "true",
      );

      const resumeRes = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText: "Resume runs",
        actor: "maya@company.com",
        channel: "slack",
      });
      assert.equal(resumeRes.ok, true);
      assert.equal(resumeRes.intent, "resume_schedule");
      assert.equal(resumeRes.paused, false);
      assert.equal(
        parseEnvFileContent(fs.readFileSync(path.join(repoDir, "agent.config.env"), "utf8"))
          .AGENT_PAUSED,
        "false",
      );

      // Execute ask_status
      const statusRes = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText: "What's urgent today?",
        actor: "maya@company.com",
        channel: "chat",
      });
      assert.equal(statusRes.ok, true);
      assert.equal(statusRes.intent, "ask_status");
      assert.ok(statusRes.replyMessage.includes("acme-renewal-1"));
      assert.ok(statusRes.replyMessage.includes("act-701"));
      assert.ok(!statusRes.replyMessage.includes("\u2014"));

      // Execute forwarded_intake with secret scrubbing + trigger queueing
      const intakeRes = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText:
          "Intake: Urgent note from customer\nCustomer accidentally included sk-proj-1234567890abcdefghijklmnop and https://api.example.com/v1?api_key=mysecretkey12345 in thread.",
        actor: "founder@company.com",
        channel: "email",
      });
      assert.equal(intakeRes.ok, true);
      assert.equal(intakeRes.intent, "forwarded_intake");

      const verifyDb = new AgentDatabase(dbPath, { readOnly: true });
      try {
        const queued = verifyDb.getState<ForwardedIntakeRecord[]>(FORWARDED_INTAKE_STATE_KEY) ?? [];
        assert.equal(queued.length, 1);
        assert.equal(queued[0]?.subject, "Urgent note from customer");
        assert.ok(!queued[0]?.bodyText.includes("sk-proj-1234567890abcdefghijklmnop"));
        assert.ok(!queued[0]?.bodyText.includes("mysecretkey12345"));
        assert.equal(verifyDb.scanForSecrets().length, 0);
      } finally {
        verifyDb.close();
      }
    } finally {
      if (prevReg === undefined) delete process.env.LIFTOFF_REGISTRY_PATH;
      else process.env.LIFTOFF_REGISTRY_PATH = prevReg;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("ingests local watched folders and Google Drive REST v3 folders with SHA-256 / modifiedTime cursors and secret scrubbing", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-wave3-watched-"));
    const prevDriveToken = process.env.GOOGLE_DRIVE_ACCESS_TOKEN;
    delete process.env.GOOGLE_DRIVE_ACCESS_TOKEN;

    try {
      const repoDir = path.join(tmpDir, "repo");
      const keyDir = path.join(tmpDir, "vault-keys");
      const inboxDir = path.join(repoDir, "inbox");
      const outsideSecretFile = path.join(tmpDir, "outside-secret.txt");
      fs.mkdirSync(inboxDir, { recursive: true });
      fs.writeFileSync(outsideSecretFile, "Should never be read via symlink", "utf8");

      // Write eligible files, a dotfile, an unsupported binary file, and a symlink
      fs.writeFileSync(
        path.join(inboxDir, "notes.txt"),
        "Call summary: token sk-ant-api03-1234567890abcdefghijklmnop must be rotated.",
        "utf8",
      );
      fs.writeFileSync(path.join(inboxDir, "brief.md"), "# Q4 Brief\nOrbit expansion on track.", "utf8");
      fs.writeFileSync(path.join(inboxDir, "leads.csv"), "company,arr\nAcme,48000\n", "utf8");
      fs.writeFileSync(path.join(inboxDir, "metrics.tsv"), "day\tactive\n2026-12-21\t142\n", "utf8");
      fs.writeFileSync(
        path.join(inboxDir, "payload.json"),
        JSON.stringify({ account: "Acme", webhook: "https://example.com/hook?token=secret999888777" }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(inboxDir, "customer.eml"),
        "From: vp@acme.io\r\nSubject: Renewal contract terms\r\n\r\nPlease send redlines today.",
        "utf8",
      );
      fs.writeFileSync(path.join(inboxDir, ".DS_Store"), "ignored-dotfile", "utf8");
      fs.writeFileSync(path.join(inboxDir, ".hidden.txt"), "ignored-dot-txt", "utf8");
      fs.writeFileSync(path.join(inboxDir, "diagram.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      fs.symlinkSync(outsideSecretFile, path.join(inboxDir, "linked.txt"));

      const dbPath = path.join(tmpDir, "agent.db");
      const db = new AgentDatabase(dbPath);
      try {
        assert.equal(
          resolveWatchedFolderMode({ id: "local-drop", folderPathOrDriveId: "./inbox" }, repoDir),
          "local",
        );
        assert.equal(
          resolveWatchedFolderMode(
            { id: "drive-drop", folderPathOrDriveId: "1AbCdEfGhIjKlMnOpQrStUvWx" },
            repoDir,
          ),
          "gdrive",
        );

        // Poll 1: ingests the 6 regular text/data files, skips dotfiles/png/symlinks, scrubs secrets
        const poll1 = await collectWatchedFolderSignals({
          repoDir,
          db,
          source: { id: "local-drop", folderPathOrDriveId: "./inbox" },
        });
        assert.equal(poll1.length, 6);
        assert.ok(poll1.every((it) => it.status === "new"));
        assert.ok(poll1.some((it) => it.title.includes("Renewal contract terms")));
        for (const item of poll1) {
          const serialized = JSON.stringify(item);
          assert.equal(scanForLeakedSecrets(serialized).length, 0);
          assert.ok(!serialized.includes("Should never be read via symlink"));
        }

        const storedCursors = db.getState<Record<string, string>>(
          `${WATCHED_FOLDER_CURSOR_PREFIX}local-drop`,
        );
        assert.equal(Object.keys(storedCursors ?? {}).length, 6);

        // Poll 2: identical files -> 0 items emitted ($0 duplicate work)
        const poll2 = await collectWatchedFolderSignals({
          repoDir,
          db,
          source: { id: "local-drop", folderPathOrDriveId: "./inbox" },
        });
        assert.equal(poll2.length, 0);

        // Poll 3: modify 1 file + drop 1 new file -> only those 2 emit
        fs.writeFileSync(
          path.join(inboxDir, "brief.md"),
          "# Q4 Brief\nOrbit expansion upgraded to 150 seats.",
          "utf8",
        );
        fs.writeFileSync(path.join(inboxDir, "new-drop.txt"), "Fresh field note.", "utf8");

        const poll3 = await collectWatchedFolderSignals({
          repoDir,
          db,
          source: { id: "local-drop", folderPathOrDriveId: "./inbox" },
        });
        assert.equal(poll3.length, 2);
        assert.equal(
          poll3.find((it) => it.title === "brief.md")?.status,
          "modified",
        );
        assert.equal(
          poll3.find((it) => it.title === "new-drop.txt")?.status,
          "new",
        );

        // Google Drive REST v3 mode via encrypted LiftOff Vault + safeExternalFetch
        const masterKeyHex = crypto.randomBytes(32).toString("hex");
        const vaultOptions = { keyDir, masterKeyHex, preferKeychain: false };
        setVaultSecrets(
          repoDir,
          { GOOGLE_DRIVE_ACCESS_TOKEN: "ya29.mock-drive-token-abcdefghijklmnopqrstuvwxyz" },
          vaultOptions,
        );
        assert.equal(process.env.GOOGLE_DRIVE_ACCESS_TOKEN, undefined);

        let docModifiedTime = "2026-12-21T10:00:00.000Z";
        const fetchedUrls: string[] = [];

        const mockDriveFetch: typeof fetch = async (input, init) => {
          const url = String(input);
          fetchedUrls.push(url);
          const authHeader = new Headers(init?.headers).get("authorization") ?? "";
          assert.equal(
            authHeader,
            "Bearer ya29.mock-drive-token-abcdefghijklmnopqrstuvwxyz",
          );

          if (url.includes("/drive/v3/files?q=")) {
            return new Response(
              JSON.stringify({
                files: [
                  {
                    id: "doc101",
                    name: "Orbit Call Notes",
                    mimeType: "application/vnd.google-apps.document",
                    modifiedTime: docModifiedTime,
                  },
                  {
                    id: "sheet202",
                    name: "Pipeline Export",
                    mimeType: "application/vnd.google-apps.spreadsheet",
                    modifiedTime: "2026-12-21T09:00:00.000Z",
                  },
                ],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          if (url.includes("/files/doc101/export?mimeType=text/plain")) {
            return new Response(
              `Orbit renewal call (${docModifiedTime}). Scrub key ghp_abcdefghijklmnopqrstuvwxyz1234567890.`,
              { status: 200, headers: { "Content-Type": "text/plain" } },
            );
          }
          if (url.includes("/files/sheet202/export?mimeType=text/csv")) {
            return new Response("client,mrr\nOrbit,12000\n", {
              status: 200,
              headers: { "Content-Type": "text/csv" },
            });
          }
          return new Response("not found", { status: 404 });
        };

        const drivePoll1 = await collectWatchedFolderSignals({
          repoDir,
          db,
          source: {
            id: "shared-drive",
            folderPathOrDriveId: "1DriveFolderAlphaNumeric99",
          },
          fetchImpl: mockDriveFetch,
          vaultOptions,
        });
        // Scoped vault secret is cleaned from process.env immediately after collection
        assert.equal(process.env.GOOGLE_DRIVE_ACCESS_TOKEN, undefined);
        assert.equal(drivePoll1.length, 2);
        assert.ok(
          decodeURIComponent(fetchedUrls[0] ?? "").includes(
            "https://www.googleapis.com/drive/v3/files?q='1DriveFolderAlphaNumeric99'+in+parents+and+trashed=false&fields=files(id,name,mimeType,modifiedTime,md5Checksum)&pageSize=25",
          ),
        );
        for (const item of drivePoll1) {
          assert.equal(scanForLeakedSecrets(JSON.stringify(item)).length, 0);
        }

        // Drive Poll 2: unchanged modifiedTime watermarks -> 0 downloads, 0 items
        fetchedUrls.length = 0;
        const drivePoll2 = await collectWatchedFolderSignals({
          repoDir,
          db,
          source: {
            id: "shared-drive",
            folderPathOrDriveId: "1DriveFolderAlphaNumeric99",
          },
          fetchImpl: mockDriveFetch,
          vaultOptions,
        });
        assert.equal(drivePoll2.length, 0);
        assert.equal(fetchedUrls.length, 1);

        // Drive Poll 3: doc101 modifiedTime advances -> only doc101 re-exported
        docModifiedTime = "2026-12-21T14:30:00.000Z";
        fetchedUrls.length = 0;
        const drivePoll3 = await collectWatchedFolderSignals({
          repoDir,
          db,
          source: {
            id: "shared-drive",
            folderPathOrDriveId: "1DriveFolderAlphaNumeric99",
          },
          fetchImpl: mockDriveFetch,
          vaultOptions,
        });
        assert.equal(drivePoll3.length, 1);
        assert.equal(drivePoll3[0]?.status, "modified");
        assert.equal(fetchedUrls.length, 2);
        assert.equal(db.scanForSecrets().length, 0);
      } finally {
        db.close();
      }
    } finally {
      if (prevDriveToken === undefined) delete process.env.GOOGLE_DRIVE_ACCESS_TOKEN;
      else process.env.GOOGLE_DRIVE_ACCESS_TOKEN = prevDriveToken;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("issues, verifies, revokes, scopes, and renders client-safe share links with zero raw tokens in SQLite and zero cross-client or internal leaks", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-wave3-share-"));
    try {
      const dbPath = path.join(tmpDir, "agent.db");

      const issued = issueClientShareLink({
        dbPath,
        baseUrl: "https://desk.agency.example/",
        clientScope: "orbit-saas",
        clientDisplayName: "Orbit SaaS",
        ttlDays: 14,
        actorEmail: "lead@agency.example",
      });

      assert.match(issued.rawToken, /^shr_[a-f0-9]{12}\.[A-Za-z0-9_-]{24,}$/);
      assert.equal(issued.shareUrl, `https://desk.agency.example/share/${issued.rawToken}`);
      assert.equal(issued.record.tokenHmacSha256, sha256Hex(issued.rawToken));
      assert.equal(issued.record.clientScope, "orbit-saas");
      assert.equal(issued.record.clientDisplayName, "Orbit SaaS");

      // Raw token and random secret part must NEVER appear anywhere in SQLite kv_state, audit log, or raw DB bytes
      const randomSecretPart = issued.rawToken.split(".")[1]!;
      const rawSqliteBytes = fs.readFileSync(dbPath, "utf8");
      assert.ok(!rawSqliteBytes.includes(issued.rawToken));
      assert.ok(!rawSqliteBytes.includes(randomSecretPart));

      const checkDb = new AgentDatabase(dbPath, { readOnly: true });
      try {
        const storedRecords = checkDb.getState<unknown[]>(CLIENT_SHARE_LINKS_STATE_KEY) ?? [];
        assert.equal(storedRecords.length, 1);
        assert.ok(!JSON.stringify(storedRecords).includes(issued.rawToken));

        const audits = checkDb.listSecurityAuditEvents(10);
        assert.ok(audits.some((e) => e.eventType === "client_share_link_issued"));
        assert.ok(!JSON.stringify(audits).includes(issued.rawToken));
        assert.equal(checkDb.verifySecurityAuditChain().valid, true);
        assert.equal(checkDb.scanForSecrets().length, 0);
      } finally {
        checkDb.close();
      }

      // Bounds ttlDays between 1 and 90
      const minBounded = issueClientShareLink({
        dbPath,
        baseUrl: "https://desk.agency.example",
        clientScope: "acme",
        ttlDays: 0,
        actorEmail: "lead@agency.example",
      });
      const minDiffDays =
        (Date.parse(minBounded.record.expiresAt) - Date.parse(minBounded.record.createdAt)) /
        86_400_000;
      assert.equal(Math.round(minDiffDays), 1);

      const maxBounded = issueClientShareLink({
        dbPath,
        baseUrl: "https://desk.agency.example",
        clientScope: "acme",
        ttlDays: 365,
        actorEmail: "lead@agency.example",
      });
      const maxDiffDays =
        (Date.parse(maxBounded.record.expiresAt) - Date.parse(maxBounded.record.createdAt)) /
        86_400_000;
      assert.equal(Math.round(maxDiffDays), 90);

      assert.equal(listClientShareLinks(dbPath).length, 3);

      // Verification checks SHA-256 digest via timingSafeEqual, expiry, and revocation
      const validCheck = verifyClientShareToken({ dbPath, rawToken: issued.rawToken });
      assert.equal(validCheck.valid, true);
      assert.equal(validCheck.record?.shareId, issued.record.shareId);

      const wrongSecretCheck = verifyClientShareToken({
        dbPath,
        rawToken: `shr_${issued.record.shareId}.tamperedSecretValue1234567890abcdef`,
      });
      assert.equal(wrongSecretCheck.valid, false);
      assert.equal(wrongSecretCheck.reason, "invalid_token");

      const malformedCheck = verifyClientShareToken({ dbPath, rawToken: "not-a-valid-token" });
      assert.equal(malformedCheck.valid, false);
      assert.equal(malformedCheck.reason, "malformed_token");

      const expiredCheck = verifyClientShareToken({
        dbPath,
        rawToken: issued.rawToken,
        nowMs: Date.parse(issued.record.expiresAt) + 1_000,
      });
      assert.equal(expiredCheck.valid, false);
      assert.equal(expiredCheck.reason, "expired");

      assert.equal(
        revokeClientShareLink({
          dbPath,
          shareId: issued.record.shareId,
          actorEmail: "lead@agency.example",
        }),
        true,
      );
      assert.equal(
        revokeClientShareLink({
          dbPath,
          shareId: issued.record.shareId,
          actorEmail: "lead@agency.example",
        }),
        false,
      );

      const revokedCheck = verifyClientShareToken({ dbPath, rawToken: issued.rawToken });
      assert.equal(revokedCheck.valid, false);
      assert.equal(revokedCheck.reason, "revoked");

      // Scoped item filtering & DESIGN.md zero-JS HTML rendering
      const mixedItems: AgentItemRecord[] = [
        {
          runId: "20261221T150000Z",
          itemId: "sig-orbit-1",
          title: "Orbit SaaS Search Campaign Pacing\u2014Q4",
          source: "google-ads",
          status: "attention",
          priority: "high",
          actionRequired: true,
          nextStep: "Shift 15% budget to exact-match brand terms",
          owner: "@orbit-pod",
          summary: "ROAS improved to 4.2x\u2014ready for budget reallocation.",
          citations: ["ev-1"],
          raw: {
            internalAnnotation: "Agency margin note: keep internal",
            costUsd: 42.75,
            systemPrompt: "CONFIDENTIAL RUBRIC SYSTEM PROMPT",
          },
          updatedAt: "2026-12-21T15:00:00Z",
        },
        {
          runId: "20261221T150000Z",
          itemId: "sig-globex-2",
          title: "Globex Enterprise Churn Escalation",
          source: "hubspot",
          status: "critical",
          priority: "critical",
          actionRequired: true,
          nextStep: "Call Globex VP",
          owner: "@globex-pod",
          summary: "Confidential Globex renewal details.",
          citations: [],
          raw: { internalAnnotation: "Globex secret internal note" },
          updatedAt: "2026-12-21T15:00:00Z",
        },
      ];

      const scopedItems = filterItemsForClientScope(mixedItems, "orbit-saas");
      assert.equal(scopedItems.length, 1);
      assert.equal(scopedItems[0]?.itemId, "sig-orbit-1");
      assert.deepEqual(scopedItems[0]?.raw, {});
      assert.ok(!JSON.stringify(scopedItems).includes("Agency margin note"));
      assert.ok(!JSON.stringify(scopedItems).includes("42.75"));
      assert.ok(!JSON.stringify(scopedItems).includes("CONFIDENTIAL RUBRIC"));
      assert.ok(!JSON.stringify(scopedItems).includes("Globex"));
      assert.ok(!JSON.stringify(scopedItems).includes("\u2014"));

      // Pass unfiltered mixedItems into renderClientScopedShareHtml to verify defense-in-depth scoping too
      const html = renderClientScopedShareHtml({
        agentName: "Growth Desk",
        share: issued.record,
        items: mixedItems,
        runCompletedAt: "2026-12-21T15:00:08Z",
      });

      assert.match(html, /^<!doctype html>\s*<html lang="en">/i);
      assert.ok(html.includes("<header>"));
      assert.ok(html.includes('<nav aria-label="Share metadata">'));
      assert.ok(html.includes("<main"));
      assert.ok(html.includes("<footer>"));
      assert.equal([...html.matchAll(/<h1\b/gi)].length, 1);
      assert.ok(html.includes(":focus-visible"));
      assert.ok(html.includes("#F8F8F6"));
      assert.ok(html.includes("#FFFFFF"));
      assert.ok(html.includes("#111110"));
      assert.ok(html.includes("#444440"));
      assert.ok(html.includes("#E32A01"));
      assert.ok(html.includes("IBM Plex Sans"));
      assert.ok(!/<script\b/i.test(html), "Client share HTML must contain zero JavaScript");
      assert.ok(!html.includes("\u2014"), "Client share HTML must contain zero em-dashes");
      assert.ok(!html.includes("\u2013"), "Client share HTML must contain zero en-dashes");
      assert.ok(html.includes("Orbit SaaS Search Campaign Pacing"));
      assert.ok(!html.includes("Globex"));
      assert.ok(!html.includes("Agency margin note"));
      assert.ok(!html.includes("42.75"));
      assert.ok(!html.includes("CONFIDENTIAL RUBRIC"));
      assert.ok(!html.includes("/playbook"));
      assert.ok(!html.includes("/memory"));
      assert.ok(!html.includes("/team"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
