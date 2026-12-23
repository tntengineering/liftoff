import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseEnvFileContent } from "../config.ts";
import { withSingleWriterLock } from "../storage/db.ts";
import { verifyGcpRunner } from "./fleet.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const registry = "https://registry.npmjs.org";
const packageName = "@tntgrowth/liftoff";
const exact = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[a-zA-Z0-9][a-zA-Z0-9.-]{0,62})?$/;

function folder() {
  const scope = /^\/opt\/[\w.-]+\/$/.test(root) ? root : fs.realpathSync(process.cwd());
  const key = createHash("sha256").update(scope).digest("hex");
  return path.join(os.homedir(), ".liftoff", "engines", key);
}

interface Selection {
  active: string | null;
  previous?: string | null;
}

function selection(dir: string): Selection {
  const state = path.join(dir, "current.json");
  if (!fs.existsSync(state)) return { active: null };
  const data: unknown = JSON.parse(fs.readFileSync(state, "utf8"));
  const valid = (version: unknown): version is string | null =>
    version === null || (typeof version === "string" && exact.test(version));
  if (data && typeof data === "object" && "active" in data && valid(data.active) &&
      "previous" in data && valid(data.previous)) return { active: data.active, previous: data.previous };
  throw new Error("Cannot read the selected LiftOff release. Check " + state);
}

function cli(dir: string) {
  return path.join(dir, "dist", "cli.js");
}

export function activeEngine() {
  if (root.startsWith(path.join(os.homedir(), ".liftoff", "engines") + path.sep)) return;
  const dir = folder();
  const { active } = selection(dir);
  if (!active) return;
  const file = cli(path.join(dir, active));
  if (!fs.existsSync(file) || fs.realpathSync(file) !== path.join(fs.realpathSync(dir), active, "dist", "cli.js")) {
    throw new Error("Engine unavailable. Run liftoff upgrade rollback in the agent folder.");
  }
  return { url: pathToFileURL(file).href, version: active };
}

function versionOf(base: string) {
  const pkg: unknown = JSON.parse(fs.readFileSync(path.join(base, "package.json"), "utf8"));
  if (!pkg || typeof pkg !== "object" || !("name" in pkg) || pkg.name !== packageName ||
      !("version" in pkg) || typeof pkg.version !== "string" || !exact.test(pkg.version)) {
    throw new Error("Unexpected LiftOff package. No release was selected.");
  }
  return pkg.version;
}

async function get(url: string, limit: number) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("npm returned " + response.status + ". Check the release version and network.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error("Release exceeds the download limit.");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function release(requested = "latest") {
  const data: unknown = JSON.parse((await get(registry + "/@tntgrowth%2fliftoff/" + requested, 2_000_000)).toString());
  if (!data || typeof data !== "object" || !("name" in data) || data.name !== packageName ||
      !("version" in data) || typeof data.version !== "string" || !exact.test(data.version) ||
      (requested !== "latest" && data.version !== requested) || !("dist" in data) ||
      !data.dist || typeof data.dist !== "object" || !("integrity" in data.dist) ||
      typeof data.dist.integrity !== "string" || !data.dist.integrity.startsWith("sha512-") ||
      !("tarball" in data.dist) || typeof data.dist.tarball !== "string" ||
      data.dist.tarball !== registry + "/" + packageName + "/-/liftoff-" + data.version + ".tgz") {
    throw new Error("Could not verify the requested LiftOff release on npm.");
  }
  return { version: data.version, integrity: data.dist.integrity, url: data.dist.tarball };
}

function checkEngine(base: string, version: string, home: string) {
  if (versionOf(base) !== version || fs.realpathSync(cli(base)) !== cli(fs.realpathSync(base))) {
    throw new Error("Unexpected engine files. No change made.");
  }
  const run = (...args: string[]) => execFileSync(process.execPath, [cli(base), ...args], {
    cwd: home, env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    timeout: 30_000, encoding: "utf8", stdio: "pipe",
  }).trim();
  if (run("--version") !== "liftoff " + version) throw new Error("Engine version check failed.");
  const result: unknown = JSON.parse(run("capabilities", "--json"));
  if (!result || typeof result !== "object" || !("capabilities" in result) || !result.capabilities ||
      typeof result.capabilities !== "object" || !("pipeline" in result.capabilities) || result.capabilities.pipeline !== "native") {
    throw new Error("The release does not support the required pipeline.");
  }
}

