import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// The JavaScript inside HTML template strings is invisible to Biome's noVar rule.
for (const file of readdirSync("src", { recursive: true })) {
  if (!file.endsWith(".ts")) continue;
  const path = join("src", file);
  const source = readFileSync(path, "utf8");
  for (const script of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const declaration = /\bvar\s+(?=\p{ID_Start}|[$_{]|\[)/u.exec(script[1]);
    if (!declaration) continue;
    const line = source.slice(0, script.index + script[0].indexOf(">") + 1 + declaration.index).split("\n").length;
    console.error(path + ":" + line + " Use const or let in inline scripts.");
    process.exitCode = 1;
  }
}
