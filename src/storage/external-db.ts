import { spawnSync } from "node:child_process";
import type { AgentConfig, ExternalDbEngine } from "../config.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import type {
  AgentItemRecord,
  AnnotationRecord,
  LearnedRuleRecord,
  RunRecord,
} from "./db.ts";
import { syncExtendedPersistenceEngine } from "./persistence.ts";

export interface ExternalDbSyncInput {
  config: AgentConfig;
  runs: RunRecord[];
  items: AgentItemRecord[];
  annotations: AnnotationRecord[];
  learnedRules: LearnedRuleRecord[];
  dryRun?: boolean;
}

export interface ExternalDbSyncResult {
  enabled: boolean;
  engine: ExternalDbEngine;
  dryRun: boolean;
  statementCount: number;
  runsSynced: number;
  itemsSynced: number;
  annotationsSynced: number;
  rulesSynced: number;
  sqlPreview?: string;
  endpointSummary?: string;
}

function sqlLiteral(val: string): string {
  const clean = scrubSecrets(val).replace(/\0/g, "");
  return `'${clean.replace(/'/g, "''")}'`;
}

function sqlInt(val: number | boolean): string {
  if (typeof val === "boolean") {
    return val ? "1" : "0";
  }
  return Number.isFinite(val) ? String(Math.trunc(val)) : "0";
}

function sqlJson(val: unknown): string {
  return sqlLiteral(JSON.stringify(scrubJsonValue(val ?? {})));
}

export function describeDatabaseRetention(config: AgentConfig): {
  primaryEngine: string;
  rowRetention: string;
  backupRetention: string;
  externalMirror: string;
} {
  const backupRetention =
    config.storage.backupRetentionDays === 0
      ? "No auto-expiration (BACKUP_RETENTION_DAYS=0, keeps backup snapshots until deleted)"
      : `${config.storage.backupRetentionDays} days point-in-time archive (BACKUP_RETENTION_DAYS=${config.storage.backupRetentionDays})`;

  let externalMirror = "None (embedded node:sqlite only)";
  if (config.database.externalEngine === "postgres") {
    externalMirror = "PostgreSQL mirror active (Supabase / Neon / RDS / Cloud SQL)";
  } else if (config.database.externalEngine === "turso") {
    externalMirror = "Turso / libSQL HTTP pipeline mirror active";
  } else if (config.database.externalEngine === "mysql") {
    externalMirror = "MySQL / MariaDB mirror active";
  } else if (config.database.externalEngine === "cosmosdb") {
    externalMirror = "Azure Cosmos DB mirror active";
  } else if (config.database.externalEngine === "mongodb") {
    externalMirror = "MongoDB / Atlas mirror active";
  } else if (config.database.externalEngine === "dynamodb") {
    externalMirror = `AWS DynamoDB mirror active (${config.database.awsRegion})`;
  } else if (config.database.externalEngine === "redis") {
    externalMirror = "Redis / Upstash mirror active";
  } else if (config.database.externalEngine === "qdrant") {
    externalMirror = `Qdrant vector memory active (${config.database.externalCollection})`;
  } else if (config.database.externalEngine === "mem0") {
    externalMirror = "Mem0 semantic memory active";
  }

  return {
    primaryEngine: "Embedded SQLite (node:sqlite WAL + VACUUM INTO)",
    rowRetention: "Persistent (agent.db keeps past runs, items, and rules with no forced expiration)",
    backupRetention,
    externalMirror,
  };
}

