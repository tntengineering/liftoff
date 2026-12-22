import crypto, { type KeyObject } from "node:crypto";

export type PqcSignatureSuite =
  | "hybrid-ml-dsa-65-ed25519"
  | "ed25519-sha512-classical";

export type PqcKemSuite =
  | "hybrid-ml-kem-768-x25519"
  | "x25519-hkdf-sha512-classical";

export interface QuantumThreatGuidanceEntry {
  threatModel: "grover-square-root-speedup" | "shor-polynomial-break";
  summary: string;
  affectedPrimitives: string[];
  mitigation: string;
  standards: string[];
}

export interface QuantumThreatMatrix {
  symmetricAndHashes: QuantumThreatGuidanceEntry;
  asymmetricSignaturesAndKeyExchange: QuantumThreatGuidanceEntry;
}

export interface PqcCapabilityReport {
  opensslVersion: string;
  nodeVersion: string;
  cnsa2Ready: boolean;
  mlKem768: boolean;
  mlDsa65: boolean;
  slhDsaSha2_128s: boolean;
  sha3_256: boolean;
  sha384: boolean;
  sha512: boolean;
  aes256Gcm: boolean;
  activeSignatureSuite: PqcSignatureSuite;
  activeKemSuite: PqcKemSuite;
  quantumThreatMatrix: QuantumThreatMatrix;
}

export interface QuantumSafeDualDigest {
  suite: "cnsa2-dual-sha256-sha384-sha3";
  sha256: string;
  sha384: string;
  sha3_256: string;
  combinedTag: string;
}

export interface HybridPqcSigningKeyPair {
  suite: PqcSignatureSuite;
  ed25519PublicKeyPem: string;
  ed25519PrivateKeyPem: string;
  mlDsa65PublicKeyPem?: string;
  mlDsa65PrivateKeyPem?: string;
  createdAt?: string;
}

export interface HybridPqcSignatureBundle {
  schemaVersion: "liftoff.pqc.sig.v1";
  suite: PqcSignatureSuite;
  dualDigest: QuantumSafeDualDigest;
  ed25519SignatureB64: string;
  mlDsa65SignatureB64?: string;
  signedAt: string;
}

export interface HybridPqcVerificationResult {
  valid: boolean;
  suite: string;
  reason?: string;
}

export interface HybridPqcKemKeyPair {
  suite: PqcKemSuite;
  x25519PublicKeyPem: string;
  x25519PrivateKeyPem: string;
  mlKem768PublicKeyPem?: string;
  mlKem768PrivateKeyPem?: string;
  createdAt?: string;
}

export interface HybridPqcSealedEnvelope {
  schemaVersion: "liftoff.pqc.kem.v1";
  suite: PqcKemSuite;
  kdf: "hkdf-sha512";
  cipher: "aes-256-gcm";
  ephemeralX25519PublicKeyPem: string;
  mlKem768CiphertextB64?: string;
  hkdfSaltB64: string;
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
  sealedAt: string;
}

interface PemKeyPairEncodingOptions {
  publicKeyEncoding: {
    type: "spki";
    format: "pem";
  };
  privateKeyEncoding: {
    type: "pkcs8";
    format: "pem";
  };
}

interface PemKeyPairOutput {
  publicKey: string;
  privateKey: string;
}

interface RawKeyObjectPairOutput {
  publicKey: KeyObject;
  privateKey: KeyObject;
}

interface KemEncapsulationOutput {
  sharedKey?: Buffer;
  sharedSecret?: Buffer;
  ciphertext: Buffer;
}

type PqcKeyInput = string | Buffer | KeyObject;

type PqcAsymmetricKeyAlgorithm =
  | "ml-dsa-65"
  | "ml-kem-768"
  | "slh-dsa-sha2-128s"
  | "ed25519"
  | "x25519";

interface DynamicPqcCryptoBindings {
  generateKeyPairSync(
    type: PqcAsymmetricKeyAlgorithm,
    options: PemKeyPairEncodingOptions,
  ): PemKeyPairOutput;
  generateKeyPairSync(type: PqcAsymmetricKeyAlgorithm): RawKeyObjectPairOutput;
  encapsulate?: (publicKey: PqcKeyInput) => KemEncapsulationOutput;
  decapsulate?: (
    privateKey: PqcKeyInput,
    ciphertext: NodeJS.ArrayBufferView,
  ) => Buffer;
}

const PEM_KEYPAIR_OPTIONS: PemKeyPairEncodingOptions = {
  publicKeyEncoding: {
    type: "spki",
    format: "pem",
  },
  privateKeyEncoding: {
    type: "pkcs8",
    format: "pem",
  },
};

