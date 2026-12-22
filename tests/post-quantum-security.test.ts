import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import {
  computeQuantumSafeDualDigest,
  generateHybridPqcKemKeyPair,
  generateHybridPqcSigningKeyPair,
  inspectPqcCapabilities,
  openHybridPqcEnvelope,
  resetPqcCapabilityCacheForTests,
  sealHybridPqcEnvelope,
  signHybridPqcPayload,
  verifyHybridPqcPayload,
  verifyQuantumSafeDualDigest,
  type HybridPqcSealedEnvelope,
  type HybridPqcSignatureBundle,
} from "../src/security/pqc.ts";

function flipFirstByteBase64(encoded: string): string {
  const bytes = Buffer.from(encoded, "base64");
  assert.ok(bytes.byteLength > 0, "Expected non-empty base64 buffer");
  bytes.writeUInt8((bytes.readUInt8(0) ^ 0xff) & 0xff, 0);
  return bytes.toString("base64");
}

function flipFirstHexChar(hex: string): string {
  assert.ok(hex.length > 0, "Expected non-empty hex digest");
  const first = hex.startsWith("0") ? "1" : "0";
  return `${first}${hex.slice(1)}`;
}

function isOpenSslAtLeast35(version: string): boolean {
  const match = /^(\d+)\.(\d+)/.exec(version.trim());
  if (!match) {
    return false;
  }
  const major = Number(match[1] ?? "0");
  const minor = Number(match[2] ?? "0");
  return major > 3 || (major === 3 && minor >= 5);
}

describe("Post-Quantum Cryptography (PQC) & CNSA 2.0 Capability Engine", () => {
  it("probes OpenSSL capabilities, caches results, and returns factual Grover/Shor threat guidance", () => {
    resetPqcCapabilityCacheForTests();
    const report = inspectPqcCapabilities();

    assert.equal(report.opensslVersion, process.versions.openssl ?? "unknown");
    assert.equal(report.nodeVersion, process.version);
    assert.equal(report.sha3_256, true);
    assert.equal(report.sha384, true);
    assert.equal(report.sha512, true);
    assert.equal(report.aes256Gcm, true);

    assert.equal(
      report.activeSignatureSuite,
      report.mlDsa65 ? "hybrid-ml-dsa-65-ed25519" : "ed25519-sha512-classical",
    );
    assert.equal(
      report.activeKemSuite,
      report.mlKem768 ? "hybrid-ml-kem-768-x25519" : "x25519-hkdf-sha512-classical",
    );

    if (isOpenSslAtLeast35(report.opensslVersion)) {
      assert.equal(report.mlKem768, true);
      assert.equal(report.mlDsa65, true);
      assert.equal(report.slhDsaSha2_128s, true);
      assert.equal(report.cnsa2Ready, true);
    }

    const sym = report.quantumThreatMatrix.symmetricAndHashes;
    assert.equal(sym.threatModel, "grover-square-root-speedup");
    assert.match(sym.summary, /AES-256-GCM/);
    assert.match(sym.summary, /128-bit/);
    assert.match(sym.summary, /SHA-384/);
    assert.match(sym.summary, /SHA3-256/);

    const asym = report.quantumThreatMatrix.asymmetricSignaturesAndKeyExchange;
    assert.equal(asym.threatModel, "shor-polynomial-break");
    assert.match(asym.summary, /Harvest-Now-Decrypt-Later \(HNDL\)/);
    assert.match(asym.mitigation, /ML-KEM-768/);
    assert.match(asym.mitigation, /ML-DSA-65/);

    // Mutating caller copy must not corrupt cached report
    sym.affectedPrimitives.push("MUTATED");
    const cached = inspectPqcCapabilities();
    assert.ok(!cached.quantumThreatMatrix.symmetricAndHashes.affectedPrimitives.includes("MUTATED"));
  });
});