export function buildExternalDbSchemaStatements(
  engine: "postgres" | "turso" | "mysql",
): string[] {
  if (engine === "mysql") {
    return [
      `CREATE TABLE IF NOT EXISTS liftoff_runs (
        agent_slug VARCHAR(128) NOT NULL,
        run_id VARCHAR(128) NOT NULL,
        started_at VARCHAR(64) NOT NULL,
        finished_at VARCHAR(64) NOT NULL,
        status VARCHAR(32) NOT NULL,
        cli VARCHAR(64) NOT NULL,
        mode VARCHAR(32) NOT NULL,
        items_total INT NOT NULL DEFAULT 0,
        items_action_required INT NOT NULL DEFAULT 0,
        summary_markdown MEDIUMTEXT NOT NULL,
        metrics_json LONGTEXT NOT NULL,
        data_json LONGTEXT NOT NULL,
        PRIMARY KEY (agent_slug, run_id),
        INDEX idx_liftoff_runs_started (agent_slug, started_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS liftoff_items (
        agent_slug VARCHAR(128) NOT NULL,
        run_id VARCHAR(128) NOT NULL,
        item_id VARCHAR(191) NOT NULL,
        title TEXT NOT NULL,
        source VARCHAR(128) NOT NULL,
        status VARCHAR(64) NOT NULL,
        priority VARCHAR(32) NOT NULL,
        action_required TINYINT(1) NOT NULL DEFAULT 0,
        next_step TEXT NOT NULL,
        owner VARCHAR(191) NOT NULL,
        summary MEDIUMTEXT NOT NULL,
        citations_json LONGTEXT NOT NULL,
        raw_json LONGTEXT NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        PRIMARY KEY (agent_slug, run_id, item_id),
        INDEX idx_liftoff_items_lookup (agent_slug, item_id, run_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS liftoff_annotations (
        agent_slug VARCHAR(128) NOT NULL,
        id VARCHAR(191) NOT NULL,
        created_at VARCHAR(64) NOT NULL,
        author_email VARCHAR(191) NOT NULL,
        target_kind VARCHAR(32) NOT NULL,
        target_id VARCHAR(191) NOT NULL,
        form_kind VARCHAR(64) NOT NULL,
        note MEDIUMTEXT NOT NULL,
        payload_json LONGTEXT NOT NULL,
        PRIMARY KEY (agent_slug, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      `CREATE TABLE IF NOT EXISTS liftoff_learned_rules (
        agent_slug VARCHAR(128) NOT NULL,
        id VARCHAR(191) NOT NULL,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        status VARCHAR(32) NOT NULL,
        source VARCHAR(64) NOT NULL,
        rule_text MEDIUMTEXT NOT NULL,
        rationale MEDIUMTEXT NOT NULL,
        approved_by VARCHAR(191) NOT NULL,
        PRIMARY KEY (agent_slug, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ];
  }

  // PostgreSQL and Turso / libSQL (SQLite dialect) share standard SQL DDL & ON CONFLICT syntax
  return [
    `CREATE TABLE IF NOT EXISTS liftoff_runs (
      agent_slug TEXT NOT NULL,
      run_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      status TEXT NOT NULL,
      cli TEXT NOT NULL,
      mode TEXT NOT NULL,
      items_total INTEGER NOT NULL DEFAULT 0,
      items_action_required INTEGER NOT NULL DEFAULT 0,
      summary_markdown TEXT NOT NULL DEFAULT '',
      metrics_json TEXT NOT NULL DEFAULT '{}',
      data_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (agent_slug, run_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_liftoff_runs_started ON liftoff_runs (agent_slug, started_at DESC)`,
    `CREATE TABLE IF NOT EXISTS liftoff_items (
      agent_slug TEXT NOT NULL,
      run_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      title TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'medium',
      action_required INTEGER NOT NULL DEFAULT 0,
      next_step TEXT NOT NULL DEFAULT '',
      owner TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      citations_json TEXT NOT NULL DEFAULT '[]',
      raw_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (agent_slug, run_id, item_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_liftoff_items_lookup ON liftoff_items (agent_slug, item_id, run_id DESC)`,
    `CREATE TABLE IF NOT EXISTS liftoff_annotations (
      agent_slug TEXT NOT NULL,
      id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      author_email TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      form_kind TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (agent_slug, id)
    )`,
    `CREATE TABLE IF NOT EXISTS liftoff_learned_rules (
      agent_slug TEXT NOT NULL,
      id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      status TEXT NOT NULL,
      source TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      rationale TEXT NOT NULL,
      approved_by TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (agent_slug, id)
    )`,
  ];
}

function buildSqlScriptForRelationalEngine(
  engine: "postgres" | "mysql",
  slug: string,
  input: ExternalDbSyncInput,
): { sql: string; statementCount: number } {
  const stmts: string[] = [];
  if (engine === "postgres") {
    stmts.push("BEGIN;");
  } else {
    stmts.push("START TRANSACTION;");
  }

  for (const ddl of buildExternalDbSchemaStatements(engine)) {
    stmts.push(`${ddl};`);
  }

  for (const run of input.runs) {
    if (engine === "postgres") {
      stmts.push(
        `INSERT INTO liftoff_runs (agent_slug, run_id, started_at, finished_at, status, cli, mode, items_total, items_action_required, summary_markdown, metrics_json, data_json) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(run.runId)}, ${sqlLiteral(run.startedAt)}, ${sqlLiteral(run.finishedAt)}, ${sqlLiteral(run.status)}, ${sqlLiteral(run.cli)}, ${sqlLiteral(run.mode)}, ${sqlInt(run.itemsTotal)}, ${sqlInt(run.itemsActionRequired)}, ${sqlLiteral(run.summaryMarkdown)}, ${sqlJson(run.metrics)}, ${sqlJson(run.data)}) ON CONFLICT (agent_slug, run_id) DO UPDATE SET finished_at = EXCLUDED.finished_at, status = EXCLUDED.status, items_total = EXCLUDED.items_total, items_action_required = EXCLUDED.items_action_required, summary_markdown = EXCLUDED.summary_markdown, metrics_json = EXCLUDED.metrics_json, data_json = EXCLUDED.data_json;`,
      );
    } else {
      stmts.push(
        `INSERT INTO liftoff_runs (agent_slug, run_id, started_at, finished_at, status, cli, mode, items_total, items_action_required, summary_markdown, metrics_json, data_json) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(run.runId)}, ${sqlLiteral(run.startedAt)}, ${sqlLiteral(run.finishedAt)}, ${sqlLiteral(run.status)}, ${sqlLiteral(run.cli)}, ${sqlLiteral(run.mode)}, ${sqlInt(run.itemsTotal)}, ${sqlInt(run.itemsActionRequired)}, ${sqlLiteral(run.summaryMarkdown)}, ${sqlJson(run.metrics)}, ${sqlJson(run.data)}) ON DUPLICATE KEY UPDATE finished_at = VALUES(finished_at), status = VALUES(status), items_total = VALUES(items_total), items_action_required = VALUES(items_action_required), summary_markdown = VALUES(summary_markdown), metrics_json = VALUES(metrics_json), data_json = VALUES(data_json);`,
      );
    }
  }

  for (const item of input.items) {
    if (engine === "postgres") {
      stmts.push(
        `INSERT INTO liftoff_items (agent_slug, run_id, item_id, title, source, status, priority, action_required, next_step, owner, summary, citations_json, raw_json, updated_at) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(item.runId)}, ${sqlLiteral(item.itemId)}, ${sqlLiteral(item.title)}, ${sqlLiteral(item.source)}, ${sqlLiteral(item.status)}, ${sqlLiteral(item.priority)}, ${sqlInt(item.actionRequired)}, ${sqlLiteral(item.nextStep)}, ${sqlLiteral(item.owner)}, ${sqlLiteral(item.summary)}, ${sqlJson(item.citations)}, ${sqlJson(item.raw)}, ${sqlLiteral(item.updatedAt)}) ON CONFLICT (agent_slug, run_id, item_id) DO UPDATE SET title = EXCLUDED.title, status = EXCLUDED.status, priority = EXCLUDED.priority, action_required = EXCLUDED.action_required, next_step = EXCLUDED.next_step, owner = EXCLUDED.owner, summary = EXCLUDED.summary, citations_json = EXCLUDED.citations_json, raw_json = EXCLUDED.raw_json, updated_at = EXCLUDED.updated_at;`,
      );
    } else {
      stmts.push(
        `INSERT INTO liftoff_items (agent_slug, run_id, item_id, title, source, status, priority, action_required, next_step, owner, summary, citations_json, raw_json, updated_at) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(item.runId)}, ${sqlLiteral(item.itemId)}, ${sqlLiteral(item.title)}, ${sqlLiteral(item.source)}, ${sqlLiteral(item.status)}, ${sqlLiteral(item.priority)}, ${sqlInt(item.actionRequired)}, ${sqlLiteral(item.nextStep)}, ${sqlLiteral(item.owner)}, ${sqlLiteral(item.summary)}, ${sqlJson(item.citations)}, ${sqlJson(item.raw)}, ${sqlLiteral(item.updatedAt)}) ON DUPLICATE KEY UPDATE title = VALUES(title), status = VALUES(status), priority = VALUES(priority), action_required = VALUES(action_required), next_step = VALUES(next_step), owner = VALUES(owner), summary = VALUES(summary), citations_json = VALUES(citations_json), raw_json = VALUES(raw_json), updated_at = VALUES(updated_at);`,
      );
    }
  }

  for (const ann of input.annotations) {
    if (engine === "postgres") {
      stmts.push(
        `INSERT INTO liftoff_annotations (agent_slug, id, created_at, author_email, target_kind, target_id, form_kind, note, payload_json) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(ann.id)}, ${sqlLiteral(ann.createdAt)}, ${sqlLiteral(ann.authorEmail)}, ${sqlLiteral(ann.targetKind)}, ${sqlLiteral(ann.targetId)}, ${sqlLiteral(ann.formKind)}, ${sqlLiteral(ann.note)}, ${sqlJson(ann.payload)}) ON CONFLICT (agent_slug, id) DO NOTHING;`,
      );
    } else {
      stmts.push(
        `INSERT IGNORE INTO liftoff_annotations (agent_slug, id, created_at, author_email, target_kind, target_id, form_kind, note, payload_json) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(ann.id)}, ${sqlLiteral(ann.createdAt)}, ${sqlLiteral(ann.authorEmail)}, ${sqlLiteral(ann.targetKind)}, ${sqlLiteral(ann.targetId)}, ${sqlLiteral(ann.formKind)}, ${sqlLiteral(ann.note)}, ${sqlJson(ann.payload)});`,
      );
    }
  }

  for (const rule of input.learnedRules) {
    if (engine === "postgres") {
      stmts.push(
        `INSERT INTO liftoff_learned_rules (agent_slug, id, created_at, updated_at, status, source, rule_text, rationale, approved_by) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(rule.id)}, ${sqlLiteral(rule.createdAt)}, ${sqlLiteral(rule.updatedAt)}, ${sqlLiteral(rule.status)}, ${sqlLiteral(rule.source)}, ${sqlLiteral(rule.ruleText)}, ${sqlLiteral(rule.rationale)}, ${sqlLiteral(rule.approvedBy ?? "")}) ON CONFLICT (agent_slug, id) DO UPDATE SET updated_at = EXCLUDED.updated_at, status = EXCLUDED.status, rule_text = EXCLUDED.rule_text, rationale = EXCLUDED.rationale, approved_by = EXCLUDED.approved_by;`,
      );
    } else {
      stmts.push(
        `INSERT INTO liftoff_learned_rules (agent_slug, id, created_at, updated_at, status, source, rule_text, rationale, approved_by) VALUES (${sqlLiteral(slug)}, ${sqlLiteral(rule.id)}, ${sqlLiteral(rule.createdAt)}, ${sqlLiteral(rule.updatedAt)}, ${sqlLiteral(rule.status)}, ${sqlLiteral(rule.source)}, ${sqlLiteral(rule.ruleText)}, ${sqlLiteral(rule.rationale)}, ${sqlLiteral(rule.approvedBy ?? "")}) ON DUPLICATE KEY UPDATE updated_at = VALUES(updated_at), status = VALUES(status), rule_text = VALUES(rule_text), rationale = VALUES(rationale), approved_by = VALUES(approved_by);`,
      );
    }
  }

  stmts.push("COMMIT;");
  return {
    sql: stmts.join("\n"),
    statementCount: stmts.length,
  };
}

interface TursoArg {
  type: "text" | "integer";
  value: string;
}

interface TursoPipelineRequest {
  type: "execute" | "close";
  stmt?: {
    sql: string;
    args?: TursoArg[];
  };
}

function tText(val: string): TursoArg {
  return { type: "text", value: scrubSecrets(val).replace(/\0/g, "") };
}

function tInt(val: number | boolean): TursoArg {
  const n = typeof val === "boolean" ? (val ? 1 : 0) : Math.trunc(Number(val) || 0);
  return { type: "integer", value: String(n) };
}

function tJson(val: unknown): TursoArg {
  return tText(JSON.stringify(scrubJsonValue(val ?? {})));
}

export function normalizeTursoPipelineUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  const httpNormalized = trimmed.startsWith("libsql://")
    ? `https://${trimmed.slice("libsql://".length)}`
    : trimmed;
  const safeUrl = assertSafeExternalUrl(httpNormalized);
  if (!safeUrl.pathname || safeUrl.pathname === "/") {
    safeUrl.pathname = "/v2/pipeline";
  } else if (!safeUrl.pathname.endsWith("/v2/pipeline")) {
    safeUrl.pathname = `${safeUrl.pathname.replace(/\/+$/, "")}/v2/pipeline`;
  }
  return safeUrl;
}

function buildTursoRequests(slug: string, input: ExternalDbSyncInput): TursoPipelineRequest[] {
  const requests: TursoPipelineRequest[] = [];
  for (const ddl of buildExternalDbSchemaStatements("turso")) {
    requests.push({ type: "execute", stmt: { sql: ddl } });
  }

  for (const run of input.runs) {
    requests.push({
      type: "execute",
      stmt: {
        sql: `INSERT INTO liftoff_runs (agent_slug, run_id, started_at, finished_at, status, cli, mode, items_total, items_action_required, summary_markdown, metrics_json, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (agent_slug, run_id) DO UPDATE SET
                finished_at = excluded.finished_at,
                status = excluded.status,
                items_total = excluded.items_total,
                items_action_required = excluded.items_action_required,
                summary_markdown = excluded.summary_markdown,
                metrics_json = excluded.metrics_json,
                data_json = excluded.data_json`,
        args: [
          tText(slug),
          tText(run.runId),
          tText(run.startedAt),
          tText(run.finishedAt),
          tText(run.status),
          tText(run.cli),
          tText(run.mode),
          tInt(run.itemsTotal),
          tInt(run.itemsActionRequired),
          tText(run.summaryMarkdown),
          tJson(run.metrics),
          tJson(run.data),
        ],
      },
    });
  }

  for (const item of input.items) {
    requests.push({
      type: "execute",
      stmt: {
        sql: `INSERT INTO liftoff_items (agent_slug, run_id, item_id, title, source, status, priority, action_required, next_step, owner, summary, citations_json, raw_json, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (agent_slug, run_id, item_id) DO UPDATE SET
                title = excluded.title,
                status = excluded.status,
                priority = excluded.priority,
                action_required = excluded.action_required,
                next_step = excluded.next_step,
                owner = excluded.owner,
                summary = excluded.summary,
                citations_json = excluded.citations_json,
                raw_json = excluded.raw_json,
                updated_at = excluded.updated_at`,
        args: [
          tText(slug),
          tText(item.runId),
          tText(item.itemId),
          tText(item.title),
          tText(item.source),
          tText(item.status),
          tText(item.priority),
          tInt(item.actionRequired),
          tText(item.nextStep),
          tText(item.owner),
          tText(item.summary),
          tJson(item.citations),
          tJson(item.raw),
          tText(item.updatedAt),
        ],
      },
    });
  }

  for (const ann of input.annotations) {
    requests.push({
      type: "execute",
      stmt: {
        sql: `INSERT INTO liftoff_annotations (agent_slug, id, created_at, author_email, target_kind, target_id, form_kind, note, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (agent_slug, id) DO NOTHING`,
        args: [
          tText(slug),
          tText(ann.id),
          tText(ann.createdAt),
          tText(ann.authorEmail),
          tText(ann.targetKind),
          tText(ann.targetId),
          tText(ann.formKind),
          tText(ann.note),
          tJson(ann.payload),
        ],
      },
    });
  }

  for (const rule of input.learnedRules) {
    requests.push({
      type: "execute",
      stmt: {
        sql: `INSERT INTO liftoff_learned_rules (agent_slug, id, created_at, updated_at, status, source, rule_text, rationale, approved_by)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (agent_slug, id) DO UPDATE SET
                updated_at = excluded.updated_at,
                status = excluded.status,
                rule_text = excluded.rule_text,
                rationale = excluded.rationale,
                approved_by = excluded.approved_by`,
        args: [
          tText(slug),
          tText(rule.id),
          tText(rule.createdAt),
          tText(rule.updatedAt),
          tText(rule.status),
          tText(rule.source),
          tText(rule.ruleText),
          tText(rule.rationale),
          tText(rule.approvedBy ?? ""),
        ],
      },
    });
  }

  requests.push({ type: "close" });
  return requests;
}

function parseRelationalConnectionSummary(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const dbName = parsed.pathname.replace(/^\/+/, "") || "default";
    return `${parsed.protocol}//${parsed.host}/${dbName}`;
  } catch {
    return "configured external database";
  }
}