const SIG_DOMAIN_PREFIX = "liftoff.pqc.sig.v1";
const KEM_HKDF_INFO = "liftoff.pqc.kem.v1";
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const HKDF_SALT_BYTES = 32;
const AES_256_KEY_BYTES = 32;

const pqcCrypto: DynamicPqcCryptoBindings = crypto as unknown as DynamicPqcCryptoBindings;

let cachedCapabilityReport: PqcCapabilityReport | null = null;

function cloneCapabilityReport(report: PqcCapabilityReport): PqcCapabilityReport {
  return {
    ...report,
    quantumThreatMatrix: {
      symmetricAndHashes: {
        ...report.quantumThreatMatrix.symmetricAndHashes,
        affectedPrimitives: [...report.quantumThreatMatrix.symmetricAndHashes.affectedPrimitives],
        standards: [...report.quantumThreatMatrix.symmetricAndHashes.standards],
      },
      asymmetricSignaturesAndKeyExchange: {
        ...report.quantumThreatMatrix.asymmetricSignaturesAndKeyExchange,
        affectedPrimitives: [
          ...report.quantumThreatMatrix.asymmetricSignaturesAndKeyExchange.affectedPrimitives,
        ],
        standards: [...report.quantumThreatMatrix.asymmetricSignaturesAndKeyExchange.standards],
      },
    },
  };
}

function probeKeygenSupport(algorithm: PqcAsymmetricKeyAlgorithm): boolean {
  try {
    const pair = pqcCrypto.generateKeyPairSync(algorithm);
    return Boolean(pair.publicKey && pair.privateKey);
  } catch {
    return false;
  }
}

function probeMlKem768Support(): boolean {
  if (
    typeof pqcCrypto.encapsulate !== "function" ||
    typeof pqcCrypto.decapsulate !== "function"
  ) {
    return false;
  }
  try {
    const pair = pqcCrypto.generateKeyPairSync("ml-kem-768");
    const encapsulated = pqcCrypto.encapsulate(pair.publicKey);
    const shared = encapsulated.sharedKey ?? encapsulated.sharedSecret;
    if (!Buffer.isBuffer(shared) || shared.byteLength === 0) {
      return false;
    }
    const decapsulated = pqcCrypto.decapsulate(pair.privateKey, encapsulated.ciphertext);
    return (
      Buffer.isBuffer(decapsulated) &&
      decapsulated.byteLength === shared.byteLength &&
      crypto.timingSafeEqual(shared, decapsulated)
    );
  } catch {
    return false;
  }
}

function probeMlDsa65Support(): boolean {
  try {
    const pair = pqcCrypto.generateKeyPairSync("ml-dsa-65");
    const probeBytes = Buffer.from("liftoff-pqc-probe", "utf8");
    const signature = crypto.sign(null, probeBytes, pair.privateKey);
    return crypto.verify(null, probeBytes, pair.publicKey, signature);
  } catch {
    return false;
  }
}

/**
 * Probes OpenSSL version and live `node:crypto` support for NIST post-quantum primitives
 * (`ML-KEM-768`, `ML-DSA-65`, `SLH-DSA-SHA2-128s`) and CNSA 2.0 symmetric/hash algorithms.
 * Results are cached after the initial probe so subsequent calls take 0ms.
 */
