import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  type ObjectMeta,
  PreconditionFailedError,
  type PutObjectOptions,
  type StorageAdapter,
} from "./adapter.ts";

/**
 * Filesystem-backed Object Storage adapter for local development and tests.
 * Supports atomic writes and version preconditions identically to GCS/S3.
 */
export class LocalStorageAdapter implements StorageAdapter {
  public readonly kind = "local" as const;
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  describe(): string {
    return `local (${this.rootDir})`;
  }

  private resolveSafePath(key: string): string {
    const normalized = key.replace(/^\/+/, "");
    const resolved = path.resolve(this.rootDir, normalized);
    if (resolved !== this.rootDir && !resolved.startsWith(this.rootDir + path.sep)) {
      throw new Error(`Unsafe storage key outside bucket root: "${key}"`);
    }
    return resolved;
  }

  private metaPathFor(filePath: string): string {
    return `${filePath}.__meta__.json`;
  }

  async statObject(key: string): Promise<ObjectMeta | null> {
    const filePath = this.resolveSafePath(key);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const stat = fs.statSync(filePath);
    const metaPath = this.metaPathFor(filePath);
    if (fs.existsSync(metaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<ObjectMeta>;
        if (parsed.version) {
          return {
            version: String(parsed.version),
            size: stat.size,
            updatedAt: parsed.updatedAt ?? stat.mtime.toISOString(),
          };
        }
      } catch {
        // fall back to mtimeMs version below
      }
    }
    return {
      version: String(Math.trunc(stat.mtimeMs)),
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    };
  }

  async getObject(key: string): Promise<{ data: Buffer; meta: ObjectMeta } | null> {
    const meta = await this.statObject(key);
    if (!meta) return null;
    const filePath = this.resolveSafePath(key);
    const data = fs.readFileSync(filePath);
    return { data, meta: { ...meta, size: data.byteLength } };
  }

  async putObject(
    key: string,
    data: Buffer | string,
    options?: PutObjectOptions,
  ): Promise<ObjectMeta> {
    const filePath = this.resolveSafePath(key);
    const current = await this.statObject(key);

    if (options?.ifVersionMatch !== undefined) {
      if (options.ifVersionMatch === "0") {
        if (current !== null) {
          throw new PreconditionFailedError(key, "0", `existing version is ${current.version}`);
        }
      } else if (!current || current.version !== options.ifVersionMatch) {
        throw new PreconditionFailedError(
          key,
          options.ifVersionMatch,
          `actual version is ${current?.version ?? "missing"}`,
        );
      }
    }

    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const prevNum = current ? Number.parseInt(current.version, 10) : 0;
    const nextVersion = String((Number.isFinite(prevNum) ? prevNum : 0) + 1);
    const updatedAt = new Date().toISOString();

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${randomUUID()}`;
    if (options?.ifVersionMatch === "0") {
      // Two writers can both pass statObject. Only one may publish a create-only object.
      try {
        fs.writeFileSync(tmpPath, buf, { flag: "wx", mode: 0o600, flush: true });
        fs.linkSync(tmpPath, filePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          throw new PreconditionFailedError(key, "0", "object already exists");
        }
        throw err;
      } finally {
        fs.rmSync(tmpPath, { force: true });
      }
    } else {
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, filePath);
    }

    const meta: ObjectMeta = {
      version: nextVersion,
      size: buf.byteLength,
      updatedAt,
    };
    const metaPath = this.metaPathFor(filePath);
    const tmpMeta = `${metaPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpMeta, JSON.stringify(meta));
    fs.renameSync(tmpMeta, metaPath);

    return meta;
  }

  async listObjects(prefix: string): Promise<string[]> {
    if (!fs.existsSync(this.rootDir)) {
      return [];
    }
    const cleanPrefix = prefix.replace(/^\/+/, "");
    const results: string[] = [];

    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && !entry.name.endsWith(".__meta__.json") && !entry.name.includes(".tmp.")) {
          const rel = path.relative(this.rootDir, full).split(path.sep).join("/");
          if (rel.startsWith(cleanPrefix)) {
            results.push(rel);
          }
        }
      }
    };

    walk(this.rootDir);
    results.sort();
    return results;
  }

  async deleteObject(key: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    const metaPath = this.metaPathFor(filePath);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
  }
}
