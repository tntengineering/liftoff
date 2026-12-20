import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { URL } from "node:url";
import {
  assertReadOnlySqlQuery,
  buildSafeMysqlCliInvocation as buildZeroArgvMysqlInvocation,
  buildSafePostgresCliInvocation as buildZeroArgvPostgresInvocation,
  loadConnectorsConfig,
} from "../agent/connectors.ts";
import { parseEnvFileContent } from "../config.ts";
import { AgentDatabase, type StagedActionRecord } from "../storage/db.ts";
import { scrubJsonValue, scrubSecrets } from "./redact.ts";
import { inspectVaultStatus, withScopedVaultSecrets } from "./vault.ts";

export type SqlGuardEngine = "postgres" | "mysql" | "sqlite" | "snowflake" | "bigquery" | "clickhouse";

export interface ConnectorGuardPolicy {
  schemaVersion: "liftoff.connector-policy.v1";
  blockDestructiveTools: boolean;
  stageWriteTools: boolean;
  maxBulkItems: number;
  maxBudgetDeltaPct: number;
  maxDailySpendUsd: number;
  maxCallsPerRunPerConnector: number;
  circuitBreakerFailureThreshold: number;
  circuitBreakerCooldownSeconds: number;
  sqlStatementTimeoutMs: number;
  sqlMaxRows: number;
  unlockedDestructiveTools: string[];
}

export const DEFAULT_CONNECTOR_GUARD_POLICY: ConnectorGuardPolicy = {
  schemaVersion: "liftoff.connector-policy.v1",
  blockDestructiveTools: true,
  stageWriteTools: true,
  maxBulkItems: 10,
  maxBudgetDeltaPct: 20,
  maxDailySpendUsd: 1000,
  maxCallsPerRunPerConnector: 60,
  circuitBreakerFailureThreshold: 3,
  circuitBreakerCooldownSeconds: 300,
  sqlStatementTimeoutMs: 10_000,
  sqlMaxRows: 500,
  unlockedDestructiveTools: [],
};

export interface ToolCallInspectionInput {
  connectorId: string;
  toolName: string;
  args?: Record<string, unknown>;
  policy?: Partial<ConnectorGuardPolicy>;
}

export interface ToolCallInspectionResult {
  decision: "allow_read" | "stage_for_approval" | "block_destructive";
  riskCategory:
    | "read_only"
    | "destructive_tool"
    | "destructive_sql_or_graphql"
    | "bulk_blast_radius"
    | "spend_delta_guard"
    | "mutating_write";
  reason: string;
  idempotencyKey: string;
}

export interface ConnectorBreakerState {
  connectorId: string;
  status: "closed" | "open";
  consecutiveFailures: number;
  lastError?: string;
  lastFailureAt?: string;
  lastSuccessAt?: string;
  openUntilIso?: string;
  totalTrippedCount: number;
}

export interface ConnectorSafetyFinding {
  severity: "critical" | "warning" | "ok";
  connectorId: string;
  category: "sql" | "oauth_or_api_scope" | "mcp_stdio" | "reliability";
  summary: string;
  remediation?: string;
}

export interface ConnectorSafetyAuditReport {
  ok: boolean;
  checkedAt: string;
  policyPath: string;
  policy: ConnectorGuardPolicy;
  criticalCount: number;
  warningCount: number;
  okCount: number;
  findings: ConnectorSafetyFinding[];
  breakers: ConnectorBreakerState[];
}

const DESTRUCTIVE_TOOL_NAME_RE =
  /(?:^|[_.:-])(delete|remove|drop|destroy|purge|truncate|wipe|nuke|erase|revoke|refund|cancel_subscription|delete_repo|archive_all|bulk_delete|hard_delete|terminate|kill)(?:$|[_.:-])/i;

const WRITE_TOOL_NAME_RE =
  /(?:^|[_.:-])(create|update|upsert|patch|put|post|set|write|insert|send|reply|publish|dispatch|assign|close|merge|approve|execute|pause|enable|reallocate|shift|transfer|charge|invite|modify|edit|rename|move|archive)(?:$|[_.:-])/i;

const READ_TOOL_NAME_RE =
  /^(get|list|search|find|read|fetch|query|inspect|describe|check|explain|count|stat|view|lookup)(?:$|[_.:-])/i;

const GRAPHQL_DESTRUCTIVE_MUTATION_RE =
  /\bmutation\b[\s\S]{0,400}\b(delete|remove|destroy|purge|drop|truncate|revoke|refund|cancel|wipe)[A-Za-z0-9_]*/i;

const GRAPHQL_ANY_MUTATION_RE = /^\s*mutation\b/i;

const SQL_CANDIDATE_KEY_RE = /^(sql|query|statement|command|raw_sql|hogql)$/i;

export function connectorPolicyPath(repoDir: string): string {
  return path.join(repoDir, "agent", "connector-policy.json");
}