export function inspectPqcCapabilities(): PqcCapabilityReport {
  if (cachedCapabilityReport !== null) {
    return cloneCapabilityReport(cachedCapabilityReport);
  }

  const hashes = new Set(crypto.getHashes());
  const ciphers = new Set(crypto.getCiphers());

  const mlKem768 = probeMlKem768Support();
  const mlDsa65 = probeMlDsa65Support();
  const slhDsaSha2_128s = probeKeygenSupport("slh-dsa-sha2-128s");
  const sha3_256 = hashes.has("sha3-256");
  const sha384 = hashes.has("sha384");
  const sha512 = hashes.has("sha512");
  const aes256Gcm = ciphers.has("aes-256-gcm");
  const opensslVersion = process.versions.openssl ?? "unknown";

  const activeSignatureSuite: PqcSignatureSuite = mlDsa65
    ? "hybrid-ml-dsa-65-ed25519"
    : "ed25519-sha512-classical";
  const activeKemSuite: PqcKemSuite = mlKem768
    ? "hybrid-ml-kem-768-x25519"
    : "x25519-hkdf-sha512-classical";

  cachedCapabilityReport = {
    opensslVersion,
    nodeVersion: process.version,
    cnsa2Ready: mlKem768 && mlDsa65 && sha384 && aes256Gcm,
    mlKem768,
    mlDsa65,
    slhDsaSha2_128s,
    sha3_256,
    sha384,
    sha512,
    aes256Gcm,
    activeSignatureSuite,
    activeKemSuite,
    quantumThreatMatrix: {
      symmetricAndHashes: {
        threatModel: "grover-square-root-speedup",
        summary:
          "Grover's algorithm provides at most a quadratic (square-root) speedup against symmetric ciphers and cryptographic hashes: AES-256-GCM retains 128-bit post-quantum strength (CNSA 2.0 approved); SHA-256 retains 128-bit quantum preimage resistance, while SHA-384, SHA-512, and SHA3-256 elevate collision and preimage security margins to 192-256 bits.",
        affectedPrimitives: ["AES-128", "SHA-1", "MD5"],
        mitigation:
          "Use AES-256-GCM for authenticated encryption at rest and in transit, and pair SHA-256 backward-compatible digests with CNSA 2.0 SHA-384 and sponge-based SHA3-256.",
        standards: ["CNSA 2.0", "NIST SP 800-38D", "NIST FIPS 180-4", "NIST FIPS 202"],
      },
      asymmetricSignaturesAndKeyExchange: {
        threatModel: "shor-polynomial-break",
        summary:
          "Shor's algorithm breaks classical discrete-log and integer-factorization cryptography (RSA, ECDSA, Ed25519, X25519) in polynomial time on a cryptographically relevant quantum computer, exposing long-lived secrets to Harvest-Now-Decrypt-Later (HNDL) capture and signature forgery.",
        affectedPrimitives: ["RSA", "ECDSA", "Ed25519", "X25519", "DH"],
        mitigation:
          "Deploy Hybrid ML-KEM-768 + X25519 (NIST FIPS 203) with HKDF-SHA-512 + AES-256-GCM against HNDL interception, and Hybrid ML-DSA-65 + Ed25519 (NIST FIPS 204) detached dual signatures so security holds as long as either lattice PQC or elliptic-curve hardness holds.",
        standards: ["NIST FIPS 203 (ML-KEM)", "NIST FIPS 204 (ML-DSA)", "NIST FIPS 205 (SLH-DSA)", "CNSA 2.0"],
      },
    },
  };

  return cloneCapabilityReport(cachedCapabilityReport);
}

export function resetPqcCapabilityCacheForTests(): void {
  cachedCapabilityReport = null;
}

function toPayloadBuffer(data: string | Buffer): Buffer {
  return typeof data === "string" ? Buffer.from(data, "utf8") : data;
}

function timingSafeEqualStrings(actual: string, expected: string): boolean {
  const actualBuf = Buffer.from(actual, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.byteLength === 0 || actualBuf.byteLength !== expectedBuf.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function decodeStrictBase64(
  encoded: string,
  options?: { allowEmpty?: boolean },
): Buffer | null {
  if (encoded === "") {
    return options?.allowEmpty ? Buffer.alloc(0) : null;
  }
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return null;
  }
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.toString("base64") !== encoded) {
    return null;
  }
  return decoded;
}

function getKeyAlgorithmName(key: KeyObject): string {
  return (key.asymmetricKeyType as string | undefined) ?? "";
}

/**
 * Computes a CNSA 2.0 + NIST FIPS 202 quantum-safe multi-hash digest combining:
 * - `sha256` for 100% backward compatibility with SQLite `step_cache`, `security_audit_log`, and `.liftoff.json`
 * - `sha384` for CNSA 2.0 192-bit quantum collision / 256-bit+ preimage margins
 * - `sha3_256` for Keccak sponge structural independence from SHA-2 Merkle-Damgard
 */
export function computeQuantumSafeDualDigest(data: string | Buffer): QuantumSafeDualDigest {
  const buf = toPayloadBuffer(data);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const sha384 = crypto.createHash("sha384").update(buf).digest("hex");
  const sha3_256 = crypto.createHash("sha3-256").update(buf).digest("hex");

  return {
    suite: "cnsa2-dual-sha256-sha384-sha3",
    sha256,
    sha384,
    sha3_256,
    combinedTag: `sha256:${sha256};sha384:${sha384}`,
  };
}

/**
 * Verifies `data` against every digest property present on `expected` using constant-time
 * `crypto.timingSafeEqual`. Returns `false` if no digest field is provided or if any provided
 * field fails to match.
 */
