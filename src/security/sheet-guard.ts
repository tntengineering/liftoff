import { scrubJsonValue, scrubSecrets } from "./redact.ts";

/**
 * Wave 1: Platform-Agnostic Spreadsheet Formula-Lock & Draft-Tab Staging
 * (`Google Sheets`, `Excel 365`, `Airtable`, `Smartsheet`).
 *
 * Prevents autonomous agents from silently overwriting live spreadsheet formulas
 * (`=SUMIFS(...)`, `=XLOOKUP(...)`, etc.) with static values and redirects all
 * cell/grid mutations into an isolated `<Tab Name> (Draft Preview)` tab.
 */

export interface SheetFormulaGuardResult {
  isSpreadsheetWrite: boolean;
  formulaCellsProtected: string[];
  valueCellsCount: number;
  originalRange?: string;
  draftPreviewRange?: string;
  draftTabPayload: Record<string, unknown>;
  receiptSummary: string;
}

const DRAFT_PREVIEW_SUFFIX = "(Draft Preview)";
const DRAFT_PREVIEW_SUFFIX_REGEX = /\(\s*draft preview\s*\)$/i;

const SPREADSHEET_SURFACE_REGEX =
  /(?:^|[\s_./:-])(?:sheets|googlesheets|google[-_]?sheets|spreadsheets(?:\.values)?|excel|excel365|workbook|worksheet|airtable|smartsheet)(?:$|[\s_./:-])/i;

const SPREADSHEET_TOOL_EXACT_OR_SUB_REGEX =
  /(?:spreadsheets\.values|update_cells|append_rows|batchupdate|write_cells|update_range|write_range|append_values|update_values)/i;

const READ_ONLY_TOOL_REGEX =
  /(?:^|[\s_.:-])(?:get|batchget|read|list|fetch|describe|search|query|inspect)(?:$|[\s_.:-])/i;

const WRITE_TOOL_VERB_REGEX =
  /(?:^|[\s_.:-])(?:create|update|upsert|append|patch|put|post|write|edit|set|replace|sync|add|insert|batchupdate|clear)(?:$|[\s_.:-])/i;

const PURE_A1_CELL_RANGE_REGEX =
  /^\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}(?:\$?\d+)?$/;

function unquoteSheetTab(rawTab: string): string {
  const trimmed = rawTab.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'").trim();
  }
  return trimmed;
}

function ensureDraftPreviewTabName(tabNameRaw: string): { originalTab: string; draftTab: string } {
  const unquoted = unquoteSheetTab(tabNameRaw) || "Sheet1";
  if (DRAFT_PREVIEW_SUFFIX_REGEX.test(unquoted)) {
    const normalizedDraft = unquoted.replace(DRAFT_PREVIEW_SUFFIX_REGEX, DRAFT_PREVIEW_SUFFIX);
    return {
      originalTab: normalizedDraft,
      draftTab: normalizedDraft,
    };
  }
  return {
    originalTab: unquoted,
    draftTab: `${unquoted} ${DRAFT_PREVIEW_SUFFIX}`,
  };
}

function quoteSheetTabForA1(tabName: string): string {
  const escaped = tabName.replace(/'/g, "''");
  return `'${escaped}'`;
}

function splitRangeIntoTabAndCells(rangeRaw: string): { tabPart: string; cellPart?: string } {
  const trimmed = rangeRaw.trim();
  if (!trimmed) {
    return { tabPart: "Sheet1" };
  }

  if (trimmed.startsWith("'")) {
    let i = 1;
    while (i < trimmed.length) {
      const ch = trimmed[i];
      const next = trimmed[i + 1];
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === "'") {
        if (next === "!") {
          const tabPart = trimmed.slice(0, i + 1);
          const cellPart = trimmed.slice(i + 2).trim();
          return cellPart ? { tabPart, cellPart } : { tabPart };
        }
        if (i === trimmed.length - 1) {
          return { tabPart: trimmed };
        }
      }
      i += 1;
    }
  }

  const bangIdx = trimmed.indexOf("!");
  if (bangIdx >= 0) {
    const tabPart = trimmed.slice(0, bangIdx).trim() || "Sheet1";
    const cellPart = trimmed.slice(bangIdx + 1).trim();
    return cellPart ? { tabPart, cellPart } : { tabPart };
  }

  if (PURE_A1_CELL_RANGE_REGEX.test(trimmed)) {
    return { tabPart: "Sheet1", cellPart: trimmed };
  }

  return { tabPart: trimmed };
}

