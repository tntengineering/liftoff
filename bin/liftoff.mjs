#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distEntry = path.join(rootDir, "dist", "cli.js");
const srcEntry = path.join(rootDir, "src", "cli.ts");

const args = fs.existsSync(distEntry)
  ? [distEntry, ...process.argv.slice(2)]
  : ["--experimental-strip-types", srcEntry, ...process.argv.slice(2)];

const res = spawnSync(process.execPath, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
