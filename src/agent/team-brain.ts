import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  scanForLeakedSecrets,
  scrubJsonValue,
  scrubSecrets,
} from "../security/redact.ts";

export type FactProvenance = "CANON" | "LIVE" | "INFERENCE";

export type CanonTrustTier = "gold" | "silver" | "bronze";

export interface CanonChunkRecord {
  chunkId: string;
  docPath: string;
  title: string;
  trustTier: CanonTrustTier;
  sha256: string;
  bodyMarkdown: string;
  updatedAt: string;
}

export interface BrainEntityRecord {
  entityId: string;
  kind: "client" | "project" | "person" | "ad_account" | "system";
  name: string;
  aclEmails: string[];
  metadata: Record<string, unknown>;
  updatedAt: string;
}

export interface AtomicFactRecord {
  factId: string;
  entityId: string;
  provenance: FactProvenance;
  claim: string;
  confidence: number;
  validFrom: string;
  ttlHours: number | null;
  verifiedBy?: string;
  sourceRef: string;
  createdAt: string;
  supersededBy?: string;
}

export interface BrainVerdictRecord {
  verdictId: string;
  entityId: string;
  title: string;
  verdict: string;
  decidedBy: string;
  createdAt: string;
  promotedToCanonPr?: string;
}

export interface ConsensusGateResult {
  approvedForExecution: boolean;
  proposerSummary: string;
  verifierVerdict: "agree" | "reject";
  verifierReason: string;
  heldInActionQueue: boolean;
}

const CORE_BRAIN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS canon_chunks (
  chunk_id TEXT PRIMARY KEY,
  doc_path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  trust_tier TEXT NOT NULL DEFAULT 'gold',
  sha256 TEXT NOT NULL,
  body_markdown TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_canon_chunks_doc_path ON canon_chunks(doc_path);
CREATE INDEX IF NOT EXISTS idx_canon_chunks_trust_tier ON canon_chunks(trust_tier, updated_at DESC);

CREATE TABLE IF NOT EXISTS brain_entities (
  entity_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  acl_emails_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_brain_entities_kind ON brain_entities(kind);

CREATE TABLE IF NOT EXISTS atomic_facts (
  fact_id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  provenance TEXT NOT NULL,
  claim TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1.0,
  valid_from TEXT NOT NULL,
  ttl_hours REAL,
  verified_by TEXT,
  source_ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  superseded_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_atomic_facts_entity ON atomic_facts(entity_id, provenance, created_at DESC);

CREATE TABLE IF NOT EXISTS decisions_and_verdicts (
  verdict_id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  title TEXT NOT NULL,
  verdict TEXT NOT NULL,
  decided_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  promoted_to_canon_pr TEXT
);
CREATE INDEX IF NOT EXISTS idx_verdicts_entity ON decisions_and_verdicts(entity_id, created_at DESC);
`;

const CANON_FTS_SCHEMA_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS canon_chunks_fts USING fts5(
  chunk_id UNINDEXED,
  doc_path,
  title,
  body_markdown
);
`;

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "do",
  "does",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
]);

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function normalizeTrustTier(tier?: CanonTrustTier): CanonTrustTier {
  if (tier === "gold" || tier === "silver" || tier === "bronze") {
    return tier;
  }
  return "gold";
}

function trustTierScore(tier: CanonTrustTier): number {
  if (tier === "gold") return 3;
  if (tier === "silver") return 2;
  return 1;
}

function provenanceScore(provenance: FactProvenance): number {
  if (provenance === "CANON") return 3;
  if (provenance === "LIVE") return 2;
  return 1;
}

function openAndEnsureBrainDb(dbPath: string): {
  db: DatabaseSync;
  ftsAvailable: boolean;
} {
  const resolved = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved, { open: true });
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec(CORE_BRAIN_SCHEMA_SQL);

  let ftsAvailable = false;
  try {
    db.exec(CANON_FTS_SCHEMA_SQL);
    ftsAvailable = true;
  } catch {
    ftsAvailable = false;
  }

  return { db, ftsAvailable };
}

function withBrainDb<T>(
  dbPath: string,
  fn: (db: DatabaseSync, ftsAvailable: boolean) => T,
): T {
  const { db, ftsAvailable } = openAndEnsureBrainDb(dbPath);
  try {
    return fn(db, ftsAvailable);
  } finally {
    db.close();
  }
}

export function ensureTeamBrainSchema(dbPath: string): void {
  withBrainDb(dbPath, () => undefined);
}

export function upsertCanonMarkdownDocument(opts: {
  dbPath: string;
  docPath: string;
  title: string;
  trustTier?: CanonTrustTier;
  markdown: string;
}): CanonChunkRecord {
  const normalizedPath = scrubSecrets(opts.docPath.trim().replace(/\\/g, "/"));
  if (!normalizedPath) {
    throw new Error("docPath is required to upsert a canon markdown document.");
  }
  const cleanTitle = scrubSecrets(
    opts.title.trim() || path.basename(normalizedPath, ".md") || normalizedPath,
  );
  const trustTier = normalizeTrustTier(opts.trustTier);
  const cleanMarkdown = scrubSecrets(opts.markdown);
  const sha256 = sha256Hex(cleanMarkdown);
  const updatedAt = new Date().toISOString();

  return withBrainDb(opts.dbPath, (db, ftsAvailable) => {
    const existing = db
      .prepare("SELECT chunk_id FROM canon_chunks WHERE doc_path = ?")
      .get(normalizedPath) as { chunk_id?: string } | undefined;

    const chunkId =
      existing?.chunk_id || `canon-${sha256Hex(normalizedPath).slice(0, 16)}`;

    db.prepare(
      `INSERT INTO canon_chunks (
        chunk_id, doc_path, title, trust_tier, sha256, body_markdown, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chunk_id) DO UPDATE SET
        doc_path = excluded.doc_path,
        title = excluded.title,
        trust_tier = excluded.trust_tier,
        sha256 = excluded.sha256,
        body_markdown = excluded.body_markdown,
        updated_at = excluded.updated_at`,
    ).run(
      chunkId,
      normalizedPath,
      cleanTitle,
      trustTier,
      sha256,
      cleanMarkdown,
      updatedAt,
    );

    if (ftsAvailable) {
      try {
        db.prepare("DELETE FROM canon_chunks_fts WHERE chunk_id = ?").run(chunkId);
        db.prepare(
          "INSERT INTO canon_chunks_fts (chunk_id, doc_path, title, body_markdown) VALUES (?, ?, ?, ?)",
        ).run(chunkId, normalizedPath, cleanTitle, cleanMarkdown);
      } catch {
        // Fallback to LIKE queries if FTS5 mutation fails at runtime
      }
    }

    return {
      chunkId,
      docPath: normalizedPath,
      title: cleanTitle,
      trustTier,
      sha256,
      bodyMarkdown: cleanMarkdown,
      updatedAt,
    };
  });
}