export function loadConnectorGuardPolicy(repoDir: string): ConnectorGuardPolicy {
  const filePath = connectorPolicyPath(repoDir);
  if (!fs.existsSync(filePath)) {
    return { ...DEFAULT_CONNECTOR_GUARD_POLICY };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ConnectorGuardPolicy>;
    return {
      ...DEFAULT_CONNECTOR_GUARD_POLICY,
      ...parsed,
      schemaVersion: "liftoff.connector-policy.v1",
      maxBulkItems: Math.max(1, Math.floor(Number(parsed.maxBulkItems ?? DEFAULT_CONNECTOR_GUARD_POLICY.maxBulkItems))),
      maxBudgetDeltaPct: Math.max(
        1,
        Number(parsed.maxBudgetDeltaPct ?? DEFAULT_CONNECTOR_GUARD_POLICY.maxBudgetDeltaPct),
      ),
      maxDailySpendUsd: Math.max(
        1,
        Number(parsed.maxDailySpendUsd ?? DEFAULT_CONNECTOR_GUARD_POLICY.maxDailySpendUsd),
      ),
      maxCallsPerRunPerConnector: Math.max(
        1,
        Math.floor(
          Number(
            parsed.maxCallsPerRunPerConnector ??
              DEFAULT_CONNECTOR_GUARD_POLICY.maxCallsPerRunPerConnector,
          ),
        ),
      ),
      circuitBreakerFailureThreshold: Math.max(
        1,
        Math.floor(
          Number(
            parsed.circuitBreakerFailureThreshold ??
              DEFAULT_CONNECTOR_GUARD_POLICY.circuitBreakerFailureThreshold,
          ),
        ),
      ),
      circuitBreakerCooldownSeconds: Math.max(
        10,
        Math.floor(
          Number(
            parsed.circuitBreakerCooldownSeconds ??
              DEFAULT_CONNECTOR_GUARD_POLICY.circuitBreakerCooldownSeconds,
          ),
        ),
      ),
      sqlStatementTimeoutMs: Math.max(
        1000,
        Math.floor(
          Number(
            parsed.sqlStatementTimeoutMs ?? DEFAULT_CONNECTOR_GUARD_POLICY.sqlStatementTimeoutMs,
          ),
        ),
      ),
      sqlMaxRows: Math.max(
        1,
        Math.min(5000, Math.floor(Number(parsed.sqlMaxRows ?? DEFAULT_CONNECTOR_GUARD_POLICY.sqlMaxRows))),
      ),
      unlockedDestructiveTools: Array.isArray(parsed.unlockedDestructiveTools)
        ? parsed.unlockedDestructiveTools.map((s) => String(s).trim()).filter(Boolean)
        : [],
    };
  } catch {
    return { ...DEFAULT_CONNECTOR_GUARD_POLICY };
  }
}

export function saveConnectorGuardPolicy(
  repoDir: string,
  updates: Partial<ConnectorGuardPolicy>,
): ConnectorGuardPolicy {
  const merged: ConnectorGuardPolicy = {
    ...loadConnectorGuardPolicy(repoDir),
    ...updates,
    schemaVersion: "liftoff.connector-policy.v1",
  };
  const filePath = connectorPolicyPath(repoDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2) + "\n", "utf8");
  return merged;
}

export function computeActionIdempotencyKey(parts: {
  connectorId: string;
  toolOrKind: string;
  target?: string;
  payload?: unknown;
}): string {
  const canonical = JSON.stringify({
    c: parts.connectorId,
    t: parts.toolOrKind,
    u: parts.target ?? "",
    p: parts.payload ?? null,
  });
  return `liftoff-idem-${crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32)}`;
}

