import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { z } from "zod";
import { shouldHoldOutbound } from "../src/agent/trust-dial.ts";
import { controlEvidence, observeSandboxLaunch, recordControl, withRunnerEvidence } from "../src/security/control-evidence.ts";
import { assertSafeExternalUrl } from "../src/security/network-guard.ts";
import { deploymentEvidence, formatDeploymentEvidence } from "../src/security/provider-review.ts";
import { DisabledStorageAdapter } from "../src/storage/adapter.ts";

const missingKey = /Supply both/;
const differentScope = /match this host/;
const invalidSignature = /Could not verify/;
const expiredReview = /expired/;
const invalidDates = /event dates/;
const missingRecord = /supporting record/;
const invalidAssessment = /assessment/;

function temporaryDirectory(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-controls-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}

it("reads the requested directory without creating records or claiming provider verification", t => {
  const cwd = temporaryDirectory(t);
  const dataDir = path.join(cwd, "data");
  const json = execFileSync(process.execPath, [path.resolve("bin/liftoff.mjs"), "evidence", "--dir", dataDir, "--json"], {
    cwd, encoding: "utf8", env: { HOME: cwd, PATH: process.env.PATH }, timeout: 15_000,
  });
  const report = z.object({
    scopeId: z.string().length(64),
    observations: z.array(z.object({ status: z.literal("unobserved") })).min(1),
    signedReview: z.null(),
  }).parse(JSON.parse(json));
  assert.equal(fs.existsSync(dataDir), false);
  assert.equal(report.scopeId, controlEvidence(dataDir).scopeId);
  assert.notEqual(report.scopeId, controlEvidence(cwd).scopeId);
});

it("records a native launch only after the process actually starts", async t => {
  const dir = temporaryDirectory(t);
  await withRunnerEvidence(dir, async () => {
    const missing = spawn(path.join(dir, "missing"), [], { cwd: dir, stdio: "ignore" });
    observeSandboxLaunch(missing, "native", "read-only");
    await once(missing, "error");
    assert.ok(controlEvidence(dir).observations.every(row => row.status === "unobserved"));
    const child = spawn(process.execPath, ["--version"], { cwd: dir, stdio: "ignore" });
    observeSandboxLaunch(child, "native", "read-only");
    const [code] = await once(child, "exit");
    assert.equal(code, 0);
    const report = controlEvidence(dir);
    assert.equal(report.observations.find(row => row.control === "sandboxLaunch")?.value, "native");
    assert.equal(report.observations.find(row => row.control === "workspaceLaunch")?.value, "read-only");
  });
});

it("keeps concurrent trust and URL policy decisions local and records no destinations", async t => {
  const root = temporaryDirectory(t);
  const checks = ["shadow", "approval"].map(async name => {
    const dir = path.join(root, name);
    const silent = name === "shadow";
    await withRunnerEvidence(dir, async () => {
      const hold = await shouldHoldOutbound({
        repoDir: dir, dbPath: path.join(dir, "agent.db"), storage: new DisabledStorageAdapter(),
        trustMode: silent ? "shadow" : "approval",
      });
      assert.equal(hold, silent);
      assertSafeExternalUrl("https://example.org/", {
        allowedEgressHosts: silent ? ["example.org"] : [], allowPrivateNetworks: false, blockLoopback: true,
      });
    });
    const evidence = controlEvidence(dir);
    const result = new Map(evidence.observations.map(item => [item.control, item.value]));
    assert.equal(result.get("trust"), name);
    assert.equal(result.get("outboundCheck"), silent ? "host-list" : "no-host-list");
    assert.equal(result.get("privateNetworks"), "restricted");
    assert.equal(result.get("loopback"), "blocked");
    assert.equal(result.get("sandboxLaunch"), undefined);
    assert.ok(!JSON.stringify(evidence).includes("example.org"));
    assert.equal(recordControl(dir, "trust", "example.org"), false);
    const file = path.join(dir, "control-evidence", evidence.scopeId, "trust.json");
    assert.ok(process.platform === "win32" || (fs.statSync(file).mode & 0o777) === 0o600);
    fs.writeFileSync(file, "unreadable");
    assert.equal(controlEvidence(dir).observations.find(row => row.control === "trust")?.status, "unreadable");
  });
  await Promise.all(checks);
});

it("accepts a current scoped review from the supplied signer and preserves unknown outcomes", t => {
  const dir = temporaryDirectory(t);
  const file = path.join(dir, "review.json");
  const keyFile = path.join(dir, "reviewer.pub");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  fs.writeFileSync(keyFile, publicKey.export({ format: "pem", type: "spki" }));
  const now = Date.now();
  const record = controlEvidence(dir);
  const review = {
    version: 1, scopeId: record.scopeId, provider: "docker",
    recordSha256: createHash("sha256").update(JSON.stringify(record)).digest("hex"),
    reviewedAt: new Date(now - 60_000).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
    sandbox: "unknown", network: "unknown", access: "unknown", permissions: "needs-review",
    keyCustody: "unknown", rotatedAt: null, revokedAt: null,
  };
  type ReviewDocument = Omit<typeof review, "rotatedAt"> & { rotatedAt: string | null };
  function writeSigned(document: ReviewDocument) {
    const bytes = Buffer.from(JSON.stringify(document));
    fs.writeFileSync(file, bytes);
    fs.writeFileSync(file + ".sig", sign(null, bytes, privateKey));
  }
  writeSigned(review);
  const report = deploymentEvidence(dir, file, keyFile);
  assert.equal(report.signedReview?.revokedAt, null);
  assert.equal(report.signedReview?.permissions, "needs-review");
  assert.ok(formatDeploymentEvidence(report).includes("Credential rotation unverified"));
  const cli = execFileSync(process.execPath, [
    path.resolve("bin/liftoff.mjs"), "evidence", "--dir", dir, "--review", file, "--review-key", keyFile, "--json",
  ], { cwd: dir, encoding: "utf8", env: { HOME: dir, PATH: process.env.PATH }, timeout: 15_000 });
  const result = z.object({ signedReview: z.object({
    recordSha256: z.string().length(64), signerSha256: z.string().length(64), permissions: z.literal("needs-review"),
  }) }).parse(JSON.parse(cli));
  assert.equal(result.signedReview.recordSha256, review.recordSha256);
  assert.equal(result.signedReview.signerSha256, report.signedReview?.signerSha256);
  assert.throws(() => deploymentEvidence(dir, file), missingKey);
  assert.throws(() => deploymentEvidence(path.join(dir, "other"), file, keyFile), differentScope);
  fs.appendFileSync(file, "\n");
  assert.throws(() => deploymentEvidence(dir, file, keyFile), invalidSignature);
  writeSigned({ ...review, expiresAt: new Date(now - 1).toISOString() });
  assert.throws(() => deploymentEvidence(dir, file, keyFile), expiredReview);
  writeSigned({ ...review, rotatedAt: review.expiresAt });
  assert.throws(() => deploymentEvidence(dir, file, keyFile), invalidDates);
  writeSigned({ ...review, recordSha256: "" });
  assert.throws(() => deploymentEvidence(dir, file, keyFile), missingRecord);
  writeSigned({ ...review, access: "" });
  assert.throws(() => deploymentEvidence(dir, file, keyFile), invalidAssessment);
});
