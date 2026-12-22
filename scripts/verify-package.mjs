import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { recipes, verifySetup } from "./verify-setup.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const { values } = parseArgs({ options: {
  "source-only": { type: "boolean" },
  output: { type: "string" },
  published: { type: "string" },
  "check-latest": { type: "boolean" },
  tag: { type: "string", default: "latest" },
} });
const sourceOnly = values["source-only"];
assert.ok(!(sourceOnly && values.output), "Source-only checks cannot produce a release archive");
const checkLatest = values["check-latest"];
if (checkLatest && (values.published || values.tag !== "latest")) {
  throw new Error("Use one registry check at a time");
}
const registryCheck = Boolean(values.published || checkLatest);
if (registryCheck && (sourceOnly || values.output)) {
  throw new Error("Check the published archive separately");
}

async function archiveIntegrity(file) {
  const digest = await crypto.subtle.digest("SHA-512", fs.readFileSync(file));
  return "sha512-" + Buffer.from(digest).toString("base64");
}

function verifyBlueprints(run, tmp, options) {
  const { blueprints } = JSON.parse(run(options, "blueprint", "list", "--json"));
  assert.ok(blueprints.length >= 5, "Missing curated blueprints");
  for (const blueprint of blueprints) {
    const { id, agents } = blueprint;
    const [primary, ...planned] = agents;
    const file = path.join(root, "website", "public", "blueprints", id + ".liftoff.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), blueprint, id + " download differs from the CLI");
    const expected = run(options, "resolve-schedule", "--schedule", primary.schedule, "--timezone", primary.timezone ?? "America/New_York").trim();
    if (id === "inbound-call-and-revops-desk" && primary.schedule !== "every 15 minutes") {
      throw new Error("The inbound lead plan must run every 15 minutes.");
    }
    for (const source of [id, file]) {
      const cwd = fs.mkdtempSync(path.join(tmp, "import-"));
      const result = JSON.parse(run(options, "blueprint", "import", source, "--dir", cwd, "--json"));
      assert.equal(result.configuredAgent, primary.slug);
      assert.deepEqual(result.plannedAgents, planned.map(agent => agent.slug));
      assert.equal(result.hostingStarted, false);
      const saved = JSON.parse(fs.readFileSync(path.join(cwd, "agent", "blueprint.manifest.json"), "utf8"));
      assert.equal(saved.blueprintId, id);
      assert.deepEqual(saved.agents, agents);
      const preview = JSON.parse(run({ ...options, cwd }, "preview", "--sample", "--json"));
      assert.equal(preview.dataSource, "sample_preview");
      assert.ok(preview.itemsChecked > 0, source);
      assert.equal(preview.scheduleSummary, primary.schedule);
      const env = { ...options.env, AGENT_PAUSED: "true", STORAGE_BACKEND: "none" };
      const daemon = JSON.parse(run({ cwd, env }, "daemon", "--once", "--json"));
      assert.equal(daemon.slug, primary.slug);
      assert.equal(daemon.onCalendar, expected, source);
      assert.equal(daemon.scheduleWarning, undefined, source);
    }
    console.log("Blueprint import, sample preview and paused timer passed by ID and file for " + id);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-package-"));
try {
  const home = path.join(tmp, "home");
  const workspace = path.join(tmp, "workspace");
  const bin = path.join(tmp, "bin");
  for (const directory of [home, workspace, bin]) fs.mkdirSync(directory);
  // Hide account CLIs and credentials from setup's automatic sign-in checks.
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const env = { HOME: home, PATH: bin, TMPDIR: tmp, CI: "true", NO_OPEN_BROWSER: "1" };
  const npmOptions = {
    env: { ...env, PATH: process.env.PATH, npm_config_cache: path.join(tmp, "cache") },
    encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 60000,
  };
  const packArgs = ["pack", "--ignore-scripts", "--json", "--pack-destination", tmp];
  if (registryCheck) {
    packArgs.push(manifest.name + "@" + values.tag, "--prefer-online", "--fetch-retries=0",
      "--fetch-timeout=20000", "--registry=https://registry.npmjs.org");
  } else {
    packArgs.push("--offline");
  }
  const report = JSON.parse(execFileSync("npm", packArgs, { ...npmOptions, cwd: root }));
  const [pack] = Object.values(report);
  assert.equal(pack.name, manifest.name);
  if (!checkLatest && pack.version !== manifest.version) {
    throw new Error(`Expected ${manifest.version} but npm returned ${pack.version}`);
  }
  const files = new Set(pack.files.map(file => file.path));
  for (const name of ["bin/liftoff.mjs", "agent.config.env.example", "agent/connectors.json", "agent/RUBRIC.md"]) {
    assert.ok(files.has(name), "Missing from archive: " + name);
  }
  for (const name of files) {
    assert.doesNotMatch(name, /(^|\/)(\.agent-data|\.env|\.secrets\.env|agent\.config\.env|secrets\.vault\.enc|agent\.db)(\/|$)/);
  }
  const archive = path.join(tmp, pack.filename);
  if (values.published) {
    const expected = await archiveIntegrity(values.published);
    if (pack.integrity !== expected || await archiveIntegrity(archive) !== expected) {
      throw new Error("Registry archive differs from the file sent to npm");
    }
  }
  let command;
  let args = [];
  if (sourceOnly) {
    console.warn("SOURCE ONLY. Checking extracted TypeScript outside node_modules. Installed bin and dist are unverified.");
    execFileSync("tar", ["-xzf", archive, "-C", tmp]);
    command = process.execPath;
    args = ["--experimental-strip-types", path.join(tmp, "package", "src", "cli.ts")];
  } else {
    assert.ok(files.has("dist/cli.js"), "Missing dist/cli.js in npm archive. Release verification requires a CI build.");
    const install = path.join(tmp, "install");
    fs.mkdirSync(install);
    fs.writeFileSync(path.join(install, "package.json"), '{"private":true}');
    execFileSync("npm", [
      "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--no-save", archive,
    ], { ...npmOptions, cwd: install });
    command = path.join(install, "node_modules", ".bin", "liftoff");
    const entry = path.join(install, "node_modules", manifest.name, "bin/liftoff.mjs");
    assert.equal(fs.realpathSync(command), fs.realpathSync(entry));
  }
  const options = { cwd: workspace, env };
  const run = (context, ...params) => execFileSync(command, [...args, ...params], {
    ...context, timeout: 15000, encoding: "utf8",
  });
  if (run(options, "--version").trim() !== "liftoff " + pack.version) {
    throw new Error("The installed CLI version differs from " + pack.version);
  }
  for (const recipe of recipes) {
    const preview = JSON.parse(run(options, "preview", recipe, "--sample", "--json"));
    assert.equal(preview.recipeId, recipe);
    assert.equal(preview.dataSource, "sample_preview");
    assert.ok(preview.itemsChecked > 0 && preview.findings.length === preview.itemsChecked, recipe);
    assert.deepEqual(fs.readdirSync(workspace), [], "Sample preview wrote to the empty workspace");
    console.log("Sample preview passed for " + recipe);
  }
  verifyBlueprints(run, tmp, options);
  await verifySetup(command, args, options, checkLatest && !files.has("dist/onboarding/offboard.js"));
  if (values.output) fs.copyFileSync(archive, values.output, fs.constants.COPYFILE_EXCL);
  if (!sourceOnly) console.log("Verified installed npm package " + pack.id + " " + pack.integrity);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
