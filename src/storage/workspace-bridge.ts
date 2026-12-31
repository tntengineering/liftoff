import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { scanForLeakedSecrets } from "../security/redact.ts";
import {
  PreconditionFailedError,
  STORAGE_KEYS,
  type StorageAdapter,
} from "./adapter.ts";
import { readBody } from "./host.ts";

export type WorkspaceStorageAccessMode =
  | "none"
  | "read-only"
  | "publish"
  | "scoped"
  | "full";

export interface WorkspaceStorageBridgeConfig {
  mode: WorkspaceStorageAccessMode;
  allowedPrefixes: string[];
}

export interface ActiveWorkspaceStorageBridge {
  socketPath: string;
  bindDir?: string;
  childEnvOverrides: Record<string, string>;
  close: () => Promise<void>;
}

const VALID_MODES = new Set<WorkspaceStorageAccessMode>([
  "none",
  "read-only",
  "publish",
  "scoped",
  "full",
]);

const PROTECTED_CONTROL_PLANE_EXACT_KEYS = new Set<string>([
  STORAGE_KEYS.trustStage,
  STORAGE_KEYS.sharedPlaybook,
  STORAGE_KEYS.pipelineTrigger,
  STORAGE_KEYS.pipelineStatus,
  STORAGE_KEYS.watchdogStatus,
  STORAGE_KEYS.continuationCheckpoint,
]);

const PROTECTED_CONTROL_PLANE_PREFIXES: readonly string[] = [
  "reauth/sessions",
  "webhooks/inbound",
  "actions/decisions",
  "actions/review-locks",
  "memory/rules",
  "status/attempts",
];

const PUBLISH_MODE_DEFAULT_RULES: readonly string[] = [
  "latest/",
  STORAGE_KEYS.sharedArtifact,
  STORAGE_KEYS.artifactKv,
];

const SQLITE_MAGIC_HEADER = Buffer.from("SQLite format 3\0", "utf8");

export function normalizeStoragePrefixRules(
  raw: string | readonly string[] | undefined,
): string[] {
  if (!raw) return [];
  const tokens =
    typeof raw === "string" ? raw.split(/[,;\s]+/) : [...raw];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const tok of tokens) {
    const clean = tok.trim().replace(/^\/+/, "");
    if (!clean) continue;
    if (clean === "*") {
      if (!seen.has("*")) {
        seen.add("*");
        normalized.push("*");
      }
      continue;
    }
    const parts = clean.endsWith("/")
      ? clean.slice(0, -1).split("/")
      : clean.split("/");
    if (
      parts.length === 0 ||
      !parts.every(
        (part) =>
          part.length > 0 &&
          part !== "." &&
          part !== ".." &&
          /^[a-zA-Z0-9_.:@+-]+$/.test(part),
      )
    ) {
      throw new Error(
        `Invalid storage prefix rule "${tok}". Use safe relative object prefixes such as "desk/" or "latest/".`,
      );
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }
  return normalized;
}

export function resolveWorkspaceStorageBridgeConfig(
  env: NodeJS.ProcessEnv = process.env,
  explicitMode?: WorkspaceStorageAccessMode,
  explicitPrefixes?: readonly string[],
): WorkspaceStorageBridgeConfig {
  const allowedPrefixes = normalizeStoragePrefixRules(
    explicitPrefixes && explicitPrefixes.length > 0
      ? explicitPrefixes
      : env.AGENT_WORKSPACE_STORAGE_PREFIXES,
  );

  const rawMode = (
    explicitMode ??
    env.AGENT_WORKSPACE_STORAGE_ACCESS ??
    ""
  )
    .trim()
    .toLowerCase();

  if (!rawMode) {
    return {
      mode: allowedPrefixes.length > 0 ? "scoped" : "none",
      allowedPrefixes,
    };
  }
  if (!VALID_MODES.has(rawMode as WorkspaceStorageAccessMode)) {
    throw new Error(
      `Invalid AGENT_WORKSPACE_STORAGE_ACCESS "${rawMode}". Expected one of: none, read-only, publish, scoped, full.`,
    );
  }
  return {
    mode: rawMode as WorkspaceStorageAccessMode,
    allowedPrefixes,
  };
}