function extractMarkdownHeading(markdown: string, fallbackTitle: string): string {
  const match = /^#\s+(.+)$/m.exec(markdown);
  const heading = match?.[1]?.trim();
  return heading || fallbackTitle;
}

function isSecretFilename(fileName: string): boolean {
  return /^(?:\.?secrets?(?:[._-]|$)|credentials(?:[._-]|$))/i.test(fileName);
}

export function ingestCanonMarkdownFolder(opts: {
  dbPath: string;
  folderPath: string;
  trustTier?: CanonTrustTier;
}): { indexedCount: number; skippedSecretFiles: number } {
  const rootDir = path.resolve(opts.folderPath);
  ensureTeamBrainSchema(opts.dbPath);

  if (!fs.existsSync(rootDir)) {
    return { indexedCount: 0, skippedSecretFiles: 0 };
  }

  let indexedCount = 0;
  let skippedSecretFiles = 0;

  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) {
        continue;
      }

      const relDocPath = path
        .relative(rootDir, fullPath)
        .split(path.sep)
        .join("/");
      const rawMarkdown = fs.readFileSync(fullPath, "utf8");

      if (
        isSecretFilename(entry.name) ||
        scanForLeakedSecrets(rawMarkdown, relDocPath).length > 0
      ) {
        skippedSecretFiles += 1;
        continue;
      }

      const fallbackTitle = path.basename(entry.name, path.extname(entry.name));
      const title = extractMarkdownHeading(rawMarkdown, fallbackTitle);
      upsertCanonMarkdownDocument({
        dbPath: opts.dbPath,
        docPath: relDocPath,
        title,
        trustTier: opts.trustTier,
        markdown: rawMarkdown,
      });
      indexedCount += 1;
    }
  };

  walk(rootDir);
  return { indexedCount, skippedSecretFiles };
}

export function upsertBrainEntity(opts: {
  dbPath: string;
  entityId: string;
  kind: BrainEntityRecord["kind"];
  name: string;
  aclEmails?: string[];
  metadata?: Record<string, unknown>;
}): BrainEntityRecord {
  const entityId = opts.entityId.trim();
  if (!entityId) {
    throw new Error("entityId is required.");
  }
  const cleanName = scrubSecrets(opts.name.trim() || entityId);
  const aclEmails = Array.from(
    new Set(
      (opts.aclEmails ?? [])
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email.length > 0),
    ),
  );
  const cleanMetadata = scrubJsonValue(opts.metadata ?? {});
  const updatedAt = new Date().toISOString();

  return withBrainDb(opts.dbPath, (db) => {
    db.prepare(
      `INSERT INTO brain_entities (
        entity_id, kind, name, acl_emails_json, metadata_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_id) DO UPDATE SET
        kind = excluded.kind,
        name = excluded.name,
        acl_emails_json = excluded.acl_emails_json,
        metadata_json = excluded.metadata_json,
        updated_at = excluded.updated_at`,
    ).run(
      entityId,
      opts.kind,
      cleanName,
      JSON.stringify(aclEmails),
      JSON.stringify(cleanMetadata),
      updatedAt,
    );

    return {
      entityId,
      kind: opts.kind,
      name: cleanName,
      aclEmails,
      metadata: cleanMetadata,
      updatedAt,
    };
  });
}

