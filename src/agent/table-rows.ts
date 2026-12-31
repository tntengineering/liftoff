import fs from "node:fs";
import path from "node:path";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scrubSecrets } from "../security/redact.ts";
import { loadUnlockedVaultSecrets } from "../security/vault.ts";
import { type AgentDatabase, canonicalJson, sha256Hex } from "../storage/db.ts";
import type { RawSignalItem } from "./collector.ts";
import { GOOGLE_TOKEN_URL, SHEETS_READ_SCOPE, sheetsCredentials } from "./google-sheets.ts";

export type TableRowsProvider =
  | "google-sheets"
  | "airtable"
  | "excel-365"
  | "notion-db"
  | "smartsheet"
  | "csv"
  | "json-rows";

export interface TableRowsSourceSpec {
  id: string;
  type: "table-rows";
  enabled?: boolean;
  provider: TableRowsProvider;
  tokenEnvVar?: string;
  spreadsheetId?: string;
  sheetId?: number;
  sheetName?: string;
  range?: string;
  baseId?: string;
  tableId?: string;
  driveItemId?: string;
  databaseId?: string;
  smartsheetId?: string;
  filePath?: string;
  url?: string;
  itemsPath?: string;
  delimiter?: "," | "\t" | ";";
  idColumn?: string;
  titleColumn?: string;
  ownerColumn?: string;
  filterColumn?: string;
  filterEquals?: string;
  maxRows?: number;
  emitUnchanged?: boolean;
}

const TABLE_CURSOR_PREFIX = "table_row_hashes_v1:";
const DEFAULT_MAX_TABLE_ROWS = 250;
const HARD_MAX_TABLE_ROWS = 1_000;

function resolveSecretValue(
  repoDir: string,
  envVarName: string | undefined,
  fallbacks: readonly string[],
): string {
  const vault = loadUnlockedVaultSecrets(repoDir);
  const candidates = envVarName ? [envVarName, ...fallbacks] : [...fallbacks];
  for (const key of candidates) {
    const val = (vault[key] ?? process.env[key] ?? "").trim();
    if (val) return val;
  }
  return "";
}

function sanitizeRowSlug(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 80) || "row";
}

export function parseDelimitedTableText(
  rawText: string,
  delimiter: "," | "\t" | ";" = ",",
): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (rawText[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = "";
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && rawText[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(currentCell.trim());
      currentCell = "";
      if (currentRow.some((c) => c.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      continue;
    }
    currentCell += ch;
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((c) => c.length > 0)) {
      rows.push(currentRow);
    }
  }
  return rows;
}

export function gridRowsToRecords(
  grid: readonly (readonly unknown[])[],
  maxRows = DEFAULT_MAX_TABLE_ROWS,
): Array<Record<string, string>> {
  if (grid.length < 2) return [];
  const rawHeaders = grid[0] ?? [];
  const headers = rawHeaders.map((cell, idx) => {
    const label = String(cell ?? "").trim();
    return label || `col_${idx + 1}`;
  });

  const cap = Math.min(HARD_MAX_TABLE_ROWS, Math.max(1, maxRows));
  const records: Array<Record<string, string>> = [];
  for (let r = 1; r < grid.length && records.length < cap; r += 1) {
    const row = grid[r] ?? [];
    const obj: Record<string, string> = {};
    let nonEmpty = false;
    for (let c = 0; c < headers.length; c += 1) {
      const val = row[c] === undefined || row[c] === null ? "" : String(row[c]).trim();
      if (val.length > 0) nonEmpty = true;
      obj[headers[c]!] = val;
    }
    if (nonEmpty) {
      obj._rowNumber = String(r + 1);
      records.push(obj);
    }
  }
  return records;
}

function coerceRecordStrings(raw: Record<string, unknown>, rowIdx: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) {
      out[k] = "";
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v).trim();
    } else {
      out[k] = JSON.stringify(v);
    }
  }
  out._rowNumber ??= String(rowIdx + 1);
  return out;
}

