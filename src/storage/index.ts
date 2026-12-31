import type { AgentConfig } from "../config.ts";
import { DisabledStorageAdapter, type StorageAdapter } from "./adapter.ts";
import { GcsStorageAdapter } from "./gcs.ts";
import { HostStorageAdapter } from "./host.ts";
import { LocalStorageAdapter } from "./local.ts";
import { S3StorageAdapter } from "./s3.ts";

export function createStorageAdapter(config: AgentConfig): StorageAdapter {
  const { hostSocket, backend, workspaceProxy } = config.storage;
  if (hostSocket && (backend === "gcs" || backend === "s3" || (workspaceProxy && backend === "local"))) {
    return new HostStorageAdapter(hostSocket, backend);
  }
  switch (config.storage.backend) {
    case "local":
      return new LocalStorageAdapter(config.storage.localBucketDir);
    case "gcs":
      return new GcsStorageAdapter(config.storage.gcsBucket!);
    case "s3":
      return new S3StorageAdapter(config.storage.s3!);
    case "none":
      return new DisabledStorageAdapter();
  }
}

export * from "./adapter.ts";
export * from "./gcs.ts";
export * from "./host.ts";
export * from "./local.ts";
export * from "./s3.ts";
export * from "./workspace-bridge.ts";
