import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type AgentConfig, loadConfig, parseEnvFileContent } from "../config.ts";
import { upsertSecretEnvEntries } from "../onboarding/oauth-connect.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import { AgentDatabase } from "./db.ts";
import { type ExternalDbSyncInput, type ExternalDbSyncResult, syncSnapshotToExternalDb } from "./external-db.ts";

export function upsertAgentConfigEntries(
  repoDir: string,
  entries: Record<string, string>,
): string {
  fs.mkdirSync(repoDir, { recursive: true });
  const cfgPath = path.join(repoDir, "agent.config.env");
  let content = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, "utf8") : "";
  for (const [key, rawVal] of Object.entries(entries)) {
    const cleanVal = rawVal.replace(/[\r\n"]/g, "").trim();
    const re = new RegExp(`^#?\\s*${key}=.*$`, "m");
    if (re.test(content)) {
      content = content.replace(re, `${key}="${cleanVal}"`);
    } else {
      content = `${content ? `${content.trimEnd()}\n` : ""}${key}="${cleanVal}"\n`;
    }
  }
  fs.writeFileSync(cfgPath, content, "utf8");
  return cfgPath;
}

export type PersistenceBackendId =
  | "sqlite"
  | "r2"
  | "gcs"
  | "postgres"
  | "turso"
  | "mysql"
  | "cosmosdb"
  | "mongodb"
  | "dynamodb"
  | "redis"
  | "qdrant"
  | "mem0";

export interface PersistenceBackendSpec {
  id: PersistenceBackendId;
  label: string;
  category: "embedded" | "object-storage" | "relational" | "nosql" | "key-value" | "vector-memory";
  freeTierSummary: string;
  paidTierSummary: string;
  paidEstimateMonthlyUsd: number;
  configKind: "embedded-sqlite" | "storage-backend" | "external-db";
  requiredEnvHint: string;
}

export const PERSISTENCE_CATALOG: readonly PersistenceBackendSpec[] = [
  {
    id: "sqlite",
    label: "Built-in SQLite (Default)",
    category: "embedded",
    freeTierSummary: "$0.00/mo embedded node:sqlite WAL + SHA-256 step_cache",
    paidTierSummary: "$0.00/mo (runs directly on your existing host disk)",
    paidEstimateMonthlyUsd: 0,
    configKind: "embedded-sqlite",
    requiredEnvHint: "Zero credentials required",
  },
  {
    id: "r2",
    label: "Cloudflare R2 Object Storage",
    category: "object-storage",
    freeTierSummary: "$0.00/mo Free Tier (10 GB storage, zero egress fees)",
    paidTierSummary: "$0.015/GB-month beyond 10 GB (~$1.50/mo for 110 GB)",
    paidEstimateMonthlyUsd: 1.5,
    configKind: "storage-backend",
    requiredEnvHint: "S3_ENDPOINT (https://<account>.r2.cloudflarestorage.com), S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY",
  },
  {
    id: "gcs",
    label: "Google Cloud Storage",
    category: "object-storage",
    freeTierSummary: "$0.00/mo Always-Free Tier (5 GB regional storage in us-east1/us-central1/us-west1)",
    paidTierSummary: "$0.020/GB-month standard regional (~$2.00/mo for 100 GB)",
    paidEstimateMonthlyUsd: 2.0,
    configKind: "storage-backend",
    requiredEnvHint: "GCS_BUCKET (uses VM service account or gcloud ADC)",
  },
  {
    id: "postgres",
    label: "PostgreSQL (Supabase / Neon / RDS)",
    category: "relational",
    freeTierSummary: "$0.00/mo on Supabase or Neon Free Tier (500 MB)",
    paidTierSummary: "$15.00 to $25.00/mo managed Postgres instance",
    paidEstimateMonthlyUsd: 19.0,
    configKind: "external-db",
    requiredEnvHint: "EXTERNAL_DB_URL=postgresql://user:pass@host:5432/dbname",
  },
  {
    id: "turso",
    label: "Turso / libSQL Edge SQLite",
    category: "relational",
    freeTierSummary: "$0.00/mo Starter Tier (5 GB storage, 500M rows read, zero-CLI HTTPS sync)",
    paidTierSummary: "$4.99/mo Developer plan",
    paidEstimateMonthlyUsd: 4.99,
    configKind: "external-db",
    requiredEnvHint: "TURSO_DATABASE_URL, TURSO_AUTH_TOKEN",
  },
  {
    id: "mysql",
    label: "MySQL / MariaDB / TiDB",
    category: "relational",
    freeTierSummary: "$0.00/mo on TiDB Serverless or Aiven Free Tier",
    paidTierSummary: "$15.00/mo managed MySQL instance",
    paidEstimateMonthlyUsd: 15.0,
    configKind: "external-db",
    requiredEnvHint: "EXTERNAL_DB_URL=mysql://user:pass@host:3306/dbname",
  },
  {
    id: "cosmosdb",
    label: "Azure Cosmos DB",
    category: "nosql",
    freeTierSummary: "$0.00/mo Azure Cosmos DB Free Tier (1,000 RU/s + 25 GB storage)",
    paidTierSummary: "$24.00/mo standard provisioned 400 RU/s multi-container",
    paidEstimateMonthlyUsd: 24.0,
    configKind: "external-db",
    requiredEnvHint: "EXTERNAL_DB_URL=https://<account>.documents.azure.com:443/liftoff, EXTERNAL_DB_API_KEY=<primary-key>",
  },
  {
    id: "mongodb",
    label: "MongoDB / Atlas",
    category: "nosql",
    freeTierSummary: "$0.00/mo MongoDB Atlas M0 Free Cluster (512 MB) or self-hosted on VM",
    paidTierSummary: "$57.00/mo dedicated Atlas M10 cluster",
    paidEstimateMonthlyUsd: 57.0,
    configKind: "external-db",
    requiredEnvHint: "EXTERNAL_DB_URL=mongodb+srv://... (or Atlas HTTPS Data API URL + EXTERNAL_DB_API_KEY)",
  },
  {
    id: "dynamodb",
    label: "AWS DynamoDB",
    category: "nosql",
    freeTierSummary: "$0.00/mo AWS Always-Free Tier (25 GB storage + 25 RCU / 25 WCU)",
    paidTierSummary: "$1.25/million write request units on-demand (~$5.00/mo typical)",
    paidEstimateMonthlyUsd: 5.0,
    configKind: "external-db",
    requiredEnvHint: "DYNAMODB_REGION=us-east-1, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, EXTERNAL_DB_COLLECTION=liftoff_memory",
  },
  {
    id: "redis",
    label: "Redis / Upstash",
    category: "key-value",
    freeTierSummary: "$0.00/mo Upstash Serverless Free Tier (10k commands/day) or local Redis on VM",
    paidTierSummary: "$10.00/mo managed Redis / Upstash Pro",
    paidEstimateMonthlyUsd: 10.0,
    configKind: "external-db",
    requiredEnvHint: "EXTERNAL_DB_URL=https://<endpoint>.upstash.io (with EXTERNAL_DB_API_KEY) or redis://host:6379",
  },
  {
    id: "qdrant",
    label: "Qdrant Vector Memory",
    category: "vector-memory",
    freeTierSummary: "$0.00/mo Qdrant Cloud 1 GB Free Cluster or $0 local Docker container on your VM",
    paidTierSummary: "$25.00/mo managed Qdrant Cloud production cluster",
    paidEstimateMonthlyUsd: 25.0,
    configKind: "external-db",
    requiredEnvHint: "EXTERNAL_DB_URL=https://<cluster>.qdrant.io:6333 (or http://127.0.0.1:6333), EXTERNAL_DB_API_KEY",
  },
  {
    id: "mem0",
    label: "Mem0 Semantic Memory",
    category: "vector-memory",
    freeTierSummary: "$0.00/mo self-hosted Mem0 OSS or Mem0 Free Starter API tier",
    paidTierSummary: "$19.00/mo Mem0 hosted Pro plan",
    paidEstimateMonthlyUsd: 19.0,
    configKind: "external-db",
    requiredEnvHint: "EXTERNAL_DB_URL=https://api.mem0.ai, EXTERNAL_DB_API_KEY=<mem0-key>",
  },
];

const PERSISTENCE_ALIASES: Record<string, PersistenceBackendId> = {
  sqlite: "sqlite",
  local: "sqlite",
  r2: "r2",
  "cloudflare-r2": "r2",
  gcs: "gcs",
  "google-cloud-storage": "gcs",
  postgres: "postgres",
  postgresql: "postgres",
  supabase: "postgres",
  neon: "postgres",
  turso: "turso",
  libsql: "turso",
  mysql: "mysql",
  mariadb: "mysql",
  cosmos: "cosmosdb",
  cosmosdb: "cosmosdb",
  "azure-cosmos": "cosmosdb",
  mongo: "mongodb",
  mongodb: "mongodb",
  atlas: "mongodb",
  dynamo: "dynamodb",
  dynamodb: "dynamodb",
  redis: "redis",
  upstash: "redis",
  qdrant: "qdrant",
  memo: "mem0",
  mem0: "mem0",
};

export function normalizePersistenceBackend(raw: string): PersistenceBackendId {
  const key = raw.trim().toLowerCase();
  const mapped = PERSISTENCE_ALIASES[key];
  if (!mapped) {
    throw new Error(
      `Unsupported persistence backend "${raw}". Supported backends: ${PERSISTENCE_CATALOG.map((p) => p.id).join(", ")}.`,
    );
  }
  return mapped;
}

export function getPersistenceSpec(id: PersistenceBackendId): PersistenceBackendSpec {
  const found = PERSISTENCE_CATALOG.find((p) => p.id === id);
  if (!found) {
    throw new Error(`Unknown persistence backend: ${id}`);
  }
  return found;
}

export class PersistencePaidTierBlockedError extends Error {
  public readonly backend: PersistenceBackendId;
  public readonly paidEstimateMonthlyUsd: number;
  public readonly freeAlternativeSummary: string;

  constructor(spec: PersistenceBackendSpec) {
    super(
      `Billing failsafe paused paid persistence setup for ${spec.label} (~$${spec.paidEstimateMonthlyUsd.toFixed(2)}/mo vs $0.00/mo Free Tier: ${spec.freeTierSummary}). Start on --tier free for $0.00/mo, or re-run with --allow-paid to confirm paid provisioning.`,
    );
    this.name = "PersistencePaidTierBlockedError";
    this.backend = spec.id;
    this.paidEstimateMonthlyUsd = spec.paidEstimateMonthlyUsd;
    this.freeAlternativeSummary = spec.freeTierSummary;
  }
}

export function buildPersistenceProvisionCommand(opts: {
  backend: PersistenceBackendId;
  slug: string;
  tier?: "free" | "paid";
  allowPaid?: boolean;
  region?: string;
}): {
  backend: PersistenceBackendId;
  tier: "free" | "paid";
  estimatedMonthlyUsd: number;
  cliCommand: string;
  notes: string;
} {
  const spec = getPersistenceSpec(opts.backend);
  const tier = opts.tier ?? "free";
  if (tier === "paid" && spec.paidEstimateMonthlyUsd > 0 && !opts.allowPaid) {
    throw new PersistencePaidTierBlockedError(spec);
  }

  const safeSlug = opts.slug.replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "liftoff";
  const region = opts.region ?? "us-east-1";

  switch (opts.backend) {
    case "sqlite":
      return {
        backend: "sqlite",
        tier: "free",
        estimatedMonthlyUsd: 0,
        cliCommand: "# Built-in node:sqlite requires zero external provisioning",
        notes: spec.freeTierSummary,
      };
    case "r2":
      return {
        backend: "r2",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand: `wrangler r2 bucket create liftoff-${safeSlug}`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "gcs":
      return {
        backend: "gcs",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand: `gcloud storage buckets create gs://liftoff-${safeSlug} --location=us-east1 --uniform-bucket-level-access`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "cosmosdb":
      return {
        backend: "cosmosdb",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand:
          tier === "free"
            ? `az cosmosdb create --name liftoff-${safeSlug} --resource-group liftoff-rg --enable-free-tier true --default-consistency-level Session`
            : `az cosmosdb create --name liftoff-${safeSlug} --resource-group liftoff-rg --default-consistency-level Session`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "dynamodb":
      return {
        backend: "dynamodb",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand:
          tier === "free"
            ? `aws dynamodb create-table --region ${region} --table-name liftoff_${safeSlug.replace(/-/g, "_")} --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE --billing-mode PROVISIONED --provisioned-throughput ReadCapacityUnits=5,WriteCapacityUnits=5`
            : `aws dynamodb create-table --region ${region} --table-name liftoff_${safeSlug.replace(/-/g, "_")} --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE --billing-mode PAY_PER_REQUEST`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "mongodb":
      return {
        backend: "mongodb",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand:
          tier === "free"
            ? `atlas clusters create liftoff-${safeSlug} --provider AWS --region US_EAST_1 --tier M0`
            : `atlas clusters create liftoff-${safeSlug} --provider AWS --region US_EAST_1 --tier M10`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "redis":
      return {
        backend: "redis",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand:
          tier === "free"
            ? `docker run -d --name liftoff-redis --restart unless-stopped -p 127.0.0.1:6379:6379 redis:7-alpine --appendonly yes`
            : `# Provision managed Redis / Upstash Pro and pass --url https://<endpoint>.upstash.io --api-key <token>`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "qdrant":
      return {
        backend: "qdrant",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand:
          tier === "free"
            ? `docker run -d --name liftoff-qdrant --restart unless-stopped -p 127.0.0.1:6333:6333 -v liftoff_qdrant_data:/qdrant/storage qdrant/qdrant:latest`
            : `# Create Qdrant Cloud production cluster and pass --url https://<cluster>.qdrant.io:6333 --api-key <key>`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "mem0":
      return {
        backend: "mem0",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand: `# Set EXTERNAL_DB_ENGINE=mem0 and EXTERNAL_DB_API_KEY=<mem0-key> (or self-host Mem0 OSS on http://127.0.0.1:8888)`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "turso":
      return {
        backend: "turso",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand: `turso db create liftoff-${safeSlug}`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "postgres":
      return {
        backend: "postgres",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand: `npx neonctl projects create --name liftoff-${safeSlug}`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
    case "mysql":
      return {
        backend: "mysql",
        tier,
        estimatedMonthlyUsd: tier === "free" ? 0 : spec.paidEstimateMonthlyUsd,
        cliCommand: `# Create free TiDB Serverless or MySQL database and pass --url mysql://user:pass@host:3306/liftoff`,
        notes: tier === "free" ? spec.freeTierSummary : spec.paidTierSummary,
      };
  }
}

export function configurePersistenceBackend(opts: {
  repoDir: string;
  backend: string;
  tier?: "free" | "paid";
  allowPaid?: boolean;
  url?: string;
  apiKey?: string;
  bucket?: string;
  s3Endpoint?: string;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  collection?: string;
  region?: string;
}): {
  backend: PersistenceBackendId;
  spec: PersistenceBackendSpec;
  tier: "free" | "paid";
  configUpdates: Record<string, string>;
  secretsSaved: string[];
  provisionPlan: ReturnType<typeof buildPersistenceProvisionCommand>;
} {
  const backend = normalizePersistenceBackend(opts.backend);
  const spec = getPersistenceSpec(backend);
  const tier = opts.tier ?? "free";

  const cfgPath = path.join(opts.repoDir, "agent.config.env");
  const existing = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const slug = existing.AGENT_SLUG || "my-agent";

  const provisionPlan = buildPersistenceProvisionCommand({
    backend,
    slug,
    tier,
    allowPaid: opts.allowPaid,
    region: opts.region,
  });

  const configUpdates: Record<string, string> = {};
  const secretEntries: Record<string, string> = {};

  if (backend === "sqlite") {
    configUpdates.STORAGE_BACKEND = existing.STORAGE_BACKEND || "local";
    configUpdates.EXTERNAL_DB_ENGINE = "none";
  } else if (backend === "r2") {
    configUpdates.STORAGE_BACKEND = "s3";
    configUpdates.S3_REGION = opts.region ?? "auto";
    if (opts.bucket) configUpdates.S3_BUCKET = opts.bucket;
    if (opts.s3Endpoint || opts.url) {
      configUpdates.S3_ENDPOINT = (opts.s3Endpoint ?? opts.url)!;
    }
    if (opts.s3AccessKeyId) secretEntries.S3_ACCESS_KEY_ID = opts.s3AccessKeyId;
    if (opts.s3SecretAccessKey) secretEntries.S3_SECRET_ACCESS_KEY = opts.s3SecretAccessKey;
  } else if (backend === "gcs") {
    configUpdates.STORAGE_BACKEND = "gcs";
    if (opts.bucket) configUpdates.GCS_BUCKET = opts.bucket;
  } else {
    configUpdates.EXTERNAL_DB_ENGINE = backend;
    if (opts.collection) {
      configUpdates.EXTERNAL_DB_COLLECTION = opts.collection;
    }
    if (opts.region && backend === "dynamodb") {
      configUpdates.DYNAMODB_REGION = opts.region;
    }
    if (backend === "turso") {
      if (opts.url) configUpdates.TURSO_DATABASE_URL = opts.url;
      if (opts.apiKey) secretEntries.TURSO_AUTH_TOKEN = opts.apiKey;
    } else {
      if (opts.url) {
        if (/^https?:\/\//i.test(opts.url) && !opts.url.includes("@")) {
          configUpdates.EXTERNAL_DB_URL = opts.url;
        } else {
          secretEntries.EXTERNAL_DB_URL = opts.url;
        }
      }
      if (opts.apiKey) {
        secretEntries.EXTERNAL_DB_API_KEY = opts.apiKey;
      }
    }
    if (opts.s3AccessKeyId && backend === "dynamodb") {
      secretEntries.AWS_ACCESS_KEY_ID = opts.s3AccessKeyId;
    }
    if (opts.s3SecretAccessKey && backend === "dynamodb") {
      secretEntries.AWS_SECRET_ACCESS_KEY = opts.s3SecretAccessKey;
    }
  }

  upsertAgentConfigEntries(opts.repoDir, configUpdates);
  const secretsSaved = Object.keys(secretEntries);
  if (secretsSaved.length > 0) {
    upsertSecretEnvEntries(opts.repoDir, secretEntries);
  }

  return {
    backend,
    spec,
    tier,
    configUpdates,
    secretsSaved,
    provisionPlan,
  };
}

/**
 * Deterministic 64-dim unit-normalized feature-hashing vector for zero-dependency semantic indexing
 * in Qdrant when no external embedding endpoint is required.
 */
export function computeDeterministicTextVector(text: string, dims = 64): number[] {
  const vec = new Array<number>(dims).fill(0);
  const clean = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    vec[0] = 1;
    return vec;
  }
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const grams = [tok];
    if (i + 1 < tokens.length) grams.push(`${tok}_${tokens[i + 1]!}`);
    for (const g of grams) {
      const digest = crypto.createHash("sha256").update(g).digest();
      const bucket = digest.readUInt16BE(0) % dims;
      const sign = (digest[2]! & 1) === 0 ? 1 : -1;
      vec[bucket] = (vec[bucket] ?? 0) + sign;
    }
  }
  let normSq = 0;
  for (const v of vec) normSq += v * v;
  const norm = Math.sqrt(normSq) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

function deterministicUuidFromKey(key: string): string {
  const hex = crypto.createHash("sha256").update(key).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function buildCosmosAuthToken(
  verb: string,
  resourceType: string,
  resourceLink: string,
  dateUtc: string,
  masterKeyBase64: string,
): string {
  const key = Buffer.from(masterKeyBase64, "base64");
  const text = `${verb.toLowerCase()}\n${resourceType.toLowerCase()}\n${resourceLink}\n${dateUtc.toLowerCase()}\n\n`;
  const sig = crypto.createHmac("sha256", key).update(text, "utf8").digest("base64");
  return encodeURIComponent(`type=master&ver=1.0&sig=${sig}`);
}

function signAwsSigV4Headers(opts: {
  method: string;
  url: URL;
  region: string;
  service: string;
  payload: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  amzTarget: string;
  now?: Date;
}): Record<string, string> {
  const now = opts.now ?? new Date();
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = iso.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update(opts.payload, "utf8").digest("hex");

  const headers: Record<string, string> = {
    "content-type": "application/x-amz-json-1.0",
    host: opts.url.host,
    "x-amz-date": iso,
    "x-amz-target": opts.amzTarget,
  };
  if (opts.sessionToken) {
    headers["x-amz-security-token"] = opts.sessionToken;
  }

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]!.trim()}\n`).join("");
  const signedHeaders = sortedKeys.join(";");
  const canonicalRequest = [
    opts.method.toUpperCase(),
    opts.url.pathname || "/",
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${opts.region}/${opts.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    iso,
    credentialScope,
    crypto.createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
  ].join("\n");

  const hmac = (key: Buffer | string, data: string): Buffer =>
    crypto.createHmac("sha256", key).update(data, "utf8").digest();
  const kDate = hmac(`AWS4${opts.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, opts.region);
  const kService = hmac(kRegion, opts.service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  headers.authorization = `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}

interface NormalizedMemoryDoc {
  id: string;
  kind: "run" | "item" | "annotation" | "rule";
  agentSlug: string;
  title: string;
  text: string;
  updatedAt: string;
  payload: Record<string, unknown>;
}

function buildNormalizedDocuments(slug: string, input: ExternalDbSyncInput): NormalizedMemoryDoc[] {
  const docs: NormalizedMemoryDoc[] = [];
  for (const run of input.runs) {
    docs.push({
      id: `run:${slug}:${run.runId}`,
      kind: "run",
      agentSlug: slug,
      title: `Run ${run.runId} (${run.status})`,
      text: scrubSecrets(run.summaryMarkdown || `Run ${run.runId} processed ${run.itemsTotal} items.`),
      updatedAt: run.finishedAt || run.startedAt,
      payload: scrubJsonValue(run) as unknown as Record<string, unknown>,
    });
  }
  for (const item of input.items) {
    docs.push({
      id: `item:${slug}:${item.runId}:${item.itemId}`,
      kind: "item",
      agentSlug: slug,
      title: scrubSecrets(item.title),
      text: scrubSecrets(`${item.title}\nPriority: ${item.priority}\nOwner: ${item.owner}\nNext: ${item.nextStep}\n${item.summary}`),
      updatedAt: item.updatedAt,
      payload: scrubJsonValue(item) as unknown as Record<string, unknown>,
    });
  }
  for (const ann of input.annotations) {
    docs.push({
      id: `ann:${slug}:${ann.id}`,
      kind: "annotation",
      agentSlug: slug,
      title: `Annotation ${ann.id}`,
      text: scrubSecrets(ann.note),
      updatedAt: ann.createdAt,
      payload: scrubJsonValue(ann) as unknown as Record<string, unknown>,
    });
  }
  for (const rule of input.learnedRules) {
    docs.push({
      id: `rule:${slug}:${rule.id}`,
      kind: "rule",
      agentSlug: slug,
      title: `Learned Rule ${rule.id}`,
      text: scrubSecrets(`${rule.ruleText} (${rule.rationale})`),
      updatedAt: rule.updatedAt,
      payload: scrubJsonValue(rule) as unknown as Record<string, unknown>,
    });
  }
  return docs;
}

export async function syncExtendedPersistenceEngine(
  input: ExternalDbSyncInput,
): Promise<ExternalDbSyncResult> {
  const engine = input.config.database.externalEngine;
  const dryRun = Boolean(input.dryRun);
  const slug = input.config.slug;
  const collection = input.config.database.externalCollection || "liftoff_memory";
  const rawUrl = input.config.database.externalUrl?.trim();
  const apiKey = input.config.database.externalApiKey?.trim();
  const docs = buildNormalizedDocuments(slug, input);

  if (engine === "cosmosdb") {
    if (!dryRun && (!rawUrl || !apiKey)) {
      throw new Error(
        "EXTERNAL_DB_ENGINE=cosmosdb requires EXTERNAL_DB_URL (https://<account>.documents.azure.com:443/<db>) and EXTERNAL_DB_API_KEY.",
      );
    }
    const baseUrl = rawUrl ? assertSafeExternalUrl(rawUrl) : new URL("https://cosmos-dry-run.documents.azure.com/liftoff");
    const dbName = baseUrl.pathname.replace(/^\/+|\/+$/g, "") || "liftoff";
    const docsPath = `/dbs/${dbName}/colls/${collection}/docs`;
    const resourceLink = `dbs/${dbName}/colls/${collection}`;
    if (!dryRun && apiKey) {
      for (const doc of docs) {
        const utc = new Date().toUTCString();
        const auth = buildCosmosAuthToken("post", "docs", resourceLink, utc, apiKey);
        const target = new URL(docsPath, `${baseUrl.protocol}//${baseUrl.host}`);
        const res = await fetch(target, {
          method: "POST",
          headers: {
            authorization: auth,
            "content-type": "application/json",
            "x-ms-date": utc,
            "x-ms-version": "2018-12-31",
            "x-ms-documentdb-is-upsert": "True",
            "x-ms-documentdb-partitionkey": JSON.stringify([doc.agentSlug]),
          },
          body: JSON.stringify({ ...doc, pk: doc.agentSlug }),
          signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) {
          throw new Error(`Azure Cosmos DB upsert failed (${res.status}): ${scrubSecrets(await res.text()).slice(0, 240)}`);
        }
      }
    }
    return {
      enabled: true,
      engine: "cosmosdb",
      dryRun,
      statementCount: docs.length,
      runsSynced: input.runs.length,
      itemsSynced: input.items.length,
      annotationsSynced: input.annotations.length,
      rulesSynced: input.learnedRules.length,
      endpointSummary: `${baseUrl.protocol}//${baseUrl.host}${docsPath}`,
      sqlPreview: dryRun ? JSON.stringify({ database: dbName, container: collection, upserts: docs.slice(0, 2) }, null, 2) : undefined,
    };
  }

  if (engine === "mongodb") {
    if (!dryRun && !rawUrl) {
      throw new Error("EXTERNAL_DB_ENGINE=mongodb requires EXTERNAL_DB_URL (mongodb+srv://... or Atlas HTTPS Data API endpoint).");
    }
    if (rawUrl?.startsWith("http://") || rawUrl?.startsWith("https://")) {
      const apiBase = assertSafeExternalUrl(rawUrl, { blockLoopback: false });
      const actionUrl = new URL(
        apiBase.pathname.endsWith("/action/updateOne")
          ? apiBase.pathname
          : `${apiBase.pathname.replace(/\/+$/, "")}/action/updateOne`,
        apiBase,
      );
      if (!dryRun) {
        for (const doc of docs) {
          const res = await fetch(actionUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(apiKey ? { "api-key": apiKey } : {}),
            },
            body: JSON.stringify({
              dataSource: "Cluster0",
              database: "liftoff",
              collection,
              filter: { _id: doc.id },
              update: { $set: doc },
              upsert: true,
            }),
            signal: AbortSignal.timeout(25_000),
          });
          if (!res.ok) {
            throw new Error(`MongoDB Data API upsert failed (${res.status}): ${scrubSecrets(await res.text()).slice(0, 240)}`);
          }
        }
      }
      return {
        enabled: true,
        engine: "mongodb",
        dryRun,
        statementCount: docs.length,
        runsSynced: input.runs.length,
        itemsSynced: input.items.length,
        annotationsSynced: input.annotations.length,
        rulesSynced: input.learnedRules.length,
        endpointSummary: `${actionUrl.protocol}//${actionUrl.host}${actionUrl.pathname}`,
        sqlPreview: dryRun ? JSON.stringify({ collection, bulkUpserts: docs.length }, null, 2) : undefined,
      };
    }

    const scriptLines = docs.map(
      (doc) =>
        `db.getCollection(${JSON.stringify(collection)}).updateOne({ _id: ${JSON.stringify(doc.id)} }, { $set: ${JSON.stringify(doc)} }, { upsert: true });`,
    );
    if (!dryRun && rawUrl) {
      const res = spawnSync("mongosh", ["--quiet", rawUrl], {
        input: scriptLines.join("\n"),
        encoding: "utf8",
        timeout: 60_000,
      });
      if (res.error || res.status !== 0) {
        throw new Error(
          `MongoDB mongosh sync failed: ${scrubSecrets(res.error?.message ?? (res.stderr || res.stdout)).slice(0, 240)}`,
        );
      }
    }
    return {
      enabled: true,
      engine: "mongodb",
      dryRun,
      statementCount: docs.length,
      runsSynced: input.runs.length,
      itemsSynced: input.items.length,
      annotationsSynced: input.annotations.length,
      rulesSynced: input.learnedRules.length,
      endpointSummary: rawUrl ? "mongodb://<redacted-host>" : "mongodb://dry-run-preview",
      sqlPreview: dryRun ? scriptLines.slice(0, 3).join("\n") : undefined,
    };
  }

  if (engine === "dynamodb") {
    const region = input.config.database.awsRegion || "us-east-1";
    const endpoint = rawUrl
      ? assertSafeExternalUrl(rawUrl, { blockLoopback: false })
      : new URL(`https://dynamodb.${region}.amazonaws.com/`);
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
    const sessionToken = process.env.AWS_SESSION_TOKEN?.trim();

    if (!dryRun && (!accessKeyId || !secretAccessKey)) {
      throw new Error("EXTERNAL_DB_ENGINE=dynamodb requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.");
    }

    for (let i = 0; i < docs.length; i += 25) {
      const batch = docs.slice(i, i + 25);
      const payloadObj = {
        RequestItems: {
          [collection]: batch.map((doc) => ({
            PutRequest: {
              Item: {
                pk: { S: `AGENT#${doc.agentSlug}` },
                sk: { S: doc.id },
                kind: { S: doc.kind },
                title: { S: doc.title.slice(0, 500) },
                updatedAt: { S: doc.updatedAt || new Date().toISOString() },
                payloadJson: { S: JSON.stringify(doc.payload) },
              },
            },
          })),
        },
      };
      const payload = JSON.stringify(payloadObj);
      if (!dryRun && accessKeyId && secretAccessKey) {
        const headers = signAwsSigV4Headers({
          method: "POST",
          url: endpoint,
          region,
          service: "dynamodb",
          payload,
          accessKeyId,
          secretAccessKey,
          sessionToken,
          amzTarget: "DynamoDB_20120810.BatchWriteItem",
        });
        const res = await fetch(endpoint, {
          method: "POST",
          headers,
          body: payload,
          signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) {
          throw new Error(`DynamoDB BatchWriteItem failed (${res.status}): ${scrubSecrets(await res.text()).slice(0, 240)}`);
        }
      }
    }

    return {
      enabled: true,
      engine: "dynamodb",
      dryRun,
      statementCount: docs.length,
      runsSynced: input.runs.length,
      itemsSynced: input.items.length,
      annotationsSynced: input.annotations.length,
      rulesSynced: input.learnedRules.length,
      endpointSummary: `${endpoint.protocol}//${endpoint.host} (table: ${collection})`,
      sqlPreview: dryRun ? JSON.stringify({ table: collection, region, items: docs.length }, null, 2) : undefined,
    };
  }

  if (engine === "redis") {
    if (!dryRun && !rawUrl) {
      throw new Error("EXTERNAL_DB_ENGINE=redis requires EXTERNAL_DB_URL (https://<upstash-host> or redis://host:6379).");
    }
    const commands = docs.map((doc) => [
      "HSET",
      `${collection}:${slug}:${doc.kind}`,
      doc.id,
      JSON.stringify(doc),
    ]);
    if (!dryRun && rawUrl) {
      if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
        const base = assertSafeExternalUrl(rawUrl, { blockLoopback: false });
        const pipeUrl = new URL(`${base.pathname.replace(/\/+$/, "")}/pipeline`, base);
        const res = await fetch(pipeUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(commands),
          signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) {
          throw new Error(`Redis HTTP pipeline failed (${res.status}): ${scrubSecrets(await res.text()).slice(0, 240)}`);
        }
      } else {
        const cliInput = commands
          .map((cmd) => cmd.map((part) => JSON.stringify(part)).join(" "))
          .join("\n");
        const res = spawnSync("redis-cli", ["-u", rawUrl], {
          input: cliInput,
          encoding: "utf8",
          timeout: 30_000,
        });
        if (res.error || res.status !== 0) {
          throw new Error(
            `redis-cli sync failed: ${scrubSecrets(res.error?.message ?? (res.stderr || res.stdout)).slice(0, 240)}`,
          );
        }
      }
    }
    return {
      enabled: true,
      engine: "redis",
      dryRun,
      statementCount: commands.length,
      runsSynced: input.runs.length,
      itemsSynced: input.items.length,
      annotationsSynced: input.annotations.length,
      rulesSynced: input.learnedRules.length,
      endpointSummary: rawUrl?.startsWith("http") ? rawUrl : "redis://<configured-host>",
      sqlPreview: dryRun ? JSON.stringify(commands.slice(0, 3), null, 2) : undefined,
    };
  }

  if (engine === "qdrant") {
    const qdrantBase = rawUrl
      ? assertSafeExternalUrl(rawUrl, { blockLoopback: false })
      : new URL("http://127.0.0.1:6333");
    const points = docs.map((doc) => ({
      id: deterministicUuidFromKey(doc.id),
      vector: computeDeterministicTextVector(`${doc.title} ${doc.text}`, 64),
      payload: {
        doc_id: doc.id,
        kind: doc.kind,
        agent_slug: doc.agentSlug,
        title: doc.title,
        text: doc.text,
        updated_at: doc.updatedAt,
      },
    }));

    if (!dryRun) {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...(apiKey ? { "api-key": apiKey } : {}),
      };
      const collUrl = new URL(`/collections/${encodeURIComponent(collection)}`, qdrantBase);
      const getColl = await fetch(collUrl, { headers, signal: AbortSignal.timeout(15_000) });
      if (getColl.status === 404) {
        const createColl = await fetch(collUrl, {
          method: "PUT",
          headers,
          body: JSON.stringify({ vectors: { size: 64, distance: "Cosine" } }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!createColl.ok) {
          throw new Error(`Qdrant collection create failed (${createColl.status}): ${scrubSecrets(await createColl.text()).slice(0, 240)}`);
        }
      }
      if (points.length > 0) {
        const ptsUrl = new URL(`/collections/${encodeURIComponent(collection)}/points?wait=true`, qdrantBase);
        const upsertRes = await fetch(ptsUrl, {
          method: "PUT",
          headers,
          body: JSON.stringify({ points }),
          signal: AbortSignal.timeout(25_000),
        });
        if (!upsertRes.ok) {
          throw new Error(`Qdrant points upsert failed (${upsertRes.status}): ${scrubSecrets(await upsertRes.text()).slice(0, 240)}`);
        }
      }
    }

    return {
      enabled: true,
      engine: "qdrant",
      dryRun,
      statementCount: points.length,
      runsSynced: input.runs.length,
      itemsSynced: input.items.length,
      annotationsSynced: input.annotations.length,
      rulesSynced: input.learnedRules.length,
      endpointSummary: `${qdrantBase.protocol}//${qdrantBase.host}/collections/${collection}`,
      sqlPreview: dryRun ? JSON.stringify({ collection, vectorDims: 64, pointsCount: points.length }, null, 2) : undefined,
    };
  }

  if (engine === "mem0") {
    const memBase = rawUrl
      ? assertSafeExternalUrl(rawUrl, { blockLoopback: false })
      : new URL("https://api.mem0.ai");
    if (!dryRun && !apiKey && memBase.hostname === "api.mem0.ai") {
      throw new Error("EXTERNAL_DB_ENGINE=mem0 requires EXTERNAL_DB_API_KEY (or MEM0_API_KEY).");
    }
    const memUrl = new URL("/v1/memories/", memBase);
    if (!dryRun) {
      for (const doc of docs) {
        const res = await fetch(memUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(apiKey ? { authorization: `Token ${apiKey}` } : {}),
          },
          body: JSON.stringify({
            user_id: slug,
            agent_id: slug,
            messages: [{ role: "assistant", content: `${doc.title}\n${doc.text}` }],
            metadata: { doc_id: doc.id, kind: doc.kind, updated_at: doc.updatedAt },
          }),
          signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) {
          throw new Error(`Mem0 memory write failed (${res.status}): ${scrubSecrets(await res.text()).slice(0, 240)}`);
        }
      }
    }
    return {
      enabled: true,
      engine: "mem0",
      dryRun,
      statementCount: docs.length,
      runsSynced: input.runs.length,
      itemsSynced: input.items.length,
      annotationsSynced: input.annotations.length,
      rulesSynced: input.learnedRules.length,
      endpointSummary: `${memUrl.protocol}//${memUrl.host}${memUrl.pathname}`,
      sqlPreview: dryRun ? JSON.stringify({ endpoint: memUrl.toString(), user_id: slug, memories: docs.length }, null, 2) : undefined,
    };
  }

  throw new Error(`Unsupported extended persistence engine: ${engine}`);
}

export async function backfillPersistenceFromSqlite(opts: {
  repoDir: string;
  dryRun?: boolean;
}): Promise<ExternalDbSyncResult> {
  const cfgPath = path.join(opts.repoDir, "agent.config.env");
  const rawMap = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const config: AgentConfig = loadConfig({
    ...rawMap,
    AGENT_REPO_DIR: opts.repoDir,
    AGENT_DATA_DIR: rawMap.AGENT_DATA_DIR || path.join(opts.repoDir, ".agent-data"),
  });
  const dbPath = path.join(config.dataDir, "agent.db");
  if (!fs.existsSync(dbPath)) {
    return syncSnapshotToExternalDb({
      config,
      runs: [],
      items: [],
      annotations: [],
      learnedRules: [],
      dryRun: opts.dryRun,
    });
  }
  const db = new AgentDatabase(dbPath);
  try {
    const leaks = db.scanForSecrets();
    if (leaks.length > 0) {
      throw new Error(`Blocked backfill: secret scanner detected ${leaks[0]!.kind} in ${leaks[0]!.context}.`);
    }
    const runs = db.listRuns(100);
    const items = runs.flatMap((r) => db.queryItems({ runId: r.runId }));
    const annotations = db.listAnnotations(undefined, undefined, 250);
    const learnedRules = db.listLearnedRules(undefined, 250);
    return await syncSnapshotToExternalDb({
      config,
      runs,
      items,
      annotations,
      learnedRules,
      dryRun: opts.dryRun,
    });
  } finally {
    db.close();
  }
}
