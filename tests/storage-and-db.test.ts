import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { PreconditionFailedError, STORAGE_KEYS } from "../src/storage/adapter.ts";
import {
  AgentDatabase,
  type AnnotationRecord,
  publishDatabaseToStorage,
  syncDatabaseFromStorage,
} from "../src/storage/db.ts";
import { LocalStorageAdapter } from "../src/storage/local.ts";

describe("LocalStorageAdapter preconditions and SQLite sync", () => {
  it("enforces optimistic version preconditions and merges append-only UI annotations", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-starter-storage-"));
    try {
      const bucketDir = path.join(tmpRoot, "bucket");
      const storage = new LocalStorageAdapter(bucketDir);

      // Initial write with version "0" (must not exist yet)
      const v1 = await storage.putObject("test/hello.txt", "first", { ifVersionMatch: "0" });
      assert.equal(v1.version, "1");

      // Conflicting write with stale version "0" must fail
      await assert.rejects(
        () => storage.putObject("test/hello.txt", "conflict", { ifVersionMatch: "0" }),
        PreconditionFailedError,
      );

      // Write initial SQLite DB from writer A and publish to storage
      const writerDbPath = path.join(tmpRoot, "writer", "agent.db");
      const dbA = new AgentDatabase(writerDbPath);
      dbA.setCachedStep("triage:1", "sha-abc", { ok: true });
      assert.deepEqual(dbA.getCachedStep("triage:1", "sha-abc"), { ok: true });
      assert.equal(dbA.getCachedStep("triage:1", "sha-other"), undefined);
      dbA.close();

      const pub = await publishDatabaseToStorage(writerDbPath, storage, "20261217T120000Z", "0");
      assert.equal(pub.uploadedVersion, "1");

      // Simulate UI writing an append-only annotation while runner is offline
      const ann: AnnotationRecord = {
        id: "ann-test-1",
        createdAt: "2026-12-17T12:05:00Z",
        authorEmail: "operator@example.com",
        targetKind: "item",
        targetId: "sig-101",
        formKind: "item_override",
        note: "Escalated to infra lead",
        payload: { priority: "critical", actionRequired: true },
      };
      await storage.putObject(
        `${STORAGE_KEYS.annotationsPrefix}/${ann.id}.json`,
        JSON.stringify(ann),
        { contentType: "application/json" },
      );

      // Sync into a fresh runner directory and verify both DB state and annotation arrived
      const replicaDbPath = path.join(tmpRoot, "replica", "agent.db");
      const syncRes = await syncDatabaseFromStorage(replicaDbPath, storage);
      assert.equal(syncRes.pulledRemoteDb, true);
      assert.equal(syncRes.mergedAnnotations, 1);

      const dbB = new AgentDatabase(replicaDbPath, { readOnly: true });
      try {
        assert.deepEqual(dbB.getCachedStep("triage:1", "sha-abc"), { ok: true });
        const notes = dbB.listAnnotations("item", "sig-101");
        assert.equal(notes.length, 1);
        assert.equal(notes[0]?.note, "Escalated to infra lead");
      } finally {
        dbB.close();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
