import { parseSpreadsheetRows } from "../onboarding/spreadsheet-rows.ts";
import { loadUnlockedVaultSecrets } from "../security/vault.ts";
import type { AgentDatabase } from "../storage/db.ts";
import type { RawSignalItem } from "./collector.ts";
import { collectTableRowDiffSignals } from "./table-rows.ts";

export const SHEETS_READ_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export type SheetsRecipeId = "ad-spend-guard" | "call-lead-scorer" | "table-rows";

export interface GoogleSheetsSource {
  type: "google-sheets";
  id: string;
  enabled?: boolean;
  recipeId?: SheetsRecipeId;
  spreadsheetId: string;
  sheetId?: number;
  sheetName?: string;
  range?: string;
  skipHeader?: boolean;
  idColumn?: string;
  titleColumn?: string;
  ownerColumn?: string;
  filterColumn?: string;
  filterEquals?: string;
  maxRows?: number;
}

export function isSheetsRecipe(recipeId: string): recipeId is "ad-spend-guard" | "call-lead-scorer" {
  return recipeId === "ad-spend-guard" || recipeId === "call-lead-scorer";
}

export function sheetsCredentials(repoDir: string) {
  const vault = loadUnlockedVaultSecrets(repoDir);
  return {
    clientId: (vault.GOOGLE_SHEETS_CLIENT_ID || process.env.GOOGLE_SHEETS_CLIENT_ID || "").trim(),
    clientSecret: (vault.GOOGLE_SHEETS_CLIENT_SECRET || process.env.GOOGLE_SHEETS_CLIENT_SECRET || "").trim(),
    refreshToken: (vault.GOOGLE_SHEETS_REFRESH_TOKEN || process.env.GOOGLE_SHEETS_REFRESH_TOKEN || "").trim(),
  };
}

function validateSource(source: GoogleSheetsSource) {
  if (typeof source.spreadsheetId !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(source.spreadsheetId) ||
      typeof source.sheetId !== "number" || !Number.isSafeInteger(source.sheetId) || source.sheetId < 0 || source.sheetId > 2147483647 ||
      !source.recipeId || !isSheetsRecipe(source.recipeId) || typeof source.skipHeader !== "boolean") {
    throw new Error("Invalid Google Sheets connection. Choose the spreadsheet tab again.");
  }
}

export function googleSheetsSource(recipeId: "ad-spend-guard" | "call-lead-scorer", link: string, skipHeader: boolean): GoogleSheetsSource {
  const url = URL.canParse(link) ? new URL(link) : undefined;
  const id = url?.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)(?:\/edit)?\/?$/)?.[1];
  if (!id || !url || url.origin !== "https://docs.google.com" || url.username || url.password) {
    throw new Error("Open the spreadsheet in Google Sheets and copy its address from the browser.");
  }
  const gids = [...url.searchParams.getAll("gid"), ...new URLSearchParams(url.hash.slice(1)).getAll("gid")];
  if (new Set(gids).size !== 1 || !/^\d+$/.test(gids[0] ?? "")) {
    throw new Error("Select the tab you want to read and copy its full browser address, including gid=.");
  }
  const source: GoogleSheetsSource = {
    type: "google-sheets", id: "google-sheets", enabled: true,
    recipeId, spreadsheetId: id, sheetId: Number(gids[0]), skipHeader,
  };
  validateSource(source);
  return source;
}

export function sheetsReadRequest(source: GoogleSheetsSource) {
  validateSource(source);
  const startRowIndex = source.skipHeader ? 1 : 0;
  // batchGetByDataFilter reads by stable numeric tab ID, so renaming a tab keeps the same data source.
  return {
    url: "https://sheets.googleapis.com/v4/spreadsheets/" + source.spreadsheetId + "/values:batchGetByDataFilter",
    body: {
      dataFilters: [{ gridRange: {
        sheetId: source.sheetId, startRowIndex, endRowIndex: startRowIndex + 100,
        startColumnIndex: 0, endColumnIndex: source.recipeId === "ad-spend-guard" ? 3 : 2,
      } }],
      majorDimension: "ROWS",
      valueRenderOption: "FORMATTED_VALUE",
    },
  };
}

export function parseGoogleSheetsRows(recipeId: "ad-spend-guard" | "call-lead-scorer", rows: unknown): RawSignalItem[] {
  if (!Array.isArray(rows) || rows.length > 100) throw new Error("Unexpected row count from Google Sheets.");
  const lines = rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length > (recipeId === "ad-spend-guard" ? 3 : 2)) {
      throw new Error("Check the columns in Google Sheets.");
    }
    return row.map((value: unknown) => {
      if (typeof value !== "string" && typeof value !== "number") throw new Error("Check each cell in Google Sheets.");
      return String(value).replace(/[\r\n\t]+/g, " ").trim();
    }).join("\t");
  });
  if (!lines.some((line) => line.trim())) return [];
  return parseSpreadsheetRows(recipeId, lines.join("\n")).map((item) => ({ ...item, source: "google-sheets" }));
}

async function sheetsAccessToken(repoDir: string): Promise<string> {
  const { clientId, clientSecret, refreshToken } = sheetsCredentials(repoDir);
  if (!refreshToken || !clientId || !clientSecret) {
    throw new Error("Connect Google Sheets from setup before checking this tab.");
  }
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Google could not refresh access. Sign in to Google Sheets again.");
  const token = await response.json() as { access_token?: unknown; scope?: unknown };
  if (typeof token.access_token !== "string" || !token.access_token ||
      token.scope !== SHEETS_READ_SCOPE) {
    throw new Error("Google did not confirm read-only Sheets access. Sign in again.");
  }
  return token.access_token;
}

export async function collectGoogleSheetsSignals(
  repoDir: string,
  source: GoogleSheetsSource,
  db?: AgentDatabase,
): Promise<RawSignalItem[]> {
  if ((!source.recipeId || source.recipeId === "table-rows") && db) {
    return collectTableRowDiffSignals({
      repoDir,
      db,
      source: {
        id: source.id,
        type: "table-rows",
        enabled: source.enabled,
        provider: "google-sheets",
        spreadsheetId: source.spreadsheetId,
        sheetId: source.sheetId,
        sheetName: source.sheetName,
        range: source.range,
        idColumn: source.idColumn,
        titleColumn: source.titleColumn,
        ownerColumn: source.ownerColumn,
        filterColumn: source.filterColumn,
        filterEquals: source.filterEquals,
        maxRows: source.maxRows,
      },
    });
  }
  if (!source.recipeId || !isSheetsRecipe(source.recipeId)) {
    throw new Error("Invalid Google Sheets connection. Choose the spreadsheet tab again.");
  }
  const request = sheetsReadRequest(source);
  const token = await sheetsAccessToken(repoDir);
  const response = await fetch(request.url, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(request.body),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 429) throw new Error("Google Sheets is busy. Wait a minute and try again.");
  if (!response.ok) throw new Error("Google could not read this tab. Check the link, account access and Sheets API settings.");
  const data = await response.json() as {
    spreadsheetId?: string;
    valueRanges?: { valueRange?: { values?: unknown } }[];
  };
  if (data.spreadsheetId !== source.spreadsheetId || data.valueRanges?.length !== 1 || !data.valueRanges[0]?.valueRange) {
    throw new Error("Google could not find this tab. Open it again and copy the full address.");
  }
  return parseGoogleSheetsRows(source.recipeId, data.valueRanges[0].valueRange.values ?? []);
}