export function inspectConnectorToolCall(input: ToolCallInspectionInput): ToolCallInspectionResult {
  const policy: ConnectorGuardPolicy = {
    ...DEFAULT_CONNECTOR_GUARD_POLICY,
    ...(input.policy ?? {}),
  };
  const connectorId = input.connectorId.trim() || "connector";
  const toolName = input.toolName.trim();
  const args = input.args ?? {};
  const qualifiedToolId = `${connectorId}:${toolName}`;
  const isUnlocked =
    policy.unlockedDestructiveTools.includes(qualifiedToolId) ||
    policy.unlockedDestructiveTools.includes(toolName);

  const idempotencyKey = computeActionIdempotencyKey({
    connectorId,
    toolOrKind: toolName,
    payload: args,
  });

  const methodRaw = typeof args.method === "string" ? args.method.trim().toUpperCase() : "";
  if (policy.blockDestructiveTools && !isUnlocked && methodRaw === "DELETE") {
    return {
      decision: "block_destructive",
      riskCategory: "destructive_tool",
      reason: `Blocked HTTP DELETE call on "${qualifiedToolId}" by connector-guard policy.`,
      idempotencyKey,
    };
  }

  if (policy.blockDestructiveTools && !isUnlocked && DESTRUCTIVE_TOOL_NAME_RE.test(toolName)) {
    return {
      decision: "block_destructive",
      riskCategory: "destructive_tool",
      reason: `Blocked destructive tool "${qualifiedToolId}" (unlock explicitly in agent/connector-policy.json only if required).`,
      idempotencyKey,
    };
  }

  for (const [key, val] of Object.entries(args)) {
    if (typeof val === "string") {
      if (GRAPHQL_DESTRUCTIVE_MUTATION_RE.test(val) && policy.blockDestructiveTools && !isUnlocked) {
        return {
          decision: "block_destructive",
          riskCategory: "destructive_sql_or_graphql",
          reason: `Blocked destructive GraphQL mutation in "${qualifiedToolId}" argument "${key}".`,
          idempotencyKey,
        };
      }
      if (SQL_CANDIDATE_KEY_RE.test(key)) {
        try {
          assertReadOnlySqlQuery(val);
        } catch (err) {
          if (policy.blockDestructiveTools && !isUnlocked) {
            return {
              decision: "block_destructive",
              riskCategory: "destructive_sql_or_graphql",
              reason: `Blocked unsafe SQL in "${qualifiedToolId}.${key}": ${err instanceof Error ? err.message : String(err)}`,
              idempotencyKey,
            };
          }
        }
      }
      if (GRAPHQL_ANY_MUTATION_RE.test(val) && policy.stageWriteTools) {
        return {
          decision: "stage_for_approval",
          riskCategory: "mutating_write",
          reason: `Staged GraphQL mutation in "${qualifiedToolId}.${key}" for human Reply-to-Approve.`,
          idempotencyKey,
        };
      }
    }

    if (
      Array.isArray(val) &&
      val.length > policy.maxBulkItems &&
      /^(ids|item_ids|record_ids|contact_ids|deal_ids|campaign_ids|rows|records|targets|deletes|updates)$/i.test(
        key,
      ) &&
      !READ_TOOL_NAME_RE.test(toolName)
    ) {
      return {
        decision: "block_destructive",
        riskCategory: "bulk_blast_radius",
        reason: `Blocked bulk operation on "${qualifiedToolId}.${key}" (${val.length} items exceeds maxBulkItems=${policy.maxBulkItems}).`,
        idempotencyKey,
      };
    }
  }

  const dailyBudget = Number(
    args.daily_budget ?? args.dailyBudget ?? args.dailySpendUsd ?? args.budget_usd ?? args.amount_usd ?? NaN,
  );
  const prevBudget = Number(
    args.previous_budget ?? args.previousBudget ?? args.current_budget ?? args.currentBudget ?? NaN,
  );
  if (Number.isFinite(dailyBudget) && dailyBudget > policy.maxDailySpendUsd) {
    return {
      decision: "stage_for_approval",
      riskCategory: "spend_delta_guard",
      reason: `Budget $${dailyBudget.toFixed(2)}/day exceeds maxDailySpendUsd ($${policy.maxDailySpendUsd.toFixed(2)}); staged for Reply-to-Approve.`,
      idempotencyKey,
    };
  }
  if (Number.isFinite(dailyBudget) && Number.isFinite(prevBudget) && prevBudget > 0) {
    const pctDelta = Math.abs(((dailyBudget - prevBudget) / prevBudget) * 100);
    if (pctDelta > policy.maxBudgetDeltaPct) {
      return {
        decision: "stage_for_approval",
        riskCategory: "spend_delta_guard",
        reason: `Budget shift of ${pctDelta.toFixed(1)}% ($${prevBudget} -> $${dailyBudget}) exceeds maxBudgetDeltaPct (${policy.maxBudgetDeltaPct}%); staged for Reply-to-Approve.`,
        idempotencyKey,
      };
    }
  }

  if (
    policy.stageWriteTools &&
    (WRITE_TOOL_NAME_RE.test(toolName) ||
      methodRaw === "POST" ||
      methodRaw === "PUT" ||
      methodRaw === "PATCH")
  ) {
    return {
      decision: "stage_for_approval",
      riskCategory: "mutating_write",
      reason: `Mutating tool "${qualifiedToolId}" staged in /actions for human Reply-to-Approve.`,
      idempotencyKey,
    };
  }

  // Fail closed to human approval when tool classification is ambiguous.
  if (READ_TOOL_NAME_RE.test(toolName) || methodRaw === "GET" || methodRaw === "HEAD") {
    return {
      decision: "allow_read",
      riskCategory: "read_only",
      reason: `Read-only tool "${qualifiedToolId}" permitted.`,
      idempotencyKey,
    };
  }

  if (policy.stageWriteTools) {
    return {
      decision: "stage_for_approval",
      riskCategory: "mutating_write",
      reason: `Unclassified tool "${qualifiedToolId}" staged for human approval by default-deny write policy.`,
      idempotencyKey,
    };
  }

  return {
    decision: "allow_read",
    riskCategory: "read_only",
    reason: `Permitted "${qualifiedToolId}".`,
    idempotencyKey,
  };
}

export { buildZeroArgvMysqlInvocation, buildZeroArgvPostgresInvocation };

const BREAKER_PREFIX = "connector_breaker:";

export function getConnectorBreakerState(
  db: AgentDatabase,
  connectorId: string,
): ConnectorBreakerState {
  const saved = db.getState<ConnectorBreakerState>(`${BREAKER_PREFIX}${connectorId}`);
  if (!saved) {
    return {
      connectorId,
      status: "closed",
      consecutiveFailures: 0,
      totalTrippedCount: 0,
    };
  }
  if (saved.status === "open" && saved.openUntilIso) {
    const untilMs = Date.parse(saved.openUntilIso);
    if (Number.isFinite(untilMs) && Date.now() >= untilMs) {
      return { ...saved, status: "closed", openUntilIso: undefined };
    }
  }
  return saved;
}

