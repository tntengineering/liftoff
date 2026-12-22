import fs from "node:fs";
import path from "node:path";

const [runtime, version, ...args] = process.argv.slice(2);
const root = import.meta.dirname;
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package/package.json"), "utf8"));
const targets = ["node", "python", "go", "rust"];
if (pkg.name !== "@tntgrowth/liftoff" || pkg.version !== version || !targets.includes(runtime)) {
  throw new Error("LiftOff components do not match. Reinstall the complete archive.");
}

process.env.PATH = [path.join(root, "bin"), process.env.PATH].filter(Boolean).join(path.delimiter);
const entry = new URL("./package/dist/cli.js", import.meta.url);
if (!fs.existsSync(entry)) throw new Error("Missing LiftOff engine. Reinstall the complete archive.");
const { main } = await import(entry.href);
process.argv = [process.execPath, path.join(root, "package/dist/cli.js"), ...args];
try {
  await main({ runtime, version });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