export function verifyQuantumSafeDualDigest(
  data: string | Buffer,
  expected: Partial<QuantumSafeDualDigest>,
): boolean {
  const actual = computeQuantumSafeDualDigest(data);
  let checkedDigestFields = 0;
  let allMatched = true;

  if (expected.suite !== undefined) {
    allMatched = timingSafeEqualStrings(actual.suite, expected.suite) && allMatched;
  }
  if (expected.sha256 !== undefined) {
    checkedDigestFields += 1;
    allMatched = timingSafeEqualStrings(actual.sha256, expected.sha256) && allMatched;
  }
  if (expected.sha384 !== undefined) {
    checkedDigestFields += 1;
    allMatched = timingSafeEqualStrings(actual.sha384, expected.sha384) && allMatched;
  }
  if (expected.sha3_256 !== undefined) {
    checkedDigestFields += 1;
    allMatched = timingSafeEqualStrings(actual.sha3_256, expected.sha3_256) && allMatched;
  }
  if (expected.combinedTag !== undefined) {
    checkedDigestFields += 1;
    allMatched = timingSafeEqualStrings(actual.combinedTag, expected.combinedTag) && allMatched;
  }

  return checkedDigestFields > 0 && allMatched;
}

function buildCanonicalSignatureBytes(dualDigest: QuantumSafeDualDigest): Buffer {
  return Buffer.from(
    `${SIG_DOMAIN_PREFIX}\n${dualDigest.sha384}\n${dualDigest.sha3_256}`,
    "utf8",
  );
}

/**
 * Generates a hybrid post-quantum signing keypair combining `Ed25519` with NIST FIPS 204
 * `ML-DSA-65` when supported by the runtime OpenSSL build (OpenSSL >= 3.5), or falls back
 * cleanly to `ed25519-sha512-classical` on older OpenSSL builds.
 */
export function generateHybridPqcSigningKeyPair(options?: {
  forceClassicalFallback?: boolean;
}): HybridPqcSigningKeyPair {
  const ed25519Pair = pqcCrypto.generateKeyPairSync("ed25519", PEM_KEYPAIR_OPTIONS);
  const capabilities = inspectPqcCapabilities();
  const createdAt = new Date().toISOString();

  if (!options?.forceClassicalFallback && capabilities.mlDsa65) {
    const mlDsaPair = pqcCrypto.generateKeyPairSync("ml-dsa-65", PEM_KEYPAIR_OPTIONS);
    return {
      suite: "hybrid-ml-dsa-65-ed25519",
      ed25519PublicKeyPem: ed25519Pair.publicKey,
      ed25519PrivateKeyPem: ed25519Pair.privateKey,
      mlDsa65PublicKeyPem: mlDsaPair.publicKey,
      mlDsa65PrivateKeyPem: mlDsaPair.privateKey,
      createdAt,
    };
  }

  return {
    suite: "ed25519-sha512-classical",
    ed25519PublicKeyPem: ed25519Pair.publicKey,
    ed25519PrivateKeyPem: ed25519Pair.privateKey,
    createdAt,
  };
}

/**
 * Signs `payload` by computing its quantum-safe dual digest and signing domain-separated
 * canonical bytes (`liftoff.pqc.sig.v1\n<sha384>\n<sha3_256>`) with `Ed25519` and, when using
 * `hybrid-ml-dsa-65-ed25519`, with `ML-DSA-65`.
 */
export function signHybridPqcPayload(
  payload: string | Buffer,
  keys: HybridPqcSigningKeyPair,
): HybridPqcSignatureBundle {
  const dualDigest = computeQuantumSafeDualDigest(payload);
  const canonicalBytes = buildCanonicalSignatureBytes(dualDigest);

  const ed25519PrivKey = crypto.createPrivateKey(keys.ed25519PrivateKeyPem);
  if (getKeyAlgorithmName(ed25519PrivKey) !== "ed25519") {
    throw new Error("Expected an Ed25519 private key in keys.ed25519PrivateKeyPem.");
  }
  const ed25519SignatureB64 = crypto
    .sign(null, canonicalBytes, ed25519PrivKey)
    .toString("base64");

  if (keys.suite === "hybrid-ml-dsa-65-ed25519") {
    if (!keys.mlDsa65PrivateKeyPem) {
      throw new Error(
        "Hybrid suite 'hybrid-ml-dsa-65-ed25519' requires mlDsa65PrivateKeyPem for signing.",
      );
    }
    const mlDsaPrivKey = crypto.createPrivateKey(keys.mlDsa65PrivateKeyPem);
    if (getKeyAlgorithmName(mlDsaPrivKey) !== "ml-dsa-65") {
      throw new Error("Expected an ML-DSA-65 private key in keys.mlDsa65PrivateKeyPem.");
    }
    const mlDsa65SignatureB64 = crypto
      .sign(null, canonicalBytes, mlDsaPrivKey)
      .toString("base64");

    return {
      schemaVersion: "liftoff.pqc.sig.v1",
      suite: "hybrid-ml-dsa-65-ed25519",
      dualDigest,
      ed25519SignatureB64,
      mlDsa65SignatureB64,
      signedAt: new Date().toISOString(),
    };
  }

  return {
    schemaVersion: "liftoff.pqc.sig.v1",
    suite: "ed25519-sha512-classical",
    dualDigest,
    ed25519SignatureB64,
    signedAt: new Date().toISOString(),
  };
}