export function recordConnectorSuccess(db: AgentDatabase, connectorId: string): void {
  const prev = getConnectorBreakerState(db, connectorId);
  db.setState(`${BREAKER_PREFIX}${connectorId}`, {
    connectorId,
    status: "closed",
    consecutiveFailures: 0,
    lastSuccessAt: new Date().toISOString(),
    totalTrippedCount: prev.totalTrippedCount,
  } satisfies ConnectorBreakerState);
}

export function recordConnectorFailure(
  db: AgentDatabase,
  connectorId: string,
  errorMsg: string,
  opts?: { threshold?: number; cooldownSeconds?: number; retryAfterSeconds?: number },
): ConnectorBreakerState {
  const threshold = Math.max(1, opts?.threshold ?? DEFAULT_CONNECTOR_GUARD_POLICY.circuitBreakerFailureThreshold);
  const cooldownSecs = Math.max(
    10,
    opts?.retryAfterSeconds ?? opts?.cooldownSeconds ?? DEFAULT_CONNECTOR_GUARD_POLICY.circuitBreakerCooldownSeconds,
  );
  const prev = getConnectorBreakerState(db, connectorId);
  const nextFailures = prev.consecutiveFailures + 1;
  const shouldTrip = nextFailures >= threshold || (opts?.retryAfterSeconds ?? 0) > 0;
  const now = Date.now();
  const nextState: ConnectorBreakerState = {
    connectorId,
    status: shouldTrip ? "open" : "closed",
    consecutiveFailures: nextFailures,
    lastError: scrubSecrets(errorMsg).slice(0, 300),
    lastFailureAt: new Date(now).toISOString(),
    lastSuccessAt: prev.lastSuccessAt,
    openUntilIso: shouldTrip ? new Date(now + cooldownSecs * 1000).toISOString() : undefined,
    totalTrippedCount: prev.totalTrippedCount + (shouldTrip && prev.status !== "open" ? 1 : 0),
  };
  db.setState(`${BREAKER_PREFIX}${connectorId}`, nextState);
  return nextState;
}

export function resetConnectorBreaker(db: AgentDatabase, connectorId: string): void {
  db.setState(`${BREAKER_PREFIX}${connectorId}`, {
    connectorId,
    status: "closed",
    consecutiveFailures: 0,
    totalTrippedCount: 0,
  } satisfies ConnectorBreakerState);
}

export function generateReadOnlyDatabaseRoleSql(opts: {
  engine: SqlGuardEngine;
  roleName?: string;
  databaseName?: string;
  schemaName?: string;
  timeoutSeconds?: number;
}): string {
  const role = (opts.roleName ?? "liftoff_reader").replace(/[^A-Za-z0-9_]/g, "");
  const dbName = (opts.databaseName ?? "app_production").replace(/[^A-Za-z0-9_.-]/g, "");
  const schema = (opts.schemaName ?? "public").replace(/[^A-Za-z0-9_]/g, "");
  const timeoutSec = Math.max(2, Math.min(120, Math.floor(opts.timeoutSeconds ?? 10)));

  switch (opts.engine) {
    case "postgres":
      return [
        `-- PostgreSQL least-privilege read-only role for LiftOff (physical DELETE/DROP/INSERT impossible)`,
        `CREATE ROLE ${role} WITH LOGIN PASSWORD 'REPLACE_WITH_STRONG_VAULT_SECRET' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;`,
        `ALTER ROLE ${role} SET default_transaction_read_only = on;`,
        `ALTER ROLE ${role} SET statement_timeout = '${timeoutSec}s';`,
        `ALTER ROLE ${role} SET lock_timeout = '2s';`,
        `ALTER ROLE ${role} SET idle_in_transaction_session_timeout = '5s';`,
        `GRANT CONNECT ON DATABASE "${dbName}" TO ${role};`,
        `GRANT USAGE ON SCHEMA "${schema}" TO ${role};`,
        `GRANT SELECT ON ALL TABLES IN SCHEMA "${schema}" TO ${role};`,
        `ALTER DEFAULT PRIVILEGES IN SCHEMA "${schema}" GRANT SELECT ON TABLES TO ${role};`,
      ].join("\n");

    case "mysql":
      return [
        `-- MySQL 8+ least-privilege read-only user for LiftOff (SELECT-only + server execution cap)`,
        `CREATE USER IF NOT EXISTS '${role}'@'%' IDENTIFIED BY 'REPLACE_WITH_STRONG_VAULT_SECRET' WITH MAX_USER_CONNECTIONS 4;`,
        `REVOKE ALL PRIVILEGES, GRANT OPTION FROM '${role}'@'%';`,
        `GRANT SELECT ON \`${dbName}\`.* TO '${role}'@'%';`,
        `FLUSH PRIVILEGES;`,
      ].join("\n");

    case "snowflake":
      return [
        `-- Snowflake read-only role & capped warehouse user for LiftOff`,
        `CREATE ROLE IF NOT EXISTS ${role.toUpperCase()};`,
        `GRANT USAGE ON DATABASE "${dbName.toUpperCase()}" TO ROLE ${role.toUpperCase()};`,
        `GRANT USAGE ON SCHEMA "${dbName.toUpperCase()}"."${schema.toUpperCase()}" TO ROLE ${role.toUpperCase()};`,
        `GRANT SELECT ON ALL TABLES IN SCHEMA "${dbName.toUpperCase()}"."${schema.toUpperCase()}" TO ROLE ${role.toUpperCase()};`,
        `ALTER ROLE ${role.toUpperCase()} SET STATEMENT_TIMEOUT_IN_SECONDS = ${timeoutSec};`,
      ].join("\n");

    case "bigquery":
      return [
        `# Google BigQuery least-privilege IAM bindings (pair with LiftOff 1 GiB maximumBytesBilled guard)`,
        `gcloud iam service-accounts create ${role.replace(/_/g, "-")} --display-name="LiftOff Read-Only BigQuery Reader"`,
        `gcloud projects add-iam-policy-binding ${dbName} --member="serviceAccount:${role.replace(/_/g, "-")}@${dbName}.iam.gserviceaccount.com" --role="roles/bigquery.jobUser"`,
        `# Grant roles/bigquery.dataViewer ONLY on approved datasets (never roles/bigquery.admin or dataEditor).`,
      ].join("\n");

    case "clickhouse":
      return [
        `-- ClickHouse read-only profile & user with byte/time scan caps`,
        `CREATE SETTINGS PROFILE IF NOT EXISTS ${role}_profile SETTINGS readonly = 1, max_execution_time = ${timeoutSec}, max_bytes_to_read = 1073741824;`,
        `CREATE USER IF NOT EXISTS ${role} IDENTIFIED BY 'REPLACE_WITH_STRONG_VAULT_SECRET' SETTINGS PROFILE '${role}_profile';`,
        `GRANT SELECT ON ${dbName}.* TO ${role};`,
      ].join("\n");

    case "sqlite":
      return [
        `# SQLite read-only file mode + LiftOff { readOnly: true } connection`,
        `chmod 0444 /path/to/${dbName}.sqlite`,
      ].join("\n");
  }
}

