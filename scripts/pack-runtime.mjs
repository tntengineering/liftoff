import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const platform = process.platform + "-" + process.arch;
const [archive, go, rust, destination] = process.argv.slice(2);
assert.ok(archive && go && rust && destination, "Expected the verified npm archive, Go and Rust executables and output folder");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const staging = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-release-"));
const name = "liftoff-" + version + "-" + platform;
const install = path.join(staging, name);
const bin = path.join(install, "bin");
const engine = path.join(install, "engine");
const scripts = path.join(import.meta.dirname, "distribution");
const node = fs.realpathSync(process.execPath);
const prefix = path.dirname(path.dirname(node));
const sha256 = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const executable = (source, target) => {
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o755);
};

try {
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(engine, "bin"), { recursive: true });
  execFileSync("tar", ["-xzf", path.resolve(archive), "-C", engine]);
  const pkg = JSON.parse(fs.readFileSync(path.join(engine, "package/package.json"), "utf8"));
  assert.equal(pkg.version, version);
  assert.equal(pkg.name, "@tntgrowth/liftoff");
  assert.ok(fs.existsSync(path.join(engine, "package/dist/cli.js")), "Build the release before packaging.");
  executable(node, path.join(engine, "bin/node"));
  const license = path.join(prefix, "LICENSE");
  const licenseFile = fs.existsSync(license) ? license : path.join(path.dirname(archive), "NODE-LICENSE");
  assert.match(fs.readFileSync(licenseFile, "utf8"), /Node\.js/);
  fs.copyFileSync(licenseFile, path.join(engine, "NODE-LICENSE"));
  fs.copyFileSync(path.join(scripts, "launch.mjs"), path.join(engine, "launch.mjs"));
  fs.writeFileSync(path.join(bin, "liftoff"),
    fs.readFileSync(path.join(scripts, "liftoff"), "utf8").replace("@LIFTOFF_VERSION@", version), { mode: 0o755 });
  executable(path.join(scripts, "liftoff-python"), path.join(bin, "liftoff-python"));
  executable(go, path.join(bin, "liftoff-go"));
  executable(rust, path.join(bin, "liftoff-rust"));
  const manifest = { version, commit, platform, node: process.version, packageSha256: sha256(archive) };
  fs.writeFileSync(path.join(install, "release.json"), JSON.stringify(manifest, null, 2) + "\n");
  fs.copyFileSync(path.join(root, "docs/RUNTIME_CERTIFICATION.md"), path.join(install, "README.md"));
  fs.mkdirSync(destination, { recursive: true });
  const file = path.resolve(destination, name + ".tar.gz");
  execFileSync("tar", ["-czf", file, "-C", staging, name], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  fs.writeFileSync(file + ".sha256", sha256(file) + "  " + path.basename(file) + "\n");
  console.log(file);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