/**
 * Verifies a detached `HybridPqcSignatureBundle` against `payload` and `publicKeys`.
 * Enforces full dual-digest integrity, Ed25519 verification, suite downgrade prevention,
 * and ML-DSA-65 post-quantum verification whenever either `bundle.suite` or `publicKeys.suite`
 * specifies `hybrid-ml-dsa-65-ed25519`.
 */
export function verifyHybridPqcPayload(
  payload: string | Buffer,
  bundle: HybridPqcSignatureBundle,
  publicKeys: Pick<
    HybridPqcSigningKeyPair,
    "suite" | "ed25519PublicKeyPem" | "mlDsa65PublicKeyPem"
  >,
): HybridPqcVerificationResult {
  const requiresHybrid =
    bundle.suite === "hybrid-ml-dsa-65-ed25519" ||
    publicKeys.suite === "hybrid-ml-dsa-65-ed25519";
  const effectiveSuite = requiresHybrid
    ? "hybrid-ml-dsa-65-ed25519"
    : bundle.suite;

  if (
    bundle.suite !== "hybrid-ml-dsa-65-ed25519" &&
    bundle.suite !== "ed25519-sha512-classical"
  ) {
    return {
      valid: false,
      suite: String(bundle.suite),
      reason: "Unsupported signature suite in bundle.",
    };
  }

  if (bundle.suite !== publicKeys.suite) {
    return {
      valid: false,
      suite: effectiveSuite,
      reason: `Signature suite mismatch between bundle (${bundle.suite}) and publicKeys (${publicKeys.suite}).`,
    };
  }

  if (bundle.schemaVersion !== "liftoff.pqc.sig.v1") {
    return {
      valid: false,
      suite: effectiveSuite,
      reason: "Unsupported signature bundle schemaVersion.",
    };
  }

  const d = bundle.dualDigest;
  if (
    !d ||
    typeof d.sha256 !== "string" ||
    typeof d.sha384 !== "string" ||
    typeof d.sha3_256 !== "string" ||
    typeof d.combinedTag !== "string" ||
    d.suite !== "cnsa2-dual-sha256-sha384-sha3" ||
    !verifyQuantumSafeDualDigest(payload, d)
  ) {
    return {
      valid: false,
      suite: effectiveSuite,
      reason: "Payload dual-digest verification failed.",
    };
  }

  const canonicalBytes = buildCanonicalSignatureBytes(d);

  const ed25519SigBuf = decodeStrictBase64(bundle.ed25519SignatureB64);
  if (!ed25519SigBuf) {
    return {
      valid: false,
      suite: effectiveSuite,
      reason: "Malformed base64 in ed25519SignatureB64.",
    };
  }

  let ed25519Valid = false;
  try {
    const edPubKey = crypto.createPublicKey(publicKeys.ed25519PublicKeyPem);
    if (getKeyAlgorithmName(edPubKey) === "ed25519") {
      ed25519Valid = crypto.verify(null, canonicalBytes, edPubKey, ed25519SigBuf);
    }
  } catch {
    ed25519Valid = false;
  }

  if (!ed25519Valid) {
    return {
      valid: false,
      suite: effectiveSuite,
      reason: "Ed25519 classical signature verification failed.",
    };
  }

  if (requiresHybrid) {
    if (!bundle.mlDsa65SignatureB64 || !publicKeys.mlDsa65PublicKeyPem) {
      return {
        valid: false,
        suite: "hybrid-ml-dsa-65-ed25519",
        reason: "Missing ML-DSA-65 signature or public key for hybrid PQC verification.",
      };
    }

    if (!inspectPqcCapabilities().mlDsa65) {
      return {
        valid: false,
        suite: "hybrid-ml-dsa-65-ed25519",
        reason: "Current OpenSSL runtime lacks ML-DSA-65 support required to verify hybrid bundle.",
      };
    }

    const mlDsaSigBuf = decodeStrictBase64(bundle.mlDsa65SignatureB64);
    if (!mlDsaSigBuf) {
      return {
        valid: false,
        suite: "hybrid-ml-dsa-65-ed25519",
        reason: "Malformed base64 in mlDsa65SignatureB64.",
      };
    }

    let mlDsaValid = false;
    try {
      const mlDsaPubKey = crypto.createPublicKey(publicKeys.mlDsa65PublicKeyPem);
      if (getKeyAlgorithmName(mlDsaPubKey) === "ml-dsa-65") {
        mlDsaValid = crypto.verify(null, canonicalBytes, mlDsaPubKey, mlDsaSigBuf);
      }
    } catch {
      mlDsaValid = false;
    }

    if (!mlDsaValid) {
      return {
        valid: false,
        suite: "hybrid-ml-dsa-65-ed25519",
        reason: "ML-DSA-65 post-quantum signature verification failed.",
      };
    }
  }

  return {
    valid: true,
    suite: effectiveSuite,
  };
}