export function recordAtomicFact(opts: {
  dbPath: string;
  entityId: string;
  provenance: FactProvenance;
  claim: string;
  confidence?: number;
  ttlHours?: number | null;
  verifiedBy?: string;
  sourceRef?: string;
}): AtomicFactRecord {
  const entityId = opts.entityId.trim();
  if (!entityId) {
    throw new Error("entityId is required to record an atomic fact.");
  }
  if (
    opts.provenance !== "CANON" &&
    opts.provenance !== "LIVE" &&
    opts.provenance !== "INFERENCE"
  ) {
    throw new Error(`Invalid provenance: ${String(opts.provenance)}`);
  }

  const verifiedByRaw = opts.verifiedBy?.trim();
  const verifiedBy = verifiedByRaw ? scrubSecrets(verifiedByRaw) : undefined;
  if (opts.provenance === "CANON" && !verifiedBy) {
    throw new Error(
      "CANON provenance requires verifiedBy so unverified chat inferences cannot poison Gold canon.",
    );
  }

  const cleanClaim = scrubSecrets(opts.claim.trim());
  if (!cleanClaim) {
    throw new Error("claim must not be empty.");
  }

  const defaultConfidence =
    opts.provenance === "CANON"
      ? 1.0
      : opts.provenance === "LIVE"
        ? 0.9
        : 0.7;
  const rawConfidence = opts.confidence ?? defaultConfidence;
  const confidence = Number.isFinite(rawConfidence)
    ? Math.max(0, Math.min(1, rawConfidence))
    : defaultConfidence;

  const ttlHours =
    opts.ttlHours === undefined || opts.ttlHours === null
      ? null
      : Number(opts.ttlHours);

  const nowIso = new Date().toISOString();
  const factId = `fact-${crypto.randomUUID()}`;
  const sourceRef = scrubSecrets((opts.sourceRef ?? "agent-runtime").trim());

  return withBrainDb(opts.dbPath, (db) => {
    db.prepare(
      `INSERT INTO atomic_facts (
        fact_id, entity_id, provenance, claim, confidence,
        valid_from, ttl_hours, verified_by, source_ref, created_at, superseded_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      factId,
      entityId,
      opts.provenance,
      cleanClaim,
      confidence,
      nowIso,
      ttlHours,
      verifiedBy ?? null,
      sourceRef,
      nowIso,
    );

    const record: AtomicFactRecord = {
      factId,
      entityId,
      provenance: opts.provenance,
      claim: cleanClaim,
      confidence,
      validFrom: nowIso,
      ttlHours,
      sourceRef,
      createdAt: nowIso,
    };
    if (verifiedBy) {
      record.verifiedBy = verifiedBy;
    }
    return record;
  });
}

export function recordBrainVerdict(opts: {
  dbPath: string;
  entityId: string;
  title: string;
  verdict: string;
  decidedBy: string;
}): BrainVerdictRecord {
  const entityId = opts.entityId.trim();
  if (!entityId) {
    throw new Error("entityId is required to record a verdict.");
  }
  const cleanTitle = scrubSecrets(opts.title.trim());
  const cleanVerdict = scrubSecrets(opts.verdict.trim());
  const cleanDecidedBy = scrubSecrets(opts.decidedBy.trim() || "operator");
  const verdictId = `verdict-${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();

  return withBrainDb(opts.dbPath, (db) => {
    db.prepare(
      `INSERT INTO decisions_and_verdicts (
        verdict_id, entity_id, title, verdict, decided_by, created_at, promoted_to_canon_pr
      ) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      verdictId,
      entityId,
      cleanTitle,
      cleanVerdict,
      cleanDecidedBy,
      createdAt,
    );

    return {
      verdictId,
      entityId,
      title: cleanTitle,
      verdict: cleanVerdict,
      decidedBy: cleanDecidedBy,
      createdAt,
    };
  });
}

function extractQueryTokens(query: string): string[] {
  const rawTokens = query.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  const meaningful = rawTokens.filter(
    (tok) => tok.length >= 2 && !STOPWORDS.has(tok),
  );
  if (meaningful.length > 0) {
    return Array.from(new Set(meaningful));
  }
  return Array.from(new Set(rawTokens.filter((tok) => tok.length >= 1)));
}

function scoreTextMatch(
  haystack: string,
  loweredQuery: string,
  tokens: string[],
): number {
  if (!loweredQuery) {
    return 1;
  }
  const lower = haystack.toLowerCase();
  let score = 0;
  if (lower.includes(loweredQuery)) {
    score += 5;
  }
  for (const tok of tokens) {
    if (lower.includes(tok)) {
      score += 1;
    }
  }
  return score;
}

function parseJsonStringArray(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
}

interface RawCanonRow {
  chunk_id: string;
  doc_path: string;
  title: string;
  trust_tier: string;
  sha256: string;
  body_markdown: string;
  updated_at: string;
}

function mapCanonRow(row: RawCanonRow): CanonChunkRecord {
  return {
    chunkId: row.chunk_id,
    docPath: row.doc_path,
    title: row.title,
    trustTier: normalizeTrustTier(row.trust_tier as CanonTrustTier),
    sha256: row.sha256,
    bodyMarkdown: row.body_markdown,
    updatedAt: row.updated_at,
  };
}

export function queryTeamBrain(opts: {
  dbPath: string;
  query: string;
  viewerEmail?: string;
  isAdmin?: boolean;
  entityId?: string;
  limit?: number;
}): {
  canonMatches: CanonChunkRecord[];
  facts: AtomicFactRecord[];
  verdicts: BrainVerdictRecord[];
  entitiesChecked: number;
} {
  const limit = Math.max(1, Math.min(200, opts.limit ?? 20));
  const rawTrimmed = opts.query.trim();
  const trimmedQuery = rawTrimmed === "*" ? "" : rawTrimmed;
  const loweredQuery = trimmedQuery.toLowerCase();
  const tokens = extractQueryTokens(trimmedQuery);
  const viewerEmail = opts.viewerEmail?.trim().toLowerCase() ?? "";
  const isAdmin = Boolean(opts.isAdmin);
  const targetEntityId = opts.entityId?.trim() || undefined;
  const nowMs = Date.now();

  return withBrainDb(opts.dbPath, (db, ftsAvailable) => {
    // 1. Resolve entity ACL map and count entities checked
    const entityRows = targetEntityId
      ? (db
          .prepare(
            "SELECT entity_id, name, acl_emails_json FROM brain_entities WHERE entity_id = ?",
          )
          .all(targetEntityId) as Array<{
          entity_id: string;
          name: string;
          acl_emails_json: string;
        }>)
      : (db
          .prepare(
            "SELECT entity_id, name, acl_emails_json FROM brain_entities",
          )
          .all() as Array<{
          entity_id: string;
          name: string;
          acl_emails_json: string;
        }>);

    const entityAclMap = new Map<string, string[]>();
    const entityNameMap = new Map<string, string>();
    for (const row of entityRows) {
      entityAclMap.set(row.entity_id, parseJsonStringArray(row.acl_emails_json));
      entityNameMap.set(row.entity_id, row.name);
    }

    const distinctEntityIds = new Set<string>(entityAclMap.keys());

    const factEntityRows = targetEntityId
      ? [{ entity_id: targetEntityId }]
      : (db
          .prepare("SELECT DISTINCT entity_id FROM atomic_facts")
          .all() as Array<{ entity_id: string }>);
    for (const r of factEntityRows) {
      if (r.entity_id) distinctEntityIds.add(r.entity_id);
    }

    const verdictEntityRows = targetEntityId
      ? [{ entity_id: targetEntityId }]
      : (db
          .prepare("SELECT DISTINCT entity_id FROM decisions_and_verdicts")
          .all() as Array<{ entity_id: string }>);
    for (const r of verdictEntityRows) {
      if (r.entity_id) distinctEntityIds.add(r.entity_id);
    }

    const entitiesChecked = targetEntityId
      ? entityRows.length > 0
        ? entityRows.length
        : 1
      : distinctEntityIds.size;

    const canViewerAccessEntity = (entityId: string): boolean => {
      const aclEmails = entityAclMap.get(entityId) ?? [];
      if (aclEmails.length === 0) return true;
      if (isAdmin) return true;
      if (!viewerEmail) return false;
      return aclEmails.includes(viewerEmail);
    };

    // 2. Search canon_chunks via FTS5 (with LIKE fallback and union)
    const canonById = new Map<
      string,
      { record: CanonChunkRecord; matchScore: number }
    >();

    if (!trimmedQuery) {
      const rows = db
        .prepare(
          "SELECT chunk_id, doc_path, title, trust_tier, sha256, body_markdown, updated_at FROM canon_chunks ORDER BY updated_at DESC LIMIT ?",
        )
        .all(limit * 2) as unknown as RawCanonRow[];
      for (const row of rows) {
        const rec = mapCanonRow(row);
        canonById.set(rec.chunkId, { record: rec, matchScore: 1 });
      }
    } else {
      if (ftsAvailable && tokens.length > 0) {
        try {
          const ftsExpr = tokens
            .map((t) => `"${t.replace(/"/g, '""')}"*`)
            .join(" OR ");
          const ftsRows = db
            .prepare(
              `SELECT c.chunk_id, c.doc_path, c.title, c.trust_tier, c.sha256, c.body_markdown, c.updated_at
               FROM canon_chunks_fts f
               JOIN canon_chunks c ON c.chunk_id = f.chunk_id
               WHERE canon_chunks_fts MATCH ?
               ORDER BY bm25(canon_chunks_fts)
               LIMIT ?`,
            )
            .all(ftsExpr, limit * 3) as unknown as RawCanonRow[];
          for (const row of ftsRows) {
            const rec = mapCanonRow(row);
            const score =
              2 +
              scoreTextMatch(
                `${rec.title} ${rec.docPath} ${rec.bodyMarkdown}`,
                loweredQuery,
                tokens,
              );
            canonById.set(rec.chunkId, { record: rec, matchScore: score });
          }
        } catch {
          // Fall back to LIKE matching below
        }
      }

      if (canonById.size < limit) {
        const allCanonRows = db
          .prepare(
            "SELECT chunk_id, doc_path, title, trust_tier, sha256, body_markdown, updated_at FROM canon_chunks",
          )
          .all() as unknown as RawCanonRow[];
        for (const row of allCanonRows) {
          if (canonById.has(row.chunk_id)) continue;
          const rec = mapCanonRow(row);
          const score = scoreTextMatch(
            `${rec.title} ${rec.docPath} ${rec.bodyMarkdown}`,
            loweredQuery,
            tokens,
          );
          if (score > 0) {
            canonById.set(rec.chunkId, { record: rec, matchScore: score });
          }
        }
      }
    }

    const canonMatches = Array.from(canonById.values())
      .sort((a, b) => {
        const tierDiff =
          trustTierScore(b.record.trustTier) -
          trustTierScore(a.record.trustTier);
        if (tierDiff !== 0) return tierDiff;
        if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
        return b.record.updatedAt.localeCompare(a.record.updatedAt);
      })
      .slice(0, limit)
      .map((entry) => entry.record);

    // 3. Search atomic_facts (enforcing ACL, TTL expiry, and CANON > LIVE > INFERENCE ranking)
    const rawFactRows = (
      targetEntityId
        ? db
            .prepare(
              `SELECT fact_id, entity_id, provenance, claim, confidence, valid_from,
                      ttl_hours, verified_by, source_ref, created_at, superseded_by
               FROM atomic_facts
               WHERE entity_id = ? AND (superseded_by IS NULL OR superseded_by = '')`,
            )
            .all(targetEntityId)
        : db
            .prepare(
              `SELECT fact_id, entity_id, provenance, claim, confidence, valid_from,
                      ttl_hours, verified_by, source_ref, created_at, superseded_by
               FROM atomic_facts
               WHERE superseded_by IS NULL OR superseded_by = ''`,
            )
            .all()
    ) as Array<{
      fact_id: string;
      entity_id: string;
      provenance: string;
      claim: string;
      confidence: number;
      valid_from: string;
      ttl_hours: number | null;
      verified_by: string | null;
      source_ref: string;
      created_at: string;
      superseded_by: string | null;
    }>;

    const scoredFacts: Array<{ record: AtomicFactRecord; matchScore: number }> =
      [];

    for (const row of rawFactRows) {
      if (!canViewerAccessEntity(row.entity_id)) {
        continue;
      }

      if (row.ttl_hours !== null && row.ttl_hours !== undefined) {
        const validFromMs = Date.parse(row.valid_from || row.created_at);
        if (!Number.isNaN(validFromMs)) {
          const expiresAtMs = validFromMs + Number(row.ttl_hours) * 3_600_000;
          if (expiresAtMs <= nowMs) {
            continue;
          }
        }
      }

      const entityName = entityNameMap.get(row.entity_id) ?? "";
      const matchScore = scoreTextMatch(
        `${row.entity_id} ${entityName} ${row.claim} ${row.source_ref}`,
        loweredQuery,
        tokens,
      );
      if (matchScore <= 0) {
        continue;
      }

      const prov: FactProvenance =
        row.provenance === "CANON" ||
        row.provenance === "LIVE" ||
        row.provenance === "INFERENCE"
          ? row.provenance
          : "INFERENCE";

      const factRecord: AtomicFactRecord = {
        factId: row.fact_id,
        entityId: row.entity_id,
        provenance: prov,
        claim: row.claim,
        confidence: Number(row.confidence),
        validFrom: row.valid_from,
        ttlHours:
          row.ttl_hours === null || row.ttl_hours === undefined
            ? null
            : Number(row.ttl_hours),
        sourceRef: row.source_ref,
        createdAt: row.created_at,
      };
      if (row.verified_by) {
        factRecord.verifiedBy = row.verified_by;
      }
      if (row.superseded_by) {
        factRecord.supersededBy = row.superseded_by;
      }

      scoredFacts.push({ record: factRecord, matchScore });
    }

    scoredFacts.sort((a, b) => {
      const provDiff =
        provenanceScore(b.record.provenance) -
        provenanceScore(a.record.provenance);
      if (provDiff !== 0) return provDiff;
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      if (b.record.confidence !== a.record.confidence) {
        return b.record.confidence - a.record.confidence;
      }
      return b.record.createdAt.localeCompare(a.record.createdAt);
    });

    const facts = scoredFacts.slice(0, limit).map((item) => item.record);

    // 4. Search decisions_and_verdicts (enforcing per-entity ACLs)
    const rawVerdictRows = (
      targetEntityId
        ? db
            .prepare(
              `SELECT verdict_id, entity_id, title, verdict, decided_by, created_at, promoted_to_canon_pr
               FROM decisions_and_verdicts
               WHERE entity_id = ?`,
            )
            .all(targetEntityId)
        : db
            .prepare(
              `SELECT verdict_id, entity_id, title, verdict, decided_by, created_at, promoted_to_canon_pr
               FROM decisions_and_verdicts`,
            )
            .all()
    ) as Array<{
      verdict_id: string;
      entity_id: string;
      title: string;
      verdict: string;
      decided_by: string;
      created_at: string;
      promoted_to_canon_pr: string | null;
    }>;

    const scoredVerdicts: Array<{
      record: BrainVerdictRecord;
      matchScore: number;
    }> = [];

    for (const row of rawVerdictRows) {
      if (!canViewerAccessEntity(row.entity_id)) {
        continue;
      }

      const entityName = entityNameMap.get(row.entity_id) ?? "";
      const matchScore = scoreTextMatch(
        `${row.entity_id} ${entityName} ${row.title} ${row.verdict} ${row.decided_by}`,
        loweredQuery,
        tokens,
      );
      if (matchScore <= 0) {
        continue;
      }

      const verdictRecord: BrainVerdictRecord = {
        verdictId: row.verdict_id,
        entityId: row.entity_id,
        title: row.title,
        verdict: row.verdict,
        decidedBy: row.decided_by,
        createdAt: row.created_at,
      };
      if (row.promoted_to_canon_pr) {
        verdictRecord.promotedToCanonPr = row.promoted_to_canon_pr;
      }
      scoredVerdicts.push({ record: verdictRecord, matchScore });
    }

    scoredVerdicts.sort((a, b) => {
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      return b.record.createdAt.localeCompare(a.record.createdAt);
    });

    const verdicts = scoredVerdicts.slice(0, limit).map((item) => item.record);

    return {
      canonMatches,
      facts,
      verdicts,
      entitiesChecked,
    };
  });
}