describe("CNSA 2.0 + FIPS 202 Quantum-Safe Dual Digest", () => {
  it("computes deterministic SHA-256, SHA-384, and SHA3-256 digests and rejects tampering on every field", () => {
    const sample = "liftoff-audit-record:seq=42;action=publish";
    const fromStr = computeQuantumSafeDualDigest(sample);
    const fromBuf = computeQuantumSafeDualDigest(Buffer.from(sample, "utf8"));

    assert.deepEqual(fromStr, fromBuf);
    assert.equal(fromStr.suite, "cnsa2-dual-sha256-sha384-sha3");
    assert.equal(fromStr.sha256.length, 64);
    assert.equal(fromStr.sha384.length, 96);
    assert.equal(fromStr.sha3_256.length, 64);
    assert.equal(
      fromStr.sha256,
      crypto.createHash("sha256").update(sample, "utf8").digest("hex"),
    );
    assert.equal(
      fromStr.combinedTag,
      `sha256:${fromStr.sha256};sha384:${fromStr.sha384}`,
    );

    // Valid full and partial verification
    assert.equal(verifyQuantumSafeDualDigest(sample, fromStr), true);
    assert.equal(verifyQuantumSafeDualDigest(sample, { sha256: fromStr.sha256 }), true);
    assert.equal(verifyQuantumSafeDualDigest(sample, { sha384: fromStr.sha384 }), true);
    assert.equal(verifyQuantumSafeDualDigest(sample, { sha3_256: fromStr.sha3_256 }), true);
    assert.equal(verifyQuantumSafeDualDigest(sample, { combinedTag: fromStr.combinedTag }), true);

    // Empty expected object must fail closed
    assert.equal(verifyQuantumSafeDualDigest(sample, {}), false);

    // Tamper detection across sha256, sha384, sha3_256, combinedTag, and payload
    assert.equal(
      verifyQuantumSafeDualDigest(sample, {
        ...fromStr,
        sha256: flipFirstHexChar(fromStr.sha256),
      }),
      false,
    );
    assert.equal(
      verifyQuantumSafeDualDigest(sample, {
        ...fromStr,
        sha384: flipFirstHexChar(fromStr.sha384),
      }),
      false,
    );
    assert.equal(
      verifyQuantumSafeDualDigest(sample, {
        ...fromStr,
        sha3_256: flipFirstHexChar(fromStr.sha3_256),
      }),
      false,
    );
    assert.equal(
      verifyQuantumSafeDualDigest(sample, {
        ...fromStr,
        combinedTag: `sha256:${flipFirstHexChar(fromStr.sha256)};sha384:${fromStr.sha384}`,
      }),
      false,
    );
    assert.equal(verifyQuantumSafeDualDigest(`${sample}:tampered`, fromStr), false);
  });
});

describe("Hybrid Post-Quantum Detached Signatures (ML-DSA-65 + Ed25519)", () => {
  it("signs and verifies hybrid bundles and rejects payload, Ed25519, ML-DSA-65, or downgrade tampering", () => {
    const caps = inspectPqcCapabilities();
    const keys = generateHybridPqcSigningKeyPair();
    const payload = JSON.stringify({
      artifact: "agent/RUBRIC.md",
      commit: "9f86d081884c7d659a2feaa0c55ad015",
    });

    const bundle = signHybridPqcPayload(payload, keys);
    assert.equal(bundle.schemaVersion, "liftoff.pqc.sig.v1");
    assert.equal(bundle.suite, keys.suite);

    const verified = verifyHybridPqcPayload(payload, bundle, {
      suite: keys.suite,
      ed25519PublicKeyPem: keys.ed25519PublicKeyPem,
      mlDsa65PublicKeyPem: keys.mlDsa65PublicKeyPem,
    });
    assert.equal(verified.valid, true);
    assert.equal(verified.suite, keys.suite);

    // 1. Tampered payload fails
    const badPayloadResult = verifyHybridPqcPayload(`${payload} `, bundle, keys);
    assert.equal(badPayloadResult.valid, false);

    // 2. Tampered Ed25519 signature fails
    const badEdBundle: HybridPqcSignatureBundle = {
      ...bundle,
      ed25519SignatureB64: flipFirstByteBase64(bundle.ed25519SignatureB64),
    };
    const badEdResult = verifyHybridPqcPayload(payload, badEdBundle, keys);
    assert.equal(badEdResult.valid, false);

    // 3. When ML-DSA-65 is supported, verify PQC signature tamper + downgrade rejection
    if (caps.mlDsa65) {
      assert.equal(keys.suite, "hybrid-ml-dsa-65-ed25519");
      assert.ok(bundle.mlDsa65SignatureB64, "Expected mlDsa65SignatureB64 in hybrid bundle");
      assert.ok(keys.mlDsa65PublicKeyPem, "Expected mlDsa65PublicKeyPem in hybrid keypair");

      const badPqcBundle: HybridPqcSignatureBundle = {
        ...bundle,
        mlDsa65SignatureB64: flipFirstByteBase64(bundle.mlDsa65SignatureB64),
      };
      const badPqcResult = verifyHybridPqcPayload(payload, badPqcBundle, keys);
      assert.equal(badPqcResult.valid, false);

      const strippedPqcBundle: HybridPqcSignatureBundle = {
        schemaVersion: bundle.schemaVersion,
        suite: "ed25519-sha512-classical",
        dualDigest: bundle.dualDigest,
        ed25519SignatureB64: bundle.ed25519SignatureB64,
        signedAt: bundle.signedAt,
      };
      const downgradeResult = verifyHybridPqcPayload(payload, strippedPqcBundle, keys);
      assert.equal(downgradeResult.valid, false);
    }
  });

  it("supports classical-hardened Ed25519 fallback keypairs and rejects signature tampering", () => {
    const classicalKeys = generateHybridPqcSigningKeyPair({ forceClassicalFallback: true });
    assert.equal(classicalKeys.suite, "ed25519-sha512-classical");
    assert.equal(classicalKeys.mlDsa65PublicKeyPem, undefined);

    const payload = Buffer.from("classical-fallback-manifest-v1", "utf8");
    const bundle = signHybridPqcPayload(payload, classicalKeys);
    assert.equal(bundle.suite, "ed25519-sha512-classical");
    assert.equal(bundle.mlDsa65SignatureB64, undefined);

    assert.equal(verifyHybridPqcPayload(payload, bundle, classicalKeys).valid, true);
    assert.equal(
      verifyHybridPqcPayload(
        payload,
        {
          ...bundle,
          ed25519SignatureB64: flipFirstByteBase64(bundle.ed25519SignatureB64),
        },
        classicalKeys,
      ).valid,
      false,
    );
  });
});