function flattenNotionPropertyValue(prop: unknown): string {
  if (!prop || typeof prop !== "object") return "";
  const rec = prop as Record<string, unknown>;
  const propType = typeof rec.type === "string" ? rec.type : "";
  if (propType === "title" && Array.isArray(rec.title)) {
    return rec.title
      .map((t) => (t && typeof t === "object" ? String((t as { plain_text?: unknown }).plain_text ?? "") : ""))
      .join("")
      .trim();
  }
  if (propType === "rich_text" && Array.isArray(rec.rich_text)) {
    return rec.rich_text
      .map((t) => (t && typeof t === "object" ? String((t as { plain_text?: unknown }).plain_text ?? "") : ""))
      .join("")
      .trim();
  }
  if (propType === "select" && rec.select && typeof rec.select === "object") {
    return String((rec.select as { name?: unknown }).name ?? "").trim();
  }
  if (propType === "status" && rec.status && typeof rec.status === "object") {
    return String((rec.status as { name?: unknown }).name ?? "").trim();
  }
  if (propType === "multi_select" && Array.isArray(rec.multi_select)) {
    return rec.multi_select
      .map((s) => (s && typeof s === "object" ? String((s as { name?: unknown }).name ?? "") : ""))
      .filter(Boolean)
      .join(", ");
  }
  if (propType === "number") {
    return rec.number === null || rec.number === undefined ? "" : String(rec.number);
  }
  if (propType === "checkbox") {
    return rec.checkbox === true ? "true" : "false";
  }
  if (propType === "url" || propType === "email" || propType === "phone_number") {
    return typeof rec[propType] === "string" ? String(rec[propType]).trim() : "";
  }
  if (propType === "date" && rec.date && typeof rec.date === "object") {
    return String((rec.date as { start?: unknown }).start ?? "").trim();
  }
  return "";
}

async function resolveGoogleSheetsReadToken(repoDir: string, tokenEnvVar?: string): Promise<string> {
  const direct = resolveSecretValue(repoDir, tokenEnvVar, ["GOOGLE_SHEETS_ACCESS_TOKEN"]);
  if (direct) return direct;

  const { clientId, clientSecret, refreshToken } = sheetsCredentials(repoDir);
  if (!refreshToken || !clientId || !clientSecret) {
    throw new Error(
      "Google Sheets table connector requires GOOGLE_SHEETS_ACCESS_TOKEN or OAuth GOOGLE_SHEETS_CLIENT_ID / GOOGLE_SHEETS_CLIENT_SECRET / GOOGLE_SHEETS_REFRESH_TOKEN.",
    );
  }
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    throw new Error(`Google Sheets OAuth refresh failed with HTTP ${resp.status}.`);
  }
  const body = (await resp.json()) as { access_token?: unknown; scope?: unknown };
  if (typeof body.access_token !== "string" || !body.access_token) {
    throw new Error("Google Sheets OAuth response did not include an access_token.");
  }
  if (typeof body.scope === "string" && body.scope && !body.scope.includes(SHEETS_READ_SCOPE) && !body.scope.includes("spreadsheets")) {
    throw new Error("Google Sheets OAuth token is missing spreadsheets read scope.");
  }
  return body.access_token;
}

