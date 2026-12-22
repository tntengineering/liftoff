export interface ObjectMeta {
  /** Monotonic generation (GCS/local) or normalized ETag (S3/R2). */
  version: string;
  size: number;
  updatedAt?: string;
}

export interface PutObjectOptions {
  contentType?: string;
  /**
   * Optimistic concurrency precondition:
   * - `"0"`: object must not exist yet (`ifGenerationMatch=0` / `If-None-Match: *`)
   * - `"<version>"`: remote version/generation/ETag must match `<version>`
   */
  ifVersionMatch?: string;
}

export class PreconditionFailedError extends Error {
  public readonly key: string;
  public readonly expectedVersion: string;

  constructor(key: string, expectedVersion: string, detail?: string) {
    super(
      `Storage precondition failed for "${key}" (expected version "${expectedVersion}")${detail ? `: ${detail}` : ""}`,
    );
    this.name = "PreconditionFailedError";
    this.key = key;
    this.expectedVersion = expectedVersion;
  }
}

export interface StorageAdapter {
  readonly kind: "local" | "gcs" | "s3" | "none";
  describe(): string;
  statObject(key: string): Promise<ObjectMeta | null>;
  getObject(key: string): Promise<{ data: Buffer; meta: ObjectMeta } | null>;
  putObject(key: string, data: Buffer | string, options?: PutObjectOptions): Promise<ObjectMeta>;
  listObjects(prefix: string): Promise<string[]>;
  deleteObject(key: string): Promise<void>;
}

export const STORAGE_KEYS = {
  db: "db/agent.db",
  backupPrefix: "db/backups",
  annotationsPrefix: "annotations",
  pipelineStatus: "status/pipeline.json",
  pipelineTrigger: "status/trigger.json",
  teamState: "multiplayer/team.json",
  trustStage: "multiplayer/trust-stage.json",
  sharedPlaybook: "multiplayer/playbook.json",
  sharedArtifact: "multiplayer/artifact.json",
  artifactKv: "multiplayer/artifact-kv.json",
  viewRemixRequest: "multiplayer/remix-request.json",
  watchdogStatus: "status/watchdog.json",
  deliveryPrefix: "status/delivery",
  continuationCheckpoint: "status/continuation.json",
  actionDecisionsPrefix: "actions/decisions",
  learnedRulesPrefix: "memory/rules",
  latestHtml: "latest/report.html",
  latestData: "latest/data.json",
} as const;

export class DisabledStorageAdapter implements StorageAdapter {
  public readonly kind = "none" as const;

  describe(): string {
    return "disabled (local SQLite only)";
  }

  async statObject(_key: string): Promise<ObjectMeta | null> {
    return null;
  }

  async getObject(_key: string): Promise<{ data: Buffer; meta: ObjectMeta } | null> {
    return null;
  }

  async putObject(
    _key: string,
    data: Buffer | string,
    _options?: PutObjectOptions,
  ): Promise<ObjectMeta> {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    return { version: "0", size: buf.byteLength, updatedAt: new Date().toISOString() };
  }

  async listObjects(_prefix: string): Promise<string[]> {
    return [];
  }

  async deleteObject(_key: string): Promise<void> {
    // no-op
  }
}