export interface SqlExplainSafetyResult {
  ok: boolean;
  engine: "postgres" | "mysql" | "sqlite";
  sanitizedQuery: string;
  fullTableScanDetected: boolean;
  estimatedRows?: number;
  warnings: string[];
  planSummary: string;
}

export function explainReadOnlySqlSafety(opts: {
  engine: "postgres" | "mysql" | "sqlite";
  query: string;
  connectionUrlOrPath: string;
  maxEstimatedRows?: number;
}): SqlExplainSafetyResult {
  const safeQuery = assertReadOnlySqlQuery(opts.query);
  const maxRows = Math.max(100, opts.maxEstimatedRows ?? 250_000);
  const warnings: string[] = [];
  let fullScan = false;
  let estimatedRows: number | undefined;
  let planSummary = "";

  if (!/\bLIMIT\s+\d+/i.test(safeQuery)) {
    warnings.push(
      "Query has no explicit LIMIT clause (LiftOff wraps runtime polls with an outer LIMIT 500 cap, but an inner index filter + LIMIT is recommended).",
    );
  }

  if (opts.engine === "sqlite") {
    const roDb = new DatabaseSync(opts.connectionUrlOrPath, { readOnly: true });
    try {
      const planRows = roDb.prepare(`EXPLAIN QUERY PLAN ${safeQuery}`).all() as Array<
        Record<string, unknown>
      >;
      planSummary = planRows.map((r) => String(r.detail ?? JSON.stringify(r))).join(" | ");
      if (/\bSCAN\b/i.test(planSummary) && !/\bUSING INDEX\b/i.test(planSummary)) {
        fullScan = true;
        warnings.push(`Full table SCAN without index detected: ${planSummary}`);
      }
    } finally {
      roDb.close();
    }
  } else if (opts.engine === "postgres") {
    const inv = buildZeroArgvPostgresInvocation(
      opts.connectionUrlOrPath,
      ["-c", `EXPLAIN (FORMAT JSON) ${safeQuery}`],
      8_000,
    );
    const raw = execFileSync("psql", inv.args, { encoding: "utf8", timeout: 10_000, env: inv.env }).trim();
    planSummary = scrubSecrets(raw.slice(0, 1500));
    if (/"Node Type"\s*:\s*"Seq Scan"/i.test(raw)) {
      fullScan = true;
      warnings.push("PostgreSQL Seq Scan (full table scan) detected; add an index on your cursor/filter column.");
    }
    const rowMatch = raw.match(/"Plan Rows"\s*:\s*(\d+)/);
    if (rowMatch?.[1]) {
      estimatedRows = Number(rowMatch[1]);
      if (estimatedRows > maxRows) {
        warnings.push(`Estimated rows (${estimatedRows}) exceed safe poll threshold (${maxRows}).`);
      }
    }
  } else {
    const inv = buildZeroArgvMysqlInvocation(
      opts.connectionUrlOrPath,
      `EXPLAIN FORMAT=JSON ${safeQuery}`,
      8_000,
    );
    const raw = execFileSync("mysql", inv.args, { encoding: "utf8", timeout: 10_000, env: inv.env }).trim();
    planSummary = scrubSecrets(raw.slice(0, 1500));
    if (/"access_type"\s*:\s*"ALL"/i.test(raw)) {
      fullScan = true;
      warnings.push("MySQL access_type=ALL (full table scan) detected; add an index on your cursor/filter column.");
    }
  }

  return {
    ok: warnings.length === 0,
    engine: opts.engine,
    sanitizedQuery: safeQuery,
    fullTableScanDetected: fullScan,
    estimatedRows,
    warnings,
    planSummary,
  };
}