function executePostgresSql(connectionUrl: string, sql: string): void {
  let parsed: URL;
  try {
    parsed = new URL(connectionUrl);
  } catch {
    throw new Error("EXTERNAL_DB_URL must be a valid postgresql:// connection URI.");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `EXTERNAL_DB_ENGINE=postgres requires a postgres:// or postgresql:// URI (got ${parsed.protocol}).`,
    );
  }
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (parsed.password) {
    childEnv.PGPASSWORD = decodeURIComponent(parsed.password);
    parsed.password = "";
  }
  const res = spawnSync(
    "psql",
    ["--no-psqlrc", "-v", "ON_ERROR_STOP=1", "--quiet", parsed.toString()],
    {
      input: sql,
      encoding: "utf8",
      env: childEnv,
      timeout: 60_000,
    },
  );
  if (res.error) {
    throw new Error(
      `Failed to invoke 'psql' client (${res.error.message}). Install postgresql-client on the runner or use EXTERNAL_DB_ENGINE=turso (zero-CLI HTTP sync).`,
    );
  }
  if (res.status !== 0) {
    throw new Error(`PostgreSQL sync failed (exit ${res.status}): ${scrubSecrets(res.stderr || res.stdout).trim()}`);
  }
}

function executeMysqlSql(connectionUrl: string, sql: string): void {
  let parsed: URL;
  try {
    parsed = new URL(connectionUrl);
  } catch {
    throw new Error("EXTERNAL_DB_URL must be a valid mysql:// connection URI.");
  }
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "mariadb:") {
    throw new Error(
      `EXTERNAL_DB_ENGINE=mysql requires a mysql:// or mariadb:// URI (got ${parsed.protocol}).`,
    );
  }
  const dbName = parsed.pathname.replace(/^\/+/, "");
  if (!dbName) {
    throw new Error("EXTERNAL_DB_URL for MySQL must include a database path (e.g. mysql://user:pass@host:3306/liftoff).");
  }
  const args = [
    "--batch",
    "--silent",
    `--host=${parsed.hostname}`,
    `--port=${parsed.port || "3306"}`,
  ];
  if (parsed.username) {
    args.push(`--user=${decodeURIComponent(parsed.username)}`);
  }
  if (parsed.searchParams.get("ssl-mode") || parsed.searchParams.get("ssl")) {
    args.push("--ssl-mode=REQUIRED");
  }
  args.push(dbName);

  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (parsed.password) {
    childEnv.MYSQL_PWD = decodeURIComponent(parsed.password);
  }

  const res = spawnSync("mysql", args, {
    input: sql,
    encoding: "utf8",
    env: childEnv,
    timeout: 60_000,
  });
  if (res.error) {
    throw new Error(
      `Failed to invoke 'mysql' client (${res.error.message}). Install default-mysql-client on the runner or use EXTERNAL_DB_ENGINE=turso.`,
    );
  }
  if (res.status !== 0) {
    throw new Error(`MySQL sync failed (exit ${res.status}): ${scrubSecrets(res.stderr || res.stdout).trim()}`);
  }
}