describe("Hybrid Post-Quantum Key Encapsulation & HNDL Envelope (ML-KEM-768 + X25519)", () => {
  it("performs round-trip hybrid encryption/decryption and rejects AAD mismatch or ciphertext tampering", () => {
    const caps = inspectPqcCapabilities();
    const recipient = generateHybridPqcKemKeyPair();
    const secretPayload = Buffer.from(
      "LIFTOFF_VAULT_MASTER_SECRET=0123456789abcdef0123456789abcdef",
      "utf8",
    );
    const aad = "tenant=acme-prod;purpose=hndl-vault-sync";

    const envelope1 = sealHybridPqcEnvelope(
      secretPayload,
      {
        suite: recipient.suite,
        x25519PublicKeyPem: recipient.x25519PublicKeyPem,
        mlKem768PublicKeyPem: recipient.mlKem768PublicKeyPem,
      },
      aad,
    );
    const envelope2 = sealHybridPqcEnvelope(secretPayload, recipient, aad);

    // Ephemeral KEM produces distinct ciphertexts and ephemeral X25519 keys per seal
    assert.notEqual(envelope1.ephemeralX25519PublicKeyPem, envelope2.ephemeralX25519PublicKeyPem);
    assert.notEqual(envelope1.ciphertextB64, envelope2.ciphertextB64);

    const opened = openHybridPqcEnvelope(envelope1, recipient, aad);
    assert.deepEqual(opened, secretPayload);

    // Also supports empty payloads without AAD
    const emptyEnv = sealHybridPqcEnvelope("", recipient);
    assert.equal(openHybridPqcEnvelope(emptyEnv, recipient).toString("utf8"), "");

    // 1. AAD mismatch rejection (wrong AAD, omitted AAD, or unexpected AAD)
    assert.throws(() => {
      openHybridPqcEnvelope(envelope1, recipient, "tenant=other;purpose=hndl-vault-sync");
    });
    assert.throws(() => {
      openHybridPqcEnvelope(envelope1, recipient);
    });
    assert.throws(() => {
      openHybridPqcEnvelope(emptyEnv, recipient, "unexpected-aad");
    });

    // 2. Ciphertext and GCM authentication tag tamper rejection
    const badCiphertextEnv: HybridPqcSealedEnvelope = {
      ...envelope1,
      ciphertextB64: flipFirstByteBase64(envelope1.ciphertextB64),
    };
    assert.throws(() => {
      openHybridPqcEnvelope(badCiphertextEnv, recipient, aad);
    });

    const badTagEnv: HybridPqcSealedEnvelope = {
      ...envelope1,
      authTagB64: flipFirstByteBase64(envelope1.authTagB64),
    };
    assert.throws(() => {
      openHybridPqcEnvelope(badTagEnv, recipient, aad);
    });

    // 3. When ML-KEM-768 is supported, verify ML-KEM ciphertext tamper & downgrade rejection
    if (caps.mlKem768) {
      assert.equal(recipient.suite, "hybrid-ml-kem-768-x25519");
      assert.ok(envelope1.mlKem768CiphertextB64, "Expected mlKem768CiphertextB64 in hybrid envelope");

      const tamperedKemEnv: HybridPqcSealedEnvelope = {
        ...envelope1,
        mlKem768CiphertextB64: flipFirstByteBase64(envelope1.mlKem768CiphertextB64),
      };
      assert.throws(() => {
        openHybridPqcEnvelope(tamperedKemEnv, recipient, aad);
      });

      const wrongRecipient = generateHybridPqcKemKeyPair();
      assert.throws(() => {
        openHybridPqcEnvelope(envelope1, wrongRecipient, aad);
      });
    }
  });

  it("supports classical X25519 + HKDF-SHA-512 + AES-256-GCM fallback envelopes cleanly", () => {
    const classicalRecipient = generateHybridPqcKemKeyPair({ forceClassicalFallback: true });
    assert.equal(classicalRecipient.suite, "x25519-hkdf-sha512-classical");
    assert.equal(classicalRecipient.mlKem768PublicKeyPem, undefined);

    const message = "fallback-secret-payload";
    const env = sealHybridPqcEnvelope(message, classicalRecipient, "fallback-aad");
    assert.equal(env.suite, "x25519-hkdf-sha512-classical");
    assert.equal(env.mlKem768CiphertextB64, undefined);

    const decrypted = openHybridPqcEnvelope(env, classicalRecipient, "fallback-aad");
    assert.equal(decrypted.toString("utf8"), message);

    assert.throws(() => {
      openHybridPqcEnvelope(env, classicalRecipient, "wrong-aad");
    });
  });
});