function buildKemEnvelopeAadBytes(params: {
  suite: PqcKemSuite;
  ephemeralX25519PublicKeyPem: string;
  mlKem768CiphertextB64?: string;
  aad?: string;
}): Buffer {
  const callerAadSegment = params.aad === undefined ? "aad:none" : `aad:bound:${params.aad}`;
  return Buffer.from(
    [
      KEM_HKDF_INFO,
      params.suite,
      params.ephemeralX25519PublicKeyPem.trim(),
      params.mlKem768CiphertextB64 ?? "",
      callerAadSegment,
    ].join("\n"),
    "utf8",
  );
}

/**
 * Generates a Hybrid Post-Quantum Key Encapsulation keypair combining `X25519` ECDH with
 * NIST FIPS 203 `ML-KEM-768` when supported by OpenSSL >= 3.5, or falls back cleanly to
 * `x25519-hkdf-sha512-classical` on older OpenSSL builds.
 */
export function generateHybridPqcKemKeyPair(options?: {
  forceClassicalFallback?: boolean;
}): HybridPqcKemKeyPair {
  const x25519Pair = pqcCrypto.generateKeyPairSync("x25519", PEM_KEYPAIR_OPTIONS);
  const capabilities = inspectPqcCapabilities();
  const createdAt = new Date().toISOString();

  if (!options?.forceClassicalFallback && capabilities.mlKem768) {
    const mlKemPair = pqcCrypto.generateKeyPairSync("ml-kem-768", PEM_KEYPAIR_OPTIONS);
    return {
      suite: "hybrid-ml-kem-768-x25519",
      x25519PublicKeyPem: x25519Pair.publicKey,
      x25519PrivateKeyPem: x25519Pair.privateKey,
      mlKem768PublicKeyPem: mlKemPair.publicKey,
      mlKem768PrivateKeyPem: mlKemPair.privateKey,
      createdAt,
    };
  }

  return {
    suite: "x25519-hkdf-sha512-classical",
    x25519PublicKeyPem: x25519Pair.publicKey,
    x25519PrivateKeyPem: x25519Pair.privateKey,
    createdAt,
  };
}

/**
 * Seals `plaintext` against Harvest-Now-Decrypt-Later (HNDL) capture using ephemeral `X25519`
 * ECDH combined with `ML-KEM-768` key encapsulation (on OpenSSL >= 3.5), derived via
 * `HKDF-SHA-512` (`info = "liftoff.pqc.kem.v1"`) into an AAD-bound `AES-256-GCM` envelope.
 */
