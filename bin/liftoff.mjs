#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const userArgs = process.argv.slice(2);

const [nodeMajor = 0, nodeMinor = 0] = process.versions.node
  .split(".")
  .map((part) => Number.parseInt(part, 10) || 0);
const nodeSupported = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 13);

if (!nodeSupported) {
  const firstCmd = (userArgs[0] || "").toLowerCase();
  const nodeOnlyCommands = new Set(["serve", "setup", "mcp", "start"]);
  const pyPkgDir = path.join(rootDir, "python");
  const pyCliFile = path.join(pyPkgDir, "liftoff_runtime", "cli.py");

  if (
    process.env.LIFTOFF_AUTO_FALLBACK !== "0" &&
    !nodeOnlyCommands.has(firstCmd) &&
    fs.existsSync(pyCliFile)
  ) {
    const pyCheck = spawnSync(
      "python3",
      ["-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"],
      { stdio: "ignore" },
    );
    if (pyCheck.status === 0) {
      process.stderr.write(
        `[liftoff] Node ${process.version} < v22.13.0; delegating to built-in Python runtime (zero deps).\n`,
      );
      const pyEnv = {
        ...process.env,
        PYTHONPATH: process.env.PYTHONPATH
          ? `${pyPkgDir}${path.delimiter}${process.env.PYTHONPATH}`
          : pyPkgDir,
      };
      const pyRes = spawnSync("python3", ["-m", "liftoff_runtime.cli", ...userArgs], {
        stdio: "inherit",
        env: pyEnv,
      });
      process.exit(pyRes.status ?? 1);
    }
  }

  process.stderr.write(
    [
      `LiftOff Node runtime requires Node.js >= 22.13.0 (detected ${process.version}) for built-in node:sqlite.`,
      `Upgrade Node in one command:`,
      `  nvm install 22 && nvm use 22`,
      `Or run LiftOff on Python, Go, or Rust without upgrading Node:`,
      `  curl -fsSL https://tntengineering.github.io/liftoff/install.sh | bash`,
    ].join("\n") + "\n",
  );
  process.exit(1);
}

const distEntry = path.join(rootDir, "dist", "cli.js");
const srcEntry = path.join(rootDir, "src", "cli.ts");

if (fs.existsSync(distEntry)) {
  try {
    const mod = await import(pathToFileURL(distEntry).href);
    if (typeof mod.main === "function") {
      await mod.main();
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
} else {
  const res = spawnSync(
    process.execPath,
    ["--experimental-strip-types", srcEntry, ...userArgs],
    { stdio: "inherit" },
  );
  process.exit(res.status ?? 1);
}