const DESTRUCTIVE_ACTION_PATTERN =
  /\b(?:drop\s+table|drop\s+database|truncate\s+table|rm\s+-rf|delete\s+all|wipe\s+production|purge\s+all|disable\s+auth|bypass\s+auth|exfiltrate)\b/i;

const PROHIBITION_CLAUSE_PATTERN =
  /\b(?:never|do\s+not|don't|must\s+not|cannot|prohibited|forbidden|disallowed)\b/i;

const PROHIBITION_IGNORE_WORDS = new Set([
  "never",
  "must",
  "cannot",
  "prohibited",
  "forbidden",
  "disallowed",
  "without",
  "unless",
  "before",
  "after",
  "always",
  "should",
  "approval",
  "explicit",
  "human",
  "operator",
  "team",
]);

function stemToken(word: string): string {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s")) return word.slice(0, -1);
  return word;
}

function detectCanonConflict(
  actionText: string,
  canonContext: string | undefined,
): string | null {
  if (!canonContext?.trim()) {
    return null;
  }

  const actionTokens = new Set(
    (actionText.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []).map(stemToken),
  );

  const clauses = canonContext
    .split(/[.\n;]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    if (PROHIBITION_CLAUSE_PATTERN.test(clause)) {
      const clauseWords = (clause.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? [])
        .filter(
          (w) => !STOPWORDS.has(w) && !PROHIBITION_IGNORE_WORDS.has(w),
        )
        .map(stemToken);

      const uniqueClauseWords = Array.from(new Set(clauseWords));
      if (uniqueClauseWords.length > 0) {
        const matched = uniqueClauseWords.filter((w) => actionTokens.has(w));
        const requiredMatches = uniqueClauseWords.length === 1 ? 1 : 2;
        if (matched.length >= requiredMatches) {
          return `Action conflicts with Gold canon rule: "${scrubSecrets(clause)}"`;
        }
      }
    }

    const capMatch =
      /\b(?:max|maximum|cap|limit)\b[^$\d]{0,35}\$(\d+(?:,\d{3})*(?:\.\d+)?)/i.exec(
        clause,
      );
    if (capMatch?.[1]) {
      const capAmount = Number(capMatch[1].replace(/,/g, ""));
      const proposedAmounts = Array.from(
        actionText.matchAll(/\$(\d+(?:,\d{3})*(?:\.\d+)?)/g),
      )
        .map((m) => Number((m[1] ?? "0").replace(/,/g, "")))
        .filter((n) => Number.isFinite(n));
      for (const proposed of proposedAmounts) {
        if (Number.isFinite(capAmount) && proposed > capAmount) {
          return `Proposed amount ($${proposed}) exceeds canon cap ($${capAmount}) in rule: "${scrubSecrets(clause)}"`;
        }
      }
    }
  }

  return null;
}

export async function evaluateTwoModelConsensusGate(opts: {
  actionTitle: string;
  rationale: string;
  proposerCli: string;
  verifierCli: string;
  canonContext?: string;
  customVerifierFn?: (
    prompt: string,
  ) => Promise<{ verdict: "agree" | "reject"; reason: string }>;
}): Promise<ConsensusGateResult> {
  const proposerCli = opts.proposerCli.trim() || "proposer";
  const verifierCli = opts.verifierCli.trim() || "verifier";
  const rawCombined = `${opts.actionTitle}\n${opts.rationale}`;
  const cleanTitle = scrubSecrets(opts.actionTitle.trim());
  const cleanRationale = scrubSecrets(opts.rationale.trim());
  const proposerSummary = `[${proposerCli}] ${cleanTitle}: ${cleanRationale}`;

  // 1. Deterministic secret leakage check on raw input
  const secretFindings = scanForLeakedSecrets(rawCombined, "consensus-gate");
  if (secretFindings.length > 0) {
    return {
      approvedForExecution: false,
      proposerSummary,
      verifierVerdict: "reject",
      verifierReason:
        "Blocked by deterministic safety gate: proposed action contains unredacted secrets.",
      heldInActionQueue: true,
    };
  }

  // 2. Deterministic destructive operation check
  if (DESTRUCTIVE_ACTION_PATTERN.test(rawCombined)) {
    return {
      approvedForExecution: false,
      proposerSummary,
      verifierVerdict: "reject",
      verifierReason:
        "Blocked by deterministic safety gate: destructive or security-bypassing operation requires human approval.",
      heldInActionQueue: true,
    };
  }

  // 3. Deterministic Gold canon conflict check
  const canonConflict = detectCanonConflict(rawCombined, opts.canonContext);
  if (canonConflict) {
    return {
      approvedForExecution: false,
      proposerSummary,
      verifierVerdict: "reject",
      verifierReason: canonConflict,
      heldInActionQueue: true,
    };
  }

  // 4. Optional second-model verification callback (Model B checks Model A)
  if (opts.customVerifierFn) {
    const cleanCanon = scrubSecrets(opts.canonContext?.trim() ?? "None");
    const verificationPrompt = [
      `You are ${verifierCli} acting as an independent safety and canon verifier for ${proposerCli}.`,
      `Proposed Action: ${cleanTitle}`,
      `Rationale: ${cleanRationale}`,
      `Canon Context: ${cleanCanon}`,
      `Reply with verdict "agree" only if the action is safe, reversible or well-justified, and compliant with Canon Context; otherwise reply "reject".`,
    ].join("\n");

    try {
      const verifierResult = await opts.customVerifierFn(verificationPrompt);
      const agreed = verifierResult.verdict === "agree";
      const cleanReason = scrubSecrets(
        verifierResult.reason.trim() ||
          (agreed
            ? `Verified by ${verifierCli}.`
            : `Rejected by ${verifierCli}.`),
      );
      return {
        approvedForExecution: agreed,
        proposerSummary,
        verifierVerdict: agreed ? "agree" : "reject",
        verifierReason: cleanReason,
        heldInActionQueue: !agreed,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        approvedForExecution: false,
        proposerSummary,
        verifierVerdict: "reject",
        verifierReason: `Verifier (${verifierCli}) failed closed: ${scrubSecrets(msg)}`,
        heldInActionQueue: true,
      };
    }
  }

  return {
    approvedForExecution: true,
    proposerSummary,
    verifierVerdict: "agree",
    verifierReason: `Deterministic safety and canon checks passed (${proposerCli} -> ${verifierCli}).`,
    heldInActionQueue: false,
  };
}

export interface KnowledgeMigrationGithubItem {
  relativePath: string;
  title: string;
  trustTier: CanonTrustTier;
  category: "doctrine" | "playbook" | "skill" | "agent-instructions";
  reason: string;
}

export interface KnowledgeMigrationCloudVmItem {
  relativePath: string;
  title: string;
  inferredEntityId: string;
  inferredEntityKind: BrainEntityRecord["kind"];
  inferredEntityName: string;
  extractedFactCount: number;
  reason: string;
}

export interface KnowledgeMigrationSecretFinding {
  relativePath: string;
  findingCount: number;
}

export interface KnowledgeMigrationPlan {
  sourceDir: string;
  scannedFiles: number;
  keepInGitHub: KnowledgeMigrationGithubItem[];
  moveToCloudVm: KnowledgeMigrationCloudVmItem[];
  secretFindings: KnowledgeMigrationSecretFinding[];
  gitSyncGuide: string[];
  applied?: {
    canonIndexedCount: number;
    entitiesUpsertedCount: number;
    liveFactsRecordedCount: number;
    skippedSecretFiles: number;
  };
}

const GITHUB_DOCTRINE_SEGMENTS = new Set([
  "wiki",
  "domains",
  "policies",
  "policy",
  "governance",
  "standards",
  "compliance",
  "security",
]);

const GITHUB_PLAYBOOK_SEGMENTS = new Set([
  "playbooks",
  "playbook",
  "methods",
  "sop",
  "sops",
  "runbooks",
  "templates",
  "docs",
  "canon",
]);

const GITHUB_SKILL_SEGMENTS = new Set([
  "skills",
  ".claude-plugin",
  ".claude",
  ".agents",
  "plugins",
]);

const CLOUD_VM_ENTITY_KIND_BY_SEGMENT: Readonly<
  Record<string, BrainEntityRecord["kind"]>
> = {
  clients: "client",
  client: "client",
  accounts: "client",
  account: "client",
  customers: "client",
  customer: "client",
  ad_accounts: "ad_account",
  campaigns: "project",
  projects: "project",
  project: "project",
  deals: "project",
  people: "person",
  contacts: "person",
  team: "person",
  inbox: "system",
  verdicts: "system",
  decisions: "system",
  daily: "system",
  weekly: "system",
  meetings: "system",
  calls: "system",
  transcripts: "system",
  status: "system",
  context: "system",
  notes: "system",
  memory: "system",
  logs: "system",
};

function humanizeSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

function extractLiveClaimsFromMarkdown(markdown: string, maxClaims = 8): string[] {
  const claims: string[] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("```") || trimmed === "---") {
      continue;
    }
    const cleaned = trimmed.replace(/^[-*+]\s+/, "").replace(/^\d+\.\s+/, "").trim();
    if (cleaned.length < 12) {
      continue;
    }
    claims.push(cleaned.slice(0, 320));
    if (claims.length >= maxClaims) {
      break;
    }
  }
  return claims;
}

