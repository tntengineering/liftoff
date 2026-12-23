import fs from "node:fs";
import path from "node:path";
import { isInputName, maxInputBytes, maxInputs } from "../host-prepare.ts";
import { scrubSecrets } from "../security/redact.ts";
import { requestHost } from "../storage/host.ts";

export async function receiveInputs(socket: string, runDir: string) {
  const response = await requestHost(socket, "prepare");
  const files: unknown = JSON.parse(response?.body.toString() ?? "null");
  if (!Array.isArray(files) || !files.length || files.length > maxInputs) {
    throw new Error("Missing or invalid pre-run inputs");
  }
  const dir = fs.mkdtempSync(path.join(runDir, "inputs-"));
  let bytes = 0;
  try {
    for (const entry of files) {
      if (!entry || typeof entry.name !== "string" || !isInputName(entry.name) || typeof entry.data !== "string") {
        throw new Error("Invalid pre-run file");
      }
      const data = Buffer.from(entry.data, "base64");
      bytes += data.length;
      if (!data.length || bytes > maxInputBytes) throw new Error("Invalid pre-run file size");
      fs.writeFileSync(path.join(dir, entry.name), scrubSecrets(data.toString()), { flag: "wx", mode: 0o600 });
    }
    return dir;
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
