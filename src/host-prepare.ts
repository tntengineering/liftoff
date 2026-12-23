import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isUtf8 } from "node:buffer";

export const maxInputBytes = 8 * 1024 * 1024;
export const maxInputs = 32;

export function isInputName(name: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}\.(?:json|jsonl|csv|txt)$/.test(name);
}

function checkProgram(file: string) {
  if (!path.isAbsolute(file) || path.normalize(file) !== file || fs.realpathSync(file) !== file) {
    throw new Error("Use an absolute pre-run program path without symlinks");
  }
  for (let current = file; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if ((stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
        (stat.mode & 0o022 && !(stat.isDirectory() && stat.uid === 0 && stat.mode & 0o1000)) ||
        (current === file ? !stat.isFile() : !stat.isDirectory())) {
      throw new Error("Check pre-run program ownership and permissions");
    }
    if (path.dirname(current) === current) break;
  }
  fs.accessSync(file, fs.constants.X_OK);
}

function stopProcessGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
}

async function execute(program: string, home: string, output: string) {
  const child = spawn(program, [], {
    cwd: home, detached: true, stdio: "ignore",
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home, TMPDIR: home, LIFTOFF_OUTPUT_DIR: output,
      CREDENTIALS_DIRECTORY: process.env.CREDENTIALS_DIRECTORY,
    },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Pre-run timed out")), 60_000);
      child.once("error", () => {
        clearTimeout(timer);
        reject(new Error("Could not start pre-run program"));
      });
      child.once("exit", code => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error("Pre-run program failed"));
      });
    });
  } finally {
    if (child.pid) stopProcessGroup(child.pid);
  }
}

export async function prepareInputs(program: string) {
  checkProgram(program);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-"));
  const output = path.join(home, "outputs");
  try {
    fs.mkdirSync(output, { mode: 0o700 });
    await execute(program, home, output);
    if (!fs.lstatSync(output).isDirectory()) throw new Error("Invalid pre-run output directory");
    const names = fs.readdirSync(output);
    if (!names.length || names.length > maxInputs) throw new Error("Invalid pre-run output count");
    let bytes = 0;
    return names.sort().map(name => {
      const file = path.join(output, name);
      const stat = fs.lstatSync(file);
      bytes += stat.size;
      if (!isInputName(name) || !stat.isFile() || stat.nlink !== 1 || !stat.size || bytes > maxInputBytes) {
        throw new Error("Invalid pre-run output");
      }
      const data = fs.readFileSync(file);
      if (!isUtf8(data) || data.includes(0)) throw new Error("Expected UTF-8 pre-run output");
      return { name, data: data.toString("base64") };
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
