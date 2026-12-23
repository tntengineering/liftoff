import crypto from "node:crypto";
import {
  type ObjectMeta,
  PreconditionFailedError,
  type PutObjectOptions,
  type StorageAdapter,
} from "./adapter.ts";

export interface S3AdapterOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  forcePathStyle: boolean;
}

export function s3OptionsFromEnv(env: NodeJS.ProcessEnv): S3AdapterOptions {
  const endpoint = env.S3_ENDPOINT?.trim() || "https://s3.us-east-1.amazonaws.com";
  const region = env.S3_REGION?.trim() || "auto";
  const bucket = env.S3_BUCKET?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "STORAGE_BACKEND=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY",
    );
  }
  return {
    endpoint: endpoint.replace(/\/+$/, ""),
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    sessionToken: env.S3_SESSION_TOKEN?.trim() || undefined,
    forcePathStyle: ["1", "true", "yes", "on"].includes(env.S3_FORCE_PATH_STYLE?.trim().toLowerCase() ?? ""),
  };
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function normalizeEtag(raw: string | null): string {
  if (!raw) return "0";
  return raw.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "") || "0";
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Lightweight zero-dependency S3 / Cloudflare R2 / Tigris / MinIO adapter using AWS Signature V4.
 * Enables hosting the optional UI on Vercel, Fly.io, Render, Cloudflare, or any VPS without GCP.
 */
export class S3StorageAdapter implements StorageAdapter {
  public readonly kind = "s3" as const;
  private readonly opts: S3AdapterOptions;

  constructor(opts: S3AdapterOptions) {
    this.opts = opts;
  }

  describe(): string {
    return `s3 (${this.opts.endpoint}/${this.opts.bucket})`;
  }

  private buildObjectUrl(key?: string, query?: Record<string, string>): URL {
    const base = new URL(this.opts.endpoint);
    const encodedKey = key
      ? key
          .replace(/^\/+/, "")
          .split("/")
          .map(encodeRfc3986)
          .join("/")
      : "";

    const basePath = base.pathname.replace(/\/+$/, "");
    if (this.opts.forcePathStyle) {
      base.pathname = `${basePath}/${encodeRfc3986(this.opts.bucket)}${encodedKey ? `/${encodedKey}` : ""}`;
    } else {
      base.hostname = `${this.opts.bucket}.${base.hostname}`;
      base.pathname = `${basePath}/${encodedKey}`;
    }

    if (query) {
      for (const [k, v] of Object.entries(query)) {
        base.searchParams.set(k, v);
      }
    }
    return base;
  }

  private async signedFetch(
    method: "GET" | "HEAD" | "PUT" | "DELETE",
    url: URL,
    extraHeaders: Record<string, string> = {},
    body?: Buffer,
    timeoutMs = 60_000,
  ): Promise<Response> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = body ? sha256Hex(body) : sha256Hex("");

