import fs from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  write: { type: "string" },
  next: { type: "boolean" },
} });
const root = new URL("../", import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), "utf8").replaceAll("\r\n", "\n");
const manifest = JSON.parse(read("package.json"));
const pattern = /^(\d+\.\d+\.)(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/;
const version = values.write ?? manifest.version;
const parts = typeof version === "string" && pattern.exec(version);
if (!parts) throw new Error("Expected a release version such as 1.2.3 or 1.2.3-beta.4.");
if (values.next) {
  if (values.write) throw new Error("Resolve a version before writing it.");
  const raw = JSON.parse(fs.readFileSync(0, "utf8"));
  const published = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(published) || !published.every(v => typeof v === "string")) throw new Error("Cannot read npm versions.");
  const prefix = parts[3] ? parts[1] + parts[2] + "-" + parts[3] + "." : parts[1];
  let next = Number(parts[4] ?? parts[2]);
  for (const existing of published) {
    const suffix = existing.slice(prefix.length);
    if (existing.startsWith(prefix) && /^\d+$/.test(suffix)) next = Math.max(next, Number(suffix) + 1);
  }
  console.log(prefix + next);
} else {
  const python = version.replace("-alpha.", "a").replace("-beta.", "b").replace("-rc.", "rc");
  const updates = new Map();
  function prepare(file, content) {
    if (content !== read(file)) updates.set(file, content);
  }
  function update(file, key, value) {
    const content = read(file);
    const expression = new RegExp('^' + key + ' = "[^"]+"$', "gm");
    if (content.match(expression)?.length !== 1) throw new Error("Missing or duplicate " + key + " in " + file);
    prepare(file, content.replace(expression, key + ' = "' + value + '"'));
  }
  const lock = JSON.parse(read("package-lock.json"));
  manifest.version = version;
  lock.version = version;
  lock.packages[""].version = version;
  prepare("package.json", JSON.stringify(manifest, null, 2) + "\n");
  prepare("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
  update("pyproject.toml", "version", python);
  update("Cargo.toml", "version", version);
  update("cmd/liftoff/main.go", "const releaseVersion", version);
  update("python/liftoff_runtime/cli.py", "RELEASE_VERSION", version);
  if (values.write) {
    for (const [file, content] of updates) fs.writeFileSync(new URL(file, root), content);
  } else if (updates.size) {
    throw new Error("Release version mismatch in " + [...updates.keys()].join(", ") + ". Run node scripts/release-version.mjs --write " + version);
  }
  console.log(version);
}