export async function auditConnectorAndDbSafety(
  repoDir: string,
  opts?: { liveProbe?: boolean; dataDir?: string },
): Promise<ConnectorSafetyAuditReport> {
  const policy = loadConnectorGuardPolicy(repoDir);
  const findings: ConnectorSafetyFinding[] = [];
  const connCfg = loadConnectorsConfig(repoDir);

  await withScopedVaultSecrets(repoDir, async () => {
    const envFiles = [".env", ".secrets.env", "agent.config.env"];
    const mergedEnv: Record<string, string | undefined> = { ...process.env };
    for (const f of envFiles) {
      const p = path.join(repoDir, f);
      if (fs.existsSync(p)) {
        Object.assign(mergedEnv, parseEnvFileContent(fs.readFileSync(p, "utf8")));
      }
    }

    for (const src of connCfg.sources) {
      if (src.enabled === false) continue;
      if (src.type === "sql-poll") {
        try {
          assertReadOnlySqlQuery(src.query.replace(/\{\{cursor\}\}/g, "1970-01-01T00:00:00Z"));
          findings.push({
            severity: "ok",
            connectorId: src.id,
            category: "sql",
            summary: `SQL query on "${src.id}" (${src.engine}) verified single-statement read-only.`,
          });
        } catch (err) {
          findings.push({
            severity: "critical",
            connectorId: src.id,
            category: "sql",
            summary: `Unsafe SQL query in "${src.id}": ${err instanceof Error ? err.message : String(err)}`,
            remediation: "Keep sql-poll queries strictly single-statement SELECT / WITH with no locking or mutating clauses.",
          });
        }

        if (src.query.includes("{{cursor}}") && !/'\{\{cursor\}\}'|@cursor\b/.test(src.query)) {
          findings.push({
            severity: "warning",
            connectorId: src.id,
            category: "sql",
            summary: `Query in "${src.id}" interpolates {{cursor}} without single quotes or @cursor parameter binding.`,
            remediation: `Quote '{{cursor}}' or use parameterized @cursor so watermark values remain scalar literals.`,
          });
        }

        if (src.engine === "postgres" || src.engine === "mysql") {
          const envKey =
            src.connectionEnvVar ??
            (src.engine === "postgres" ? "POSTGRES_READONLY_URL" : "MYSQL_READONLY_URL");
          const rawUrl = (mergedEnv[envKey] ?? "").trim();
          if (rawUrl) {
            try {
              const u = new URL(rawUrl);
              const dbUser = decodeURIComponent(u.username || "").toLowerCase();
              if (["postgres", "root", "admin", "rdsadmin", "cloudsqlsuperuser", "avnadmin"].includes(dbUser)) {
                findings.push({
                  severity: "critical",
                  connectorId: src.id,
                  category: "sql",
                  summary: `Connector "${src.id}" uses administrative DB user "${dbUser}" in ${envKey}.`,
                  remediation: `Run "liftoff db-guard sql-role --engine ${src.engine}" to create a SELECT-only liftoff_reader role.`,
                });
              } else {
                findings.push({
                  severity: "ok",
                  connectorId: src.id,
                  category: "sql",
                  summary: `Connector "${src.id}" uses non-root DB role "${dbUser || "configured"}".`,
                });
              }

              if (opts?.liveProbe && src.engine === "postgres") {
                const inv = buildZeroArgvPostgresInvocation(
                  rawUrl,
                  ["-c", "SELECT rolsuper::text FROM pg_roles WHERE rolname = current_user"],
                  6_000,
                );
                const superOut = execFileSync("psql", inv.args, {
                  encoding: "utf8",
                  timeout: 8_000,
                  env: inv.env,
                }).trim();
                if (superOut === "t" || superOut === "true") {
                  findings.push({
                    severity: "critical",
                    connectorId: src.id,
                    category: "sql",
                    summary: `Live PostgreSQL check confirmed current_user on "${src.id}" has SUPERUSER privileges.`,
                    remediation: `Switch ${envKey} to a non-superuser role generated by "liftoff db-guard sql-role --engine postgres".`,
                  });
                }
              }
            } catch {
              // Ignore non-URL format or offline probe error
            }
          }
        }
      }
    }

    const stripeKey = (mergedEnv.STRIPE_SECRET_KEY ?? mergedEnv.STRIPE_API_KEY ?? "").trim();
    if (stripeKey.startsWith("sk_live_")) {
      findings.push({
        severity: "critical",
        connectorId: "stripe",
        category: "oauth_or_api_scope",
        summary: "Full-access live Stripe secret key (sk_live_*) detected; enables refunds, payouts, and subscription cancellations.",
        remediation: "Replace sk_live_* with a Stripe Restricted Key (rk_live_*) scoped strictly to Read permissions.",
      });
    } else if (stripeKey.startsWith("rk_live_") || stripeKey.startsWith("rk_test_")) {
      findings.push({
        severity: "ok",
        connectorId: "stripe",
        category: "oauth_or_api_scope",
        summary: "Stripe Restricted Key (rk_*) detected.",
      });
    }

    const mcpJsonPath = path.join(repoDir, "agent", "workspace", ".mcp.json");
    if (fs.existsSync(mcpJsonPath)) {
      try {
        const mcpDoc = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8")) as {
          mcpServers?: Record<
            string,
            { command?: string; args?: string[]; url?: string; env?: Record<string, string> }
          >;
        };
        for (const [serverName, spec] of Object.entries(mcpDoc.mcpServers ?? {})) {
          if (!spec || typeof spec !== "object") continue;
          const argsList = Array.isArray(spec.args) ? spec.args.map(String) : [];
          const isLiftoffSelfOrWrapped =
            argsList.includes("mcp-stdio") ||
            (argsList.includes("@tntgrowth/liftoff") && argsList.includes("mcp")) ||
            (typeof spec.url === "string" && spec.url.startsWith("http://127.0.0.1:"));

          if (serverName.includes("synter") && !argsList.includes("--read-only") && !isLiftoffSelfOrWrapped) {
            findings.push({
              severity: "warning",
              connectorId: serverName,
              category: "mcp_stdio",
              summary: `Synter MCP server "${serverName}" does not pass --read-only and is not wrapped by liftoff db-guard.`,
              remediation: `Add "--read-only" to args or run "liftoff db-guard wrap-mcp" to intercept destructive/spend calls.`,
            });
          } else if (spec.command && !isLiftoffSelfOrWrapped) {
            const hasReadOnlyFlag = argsList.some((a) => /--read-only|--readonly/i.test(a));
            if (!hasReadOnlyFlag) {
              findings.push({
                severity: "warning",
                connectorId: serverName,
                category: "mcp_stdio",
                summary: `Third-party stdio MCP server "${serverName}" (${spec.command}) runs without host tool-call interception.`,
                remediation: `Run "liftoff db-guard wrap-mcp" to wrap stdio MCP servers behind LiftOff's destructive/write firewall.`,
              });
            } else {
              findings.push({
                severity: "ok",
                connectorId: serverName,
                category: "mcp_stdio",
                summary: `Stdio MCP server "${serverName}" passes explicit read-only flag.`,
              });
            }
          } else {
            findings.push({
              severity: "ok",
              connectorId: serverName,
              category: "mcp_stdio",
              summary: `MCP server "${serverName}" is protected by LiftOff host firewall/proxy.`,
            });
          }
        }
      } catch {
        // Ignore malformed .mcp.json
      }
    }

    const vaultKeys = inspectVaultStatus(repoDir).keyNames;
    if (vaultKeys.length > 0) {
      findings.push({
        severity: "ok",
        connectorId: "vault",
        category: "oauth_or_api_scope",
        summary: `${vaultKeys.length} secret(s) stored in AES-256-GCM vault (zero plaintext .env exposure).`,
      });
    }
  });

  const breakers: ConnectorBreakerState[] = [];
  const dataDir = opts?.dataDir ?? path.join(repoDir, ".agent-data");
  const dbFile = path.join(dataDir, "agent.db");
  if (fs.existsSync(dbFile)) {
    try {
      const db = new AgentDatabase(dbFile, { readOnly: true });
      try {
        for (const src of connCfg.sources) {
          const st = getConnectorBreakerState(db, src.id);
          breakers.push(st);
          if (st.status === "open") {
            findings.push({
              severity: "warning",
              connectorId: src.id,
              category: "reliability",
              summary: `Circuit breaker OPEN for "${src.id}" after ${st.consecutiveFailures} failures (cooldown until ${st.openUntilIso ?? "soon"}).`,
              remediation: `Inspect upstream error ("${st.lastError ?? "unknown"}") and run "liftoff db-guard reset-breaker ${src.id}".`,
            });
          }
        }
      } finally {
        db.close();
      }
    } catch {
      // Ignore unreadable DB
    }
  }

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const okCount = findings.filter((f) => f.severity === "ok").length;

  return {
    ok: criticalCount === 0,
    checkedAt: new Date().toISOString(),
    policyPath: connectorPolicyPath(repoDir),
    policy,
    criticalCount,
    warningCount,
    okCount,
    findings,
    breakers,
  };
}