/**
 * Mirrors LiftOff SQLite snapshots into an external relational or edge database
 * (PostgreSQL / Supabase / Neon, Turso / libSQL HTTP API, or MySQL) with zero npm dependencies.
 * Enforces Invariant #3 (`scanForLeakedSecrets`) before publishing any row externally.
 */
export async function syncSnapshotToExternalDb(
  input: ExternalDbSyncInput,
): Promise<ExternalDbSyncResult> {
  const engine = input.config.database.externalEngine;
  const dryRun = Boolean(input.dryRun);

  if (engine === "none") {
    return {
      enabled: false,
      engine: "none",
      dryRun,
      statementCount: 0,
      runsSynced: 0,
      itemsSynced: 0,
      annotationsSynced: 0,
      rulesSynced: 0,
    };
  }

  // Invariant #3: Never publish unsanitized secrets to an external database
  const serializedPayload = JSON.stringify({
    runs: input.runs,
    items: input.items,
    annotations: input.annotations,
    learnedRules: input.learnedRules,
  });
  const leaked = scanForLeakedSecrets(serializedPayload, "external-db-sync");
  if (leaked.length > 0) {
    throw new Error(
      `Blocked external database sync: secret scanner detected ${leaked[0]!.kind} in ${leaked[0]!.context}.`,
    );
  }

  const slug = input.config.slug;

  if (engine === "turso") {
    const rawUrl = input.config.database.tursoUrl ?? input.config.database.externalUrl;
    if (!rawUrl) {
      throw new Error(
        "EXTERNAL_DB_ENGINE=turso requires TURSO_DATABASE_URL (or EXTERNAL_DB_URL) to be configured.",
      );
    }
    const pipelineUrl = normalizeTursoPipelineUrl(rawUrl);
    const requests = buildTursoRequests(slug, input);

    if (!dryRun) {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (input.config.database.tursoAuthToken) {
        headers.authorization = `Bearer ${input.config.database.tursoAuthToken}`;
      }
      const res = await fetch(pipelineUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ requests }),
        signal: AbortSignal.timeout(30_000),
      });
      const bodyText = await res.text();
      if (!res.ok) {
        throw new Error(
          `Turso HTTP pipeline returned ${res.status}: ${scrubSecrets(bodyText).slice(0, 280)}`,
        );
      }
      let parsedBody: { results?: Array<{ type?: string; error?: { message?: string } }> } = {};
      try {
        parsedBody = JSON.parse(bodyText) as typeof parsedBody;
      } catch {
        // non-JSON 200 response tolerated if empty
      }
      const stmtErr = parsedBody.results?.find((r) => r.type === "error");
      if (stmtErr) {
        throw new Error(
          `Turso SQL statement error: ${scrubSecrets(stmtErr.error?.message ?? "unknown error")}`,
        );
      }
    }

    return {
      enabled: true,
      engine: "turso",
      dryRun,
      statementCount: requests.length,
      runsSynced: input.runs.length,
      itemsSynced: input.items.length,
      annotationsSynced: input.annotations.length,
      rulesSynced: input.learnedRules.length,
      endpointSummary: `${pipelineUrl.protocol}//${pipelineUrl.host}${pipelineUrl.pathname}`,
    };
  }

  if (
    engine === "cosmosdb" ||
    engine === "mongodb" ||
    engine === "dynamodb" ||
    engine === "redis" ||
    engine === "qdrant" ||
    engine === "mem0"
  ) {
    return syncExtendedPersistenceEngine(input);
  }

  const connUrl = input.config.database.externalUrl;
  if (!connUrl && !dryRun) {
    throw new Error(`EXTERNAL_DB_ENGINE=${engine} requires EXTERNAL_DB_URL to be configured.`);
  }

  const { sql, statementCount } = buildSqlScriptForRelationalEngine(engine, slug, input);
  const endpointSummary = connUrl
    ? parseRelationalConnectionSummary(connUrl)
    : `${engine}://dry-run-preview`;

  if (!dryRun && connUrl) {
    if (engine === "postgres") {
      executePostgresSql(connUrl, sql);
    } else {
      executeMysqlSql(connUrl, sql);
    }
  }

  return {
    enabled: true,
    engine,
    dryRun,
    statementCount,
    runsSynced: input.runs.length,
    itemsSynced: input.items.length,
    annotationsSynced: input.annotations.length,
    rulesSynced: input.learnedRules.length,
    sqlPreview: dryRun ? sql : undefined,
    endpointSummary,
  };
}