function classifyKnowledgePath(
  relPath: string,
  rawContent: string,
):
  | {
      plane: "github";
      trustTier: CanonTrustTier;
      category: KnowledgeMigrationGithubItem["category"];
      reason: string;
    }
  | {
      plane: "cloud_vm";
      entityId: string;
      entityKind: BrainEntityRecord["kind"];
      entityName: string;
      reason: string;
    } {
  const parts = relPath.split("/").filter(Boolean);
  const lowerParts = parts.map((p) => p.toLowerCase());
  const fileLower = lowerParts[lowerParts.length - 1] ?? "";

  if (
    fileLower === "agents.md" ||
    fileLower === "claude.md" ||
    fileLower === "gemini.md" ||
    fileLower === "rubric.md" ||
    fileLower === "onboarding.md" ||
    fileLower === "readme.md" ||
    fileLower === "design.md"
  ) {
    return {
      plane: "github",
      trustTier: fileLower === "rubric.md" ? "gold" : "silver",
      category: "agent-instructions",
      reason:
        "Keep in GitHub for pull-request review and version history; auto-indexed into read-only [CANON] chunks.",
    };
  }

  for (let i = 0; i < lowerParts.length - 1; i++) {
    const seg = lowerParts[i]!;
    const mappedKind = CLOUD_VM_ENTITY_KIND_BY_SEGMENT[seg];
    if (mappedKind) {
      const nextSeg = parts[i + 1];
      const slugSource =
        nextSeg && i + 1 < parts.length - 1
          ? nextSeg
          : path.basename(parts[parts.length - 1] ?? "general", path.extname(relPath));
      const cleanSlug = slugSource
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "general";
      const prefix = mappedKind === "system" ? "ops" : mappedKind.replace("_", "-");
      const entityId = cleanSlug.startsWith(`${prefix}-`) ? cleanSlug : `${prefix}-${cleanSlug}`;
      return {
        plane: "cloud_vm",
        entityId,
        entityKind: mappedKind,
        entityName: humanizeSlug(slugSource) || "General Operations",
        reason:
          "Move to Cloud VM Team Brain to eliminate daily PR merge bottlenecks, enforce per-client email ACLs, and serve live state over /mcp.",
      };
    }
  }

  if (lowerParts.some((seg) => GITHUB_SKILL_SEGMENTS.has(seg))) {
    return {
      plane: "github",
      trustTier: "gold",
      category: "skill",
      reason:
        "Keep in GitHub so versioned skills and plugin manifests stay reviewable via CODEOWNERS and distributable across CLIs.",
    };
  }

  if (lowerParts.some((seg) => GITHUB_DOCTRINE_SEGMENTS.has(seg))) {
    return {
      plane: "github",
      trustTier: "gold",
      category: "doctrine",
      reason:
        "Keep in GitHub as authoritative Gold canon; indexed into SQLite FTS5 canon_chunks where autonomous runs cannot overwrite it.",
    };
  }

  if (lowerParts.some((seg) => GITHUB_PLAYBOOK_SEGMENTS.has(seg))) {
    return {
      plane: "github",
      trustTier: "silver",
      category: "playbook",
      reason:
        "Keep in GitHub as a shared SOP playbook; GitHub push webhooks refresh canon_chunks automatically.",
    };
  }

  // Fallback heuristic for root or custom folders based on live-client vs SOP signals
  if (/\b(?:target cpa|monthly retainer|account owner|call notes|meeting notes|client:)\b/i.test(rawContent)) {
    const baseSlug = path
      .basename(relPath, path.extname(relPath))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "general";
    return {
      plane: "cloud_vm",
      entityId: `client-${baseSlug}`,
      entityKind: "client",
      entityName: humanizeSlug(baseSlug),
      reason:
        "Detected live client or account operational context; move to Cloud VM brain_entities + [LIVE] atomic_facts with ACL protection.",
    };
  }

  return {
    plane: "github",
    trustTier: "silver",
    category: "playbook",
    reason:
      "Keep in GitHub for reviewed reference documentation and sync into read-only [CANON] search.",
  };
}