    const headers: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (this.opts.sessionToken) {
      headers["x-amz-security-token"] = this.opts.sessionToken;
    }
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers[k.toLowerCase()] = v.trim();
    }

    const sortedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = sortedHeaderNames.map((k) => `${k}:${headers[k]}\n`).join("");
    const signedHeaders = sortedHeaderNames.join(";");

    const queryPairs: Array<[string, string]> = [];
    url.searchParams.forEach((v, k) => {
      queryPairs.push([encodeRfc3986(k), encodeRfc3986(v)]);
    });
    queryPairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    const canonicalQueryString = queryPairs.map(([k, v]) => `${k}=${v}`).join("&");

    const canonicalRequest = [
      method,
      url.pathname || "/",
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${this.opts.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const kDate = hmacSha256(`AWS4${this.opts.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.opts.region);
    const kService = hmacSha256(kRegion, "s3");
    const kSigning = hmacSha256(kService, "aws4_request");
    const signature = crypto
      .createHmac("sha256", kSigning)
      .update(stringToSign, "utf8")
      .digest("hex");

    const fetchHeaders: Record<string, string> = { ...headers };
    delete fetchHeaders.host;
    fetchHeaders.authorization = `AWS4-HMAC-SHA256 Credential=${this.opts.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    return fetch(url, {
      method,
      headers: fetchHeaders,
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async statObject(key: string): Promise<ObjectMeta | null> {
    const url = this.buildObjectUrl(key);
    const resp = await this.signedFetch("HEAD", url, {}, undefined, 30_000);
    if (resp.status === 404) return null;
    if (!resp.ok) {
      throw new Error(`S3 HEAD HTTP ${resp.status} for "${key}"`);
    }
    const lastMod = resp.headers.get("last-modified");
    return {
      version: normalizeEtag(resp.headers.get("etag")),
      size: Number.parseInt(resp.headers.get("content-length") ?? "0", 10) || 0,
      updatedAt: lastMod ? new Date(lastMod).toISOString() : undefined,
    };
  }

  async getObject(key: string): Promise<{ data: Buffer; meta: ObjectMeta } | null> {
    const url = this.buildObjectUrl(key);
    const resp = await this.signedFetch("GET", url);
    if (resp.status === 404) return null;
    if (!resp.ok) {
      const snippet = (await resp.text()).slice(0, 300);
      throw new Error(`S3 GET HTTP ${resp.status} for "${key}": ${snippet}`);
    }
    const data = Buffer.from(await resp.arrayBuffer());
    const lastMod = resp.headers.get("last-modified");
    return {
      data,
      meta: {
        version: normalizeEtag(resp.headers.get("etag")),
        size: data.byteLength,
        updatedAt: lastMod ? new Date(lastMod).toISOString() : undefined,
      },
    };
  }

  async putObject(
    key: string,
    data: Buffer | string,
    options?: PutObjectOptions,
  ): Promise<ObjectMeta> {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const url = this.buildObjectUrl(key);
    const headers: Record<string, string> = {
      "content-type": options?.contentType ?? "application/octet-stream",
    };
    if (options?.ifVersionMatch !== undefined) {
      if (options.ifVersionMatch === "0") {
        headers["if-none-match"] = "*";
      } else {
        headers["if-match"] = `"${options.ifVersionMatch}"`;
      }
    }
    const resp = await this.signedFetch("PUT", url, headers, buf);
    if (resp.status === 412 || resp.status === 409) {
      throw new PreconditionFailedError(key, options?.ifVersionMatch ?? "");
    }
    if (!resp.ok) {
      const snippet = (await resp.text()).slice(0, 300);
      throw new Error(`S3 PUT HTTP ${resp.status} for "${key}": ${snippet}`);
    }
    return {
      version: normalizeEtag(resp.headers.get("etag")),
      size: buf.byteLength,
      updatedAt: new Date().toISOString(),
    };
  }

  async listObjects(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let continuationToken: string | undefined;

    do {
      const query: Record<string, string> = {
        "list-type": "2",
        prefix: prefix.replace(/^\/+/, ""),
      };
      if (continuationToken) {
        query["continuation-token"] = continuationToken;
      }
      const url = this.buildObjectUrl(undefined, query);
      const resp = await this.signedFetch("GET", url, {}, undefined, 30_000);
      if (!resp.ok) {
        const snippet = (await resp.text()).slice(0, 300);
        throw new Error(`S3 ListObjectsV2 HTTP ${resp.status}: ${snippet}`);
      }
      const xml = await resp.text();
      const keyRegex = /<Contents>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Contents>/g;
      for (const match of xml.matchAll(keyRegex)) {
        if (match[1]) keys.push(decodeXmlEntities(match[1]));
      }
      const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
      const nextTokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
      continuationToken =
        truncated && nextTokenMatch?.[1] ? decodeXmlEntities(nextTokenMatch[1]) : undefined;
    } while (continuationToken);

    keys.sort();
    return keys;
  }

  async deleteObject(key: string): Promise<void> {
    const url = this.buildObjectUrl(key);
    const resp = await this.signedFetch("DELETE", url, {}, undefined, 30_000);
    if (resp.status === 404 || resp.status === 204 || resp.ok) return;
    const snippet = (await resp.text()).slice(0, 300);
    throw new Error(`S3 DELETE HTTP ${resp.status} for "${key}": ${snippet}`);
  }
}