async function switchEngine(dir: string, requested?: string) {
  const lock = fs.mkdtempSync(path.join(dir, "switch-"));
  try {
    const state = selection(dir);
    const target = requested ?? state.previous;
    if (target === undefined) throw new Error("No earlier engine saved for this agent.");
    if (target === state.active) throw new Error("This release is already selected.");
    if (target !== null) {
      const destination = path.join(dir, target);
      if (requested && !fs.existsSync(destination)) {
        const pkg = await release(requested);
        const bytes = await get(pkg.url, 64 * 1024 * 1024);
        if ("sha512-" + createHash("sha512").update(bytes).digest("base64") !== pkg.integrity) {
          throw new Error("Package integrity check failed. The active engine is unchanged.");
        }
        const archive = path.join(lock, "release.tgz");
        const stage = path.join(lock, "package");
        fs.writeFileSync(archive, bytes, { mode: 0o600 });
        fs.mkdirSync(stage, { mode: 0o700 });
        execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", stage], { timeout: 60_000, stdio: "pipe" });
        checkEngine(stage, target, lock);
        fs.renameSync(stage, destination);
      } else {
        if (!fs.lstatSync(destination).isDirectory()) throw new Error("The saved release is unavailable.");
        checkEngine(destination, target, lock);
      }
    }
    const temp = path.join(lock, randomUUID());
    fs.writeFileSync(temp, JSON.stringify({ active: target, previous: state.active }), { mode: 0o600 });
    fs.renameSync(temp, path.join(dir, "current.json"));
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function remote(action: string, requested: string | undefined, json: boolean) {
  const env = parseEnvFileContent(fs.readFileSync("agent.config.env", "utf8"));
  const slug = env.AGENT_SLUG ?? "";
  const name = /^[a-zA-Z0-9][\w.-]{0,127}$/;
  if (!name.test(slug)) throw new Error("Save an agent slug before choosing a managed server.");
  const args = [action, requested, json && "--json"].filter(Boolean).join(" ");
  const command = "sudo -n -H -u agent /usr/bin/node /opt/" + slug + "/dist/cli.js upgrade " + args;
  const host = env.DEPLOY_SSH_HOST;
  const opts = { encoding: "utf8", timeout: 200_000, stdio: "pipe" } satisfies ExecFileSyncOptionsWithStringEncoding;
  if (host && /^(?:[\w.][\w.-]*@)?[\w][\w.-]*$/.test(host)) {
    return execFileSync("ssh", ["-o", "BatchMode=yes", host, command], opts);
  }
  const { GCP_PROJECT_ID: project, GCP_ZONE: zone, GCE_INSTANCE_NAME: instance } = env;
  if (!host && project && zone && instance && [project, zone, instance].every(value => name.test(value))) {
    if (!verifyGcpRunner(instance, project, zone)) throw new Error("Could not confirm this VM’s runner account.");
    return execFileSync("gcloud", ["compute", "ssh", instance, "--project", project, "--zone", zone,
      "--quiet", "--command", command], opts);
  }
  throw new Error("Save the SSH host or the exact GCP project, zone and VM name in agent.config.env.");
}

export async function manageEngine(args: string[]) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true,
    options: { vm: { type: "boolean" }, json: { type: "boolean" } } });
  const [action = "plan", requested] = positionals;
  if (!["plan", "status", "apply", "rollback"].includes(action) || positionals.length > 2 ||
      (action === "apply" && !requested) || (requested !== undefined && (!["apply", "plan"].includes(action) || !exact.test(requested)))) {
    throw new Error("Use liftoff upgrade plan [VERSION], apply VERSION, status or rollback. Add --vm for a managed server.");
  }
  if (values.vm) {
    process.stdout.write(remote(action, requested, Boolean(values.json)));
    return;
  }
  const dir = folder();
  const bundled = versionOf(root);
  const target = action === "plan" ? (await release(requested)).version : undefined;
  const switched = action === "apply" || action === "rollback";
  if (switched) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const result = await withSingleWriterLock(dir, () => switchEngine(dir, requested), { lockFileName: "switch.lock" });
    if (!result.executed) throw new Error("An engine switch is already in progress. Check status after it finishes.");
  }
  const state = selection(dir);
  const active = state.active ?? bundled;
  const previous = state.previous === null ? bundled : state.previous;
  const onVm = /^\/opt\/[\w.-]+\/$/.test(root) ? " --vm" : "";
  const next = target ? target === active ? "That version is already active." :
    "To switch, run liftoff upgrade apply " + target + onVm : previous ?
    "To switch back, run liftoff upgrade rollback" + onVm : "Check for an update with liftoff upgrade plan" + onVm;
  console.log(values.json ? JSON.stringify({ active, previous, bundled, target, switched, next }) : [
    "Active engine " + active + (state.active ? " (selected)" : " (bundled)"),
    target ? "Requested release " + target : "", previous ? "Previous engine " + previous : "",
    switched ? "New runs will use this version. Restart long-running processes. Agent data stays in place." : "", next,
  ].filter(Boolean).join("\n"));
}