async function fetchProviderTableRecords(
  repoDir: string,
  source: TableRowsSourceSpec,
  fetchImpl: typeof fetch = fetch,
): Promise<Array<Record<string, string>>> {
  const maxRows = Math.min(HARD_MAX_TABLE_ROWS, Math.max(1, source.maxRows ?? DEFAULT_MAX_TABLE_ROWS));

  if (source.provider === "csv") {
    const delimiter = source.delimiter ?? (source.filePath?.endsWith(".tsv") ? "\t" : ",");
    if (source.url) {
      const safeUrl = assertSafeExternalUrl(source.url);
      const token = resolveSecretValue(repoDir, source.tokenEnvVar, []);
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetchImpl(safeUrl.toString(), {
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      if (!resp.ok) {
        throw new Error(`CSV table fetch failed with HTTP ${resp.status} for ${source.id}.`);
      }
      const grid = parseDelimitedTableText(await resp.text(), delimiter);
      return gridRowsToRecords(grid, maxRows);
    }
    if (!source.filePath) {
      throw new Error(`Table connector "${source.id}" (csv) requires filePath or url.`);
    }
    const resolvedFile = path.resolve(repoDir, source.filePath);
    const grid = parseDelimitedTableText(fs.readFileSync(resolvedFile, "utf8"), delimiter);
    return gridRowsToRecords(grid, maxRows);
  }

  if (source.provider === "json-rows") {
    let parsed: unknown;
    if (source.url) {
      const safeUrl = assertSafeExternalUrl(source.url);
      const token = resolveSecretValue(repoDir, source.tokenEnvVar, []);
      const headers: Record<string, string> = { Accept: "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetchImpl(safeUrl.toString(), {
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      if (!resp.ok) {
        throw new Error(`JSON table fetch failed with HTTP ${resp.status} for ${source.id}.`);
      }
      parsed = await resp.json();
    } else if (source.filePath) {
      const resolvedFile = path.resolve(repoDir, source.filePath);
      parsed = JSON.parse(fs.readFileSync(resolvedFile, "utf8"));
    } else {
      throw new Error(`Table connector "${source.id}" (json-rows) requires filePath or url.`);
    }

    let list: unknown = parsed;
    if (source.itemsPath && parsed && typeof parsed === "object") {
      for (const part of source.itemsPath.split(".")) {
        list =
          list && typeof list === "object" && part in (list as Record<string, unknown>)
            ? (list as Record<string, unknown>)[part]
            : undefined;
      }
    } else if (!Array.isArray(list) && list && typeof list === "object") {
      const rec = list as Record<string, unknown>;
      list = rec.rows ?? rec.items ?? rec.records ?? rec.data ?? [];
    }
    if (!Array.isArray(list)) return [];
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .slice(0, maxRows)
      .map((row, idx) => coerceRecordStrings(row, idx));
  }

  if (source.provider === "google-sheets") {
    if (!source.spreadsheetId || !/^[A-Za-z0-9_-]{1,200}$/.test(source.spreadsheetId)) {
      throw new Error(`Table connector "${source.id}" (google-sheets) requires a valid spreadsheetId.`);
    }
    const token = await resolveGoogleSheetsReadToken(repoDir, source.tokenEnvVar);
    if (source.sheetId !== undefined && !source.range && !source.sheetName) {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(source.spreadsheetId)}/values:batchGetByDataFilter`;
      const resp = await fetchImpl(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          dataFilters: [
            {
              gridRange: {
                sheetId: source.sheetId,
                startRowIndex: 0,
                endRowIndex: maxRows + 1,
                startColumnIndex: 0,
                endColumnIndex: 50,
              },
            },
          ],
          majorDimension: "ROWS",
          valueRenderOption: "FORMATTED_VALUE",
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!resp.ok) {
        throw new Error(`Google Sheets read failed with HTTP ${resp.status} for ${source.id}.`);
      }
      const body = (await resp.json()) as {
        valueRanges?: Array<{ valueRange?: { values?: unknown[][] } }>;
      };
      const grid = body.valueRanges?.[0]?.valueRange?.values ?? [];
      return gridRowsToRecords(grid, maxRows);
    }

    const effectiveRange =
      source.range || (source.sheetName ? `${source.sheetName}!A1:AX${maxRows + 1}` : `A1:AX${maxRows + 1}`);
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(source.spreadsheetId)}/values/${encodeURIComponent(effectiveRange)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`;
    const resp = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      throw new Error(`Google Sheets range read failed with HTTP ${resp.status} for ${source.id}.`);
    }
    const body = (await resp.json()) as { values?: unknown[][] };
    return gridRowsToRecords(body.values ?? [], maxRows);
  }

  if (source.provider === "airtable") {
    if (!source.baseId || !source.tableId) {
      throw new Error(`Table connector "${source.id}" (airtable) requires baseId and tableId.`);
    }
    const token = resolveSecretValue(repoDir, source.tokenEnvVar, [
      "AIRTABLE_PAT",
      "AIRTABLE_API_KEY",
    ]);
    if (!token) {
      throw new Error(`Table connector "${source.id}" (airtable) requires AIRTABLE_PAT.`);
    }
    const url = `https://api.airtable.com/v0/${encodeURIComponent(source.baseId)}/${encodeURIComponent(source.tableId)}?maxRecords=${maxRows}`;
    const resp = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      throw new Error(`Airtable read failed with HTTP ${resp.status} for ${source.id}.`);
    }
    const body = (await resp.json()) as {
      records?: Array<{ id?: string; fields?: Record<string, unknown> }>;
    };
    return (body.records ?? []).slice(0, maxRows).map((rec, idx) =>
      coerceRecordStrings({ id: rec.id ?? `rec-${idx + 1}`, ...(rec.fields ?? {}) }, idx),
    );
  }

  if (source.provider === "excel-365") {
    if (!source.driveItemId) {
      throw new Error(`Table connector "${source.id}" (excel-365) requires driveItemId.`);
    }
    const token = resolveSecretValue(repoDir, source.tokenEnvVar, ["MS_GRAPH_ACCESS_TOKEN"]);
    if (!token) {
      throw new Error(`Table connector "${source.id}" (excel-365) requires MS_GRAPH_ACCESS_TOKEN.`);
    }
    const sheet = source.sheetName || "Sheet1";
    const url = `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(source.driveItemId)}/workbook/worksheets/${encodeURIComponent(sheet)}/usedRange(valuesOnly=true)`;
    const resp = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      throw new Error(`Excel 365 read failed with HTTP ${resp.status} for ${source.id}.`);
    }
    const body = (await resp.json()) as { text?: unknown[][]; values?: unknown[][] };
    return gridRowsToRecords(body.text ?? body.values ?? [], maxRows);
  }

  if (source.provider === "notion-db") {
    if (!source.databaseId) {
      throw new Error(`Table connector "${source.id}" (notion-db) requires databaseId.`);
    }
    const token = resolveSecretValue(repoDir, source.tokenEnvVar, [
      "NOTION_API_KEY",
      "NOTION_TOKEN",
    ]);
    if (!token) {
      throw new Error(`Table connector "${source.id}" (notion-db) requires NOTION_API_KEY.`);
    }
    const url = `https://api.notion.com/v1/databases/${encodeURIComponent(source.databaseId)}/query`;
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ page_size: Math.min(100, maxRows) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      throw new Error(`Notion database query failed with HTTP ${resp.status} for ${source.id}.`);
    }
    const body = (await resp.json()) as {
      results?: Array<{ id?: string; url?: string; properties?: Record<string, unknown> }>;
    };
    return (body.results ?? []).slice(0, maxRows).map((page, idx) => {
      const flat: Record<string, string> = {
        id: page.id ?? `page-${idx + 1}`,
        ...(page.url ? { _url: page.url } : {}),
        _rowNumber: String(idx + 1),
      };
      for (const [propName, propVal] of Object.entries(page.properties ?? {})) {
        flat[propName] = flattenNotionPropertyValue(propVal);
      }
      return flat;
    });
  }

  // smartsheet
  if (!source.smartsheetId) {
    throw new Error(`Table connector "${source.id}" (smartsheet) requires smartsheetId.`);
  }
  const token = resolveSecretValue(repoDir, source.tokenEnvVar, ["SMARTSHEET_ACCESS_TOKEN"]);
  if (!token) {
    throw new Error(`Table connector "${source.id}" (smartsheet) requires SMARTSHEET_ACCESS_TOKEN.`);
  }
  const url = `https://api.smartsheet.com/2.0/sheets/${encodeURIComponent(source.smartsheetId)}?pageSize=${maxRows}`;
  const resp = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`Smartsheet read failed with HTTP ${resp.status} for ${source.id}.`);
  }
  const body = (await resp.json()) as {
    columns?: Array<{ id?: number; title?: string }>;
    rows?: Array<{ id?: number; rowNumber?: number; cells?: Array<{ columnId?: number; displayValue?: string; value?: unknown }> }>;
  };
  const colTitles = new Map<number, string>();
  for (const col of body.columns ?? []) {
    if (typeof col.id === "number" && col.title) {
      colTitles.set(col.id, col.title);
    }
  }
  return (body.rows ?? []).slice(0, maxRows).map((row, idx) => {
    const rec: Record<string, string> = {
      id: row.id !== undefined ? String(row.id) : `row-${idx + 1}`,
      _rowNumber: String(row.rowNumber ?? idx + 1),
    };
    for (const cell of row.cells ?? []) {
      const colName = cell.columnId !== undefined ? colTitles.get(cell.columnId) : undefined;
      if (colName) {
        rec[colName] =
          cell.displayValue !== undefined
            ? String(cell.displayValue).trim()
            : cell.value === undefined || cell.value === null
              ? ""
              : String(cell.value).trim();
      }
    }
    return rec;
  });
}