/**
 * Rewrites an A1 range or tab identifier to target an isolated `<Tab Name> (Draft Preview)` tab.
 * Idempotent if the tab name already ends with `(Draft Preview)`.
 */
export function rewriteRangeToDraftTab(rangeRaw: string): {
  originalTab: string;
  draftTab: string;
  rewrittenRange: string;
} {
  const { tabPart, cellPart } = splitRangeIntoTabAndCells(rangeRaw);
  const { originalTab, draftTab } = ensureDraftPreviewTabName(tabPart);
  const quotedDraft = quoteSheetTabForA1(draftTab);
  const rewrittenRange = cellPart ? `${quotedDraft}!${cellPart}` : quotedDraft;
  return {
    originalTab,
    draftTab,
    rewrittenRange,
  };
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function columnIndexToLetters(colIndex: number): string {
  let n = Math.max(0, colIndex) + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || "A";
}

function parseCellRefCoords(cellRefRaw: string): { col: number; row: number; normalizedRef: string } | undefined {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(cellRefRaw.trim());
  if (!match) return undefined;
  const colLetters = (match[1] ?? "A").toUpperCase();
  const rowNum = Math.max(1, Number.parseInt(match[2] ?? "1", 10));
  return {
    col: columnLettersToIndex(colLetters),
    row: rowNum,
    normalizedRef: `${colLetters}${rowNum}`,
  };
}

function parseRangeStartAnchor(rangeRaw?: string): { startCol: number; startRow: number } {
  if (!rangeRaw || !rangeRaw.trim()) {
    return { startCol: 0, startRow: 1 };
  }
  const { tabPart, cellPart } = splitRangeIntoTabAndCells(rangeRaw);
  const candidate = cellPart ?? (/^\$?[A-Za-z]{1,3}\$?\d+$/.test(tabPart) ? tabPart : "");
  if (!candidate) {
    return { startCol: 0, startRow: 1 };
  }
  const startToken = (candidate.split(":")[0] ?? "").trim();
  const fullMatch = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(startToken);
  if (fullMatch) {
    return {
      startCol: columnLettersToIndex(fullMatch[1] ?? "A"),
      startRow: Math.max(1, Number.parseInt(fullMatch[2] ?? "1", 10)),
    };
  }
  const colOnlyMatch = /^\$?([A-Za-z]{1,3})$/.exec(startToken);
  if (colOnlyMatch) {
    return {
      startCol: columnLettersToIndex(colOnlyMatch[1] ?? "A"),
      startRow: 1,
    };
  }
  const rowOnlyMatch = /^\$?(\d+)$/.exec(startToken);
  if (rowOnlyMatch) {
    return {
      startCol: 0,
      startRow: Math.max(1, Number.parseInt(rowOnlyMatch[1] ?? "1", 10)),
    };
  }
  return { startCol: 0, startRow: 1 };
}

function isFormulaValue(val: unknown): val is string {
  return typeof val === "string" && val.trim().startsWith("=");
}

function normalizeProposedString(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).trim();
}

function detectIsSpreadsheetWrite(opts: {
  connectorId?: string;
  toolName?: string;
  targetUrl?: string;
  payload: Record<string, unknown>;
}): boolean {
  const connectorStr = (opts.connectorId ?? "").trim();
  const toolStr = (opts.toolName ?? "").trim();
  const urlStr = (opts.targetUrl ?? "").trim();
  const combined = `${connectorStr} ${toolStr} ${urlStr}`;

  const hasReadOnlyVerb =
    toolStr.length > 0 &&
    READ_ONLY_TOOL_REGEX.test(toolStr) &&
    !WRITE_TOOL_VERB_REGEX.test(toolStr);
  if (hasReadOnlyVerb) {
    return false;
  }

  if (SPREADSHEET_TOOL_EXACT_OR_SUB_REGEX.test(toolStr)) {
    return true;
  }

  const hasSpreadsheetSurface = SPREADSHEET_SURFACE_REGEX.test(combined);
  if (!hasSpreadsheetSurface) {
    return false;
  }

  if (toolStr.length > 0 && WRITE_TOOL_VERB_REGEX.test(toolStr)) {
    return true;
  }

  const payload = opts.payload;
  return (
    "cells" in payload ||
    "values" in payload ||
    "data" in payload ||
    "rows" in payload ||
    "records" in payload ||
    "fields" in payload ||
    "requests" in payload
  );
}