export function isValidStorageObjectKey(key: string, op: string): boolean {
  if (!key || key.length > 1024 || key.startsWith("/")) return false;
  const parts = key.split("/");
  if (op === "/list" && parts.at(-1) === "") {
    parts.pop();
  }
  if (parts.length === 0) return false;
  return parts.every(
    (part) =>
      /^[a-zA-Z0-9_.:@+-]+$/.test(part) && part !== "." && part !== "..",
  );
}

function matchesPrefixRule(key: string, rule: string, isListOp: boolean): boolean {
  if (rule === "*") return true;
  if (rule.endsWith("/")) {
    const bare = rule.slice(0, -1);
    if (isListOp && (key === bare || key === rule)) return true;
    return key.startsWith(rule);
  }
  if (key === rule || key.startsWith(`${rule}/`)) return true;
  if (isListOp && key === `${rule}/`) return true;
  return false;
}

function isProtectedControlPlaneKey(key: string): boolean {
  const trimmed = key.endsWith("/") ? key.slice(0, -1) : key;
  if (PROTECTED_CONTROL_PLANE_EXACT_KEYS.has(trimmed)) return true;
  for (const prefix of PROTECTED_CONTROL_PLANE_PREFIXES) {
    if (trimmed === prefix || trimmed.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function isProtectedDbKey(key: string): boolean {
  const trimmed = key.endsWith("/") ? key.slice(0, -1) : key;
  return (
    trimmed === STORAGE_KEYS.db ||
    trimmed === STORAGE_KEYS.backupPrefix ||
    trimmed.startsWith(`${STORAGE_KEYS.backupPrefix}/`)
  );
}

export function isKeyPermittedOnWorkspaceBridge(
  key: string,
  op: string,
  cfg: WorkspaceStorageBridgeConfig,
): boolean {
  if (cfg.mode === "none") return false;
  if (!isValidStorageObjectKey(key, op)) return false;
  if (isProtectedControlPlaneKey(key)) return false;

  const isMutation = op === "/put" || op === "/delete";
  if (cfg.mode === "read-only" && isMutation) {
    return false;
  }

  const explicitlyAllowsDb = cfg.allowedPrefixes.some(
    (rule) => rule !== "*" && matchesPrefixRule(key, rule, op === "/list"),
  );
  if (isMutation && isProtectedDbKey(key) && !explicitlyAllowsDb) {
    return false;
  }

  if (cfg.mode === "full") {
    return true;
  }

  if (cfg.mode === "read-only" && cfg.allowedPrefixes.length === 0) {
    return true;
  }

  const effectiveRules =
    cfg.mode === "publish"
      ? [...PUBLISH_MODE_DEFAULT_RULES, ...cfg.allowedPrefixes]
      : cfg.allowedPrefixes;

  if (effectiveRules.length === 0) {
    return false;
  }

  return effectiveRules.some((rule) =>
    matchesPrefixRule(key, rule, op === "/list"),
  );
}

function hasBinarySqliteHeader(buf: Buffer): boolean {
  return (
    buf.byteLength >= SQLITE_MAGIC_HEADER.byteLength &&
    buf.subarray(0, SQLITE_MAGIC_HEADER.byteLength).equals(SQLITE_MAGIC_HEADER)
  );
}

function createShortUnixSocketLocation(): { bindDir?: string; socketPath: string } {
  const suffix = randomBytes(6).toString("hex");
  if (process.platform === "win32") {
    return { socketPath: `\\\\.\\pipe\\liftoff-ws-${suffix}` };
  }
  let baseTmp = os.tmpdir();
  try {
    if (fs.existsSync("/tmp") && fs.statSync("/tmp").isDirectory()) {
      fs.accessSync("/tmp", fs.constants.W_OK | fs.constants.X_OK);
      baseTmp = fs.realpathSync("/tmp");
    }
  } catch {
    baseTmp = os.tmpdir();
  }
  const bindDir = fs.mkdtempSync(path.join(baseTmp, "lo-ws-"));
  fs.chmodSync(bindDir, 0o700);
  return {
    bindDir,
    socketPath: path.join(bindDir, `s-${suffix}.sock`),
  };
}

export async function startScopedWorkspaceStorageBridge(opts: {
  storage: StorageAdapter;
  bridgeConfig: WorkspaceStorageBridgeConfig;
}): Promise<ActiveWorkspaceStorageBridge | null> {
  const { storage, bridgeConfig } = opts;
  if (bridgeConfig.mode === "none" || storage.kind === "none") {
    return null;
  }

  const { bindDir, socketPath } = createShortUnixSocketLocation();

  const server = http.createServer({ requestTimeout: 90_000 }, async (req, res) => {
    try {
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const [opRaw, query] = (req.url ?? "").split("?");
      const op = opRaw ?? "";
      const params = new URLSearchParams(query);
      const key = params.get("key") ?? "";
      const ifVersionMatch = params.get("version") ?? undefined;
      const contentType = params.get("type") ?? undefined;

      if (
        !isValidStorageObjectKey(key, op) ||
        (ifVersionMatch !== undefined && !/^[A-Za-z0-9._-]{1,256}$/.test(ifVersionMatch)) ||
        (contentType !== undefined &&
          !/^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i.test(contentType))
      ) {
        res.writeHead(400).end("Invalid storage key or request options");
        return;
      }

      if (!isKeyPermittedOnWorkspaceBridge(key, op, bridgeConfig)) {
        res.writeHead(403).end(
          `Key "${key}" (${op}) is not permitted by AGENT_WORKSPACE_STORAGE_ACCESS=${bridgeConfig.mode}`,
        );
        return;
      }

      switch (op) {
        case "/list": {
          const allKeys = await storage.listObjects(key);
          const visibleKeys = allKeys.filter((itemKey) =>
            isKeyPermittedOnWorkspaceBridge(itemKey, "/get", bridgeConfig),
          );
          res.end(JSON.stringify(visibleKeys));
          return;
        }
        case "/delete": {
          await storage.deleteObject(key);
          res.end();
          return;
        }
        case "/put": {
          const payload = await readBody(req);
          if (!hasBinarySqliteHeader(payload)) {
            const leaks = scanForLeakedSecrets(payload.toString("utf8"));
            if (leaks.length > 0) {
              res.writeHead(422).end("Storage put blocked by LiftOff secret scanner");
              return;
            }
          }
          const meta = await storage.putObject(key, payload, {
            contentType,
            ifVersionMatch,
          });
          res.setHeader("x-liftoff-meta", encodeURIComponent(JSON.stringify(meta)));
          res.end();
          return;
        }
        case "/stat":
        case "/get": {
          const obj = op === "/get" ? await storage.getObject(key) : null;
          const meta = op === "/stat" ? await storage.statObject(key) : obj?.meta;
          if (!meta) {
            res.writeHead(404).end();
            return;
          }
          res.setHeader("x-liftoff-meta", encodeURIComponent(JSON.stringify(meta)));
          res.end(obj?.data);
          return;
        }
        default:
          res.writeHead(400).end();
      }
    } catch (err) {
      if (err instanceof PreconditionFailedError) {
        res.writeHead(412).end();
      } else {
        res.writeHead(502).end();
      }
    }
  });
  server.maxConnections = 16;

  server.listen(socketPath);
  await once(server, "listening");
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch {
      // Non-fatal if filesystem ignores socket chmod
    }
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    if (bindDir) {
      try {
        fs.rmSync(bindDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup race
      }
    }
  };

  return {
    socketPath,
    bindDir,
    childEnvOverrides: {
      STORAGE_BACKEND: storage.kind,
      LIFTOFF_STORAGE_SOCKET: socketPath,
      LIFTOFF_WORKSPACE_STORAGE_PROXY: "1",
    },
    close,
  };
}