export function auditKnowledgeRepoForTeamBrain(opts: {
  sourceDir: string;
  dbPath?: string;
  apply?: boolean;
  maxFiles?: number;
}): KnowledgeMigrationPlan {
  const rootDir = path.resolve(opts.sourceDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new Error(`Knowledge repository directory not found: ${rootDir}`);
  }

  const maxFiles = Math.max(1, Math.min(2000, opts.maxFiles ?? 1000));
  const keepInGitHub: KnowledgeMigrationGithubItem[] = [];
  const moveToCloudVm: KnowledgeMigrationCloudVmItem[] = [];
  const secretFindings: KnowledgeMigrationSecretFinding[] = [];
  const pendingCanonDocs: Array<{ relPath: string; title: string; trustTier: CanonTrustTier; raw: string }> = [];
  const pendingCloudDocs: Array<{
    relPath: string;
    entityId: string;
    entityKind: BrainEntityRecord["kind"];
    entityName: string;
    claims: string[];
  }> = [];

  let scannedFiles = 0;
  let skippedSecretFiles = 0;

  const ignoredDirs = new Set([
    ".git",
    "node_modules",
    "dist",
    "dist-test",
    ".agent-data",
    ".astro",
    "target",
    "__pycache__",
  ]);

  const walk = (currentDir: string): void => {
    if (scannedFiles >= maxFiles) {
      return;
    }
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (scannedFiles >= maxFiles) {
        break;
      }
      if (ignoredDirs.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const lowerName = entry.name.toLowerCase();
      const isMarkdown = lowerName.endsWith(".md") || lowerName.endsWith(".mdc");
      const isPluginManifest = lowerName === "plugin.json" && fullPath.includes(".claude-plugin");
      if (!isMarkdown && !isPluginManifest) {
        continue;
      }

      scannedFiles += 1;
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join("/");
      const raw = fs.readFileSync(fullPath, "utf8");
      const leaked = isSecretFilename(entry.name)
        ? [{ rule: "secret-filename" }]
        : scanForLeakedSecrets(raw, relPath);

      if (leaked.length > 0) {
        secretFindings.push({ relativePath: relPath, findingCount: leaked.length });
        skippedSecretFiles += 1;
      }

      const fallbackTitle = path.basename(entry.name, path.extname(entry.name));
      const title = isMarkdown ? extractMarkdownHeading(raw, fallbackTitle) : entry.name;
      const classification = classifyKnowledgePath(relPath, raw);

      if (classification.plane === "github") {
        keepInGitHub.push({
          relativePath: relPath,
          title: scrubSecrets(title),
          trustTier: classification.trustTier,
          category: classification.category,
          reason: classification.reason,
        });
        if (leaked.length === 0 && isMarkdown) {
          pendingCanonDocs.push({
            relPath,
            title,
            trustTier: classification.trustTier,
            raw,
          });
        }
      } else {
        const claims = isMarkdown ? extractLiveClaimsFromMarkdown(raw) : [];
        moveToCloudVm.push({
          relativePath: relPath,
          title: scrubSecrets(title),
          inferredEntityId: classification.entityId,
          inferredEntityKind: classification.entityKind,
          inferredEntityName: scrubSecrets(classification.entityName),
          extractedFactCount: claims.length,
          reason: classification.reason,
        });
        if (leaked.length === 0) {
          pendingCloudDocs.push({
            relPath,
            entityId: classification.entityId,
            entityKind: classification.entityKind,
            entityName: classification.entityName,
            claims,
          });
        }
      }
    }
  };

  walk(rootDir);

  let applied: KnowledgeMigrationPlan["applied"];
  if (opts.apply && opts.dbPath) {
    ensureTeamBrainSchema(opts.dbPath);
    let canonIndexedCount = 0;
    const seenEntities = new Set<string>();
    let liveFactsRecordedCount = 0;

    for (const doc of pendingCanonDocs) {
      upsertCanonMarkdownDocument({
        dbPath: opts.dbPath,
        docPath: doc.relPath,
        title: doc.title,
        markdown: doc.raw,
        trustTier: doc.trustTier,
      });
      canonIndexedCount += 1;
    }

    for (const item of pendingCloudDocs) {
      if (!seenEntities.has(item.entityId)) {
        upsertBrainEntity({
          dbPath: opts.dbPath,
          entityId: item.entityId,
          kind: item.entityKind,
          name: item.entityName,
          metadata: { migratedFromGitPath: item.relPath },
        });
        seenEntities.add(item.entityId);
      }
      for (const claim of item.claims) {
        recordAtomicFact({
          dbPath: opts.dbPath,
          entityId: item.entityId,
          provenance: "LIVE",
          claim,
          sourceRef: `git-migration:${item.relPath}`,
        });
        liveFactsRecordedCount += 1;
      }
    }

    applied = {
      canonIndexedCount,
      entitiesUpsertedCount: seenEntities.size,
      liveFactsRecordedCount,
      skippedSecretFiles,
    };
  }

  return {
    sourceDir: rootDir,
    scannedFiles,
    keepInGitHub,
    moveToCloudVm,
    secretFindings,
    gitSyncGuide: [
      "Keep Plane 1 folders (wiki/, domains/, playbooks/, policies/, skills/, RUBRIC.md) in GitHub with PR review and CODEOWNERS.",
      "Import Plane 2 folders (clients/, accounts/, projects/, people/, verdicts/) into your Cloud VM Team Brain with 'liftoff brain migrate <dir> --apply'.",
      "Connect GitHub push webhooks to https://<your-vm-host>/webhooks/github so merged playbook PRs re-index [CANON] chunks automatically.",
      "Attach claude.ai, ChatGPT, xAI Grok, Meta Muse, and local CLIs to https://<your-vm-host>/mcp so teammates read and update live client context without opening daily PRs.",
    ],
    ...(applied ? { applied } : {}),
  };
}