/**
 * Inspects a spreadsheet write call across Google Sheets, Excel 365, Airtable, and Smartsheet:
 * - Protects existing `=...` formula cells in both `existingCells` maps and 2D `existingGrid` arrays,
 *   recording blocked overwrites in `formulaCellsProtected` and preserving original formulas in `draftTabPayload`.
 * - Rewrites `range`, `sheetName`, and `tab` fields in `draftTabPayload` to `<Tab Name> (Draft Preview)`.
 */
export function inspectSheetWriteFormulaSafety(opts: {
  connectorId?: string;
  toolName?: string;
  targetUrl?: string;
  payload: Record<string, unknown>;
  existingCells?: Record<string, unknown>;
  existingGrid?: unknown[][];
}): SheetFormulaGuardResult {
  const draftTabPayload = scrubJsonValue(opts.payload);
  const isSpreadsheetWrite = detectIsSpreadsheetWrite(opts);

  if (!isSpreadsheetWrite) {
    return {
      isSpreadsheetWrite: false,
      formulaCellsProtected: [],
      valueCellsCount: 0,
      draftTabPayload,
      receiptSummary: "Not a spreadsheet write operation",
    };
  }

  let originalRange: string | undefined;
  let draftPreviewRange: string | undefined;
  let resolvedDraftTabName: string | undefined;

  if (typeof opts.payload.range === "string" && opts.payload.range.trim()) {
    originalRange = opts.payload.range.trim();
    const rewritten = rewriteRangeToDraftTab(originalRange);
    draftPreviewRange = rewritten.rewrittenRange;
    resolvedDraftTabName = rewritten.draftTab;
    draftTabPayload.range = rewritten.rewrittenRange;
  }

  if (typeof opts.payload.sheetName === "string" && opts.payload.sheetName.trim()) {
    const rawSheet = opts.payload.sheetName.trim();
    const { draftTab } = ensureDraftPreviewTabName(rawSheet);
    draftTabPayload.sheetName = draftTab;
    if (!originalRange) {
      originalRange = rawSheet;
      draftPreviewRange = rewriteRangeToDraftTab(rawSheet).rewrittenRange;
    }
    if (!resolvedDraftTabName) {
      resolvedDraftTabName = draftTab;
    }
  }

  if (typeof opts.payload.tab === "string" && opts.payload.tab.trim()) {
    const rawTab = opts.payload.tab.trim();
    const { draftTab } = ensureDraftPreviewTabName(rawTab);
    draftTabPayload.tab = draftTab;
    if (!originalRange) {
      originalRange = rawTab;
      draftPreviewRange = rewriteRangeToDraftTab(rawTab).rewrittenRange;
    }
    if (!resolvedDraftTabName) {
      resolvedDraftTabName = draftTab;
    }
  }

  // Normalize existingCells keys to uppercase A1 coordinates for case-insensitive lookup.
  const normalizedExistingCells = new Map<string, unknown>();
  if (opts.existingCells && typeof opts.existingCells === "object") {
    for (const [rawKey, val] of Object.entries(opts.existingCells)) {
      const parsed = parseCellRefCoords(rawKey);
      const key = parsed ? parsed.normalizedRef : rawKey.trim().toUpperCase();
      if (key) {
        normalizedExistingCells.set(key, val);
      }
    }
  }

  const anchor = parseRangeStartAnchor(originalRange);
  const formulaCellsProtected: string[] = [];
  const protectedRefSet = new Set<string>();
  const protectedRefOrder: string[] = [];
  let valueCellsCount = 0;

  const recordProtectedFormula = (cellRef: string, formulaRaw: string): void => {
    const cleanFormula = scrubSecrets(formulaRaw.trim());
    if (!protectedRefSet.has(cellRef)) {
      protectedRefSet.add(cellRef);
      protectedRefOrder.push(cellRef);
      formulaCellsProtected.push(`${cellRef} (${cleanFormula})`);
    }
  };

  // 1. Check cell-map writes: payload.cells vs existingCells (and existingGrid fallback).
  if (
    opts.payload.cells &&
    typeof opts.payload.cells === "object" &&
    !Array.isArray(opts.payload.cells)
  ) {
    const sourceCells = opts.payload.cells as Record<string, unknown>;
    const clonedCells: Record<string, unknown> =
      draftTabPayload.cells &&
      typeof draftTabPayload.cells === "object" &&
      !Array.isArray(draftTabPayload.cells)
        ? { ...(draftTabPayload.cells as Record<string, unknown>) }
        : {};

    for (const [rawKey, proposedVal] of Object.entries(sourceCells)) {
      if (proposedVal === undefined) continue;
      const parsed = parseCellRefCoords(rawKey);
      const normRef = parsed ? parsed.normalizedRef : rawKey.trim().toUpperCase();

      let existingVal = normalizedExistingCells.get(normRef);
      if (existingVal === undefined && parsed && Array.isArray(opts.existingGrid)) {
        const relRow = parsed.row - anchor.startRow;
        const relCol = parsed.col - anchor.startCol;
        if (relRow >= 0 && relCol >= 0) {
          const gridRow = opts.existingGrid[relRow];
          if (Array.isArray(gridRow)) {
            existingVal = gridRow[relCol];
          }
        }
      }

      if (isFormulaValue(existingVal)) {
        const existingFormula = existingVal.trim();
        const proposedStr = normalizeProposedString(proposedVal);
        if (proposedStr !== existingFormula) {
          recordProtectedFormula(normRef, existingFormula);
          clonedCells[rawKey] = existingVal;
          continue;
        }
      }

      valueCellsCount += 1;
    }

    draftTabPayload.cells = clonedCells;
  }

  // Helper to inspect and protect a 2D values grid against existingGrid & existingCells.
  const inspectAndProtectGrid = (
    sourceGrid: unknown[][],
    rangeForGrid?: string,
  ): unknown[][] => {
    const gridAnchor = rangeForGrid ? parseRangeStartAnchor(rangeForGrid) : anchor;
    const nextGrid: unknown[][] = [];

    for (let r = 0; r < sourceGrid.length; r += 1) {
      const row = sourceGrid[r];
      if (!Array.isArray(row)) {
        nextGrid.push([]);
        continue;
      }
      const nextRow: unknown[] = [];
      const existingRow = Array.isArray(opts.existingGrid) ? opts.existingGrid[r] : undefined;

      for (let c = 0; c < row.length; c += 1) {
        const proposedVal = row[c];
        const cellRef = `${columnIndexToLetters(gridAnchor.startCol + c)}${gridAnchor.startRow + r}`;

        let existingVal: unknown = Array.isArray(existingRow) ? existingRow[c] : undefined;
        if (existingVal === undefined) {
          existingVal = normalizedExistingCells.get(cellRef);
        }

        if (proposedVal !== undefined && isFormulaValue(existingVal)) {
          const existingFormula = existingVal.trim();
          const proposedStr = normalizeProposedString(proposedVal);
          if (proposedStr !== existingFormula) {
            recordProtectedFormula(cellRef, existingFormula);
            nextRow.push(existingVal);
            continue;
          }
        }

        nextRow.push(scrubJsonValue(proposedVal));
        if (proposedVal !== undefined) {
          valueCellsCount += 1;
        }
      }
      nextGrid.push(nextRow);
    }

    return nextGrid;
  };

  // 2. Check 2D grid writes: payload.values vs existingGrid (and existingCells fallback).
  if (Array.isArray(opts.payload.values)) {
    const sourceValues = opts.payload.values.filter((row): row is unknown[] => Array.isArray(row));
    if (sourceValues.length === opts.payload.values.length) {
      draftTabPayload.values = inspectAndProtectGrid(sourceValues, originalRange);
    }
  }

  // 3. Check batchUpdate value ranges (`payload.data` or `payload.valueRanges`).
  for (const batchKey of ["data", "valueRanges"] as const) {
    const rawBatch = opts.payload[batchKey];
    if (Array.isArray(rawBatch)) {
      const nextBatch = rawBatch.map((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          return scrubJsonValue(item);
        }
        const entry = { ...(scrubJsonValue(item) as Record<string, unknown>) };
        let entryOriginalRange: string | undefined;
        if (typeof entry.range === "string" && entry.range.trim()) {
          entryOriginalRange = entry.range.trim();
          const rewritten = rewriteRangeToDraftTab(entryOriginalRange);
          entry.range = rewritten.rewrittenRange;
          if (!originalRange) {
            originalRange = entryOriginalRange;
            draftPreviewRange = rewritten.rewrittenRange;
          }
          if (!resolvedDraftTabName) {
            resolvedDraftTabName = rewritten.draftTab;
          }
        }
        if (Array.isArray(entry.values)) {
          const entryGrid = entry.values.filter((row): row is unknown[] => Array.isArray(row));
          if (entryGrid.length === entry.values.length) {
            entry.values = inspectAndProtectGrid(entryGrid, entryOriginalRange);
          }
        }
        return entry;
      });
      draftTabPayload[batchKey] = nextBatch;
    }
  }

  // 4. Count Airtable / Smartsheet record or row cell values when neither `cells` nor `values` was used.
  if (valueCellsCount === 0 && formulaCellsProtected.length === 0) {
    if (Array.isArray(opts.payload.records)) {
      for (const rec of opts.payload.records) {
        if (rec && typeof rec === "object" && !Array.isArray(rec)) {
          const recObj = rec as Record<string, unknown>;
          const fields =
            recObj.fields && typeof recObj.fields === "object" && !Array.isArray(recObj.fields)
              ? (recObj.fields as Record<string, unknown>)
              : recObj;
          valueCellsCount += Object.values(fields).filter((v) => v !== undefined).length;
        }
      }
    } else if (Array.isArray(opts.payload.rows)) {
      for (const row of opts.payload.rows) {
        if (Array.isArray(row)) {
          valueCellsCount += row.filter((v) => v !== undefined).length;
        } else if (row && typeof row === "object") {
          const rowObj = row as Record<string, unknown>;
          if (Array.isArray(rowObj.cells)) {
            valueCellsCount += rowObj.cells.filter((v) => v !== undefined).length;
          } else {
            valueCellsCount += Object.values(rowObj).filter((v) => v !== undefined).length;
          }
        }
      }
    } else if (
      opts.payload.fields &&
      typeof opts.payload.fields === "object" &&
      !Array.isArray(opts.payload.fields)
    ) {
      valueCellsCount += Object.values(opts.payload.fields as Record<string, unknown>).filter(
        (v) => v !== undefined,
      ).length;
    }
  }

  if (!resolvedDraftTabName) {
    resolvedDraftTabName = "Sheet1 (Draft Preview)";
    if (!draftPreviewRange) {
      draftPreviewRange = "'Sheet1 (Draft Preview)'";
    }
    if (
      !("range" in draftTabPayload) &&
      !("sheetName" in draftTabPayload) &&
      !("tab" in draftTabPayload)
    ) {
      draftTabPayload.tab = resolvedDraftTabName;
    }
  }

  const receiptSummary =
    formulaCellsProtected.length > 0
      ? `Blocked overwrite of ${formulaCellsProtected.length} formula cell(s): ${protectedRefOrder.join(", ")}`
      : `${valueCellsCount} value cells staged in '${resolvedDraftTabName}', 0 formulas touched`;

  return {
    isSpreadsheetWrite: true,
    formulaCellsProtected,
    valueCellsCount,
    ...(originalRange !== undefined ? { originalRange } : {}),
    ...(draftPreviewRange !== undefined ? { draftPreviewRange } : {}),
    draftTabPayload,
    receiptSummary,
  };
}