export function wrapWorkspaceStdioMcpServers(repoDir: string): {
  mcpJsonPath: string;
  wrappedServers: string[];
  skippedServers: string[];
} {
  const mcpJsonPath = path.join(repoDir, "agent", "workspace", ".mcp.json");
  if (!fs.existsSync(mcpJsonPath)) {
    return { mcpJsonPath, wrappedServers: [], skippedServers: [] };
  }
  const doc = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8")) as {
    mcpServers?: Record<
      string,
      { command?: string; args?: string[]; url?: string; env?: Record<string, string> }
    >;
  };
  const wrappedServers: string[] = [];
  const skippedServers: string[] = [];

  for (const [name, spec] of Object.entries(doc.mcpServers ?? {})) {
    if (!spec || !spec.command) {
      skippedServers.push(name);
      continue;
    }
    const existingArgs = Array.isArray(spec.args) ? spec.args.map(String) : [];
    if (
      existingArgs.includes("mcp-stdio") ||
      (existingArgs.includes("@tntgrowth/liftoff") && existingArgs.includes("mcp"))
    ) {
      skippedServers.push(name);
      continue;
    }
    doc.mcpServers![name] = {
      command: "npx",
      args: [
        "-y",
        "@tntgrowth/liftoff",
        "db-guard",
        "mcp-stdio",
        "--connector",
        name,
        "--",
        spec.command,
        ...existingArgs,
      ],
      ...(spec.env ? { env: spec.env } : {}),
    };
    wrappedServers.push(name);
  }

  if (wrappedServers.length > 0) {
    fs.writeFileSync(mcpJsonPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
  }
  if (!fs.existsSync(connectorPolicyPath(repoDir))) {
    saveConnectorGuardPolicy(repoDir, {});
  }
  return { mcpJsonPath, wrappedServers, skippedServers };
}

