import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { connectorsConfigPath } from "../agent/connectors.ts";
import { parseSpreadsheetRows } from "./spreadsheet-rows.ts";
import { parseEnvFileContent } from "../config.ts";
import { applyStarterRecipe, getStarterRecipe } from "./recipes.ts";

export { parseSpreadsheetRows };

export function isSpreadsheetRecipe(cfg: Record<string, string>, recipeId: string): boolean {
  return cfg.ACTIVE_RECIPE_ID === recipeId && cfg.AGENT_SIGNALS_FILE === ".agent-data/imported-signals.json";
}

export function applySpreadsheetRecipe(repoDir: string, recipeId: string, input: string, replace: boolean, refreshOnly = false) {
  const rows = parseSpreadsheetRows(recipeId, input);
  const sourceFile = ".agent-data/imported-signals.json";
  const target = path.join(repoDir, sourceFile);
  if (!replace && fs.existsSync(target)) throw new Error("Confirm replacement of the saved spreadsheet first.");
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const staged = `${target}.${randomUUID()}.tmp`;
  const originals = new Map<string, Buffer | undefined>();
  try {
    fs.writeFileSync(staged, JSON.stringify(rows), { flag: "wx", mode: 0o600 });
    const configPath = path.join(repoDir, "agent.config.env");
    const existing = fs.existsSync(configPath) ? parseEnvFileContent(fs.readFileSync(configPath, "utf8")) : {};
    const refresh = replace && isSpreadsheetRecipe(existing, recipeId);
    if (refreshOnly && !refresh) throw new Error("The saved data source has changed. Reload setup and check the current settings.");
    if (!refresh) {
      for (const file of [configPath, path.join(repoDir, "agent", "RUBRIC.md"), connectorsConfigPath(repoDir), path.join(repoDir, "agent", "sample-signals.json")]) {
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        if (stat && !stat.isFile()) throw new Error("Import requires regular files for settings, rules, connectors and examples.");
        originals.set(file, stat ? fs.readFileSync(file) : undefined);
      }
    }
    const applied = refresh
      ? { recipe: getStarterRecipe(recipeId), configPath }
      : applyStarterRecipe(repoDir, recipeId, { replace, sourceFile });
    fs.renameSync(staged, target);
    return applied;
  } catch (error) {
    const failures: unknown[] = [];
    for (const [file, original] of originals) {
      try {
        if (!original) fs.rmSync(file, { force: true });
        else if (!fs.readFileSync(file).equals(original)) fs.writeFileSync(file, original);
      } catch (restoreError) {
        failures.push(restoreError);
      }
    }
    if (failures.length) {
      throw new AggregateError([error, ...failures], "Import failed and some settings could not be restored. Check your folder permissions and review settings before running.");
    }
    throw error;
  } finally {
    fs.rmSync(staged, { force: true });
  }
}
