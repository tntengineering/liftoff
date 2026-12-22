import { createHash, createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import { controlEvidence, formatControlEvidence, isCloudProvider, isUtcTime } from "./control-evidence.ts";

const recordDigest = /^[0-9a-f]{64}$/;
const credentialChanges = new Set(["vaultWrite", "vaultRemoval", "vaultKeyRotation", "syncCommand", "syncLocalFiles"]);

function readFile(file: string, limit: number): Buffer {
  const info = fs.lstatSync(file);
  if (!info.isFile() || !info.size || info.size > limit) {
    throw new Error("Expected a regular review file within the size limit.");
  }
  return fs.readFileSync(file);
}

function verifyReview(file: string, keyFile: string) {
  try {
    const document = readFile(file, 8192);
    const signature = readFile(file + ".sig", 64);
    const pem = readFile(keyFile, 4096).toString("utf8").trim();
    if (!pem.startsWith("-----BEGIN PUBLIC KEY-----")) {
      throw new Error("Expected a public key.");
    }
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== "ed25519" || !verify(null, document, key, signature)) {
      throw new Error("Signature mismatch.");
    }
    const body: unknown = JSON.parse(document.toString("utf8"));
    const signerSha256 = createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex");
    return { body, signerSha256 };
  } catch {
    throw new Error("Could not verify the review. Check the JSON file, its .sig file and the trusted Ed25519 public key.");
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function disposition(value: unknown) {
  if (value === "confirmed" || value === "needs-review" || value === "unknown") {
    return value;
  }
  throw new Error("Invalid control assessment in the signed review.");
}

function eventTime(value: unknown, reviewedAt: string) {
  if (value === null || (isUtcTime(value) && value <= reviewedAt)) {
    return value;
  }
  throw new Error("Credential event dates must be null or UTC timestamps at or before the review.");
}

function signedReview(file: string, keyFile: string, local: ReturnType<typeof controlEvidence>) {
  const { body, signerSha256 } = verifyReview(file, keyFile);
  if (!isObject(body) || body.version !== 1 || body.scopeId !== local.scopeId || !isCloudProvider(body.provider)) {
    throw new Error("The review must identify a supported provider and match this host and data directory.");
  }
  const { reviewedAt, expiresAt, keyCustody, recordSha256 } = body;
  if (typeof recordSha256 !== "string" || !recordDigest.test(recordSha256)) {
    throw new Error("The signed review must reference the SHA-256 digest of its supporting record.");
  }
  if (!isUtcTime(reviewedAt) || !isUtcTime(expiresAt) || reviewedAt > local.checkedAt || expiresAt <= local.checkedAt) {
    throw new Error("The review is expired or has invalid dates. Request an updated review.");
  }
  if (keyCustody !== "provider-managed" && keyCustody !== "customer-managed" && keyCustody !== "unknown") {
    throw new Error("Invalid key custody in the signed review.");
  }
  const laterLocalChanges = local.observations.filter(item =>
    credentialChanges.has(item.control) &&
    item.observedAt && item.observedAt > reviewedAt).map(item => item.control);
  return {
    signerSha256, recordSha256, provider: body.provider, reviewedAt, expiresAt, laterLocalChanges,
    sandbox: disposition(body.sandbox), network: disposition(body.network),
    access: disposition(body.access), permissions: disposition(body.permissions), keyCustody,
    rotatedAt: eventTime(body.rotatedAt, reviewedAt), revokedAt: eventTime(body.revokedAt, reviewedAt),
  };
}

export function deploymentEvidence(dataDir: string, review?: string, publicKey?: string) {
  const local = controlEvidence(dataDir);
  if (review === undefined && publicKey === undefined) {
    return { ...local, signedReview: null };
  }
  if (!review || !publicKey) {
    throw new Error("Supply both --review and --review-key. Use a public key from an independent trusted source.");
  }
  return { ...local, signedReview: signedReview(review, publicKey, local) };
}

export function formatDeploymentEvidence(report: ReturnType<typeof deploymentEvidence>): string {
  const local = formatControlEvidence(report);
  const review = report.signedReview;
  if (!review) {
    return local + "\nNo signed review supplied. Cloud controls, permissions, custody, rotation and revocation are unverified.";
  }
  const lines = [
    local, "",
    "Reviewer signature verified with the supplied key. LiftOff did not contact the provider.",
    "Signer SHA-256 " + review.signerSha256,
    "Supporting record SHA-256 " + review.recordSha256,
    review.provider + " reviewed " + review.reviewedAt + "  expires " + review.expiresAt,
    "  Sandbox " + review.sandbox,
    "  Network " + review.network,
    "  Access " + review.access,
    "  Permissions " + review.permissions,
    "  Key custody " + review.keyCustody,
    "  Credential rotation " + (review.rotatedAt ?? "unverified"),
    "  Credential revocation " + (review.revokedAt ?? "unverified"),
  ];
  if (review.laterLocalChanges.length) {
    lines.push("Request a fresh review. Later local activity includes " + review.laterLocalChanges.join(", ") + ".");
  }
  return lines.join("\n");
}
