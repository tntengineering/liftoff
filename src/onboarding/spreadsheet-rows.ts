import { createHash } from "node:crypto";
import type { RawSignalItem } from "../agent/collector.ts";
import { scrubSecrets } from "../security/redact.ts";
import { parseBudgetPair } from "./recipe-evaluation.ts";

export function parseSpreadsheetRows(recipeId: string, input: string): RawSignalItem[] {
  if (recipeId !== "ad-spend-guard" && recipeId !== "call-lead-scorer") {
    throw new Error("Choose campaign spend or lead follow-up to paste spreadsheet rows.");
  }
  const rows = input.split(/\r\n?|\n/).filter((line) => line.trim());
  if (!rows.length || rows.length > 100 || input.length > 20000) {
    throw new Error("Paste 1 to 100 rows, up to 20,000 characters.");
  }
  const updatedAt = new Date().toISOString();
  const seen = new Set<string>();
  return rows.map((line, index) => {
    const fields = line.split("\t").map((s) => scrubSecrets(s.trim()));
    const [title, details, budget] = fields;
    const compare = recipeId === "ad-spend-guard" && fields.length === 3;
    if ((!compare && fields.length !== 2) || !title || !details || title.length > 200) {
      const format = recipeId === "ad-spend-guard"
        ? "a campaign name, spend and budget, or two cells with a campaign name and notes"
        : "two cells with a short name and call notes";
      throw new Error(`Row ${index + 1} needs ${format}.`);
    }
    if (compare && !parseBudgetPair(details, budget!)) {
      throw new Error(`Row ${index + 1} needs nonnegative spend and budget amounts in the same currency. Use a decimal point and up to two decimal places.`);
    }
    const text = compare ? `spent ${details} budget ${budget}` : details;
    const id = createHash("sha256").update(JSON.stringify([recipeId, title, text])).digest("hex").slice(0, 24);
    if (seen.has(id)) throw new Error(`Row ${index + 1} repeats an earlier row. Remove the duplicate and try again.`);
    seen.add(id);
    return {
      id, title, updatedAt, status: "imported", source: "spreadsheet",
      evidence: [{ id: `ev-row-${id}`, timestamp: updatedAt, author: "spreadsheet", text }],
    };
  });
}