export function sealHybridPqcEnvelope(
  plaintext: Buffer | string,
  recipientPub: Pick<
    HybridPqcKemKeyPair,
    "suite" | "x25519PublicKeyPem" | "mlKem768PublicKeyPem"
  >,
  aad?: string,
): HybridPqcSealedEnvelope {
  const recipientX25519Pub = crypto.createPublicKey(recipientPub.x25519PublicKeyPem);
  if (getKeyAlgorithmName(recipientX25519Pub) !== "x25519") {
    throw new Error("Expected an X25519 public key in recipientPub.x25519PublicKeyPem.");
  }

  const ephemeralX25519 = pqcCrypto.generateKeyPairSync("x25519", PEM_KEYPAIR_OPTIONS);
  const ephemeralX25519Priv = crypto.createPrivateKey(ephemeralX25519.privateKey);
  const x25519Shared = crypto.diffieHellman({
    privateKey: ephemeralX25519Priv,
    publicKey: recipientX25519Pub,
  });

  let mlKemShared: Buffer | null = null;
  let mlKem768CiphertextB64: string | undefined;
  let combinedSecret: Buffer | null = null;
  let aesKey: Buffer | null = null;

  try {
    if (x25519Shared.equals(Buffer.alloc(x25519Shared.byteLength, 0))) {
      throw new Error("Rejected all-zero X25519 shared secret.");
    }

    if (recipientPub.suite === "hybrid-ml-kem-768-x25519") {
      if (!recipientPub.mlKem768PublicKeyPem) {
        throw new Error(
          "Hybrid suite 'hybrid-ml-kem-768-x25519' requires mlKem768PublicKeyPem.",
        );
      }
      if (!inspectPqcCapabilities().mlKem768 || typeof pqcCrypto.encapsulate !== "function") {
        throw new Error(
          "Current OpenSSL runtime lacks ML-KEM-768 encapsulation required for hybrid recipient.",
        );
      }
      const mlKemPub = crypto.createPublicKey(recipientPub.mlKem768PublicKeyPem);
      if (getKeyAlgorithmName(mlKemPub) !== "ml-kem-768") {
        throw new Error("Expected an ML-KEM-768 public key in recipientPub.mlKem768PublicKeyPem.");
      }

      const encapsulated = pqcCrypto.encapsulate(mlKemPub);
      const kemSecret = encapsulated.sharedKey ?? encapsulated.sharedSecret;
      if (!Buffer.isBuffer(kemSecret) || kemSecret.byteLength === 0) {
        throw new Error("ML-KEM-768 encapsulation returned an empty shared key.");
      }
      mlKemShared = kemSecret;
      mlKem768CiphertextB64 = encapsulated.ciphertext.toString("base64");
      combinedSecret = Buffer.concat([x25519Shared, mlKemShared]);
    } else if (recipientPub.suite === "x25519-hkdf-sha512-classical") {
      combinedSecret = Buffer.from(x25519Shared);
    } else {
      throw new Error(`Unsupported KEM suite: ${String(recipientPub.suite)}`);
    }

    const salt = crypto.randomBytes(HKDF_SALT_BYTES);
    const iv = crypto.randomBytes(AES_GCM_IV_BYTES);
    aesKey = Buffer.from(
      crypto.hkdfSync("sha512", combinedSecret, salt, KEM_HKDF_INFO, AES_256_KEY_BYTES),
    );

    const aadBytes = buildKemEnvelopeAadBytes({
      suite: recipientPub.suite,
      ephemeralX25519PublicKeyPem: ephemeralX25519.publicKey,
      mlKem768CiphertextB64,
      aad,
    });

    const plainBuf = toPayloadBuffer(plaintext);
    const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv, {
      authTagLength: AES_GCM_TAG_BYTES,
    });
    cipher.setAAD(aadBytes);
    const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope: HybridPqcSealedEnvelope = {
      schemaVersion: "liftoff.pqc.kem.v1",
      suite: recipientPub.suite,
      kdf: "hkdf-sha512",
      cipher: "aes-256-gcm",
      ephemeralX25519PublicKeyPem: ephemeralX25519.publicKey,
      hkdfSaltB64: salt.toString("base64"),
      ivB64: iv.toString("base64"),
      authTagB64: authTag.toString("base64"),
      ciphertextB64: encrypted.toString("base64"),
      sealedAt: new Date().toISOString(),
    };
    if (mlKem768CiphertextB64 !== undefined) {
      envelope.mlKem768CiphertextB64 = mlKem768CiphertextB64;
    }
    return envelope;
  } finally {
    x25519Shared.fill(0);
    mlKemShared?.fill(0);
    combinedSecret?.fill(0);
    aesKey?.fill(0);
  }
}

/**
 * Opens and authenticates a `HybridPqcSealedEnvelope` using `recipientPriv` and optional `aad`.
 * Rejects suite downgrades, malformed encodings, AAD mismatches, and any tampering across
 * the ML-KEM ciphertext, ephemeral X25519 key, GCM ciphertext, or authentication tag.
 */