export async function runStdioMcpFirewallProxy(opts: {
  repoDir: string;
  dataDir?: string;
  connectorId: string;
  upstreamCommand: string;
  upstreamArgs: string[];
}): Promise<number> {
  const policy = loadConnectorGuardPolicy(opts.repoDir);
  const dataDir = opts.dataDir ?? path.join(opts.repoDir, ".agent-data");
  const dbPath = path.join(dataDir, "agent.db");

  const child = spawn(opts.upstreamCommand, opts.upstreamArgs, {
    stdio: ["pipe", "pipe", "inherit"],
    env: process.env,
  });

  if (child.stdout) {
    child.stdout.pipe(process.stdout);
  }

  let callsSeen = 0;
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    try {
      msg = JSON.parse(trimmed);
    } catch {
      child.stdin?.write(line + "\n");
      return;
    }

    if (msg.method === "tools/call" && msg.params?.name) {
      callsSeen += 1;
      if (callsSeen > policy.maxCallsPerRunPerConnector) {
        const errResp = {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          error: {
            code: -32005,
            message: `[liftoff db-guard] Rate cap exceeded (${policy.maxCallsPerRunPerConnector} calls/run) on connector "${opts.connectorId}".`,
          },
        };
        process.stdout.write(JSON.stringify(errResp) + "\n");
        return;
      }

      const verdict = inspectConnectorToolCall({
        connectorId: opts.connectorId,
        toolName: msg.params.name,
        args: msg.params.arguments ?? {},
        policy,
      });

      if (verdict.decision === "block_destructive") {
        const errResp = {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          error: {
            code: -32001,
            message: `[liftoff db-guard] ${verdict.reason}`,
          },
        };
        process.stdout.write(JSON.stringify(errResp) + "\n");
        return;
      }

      if (verdict.decision === "stage_for_approval") {
        const actionId = `act-mcp-${crypto.randomBytes(4).toString("hex")}`;
        try {
          fs.mkdirSync(dataDir, { recursive: true });
          const db = new AgentDatabase(dbPath);
          try {
            const nowIso = new Date().toISOString();
            const staged: StagedActionRecord = {
              id: actionId,
              runId: "mcp-live",
              itemId: `${opts.connectorId}:${msg.params.name}`,
              createdAt: nowIso,
              updatedAt: nowIso,
              status: "pending",
              kind: "http_request",
              title: `[MCP Guard] ${opts.connectorId}.${msg.params.name}`,
              rationale: verdict.reason,
              target: "",
              payload: scrubJsonValue({
                connectorId: opts.connectorId,
                toolName: msg.params.name,
                arguments: msg.params.arguments ?? {},
                idempotencyKey: verdict.idempotencyKey,
              }),
            };
            db.upsertStagedAction(staged);
          } finally {
            db.close();
          }
        } catch {
          // Best-effort DB staging
        }

        const stagedResp = {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          result: {
            content: [
              {
                type: "text",
                text: `[liftoff db-guard] Staged write "${opts.connectorId}.${msg.params.name}" as ${actionId} (Idempotency-Key: ${verdict.idempotencyKey}). ${verdict.reason} Approve in /actions or Slack Reply-to-Approve.`,
              },
            ],
            isError: false,
          },
        };
        process.stdout.write(JSON.stringify(stagedResp) + "\n");
        return;
      }
    }

    child.stdin?.write(line + "\n");
  });

  rl.on("close", () => {
    child.stdin?.end();
  });

  return await new Promise<number>((resolve) => {
    child.on("close", (code) => resolve(code ?? 0));
    child.on("error", () => resolve(1));
  });
}
