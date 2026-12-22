import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  evaluateTrustModeExecutionGate,
  loadSharedTrustDialState,
  loadTrustDialState,
  recordTrustItemReview,
  setSharedTrustDialStage,
  setTrustDialStage,
  TRUST_DIAL_KV_KEY,
  type TrustDialStage,
} from "../src/agent/trust-dial.ts";
import { parseEnvFileContent } from "../src/config.ts";
import { AgentDatabase } from "../src/storage/db.ts";
import { LocalStorageAdapter, STORAGE_KEYS } from "../src/storage/index.ts";

function makeTempRepoDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Wave 2B: 1-Click 3-Stage Trust Graduation Dial", () => {
  it("uses the shared stage across isolated runners and fails closed on unreadable settings", async () => {
    const repoDir = makeTempRepoDir("liftoff-trust-storage-");
    try {
      const storage = new LocalStorageAdapter(path.join(repoDir, "bucket"));
      const dbPath = path.join(repoDir, "runner.db");
      const runner = { repoDir, dbPath, storage };
      const dashboard = { repoDir, dbPath: path.join(repoDir, "dashboard.db"), actorEmail: "lead@localhost" };
      setTrustDialStage({ ...dashboard, dbPath, stage: "approval" });
      await setSharedTrustDialStage(storage, { ...dashboard, stage: "shadow" });
      assert.equal((await loadSharedTrustDialState(runner)).stage, "shadow");
      await storage.putObject(STORAGE_KEYS.trustStage, "{");
      await assert.rejects(loadSharedTrustDialState(runner), /on hold/);
      await storage.putObject(STORAGE_KEYS.trustStage, JSON.stringify({ stage: "invalid" }));
      await assert.rejects(loadSharedTrustDialState(runner), /on hold/);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("returns safe defaults on missing, empty, or uninitialized SQLite databases and respects AGENT_TRUST_MODE", () => {
    const tmpDir = makeTempRepoDir("liftoff-trust-defaults-");
    try {
      // 1. Fresh repo with no agent.config.env and no SQLite file defaults to "approval"
      const initial = loadTrustDialState(tmpDir);
      assert.equal(initial.stage, "approval");
      assert.equal(initial.stageLabel, "Approval Required");
      assert.equal(initial.totalReviewedItems, 0);
      assert.equal(initial.matchedItems, 0);
      assert.equal(initial.mismatchedItems, 0);
      assert.equal(initial.distinctRunsReviewed, 0);
      assert.equal(initial.agreementRate, 0);
      assert.equal(initial.minRequiredReviews, 10);
      assert.equal(initial.minRequiredRuns, 3);
      assert.equal(initial.minAgreementRate, 0.9);
      assert.equal(initial.readyForNextStage, false);
      assert.equal(initial.recommendedNextStage, null);
      assert.equal(initial.recentReviews.length, 0);
      assert.match(initial.plainEnglishStatus, /Approval Required active/);

      // 2. Repo with AGENT_TRUST_MODE="shadow" falls back to "shadow"
      const cfgPath = path.join(tmpDir, "agent.config.env");
      fs.writeFileSync(
        cfgPath,
        'AGENT_SLUG="shadow-migration"\nAGENT_TRUST_MODE="shadow"\n',
        "utf8",
      );
      const shadowFallback = loadTrustDialState(tmpDir);
      assert.equal(shadowFallback.stage, "shadow");
      assert.equal(shadowFallback.stageLabel, "Shadow Mode (Silent)");
      assert.equal(shadowFallback.readyForNextStage, false);
      assert.equal(shadowFallback.recommendedNextStage, null);

      // 3. Fresh SQLite file with zero tables in sqlite_master does not throw via openReadOnlySqlite
      const emptyDbPath = path.join(tmpDir, "fresh-uninitialized.db");
      const rawSqlite = new DatabaseSync(emptyDbPath);
      rawSqlite.close();

      const fromEmptySqlite = loadTrustDialState(tmpDir, emptyDbPath);
      assert.equal(fromEmptySqlite.stage, "shadow");
      assert.equal(fromEmptySqlite.stageLabel, "Shadow Mode (Silent)");
      assert.equal(fromEmptySqlite.totalReviewedItems, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("transitions shadow -> approval -> autopilot, updates agent.config.env conditionally, and appends security_audit_log events", () => {
    const tmpDir = makeTempRepoDir("liftoff-trust-transitions-");
    try {
      // Without agent.config.env present, setTrustDialStage should not create one
      const stageShadow = setTrustDialStage({
        repoDir: tmpDir,
        stage: "shadow",
        actorEmail: "lead@acme.example",
      });
      assert.equal(stageShadow.stage, "shadow");
      assert.equal(stageShadow.stageLabel, "Shadow Mode (Silent)");
      assert.equal(stageShadow.updatedBy, "lead@acme.example");
      assert.equal(fs.existsSync(path.join(tmpDir, "agent.config.env")), false);

      // Create agent.config.env and verify persistConfigEnv updates AGENT_TRUST_MODE while keeping other keys
      const cfgPath = path.join(tmpDir, "agent.config.env");
      fs.writeFileSync(
        cfgPath,
        '# Team runtime config\nAGENT_SLUG="ops-agent"\nAGENT_TRUST_MODE="shadow"\n',
        "utf8",
      );

      const stageApproval = setTrustDialStage({
        repoDir: tmpDir,
        stage: "approval",
        actorEmail: "vp-ops@acme.example",
      });
      assert.equal(stageApproval.stage, "approval");
      assert.equal(stageApproval.stageLabel, "Approval Required");
      const parsedAfterApproval = parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"));
      assert.equal(parsedAfterApproval.AGENT_SLUG, "ops-agent");
      assert.equal(parsedAfterApproval.AGENT_TRUST_MODE, "approval");

      // persistConfigEnv: false updates SQLite state without mutating agent.config.env
      const stageAutopilotNoEnv = setTrustDialStage({
        repoDir: tmpDir,
        stage: "autopilot",
        actorEmail: "vp-ops@acme.example",
        persistConfigEnv: false,
      });
      assert.equal(stageAutopilotNoEnv.stage, "autopilot");
      assert.equal(stageAutopilotNoEnv.stageLabel, "Guardrailed Autopilot");
      assert.equal(stageAutopilotNoEnv.readyForNextStage, false);
      assert.equal(stageAutopilotNoEnv.recommendedNextStage, null);
      assert.equal(
        parseEnvFileContent(fs.readFileSync(cfgPath, "utf8")).AGENT_TRUST_MODE,
        "approval",
      );

      // Default persistConfigEnv updates agent.config.env to "autopilot"
      setTrustDialStage({
        repoDir: tmpDir,
        stage: "autopilot",
        actorEmail: "vp-ops@acme.example",
      });
      assert.equal(
        parseEnvFileContent(fs.readFileSync(cfgPath, "utf8")).AGENT_TRUST_MODE,
        "autopilot",
      );

      // Reload via read-only helper and verify SQLite kv_state + hash-chained security_audit_log
      const reloaded = loadTrustDialState(tmpDir);
      assert.equal(reloaded.stage, "autopilot");
      assert.equal(reloaded.stageLabel, "Guardrailed Autopilot");

      const dbPath = path.join(tmpDir, ".agent-data", "agent.db");
      const db = new AgentDatabase(dbPath, { readOnly: true });
      try {
        const kvStored = db.getState<{ stage?: string }>(TRUST_DIAL_KV_KEY);
        assert.equal(kvStored?.stage, "autopilot");

        const auditEvents = db
          .listSecurityAuditEvents(20)
          .filter((ev) => ev.eventType === "trust_dial_stage_changed");
        assert.equal(auditEvents.length, 4);
        assert.equal(auditEvents[0]?.actor, "vp-ops@acme.example");

        const chainStatus = db.verifySecurityAuditChain();
        assert.equal(chainStatus.valid, true);
      } finally {
        db.close();
      }

      // Invalid stage value throws cleanly
      assert.throws(
        () =>
          setTrustDialStage({
            repoDir: tmpDir,
            stage: "yolo" as TrustDialStage,
            actorEmail: "vp-ops@acme.example",
          }),
        /Invalid trust dial stage/,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("aggregates human match/mismatch reviews across 3 shadow runs, deduplicates updates, records mismatch annotations, and reaches 100% graduation readiness", () => {
    const tmpDir = makeTempRepoDir("liftoff-trust-reviews-");
    try {
      fs.writeFileSync(path.join(tmpDir, "agent.config.env"), 'AGENT_TRUST_MODE="shadow"\n', "utf8");

      // Shadow Run 1: 6 matched items (6/6, 1 run -> not ready yet)
      for (let i = 1; i <= 6; i += 1) {
        recordTrustItemReview({
          repoDir: tmpDir,
          runId: "shadow-run-1",
          itemId: `item-${i}`,
          verdict: "match",
          reviewerEmail: "reviewer@acme.example",
        });
      }
      const afterRun1 = loadTrustDialState(tmpDir);
      assert.equal(afterRun1.stage, "shadow");
      assert.equal(afterRun1.totalReviewedItems, 6);
      assert.equal(afterRun1.matchedItems, 6);
      assert.equal(afterRun1.distinctRunsReviewed, 1);
      assert.equal(afterRun1.agreementRate, 1);
      assert.equal(afterRun1.readyForNextStage, false);
      assert.equal(afterRun1.recommendedNextStage, null);

      // Shadow Run 2: 6 more matched items (12/12 >= 10 reviews, 100%, but only 2 distinct runs < 3)
      for (let i = 7; i <= 12; i += 1) {
        recordTrustItemReview({
          repoDir: tmpDir,
          runId: "shadow-run-2",
          itemId: `item-${i}`,
          verdict: "match",
          reviewerEmail: "reviewer@acme.example",
        });
      }
      const afterRun2 = loadTrustDialState(tmpDir);
      assert.equal(afterRun2.totalReviewedItems, 12);
      assert.equal(afterRun2.distinctRunsReviewed, 2);
      assert.equal(afterRun2.readyForNextStage, false);
      assert.equal(afterRun2.recommendedNextStage, null);
      assert.match(afterRun2.plainEnglishStatus, /need 1 more distinct run/);

      // Shadow Run 3: initially record 3 matches and 3 mismatches (15/18 = 83.33% < 90% threshold)
      for (let i = 13; i <= 15; i += 1) {
        recordTrustItemReview({
          repoDir: tmpDir,
          runId: "shadow-run-3",
          itemId: `item-${i}`,
          verdict: "match",
          reviewerEmail: "reviewer@acme.example",
        });
      }
      for (let i = 16; i <= 18; i += 1) {
        recordTrustItemReview({
          repoDir: tmpDir,
          runId: "shadow-run-3",
          itemId: `item-${i}`,
          verdict: "mismatch",
          reviewerEmail: "reviewer@acme.example",
          note:
            i === 18
              ? "Escalation owner mismatched; debug token sk-proj-1234567890abcdefghijklmnop"
              : undefined,
        });
      }

      const belowAgreement = loadTrustDialState(tmpDir);
      assert.equal(belowAgreement.totalReviewedItems, 18);
      assert.equal(belowAgreement.matchedItems, 15);
      assert.equal(belowAgreement.mismatchedItems, 3);
      assert.equal(belowAgreement.distinctRunsReviewed, 3);
      assert.equal(belowAgreement.agreementRate, 0.8333);
      assert.equal(belowAgreement.readyForNextStage, false);
      assert.equal(belowAgreement.recommendedNextStage, null);
      assert.match(belowAgreement.plainEnglishStatus, /90%\+ agreement/);

      // Verify mismatch with note recorded an item annotation in AgentDatabase and scrubbed secrets
      const dbPath = path.join(tmpDir, ".agent-data", "agent.db");
      const db = new AgentDatabase(dbPath, { readOnly: true });
      try {
        const item18Annotations = db.listAnnotations("item", "item-18");
        assert.equal(item18Annotations.length, 1);
        assert.equal(item18Annotations[0]?.formKind, "trust_review_mismatch");
        assert.equal(item18Annotations[0]?.authorEmail, "reviewer@acme.example");
        assert.match(item18Annotations[0]?.note ?? "", /\[REDACTED\]/);

        // Mismatch without note should not create an annotation
        const item16Annotations = db.listAnnotations("item", "item-16");
        assert.equal(item16Annotations.length, 0);

        assert.equal(db.scanForSecrets().length, 0);
      } finally {
        db.close();
      }

      // Deduplicate by runId + itemId + reviewerEmail: re-reviewing items 16..18 as "match" replaces prior verdicts
      for (let i = 16; i <= 18; i += 1) {
        recordTrustItemReview({
          repoDir: tmpDir,
          runId: "shadow-run-3",
          itemId: `item-${i}`,
          verdict: "match",
          reviewerEmail: "Reviewer@Acme.Example",
        });
      }

      const readyShadow = loadTrustDialState(tmpDir);
      assert.equal(readyShadow.stage, "shadow");
      assert.equal(readyShadow.stageLabel, "Shadow Mode (Silent)");
      assert.equal(readyShadow.totalReviewedItems, 18);
      assert.equal(readyShadow.matchedItems, 18);
      assert.equal(readyShadow.mismatchedItems, 0);
      assert.equal(readyShadow.distinctRunsReviewed, 3);
      assert.equal(readyShadow.agreementRate, 1);
      assert.equal(readyShadow.readyForNextStage, true);
      assert.equal(readyShadow.recommendedNextStage, "approval");
      assert.equal(
        readyShadow.plainEnglishStatus,
        "18/18 items matched human review across 3 shadow runs (100%): ready to graduate to Approval Required.",
      );
      assert.equal(readyShadow.recentReviews.length, 18);

      // Graduate to Approval Required, then Guardrailed Autopilot while retaining review history
      const graduatedApproval = setTrustDialStage({
        repoDir: tmpDir,
        stage: "approval",
        actorEmail: "lead@acme.example",
      });
      assert.equal(graduatedApproval.stage, "approval");
      assert.equal(graduatedApproval.totalReviewedItems, 18);
      assert.equal(graduatedApproval.readyForNextStage, true);
      assert.equal(graduatedApproval.recommendedNextStage, "autopilot");

      const graduatedAutopilot = setTrustDialStage({
        repoDir: tmpDir,
        stage: "autopilot",
        actorEmail: "lead@acme.example",
      });
      assert.equal(graduatedAutopilot.stage, "autopilot");
      assert.equal(graduatedAutopilot.totalReviewedItems, 18);
      assert.equal(graduatedAutopilot.readyForNextStage, false);
      assert.equal(graduatedAutopilot.recommendedNextStage, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces evaluateTrustModeExecutionGate boundaries across shadow, approval, and guardrailed autopilot", () => {
    // 1. Shadow mode holds everything silently and suppresses outbound digests
    const shadowRoutine = evaluateTrustModeExecutionGate({ stage: "shadow" });
    assert.equal(shadowRoutine.allowOutboundDigest, false);
    assert.equal(shadowRoutine.actionDisposition, "hold_silent_shadow");

    const shadowHighRisk = evaluateTrustModeExecutionGate({
      stage: "shadow",
      isExternalClientTarget: true,
      isLiveCmsPublish: true,
      exceedsSpendOrBulkCap: true,
    });
    assert.equal(shadowHighRisk.allowOutboundDigest, false);
    assert.equal(shadowHighRisk.actionDisposition, "hold_silent_shadow");

    // 2. Approval mode permits outbound digests and stages all actions for human signoff
    const approvalRoutine = evaluateTrustModeExecutionGate({ stage: "approval" });
    assert.equal(approvalRoutine.allowOutboundDigest, true);
    assert.equal(approvalRoutine.actionDisposition, "stage_for_approval");

    // 3. Guardrailed Autopilot auto-executes routine internal actions within caps
    const autopilotRoutine = evaluateTrustModeExecutionGate({
      stage: "autopilot",
      isExternalClientTarget: false,
      isLiveCmsPublish: false,
      exceedsSpendOrBulkCap: false,
    });
    assert.equal(autopilotRoutine.allowOutboundDigest, true);
    assert.equal(autopilotRoutine.actionDisposition, "auto_execute_within_caps");

    // 4. Guardrailed Autopilot stages actions whenever any safety boundary triggers
    const autopilotExternal = evaluateTrustModeExecutionGate({
      stage: "autopilot",
      isExternalClientTarget: true,
    });
    assert.equal(autopilotExternal.allowOutboundDigest, true);
    assert.equal(autopilotExternal.actionDisposition, "stage_for_approval");
    assert.match(autopilotExternal.reason, /external client target/);

    const autopilotCms = evaluateTrustModeExecutionGate({
      stage: "autopilot",
      isLiveCmsPublish: true,
    });
    assert.equal(autopilotCms.allowOutboundDigest, true);
    assert.equal(autopilotCms.actionDisposition, "stage_for_approval");
    assert.match(autopilotCms.reason, /live CMS publish/);

    const autopilotCap = evaluateTrustModeExecutionGate({
      stage: "autopilot",
      exceedsSpendOrBulkCap: true,
    });
    assert.equal(autopilotCap.allowOutboundDigest, true);
    assert.equal(autopilotCap.actionDisposition, "stage_for_approval");
    assert.match(autopilotCap.reason, /spend or bulk cap exceeded/);
  });
});
