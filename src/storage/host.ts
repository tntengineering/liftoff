import http from "node:http";
import path from "node:path";
import {
  type ObjectMeta,
  PreconditionFailedError,
  type PutObjectOptions,
  type StorageAdapter,
} from "./adapter.ts";

const maxBytes = 128 * 1024 * 1024;
const timeoutMs = 90_000;

export async function readBody(message: http.IncomingMessage, limit = maxBytes) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of message) {
    if (!Buffer.isBuffer(part) || size + part.length > limit) throw new Error("Invalid host message");
    size += part.length;
    parts.push(part);
  }
  return Buffer.concat(parts, size);
}

function parseMeta(header: string | string[] | undefined): ObjectMeta {
  if (typeof header === "string") {
    const meta: unknown = JSON.parse(decodeURIComponent(header));
    if (meta && typeof meta === "object" &&
        "version" in meta && typeof meta.version === "string" &&
        "size" in meta && typeof meta.size === "number") {
      const updatedAt = "updatedAt" in meta && typeof meta.updatedAt === "string" ? meta.updatedAt : undefined;
      return { version: meta.version, size: meta.size, updatedAt };
    }
  }
  throw new Error("Invalid storage metadata from runner host");
}

type Operation = "get" | "stat" | "put" | "list" | "delete" | "prepare";

export async function requestHost(socketPath: string, op: Operation, key = "", data?: Buffer | string, options?: PutObjectOptions) {
  if (!path.isAbsolute(socketPath)) throw new Error("Runner host requires an absolute socket path");
  const query = new URLSearchParams();
  if (key) query.set("key", key);
  if (options?.ifVersionMatch !== undefined) query.set("version", options.ifVersionMatch);
  if (options?.contentType) query.set("type", options.contentType);
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.request({
      socketPath, agent: false, method: "POST", path: "/" + op + (query.size ? "?" + query : ""),
      signal: AbortSignal.timeout(timeoutMs),
    }, resolve);
    req.on("error", reject);
    req.end(data);
  });
  const body = await readBody(response, op === "prepare" ? 16 * 1024 * 1024 : maxBytes);
  if (response.statusCode === 412) throw new PreconditionFailedError(key, options?.ifVersionMatch ?? "");
  if (response.statusCode === 404 && (op === "stat" || op === "get")) return null;
  if (response.statusCode === 403) {
    const detail = body.toString("utf8").trim();
    throw new Error(
      `Runner storage ${op} forbidden (host status 403)${detail ? `: ${detail}` : ""}`,
    );
  }
  if (response.statusCode === 422) {
    const detail = body.toString("utf8").trim();
    throw new Error(
      `Runner storage ${op} rejected (host status 422)${detail ? `: ${detail}` : ""}`,
    );
  }
  if (response.statusCode !== 200) {
    throw new Error(op === "prepare" ? "Pre-run failed. Check the host program and its output files."
      : `Runner storage ${op} failed (host status ${response.statusCode}). Check the host service and bucket permissions.`);
  }
  return { body, header: response.headers["x-liftoff-meta"] };
}

export class HostStorageAdapter implements StorageAdapter {
  readonly kind: StorageAdapter["kind"];
  private readonly socket: string;

  constructor(socket: string, kind: StorageAdapter["kind"]) {
    this.socket = socket;
    this.kind = kind;
  }

  describe() {
    return `${this.kind} via runner host`;
  }

  async getObject(key: string) {
    const result = await requestHost(this.socket, "get", key);
    return result && { data: result.body, meta: parseMeta(result.header) };
  }

  async statObject(key: string) {
    const result = await requestHost(this.socket, "stat", key);
    return result && parseMeta(result.header);
  }

  async putObject(key: string, data: Buffer | string, options?: PutObjectOptions) {
    const result = await requestHost(this.socket, "put", key, data, options);
    return parseMeta(result?.header);
  }

  async listObjects(prefix: string): Promise<string[]> {
    const result = await requestHost(this.socket, "list", prefix);
    const keys: unknown = JSON.parse(result?.body.toString() ?? "null");
    if (!Array.isArray(keys) || !keys.every(k => typeof k === "string" && k.startsWith(prefix))) {
      throw new Error("Invalid storage listing from runner host");
    }
    return keys;
  }

  async deleteObject(key: string) {
    await requestHost(this.socket, "delete", key);
  }
}