export function openHybridPqcEnvelope(
  envelope: HybridPqcSealedEnvelope,
  recipientPriv: HybridPqcKemKeyPair,
  aad?: string,
): Buffer {
  if (envelope.schemaVersion !== "liftoff.pqc.kem.v1") {
    throw new Error("Unsupported PQC envelope schemaVersion.");
  }
  if (envelope.kdf !== "hkdf-sha512" || envelope.cipher !== "aes-256-gcm") {
    throw new Error("Unsupported KDF or AEAD cipher in PQC envelope.");
  }
  if (envelope.suite !== recipientPriv.suite) {
    throw new Error(
      `KEM suite mismatch between envelope (${envelope.suite}) and recipient key (${recipientPriv.suite}).`,
    );
  }

  const salt = decodeStrictBase64(envelope.hkdfSaltB64);
  if (!salt || salt.byteLength < 16) {
    throw new Error("Invalid HKDF salt in PQC envelope.");
  }
  const iv = decodeStrictBase64(envelope.ivB64);
  if (!iv || iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new Error("Invalid 96-bit AES-256-GCM IV in PQC envelope.");
  }
  const authTag = decodeStrictBase64(envelope.authTagB64);
  if (!authTag || authTag.byteLength !== AES_GCM_TAG_BYTES) {
    throw new Error("Invalid 128-bit AES-256-GCM authentication tag in PQC envelope.");
  }
  const ciphertext = decodeStrictBase64(envelope.ciphertextB64, { allowEmpty: true });
  if (!ciphertext) {
    throw new Error("Invalid base64 ciphertext in PQC envelope.");
  }

  const ephemeralX25519Pub = crypto.createPublicKey(envelope.ephemeralX25519PublicKeyPem);
  if (getKeyAlgorithmName(ephemeralX25519Pub) !== "x25519") {
    throw new Error("Expected an X25519 ephemeral public key in PQC envelope.");
  }
  const recipientX25519Priv = crypto.createPrivateKey(recipientPriv.x25519PrivateKeyPem);
  if (getKeyAlgorithmName(recipientX25519Priv) !== "x25519") {
    throw new Error("Expected an X25519 recipient private key.");
  }

  const x25519Shared = crypto.diffieHellman({
    privateKey: recipientX25519Priv,
    publicKey: ephemeralX25519Pub,
  });

  let mlKemShared: Buffer | null = null;
  let combinedSecret: Buffer | null = null;
  let aesKey: Buffer | null = null;

  try {
    if (x25519Shared.equals(Buffer.alloc(x25519Shared.byteLength, 0))) {
      throw new Error("Rejected all-zero X25519 shared secret.");
    }

    if (envelope.suite === "hybrid-ml-kem-768-x25519") {
      if (!envelope.mlKem768CiphertextB64 || !recipientPriv.mlKem768PrivateKeyPem) {
        throw new Error(
          "Hybrid suite 'hybrid-ml-kem-768-x25519' requires mlKem768CiphertextB64 and mlKem768PrivateKeyPem.",
        );
      }
      if (!inspectPqcCapabilities().mlKem768 || typeof pqcCrypto.decapsulate !== "function") {
        throw new Error(
          "Current OpenSSL runtime lacks ML-KEM-768 decapsulation required to open hybrid envelope.",
        );
      }
      const mlKemCiphertext = decodeStrictBase64(envelope.mlKem768CiphertextB64);
      if (!mlKemCiphertext) {
        throw new Error("Malformed base64 in mlKem768CiphertextB64.");
      }
      const mlKemPriv = crypto.createPrivateKey(recipientPriv.mlKem768PrivateKeyPem);
      if (getKeyAlgorithmName(mlKemPriv) !== "ml-kem-768") {
        throw new Error("Expected an ML-KEM-768 private key in recipientPriv.mlKem768PrivateKeyPem.");
      }

      mlKemShared = pqcCrypto.decapsulate(mlKemPriv, mlKemCiphertext);
      if (!Buffer.isBuffer(mlKemShared) || mlKemShared.byteLength === 0) {
        throw new Error("ML-KEM-768 decapsulation returned an empty shared key.");
      }
      combinedSecret = Buffer.concat([x25519Shared, mlKemShared]);
    } else if (envelope.suite === "x25519-hkdf-sha512-classical") {
      combinedSecret = Buffer.from(x25519Shared);
    } else {
      throw new Error(`Unsupported KEM suite: ${String(envelope.suite)}`);
    }

    aesKey = Buffer.from(
      crypto.hkdfSync("sha512", combinedSecret, salt, KEM_HKDF_INFO, AES_256_KEY_BYTES),
    );

    const aadBytes = buildKemEnvelopeAadBytes({
      suite: envelope.suite,
      ephemeralX25519PublicKeyPem: envelope.ephemeralX25519PublicKeyPem,
      mlKem768CiphertextB64: envelope.mlKem768CiphertextB64,
      aad,
    });

    const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey, iv, {
      authTagLength: AES_GCM_TAG_BYTES,
    });
    decipher.setAAD(aadBytes);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    x25519Shared.fill(0);
    mlKemShared?.fill(0);
    combinedSecret?.fill(0);
    aesKey?.fill(0);
  }
}
