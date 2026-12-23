import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { prepareInputs } from "./host-prepare.ts";
import { PreconditionFailedError, STORAGE_KEYS, type StorageAdapter } from "./storage/adapter.ts";
import { GcsStorageAdapter } from "./storage/gcs.ts";
import { readBody } from "./storage/host.ts";
import { S3StorageAdapter, s3OptionsFromEnv } from "./storage/s3.ts";

function storageFromHost(env: NodeJS.ProcessEnv): StorageAdapter {
  if (env.STORAGE_BACKEND === "s3") {
    const options = s3OptionsFromEnv(env);
    if (new URL(options.endpoint).protocol !== "https:") throw new Error("Host storage requires HTTPS");
    return new S3StorageAdapter(options);
  }
  if (env.STORAGE_BACKEND === "gcs" && env.GCS_BUCKET) return new GcsStorageAdapter(env.GCS_BUCKET);
  throw new Error("Set up a storage backend and bucket for the runner host");
}

const fixedKeys = new Set<string>(Object.entries(STORAGE_KEYS)
  .filter(([name]) => !name.endsWith("Prefix")).map(([, key]) => key));
const retainedPrefixes = [
  STORAGE_KEYS.backupPrefix, STORAGE_KEYS.annotationsPrefix, STORAGE_KEYS.actionDecisionsPrefix,
  STORAGE_KEYS.learnedRulesPrefix, "actions/review-locks",
];
const objectPrefixes = [...retainedPrefixes, STORAGE_KEYS.deliveryPrefix, "status/attempts", "webhooks/inbound", "reauth/sessions"];

function allowedKey(key: string, op?: string) {
  if (key.length > 1024) return false;
  const parts = key.split("/");
  if (op === "/list" && parts.at(-1) === "") parts.pop();
  if (!parts.every(part => /^[a-zA-Z0-9_.:@+-]+$/.test(part) && part !== "." && part !== "..")) return false;
  if (op === "/delete") {
    return key === STORAGE_KEYS.continuationCheckpoint || retainedPrefixes.some(prefix => key.startsWith(prefix + "/"));
  }
  return (op !== "/list" && fixedKeys.has(key)) || objectPrefixes.some(prefix => key.startsWith(prefix + "/"));
}

async function storageRequest(store: StorageAdapter, req: http.IncomingMessage, res: http.ServerResponse) {
  const [op, query] = (req.url ?? "").split("?");
  const params = new URLSearchParams(query);
  const key = params.get("key") ?? "";
  const ifVersionMatch = params.get("version") ?? undefined;
  const contentType = params.get("type") ?? undefined;
  if (!allowedKey(key, op) ||
      (ifVersionMatch !== undefined && !/^[A-Za-z0-9._-]{1,256}$/.test(ifVersionMatch)) ||
      (contentType !== undefined && !/^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i.test(contentType))) {
    res.writeHead(400).end();
    return;
  }

  switch (op) {
    case "/list":
      res.end(JSON.stringify(await store.listObjects(key)));
      return;
    case "/delete":
      await store.deleteObject(key);
      res.end();
      return;
    case "/put": {
      const meta = await store.putObject(key, await readBody(req), { contentType, ifVersionMatch });
      res.setHeader("x-liftoff-meta", encodeURIComponent(JSON.stringify(meta)));
      res.end();
      return;
    }
    case "/stat":
    case "/get": {
      const object = op === "/get" ? await store.getObject(key) : null;
      const meta = op === "/stat" ? await store.statObject(key) : object?.meta;
      if (!meta) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader("x-liftoff-meta", encodeURIComponent(JSON.stringify(meta)));
      res.end(object?.data);
      return;
    }
    default:
      res.writeHead(400).end();
  }
}

export function createRunnerHost(role: { storage: StorageAdapter } | { program: string }) {
  let busy = false;
  const server = http.createServer({ requestTimeout: 90_000 }, async (req, res) => {
    try {
      if (req.method !== "POST") {
        res.writeHead(405).end();
      } else if ("storage" in role) {
        await storageRequest(role.storage, req, res);
      } else if (req.url !== "/prepare" || req.headers["content-length"] !== "0" || busy) {
        res.writeHead(409).end();
      } else {
        busy = true;
        try {
          res.end(JSON.stringify(await prepareInputs(role.program)));
        } finally {
          busy = false;
        }
      }
    } catch (error) {
      if (error instanceof PreconditionFailedError) {
        res.writeHead(412).end();
      } else {
        console.error("storage" in role ? "Host storage operation failed" : "Host pre-run failed");
        res.writeHead(502).end();
      }
    }
  });
  server.maxConnections = 16;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.getuid?.()) throw new Error("Run the host service under a dedicated non-root user");
  const env = process.env;
  const server = createRunnerHost(env.LIFTOFF_PRE_RUN_PROGRAM
    ? { program: env.LIFTOFF_PRE_RUN_PROGRAM }
    : { storage: storageFromHost(env) });
  if (env.LISTEN_FDS === "1" && env.LISTEN_PID === String(process.pid)) {
    server.listen({ fd: 3 });
  } else {
    const socket = env.LIFTOFF_LISTEN_SOCKET;
    if (!socket || !path.isAbsolute(socket)) throw new Error("Runner host requires a Unix socket");
    process.umask(0o007);
    server.listen(socket, () => fs.chmodSync(socket, 0o660));
    process.once("SIGTERM", () => server.close());
  }
}
