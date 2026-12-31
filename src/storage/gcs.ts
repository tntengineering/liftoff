import { execFileSync } from "node:child_process";
import fs from "node:fs";
import {
  type ObjectMeta,
  PreconditionFailedError,
  type PutObjectOptions,
  type StorageAdapter,
} from "./adapter.ts";

const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const GCS_READ_API = "https://storage.googleapis.com/storage/v1/b";
const GCS_UPLOAD_API = "https://storage.googleapis.com/upload/storage/v1/b";

/**
 * Zero-SDK Google Cloud Storage JSON v1 adapter.
 *
 * Authenticates automatically via:
 * 1. `GOOGLE_OAUTH_ACCESS_TOKEN` (if explicitly set)
 * 2. GCP Metadata Server (automatic on Compute Engine VMs & Cloud Run)
 * 3. `gcloud auth print-access-token` fallback for local developer testing
 */
export class GcsStorageAdapter implements StorageAdapter {
  public readonly kind = "gcs" as const;
  private readonly bucket: string;
  private cachedToken?: { value: string; expiresAtMs: number };

  constructor(bucket: string) {
    this.bucket = bucket;
  }

  describe(): string {
    return `gcs (gs://${this.bucket})`;
  }

  private async getAccessToken(): Promise<string> {
    const tokenFile = process.env.GOOGLE_OAUTH_ACCESS_TOKEN_FILE?.trim();
    if (tokenFile) {
      if (!fs.existsSync(tokenFile)) {
        throw new Error(`GOOGLE_OAUTH_ACCESS_TOKEN_FILE does not exist: ${tokenFile}`);
      }
      const fromFile = fs.readFileSync(tokenFile, "utf8").trim();
      if (!fromFile) {
        throw new Error(`GOOGLE_OAUTH_ACCESS_TOKEN_FILE is empty: ${tokenFile}`);
      }
      return fromFile;
    }

    const explicit = process.env.GOOGLE_OAUTH_ACCESS_TOKEN?.trim();
    if (explicit) {
      return explicit;
    }

    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAtMs - now > 60_000) {
      return this.cachedToken.value;
    }

    // Try GCP Metadata server first (fast 3s timeout)
    try {
      const resp = await fetch(METADATA_TOKEN_URL, {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(3_000),
      });
      if (resp.ok) {
        const body = (await resp.json()) as { access_token?: string; expires_in?: number };
        if (body.access_token) {
          this.cachedToken = {
            value: body.access_token,
            expiresAtMs: now + (body.expires_in ?? 3000) * 1000,
          };
          return body.access_token;
        }
      }
    } catch {
      // Not running on GCE/Cloud Run; try gcloud CLI fallback
    }

    try {
      const out = execFileSync("gcloud", ["auth", "print-access-token"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      }).trim();
      if (out) {
        this.cachedToken = {
          value: out,
          expiresAtMs: now + 45 * 60 * 1000,
        };
        return out;
      }
    } catch (err) {
      throw new Error(
        `Failed obtaining Google Cloud access token from Metadata Server or gcloud CLI: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    throw new Error("Empty Google Cloud access token");
  }

  async statObject(key: string): Promise<ObjectMeta | null> {
    const token = await this.getAccessToken();
    const encoded = encodeURIComponent(key);
    const resp = await fetch(`${GCS_READ_API}/${this.bucket}/o/${encoded}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (resp.status === 404) {
      return null;
    }
    if (!resp.ok) {
      const snippet = (await resp.text()).slice(0, 300);
      throw new Error(`GCS stat HTTP ${resp.status} for gs://${this.bucket}/${key}: ${snippet}`);
    }
    const body = (await resp.json()) as {
      generation?: string;
      size?: string;
      updated?: string;
    };
    return {
      version: body.generation ?? "0",
      size: Number.parseInt(body.size ?? "0", 10) || 0,
      updatedAt: body.updated,
    };
  }

  async getObject(key: string): Promise<{ data: Buffer; meta: ObjectMeta } | null> {
    const meta = await this.statObject(key);
    if (!meta) return null;

    const token = await this.getAccessToken();
    const encoded = encodeURIComponent(key);
    const resp = await fetch(
      `${GCS_READ_API}/${this.bucket}/o/${encoded}?alt=media&generation=${encodeURIComponent(meta.version)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (resp.status === 404) return null;
    if (!resp.ok) {
      const snippet = (await resp.text()).slice(0, 300);
      throw new Error(
        `GCS download HTTP ${resp.status} for gs://${this.bucket}/${key}: ${snippet}`,
      );
    }
    const arr = await resp.arrayBuffer();
    const data = Buffer.from(arr);
    return { data, meta: { ...meta, size: data.byteLength } };
  }

  async putObject(
    key: string,
    data: Buffer | string,
    options?: PutObjectOptions,
  ): Promise<ObjectMeta> {
    const token = await this.getAccessToken();
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const params = new URLSearchParams({
      uploadType: "media",
      name: key,
    });
    if (options?.ifVersionMatch !== undefined) {
      params.set("ifGenerationMatch", options.ifVersionMatch);
    }
    const resp = await fetch(`${GCS_UPLOAD_API}/${this.bucket}/o?${params.toString()}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": options?.contentType ?? "application/octet-stream",
      },
      body: new Uint8Array(buf),
      signal: AbortSignal.timeout(60_000),
    });
    if (resp.status === 412) {
      throw new PreconditionFailedError(key, options?.ifVersionMatch ?? "");
    }
    if (!resp.ok) {
      const snippet = (await resp.text()).slice(0, 300);
      throw new Error(`GCS upload HTTP ${resp.status} for gs://${this.bucket}/${key}: ${snippet}`);
    }
    const body = (await resp.json()) as {
      generation?: string;
      size?: string;
      updated?: string;
    };
    return {
      version: body.generation ?? "0",
      size: Number.parseInt(body.size ?? String(buf.byteLength), 10) || buf.byteLength,
      updatedAt: body.updated ?? new Date().toISOString(),
    };
  }

  async listObjects(prefix: string): Promise<string[]> {
    const token = await this.getAccessToken();
    const keys: string[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({ prefix });
      if (pageToken) params.set("pageToken", pageToken);
      const resp = await fetch(`${GCS_READ_API}/${this.bucket}/o?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (!resp.ok) {
        const snippet = (await resp.text()).slice(0, 300);
        throw new Error(
          `GCS list HTTP ${resp.status} for gs://${this.bucket}/${prefix}: ${snippet}`,
        );
      }
      const body = (await resp.json()) as {
        items?: Array<{ name?: string }>;
        nextPageToken?: string;
      };
      for (const item of body.items ?? []) {
        if (item.name) keys.push(item.name);
      }
      pageToken = body.nextPageToken;
    } while (pageToken);

    keys.sort();
    return keys;
  }

  async deleteObject(key: string): Promise<void> {
    const token = await this.getAccessToken();
    const encoded = encodeURIComponent(key);
    const resp = await fetch(`${GCS_READ_API}/${this.bucket}/o/${encoded}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (resp.status === 404) return;
    if (!resp.ok) {
      const snippet = (await resp.text()).slice(0, 300);
      throw new Error(`GCS delete HTTP ${resp.status} for gs://${this.bucket}/${key}: ${snippet}`);
    }
  }
}