function lookupColumnCaseInsensitive(
  row: Record<string, string>,
  columnName: string | undefined,
): string | undefined {
  if (!columnName) return undefined;
  if (columnName in row) return row[columnName];
  const lower = columnName.toLowerCase();
  for (const [k, v] of Object.entries(row)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export async function collectTableRowDiffSignals(opts: {
  repoDir: string;
  source: TableRowsSourceSpec;
  db: AgentDatabase;
  fetchImpl?: typeof fetch;
}): Promise<RawSignalItem[]> {
  const { repoDir, source, db } = opts;
  const records = await fetchProviderTableRecords(repoDir, source, opts.fetchImpl);
  const cursorKey = `${TABLE_CURSOR_PREFIX}${source.id}`;
  const priorHashes =
    (db.getState<Record<string, string>>(cursorKey) as Record<string, string> | null) ?? {};
  const nextHashes: Record<string, string> = { ...priorHashes };
  const nowIso = new Date().toISOString();
  const emitted: RawSignalItem[] = [];

  for (let idx = 0; idx < records.length; idx += 1) {
    const rawRow = records[idx]!;
    if (source.filterColumn && source.filterEquals !== undefined) {
      const candidateVal = lookupColumnCaseInsensitive(rawRow, source.filterColumn) ?? "";
      if (candidateVal.trim().toLowerCase() !== source.filterEquals.trim().toLowerCase()) {
        continue;
      }
    }

    const publicFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawRow)) {
      if (!k.startsWith("_")) {
        publicFields[k] = scrubSecrets(v);
      }
    }

    const explicitId =
      lookupColumnCaseInsensitive(publicFields, source.idColumn) ||
      lookupColumnCaseInsensitive(publicFields, "id") ||
      lookupColumnCaseInsensitive(publicFields, "row_id") ||
      lookupColumnCaseInsensitive(publicFields, "ticket_id") ||
      lookupColumnCaseInsensitive(publicFields, "key") ||
      `row-${rawRow._rowNumber ?? idx + 1}`;
    const rowKey = sanitizeRowSlug(explicitId);
    const rowHash = sha256Hex(canonicalJson(publicFields));
    const prevHash = priorHashes[rowKey];
    nextHashes[rowKey] = rowHash;

    if (!source.emitUnchanged && prevHash === rowHash) {
      continue;
    }

    const changeKind = prevHash ? "updated" : "added";
    const resolvedTitle =
      lookupColumnCaseInsensitive(publicFields, source.titleColumn) ||
      lookupColumnCaseInsensitive(publicFields, "title") ||
      lookupColumnCaseInsensitive(publicFields, "task") ||
      lookupColumnCaseInsensitive(publicFields, "summary") ||
      lookupColumnCaseInsensitive(publicFields, "name") ||
      Object.values(publicFields).find((v) => v.length > 0) ||
      `Row ${rowKey}`;
    const ownerHint =
      lookupColumnCaseInsensitive(publicFields, source.ownerColumn) ||
      lookupColumnCaseInsensitive(publicFields, "owner") ||
      lookupColumnCaseInsensitive(publicFields, "assignee") ||
      undefined;

    const evidenceSummary = Object.entries(publicFields)
      .filter(([, val]) => val.length > 0)
      .map(([col, val]) => `${col}: ${val}`)
      .join(" | ");

    emitted.push({
      id: `${source.id}-${rowKey}`,
      title: resolvedTitle.slice(0, 140),
      source: `${source.provider}:${source.id}`,
      status: changeKind,
      updatedAt: nowIso,
      ...(ownerHint ? { ownerHint } : {}),
      ...(rawRow._url ? { url: rawRow._url } : {}),
      fields: publicFields,
      evidence: [
        {
          id: `row-${rowKey}-${rowHash.slice(0, 8)}`,
          timestamp: nowIso,
          author: source.provider,
          text: `[${changeKind.toUpperCase()}] ${evidenceSummary}`,
        },
      ],
    });
  }

  db.setState(cursorKey, nextHashes);
  return emitted;
}
