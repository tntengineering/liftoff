import type { AgentConfig } from "../config.ts";
import type { NotificationDeliveryReport, NotificationDestination } from "../storage/db.ts";
import { createStorageAdapter, LocalStorageAdapter, STORAGE_KEYS, type StorageAdapter } from "../storage/index.ts";

export interface DeliveryKey {
  config: AgentConfig;
  storage?: StorageAdapter;
  runId: string;
}

export interface DeliverySelection extends DeliveryKey {
  destinationId: string;
  attempt: number;
}

export interface PlannedNotification {
  result: NotificationDestination;
  binding?: string;
  endpoint?: string;
  inFlightSince?: number;
}

export interface DeliveryJournal {
  runId: string;
  slug: string;
  revision: number;
  fingerprint: string;
  targets: PlannedNotification[];
}

export function summarizeDelivery(destinations: NotificationDestination[]): NotificationDeliveryReport {
  const accepted = destinations.filter((d) => d.status === "accepted").length;
  const failed = destinations.filter((d) => d.status === "failed").length;
  const unknown = destinations.filter((d) => d.status === "unknown").length;
  const suppressed = destinations.filter((d) => d.status === "suppressed").length;
  const status = unknown ? "unknown"
    : failed ? (accepted ? "partial" : "failed")
    : accepted ? (suppressed ? "partial" : "accepted")
    : suppressed ? "suppressed" : destinations.length ? "skipped" : "not_configured";
  const summary = status === "not_configured" ? "No notifications configured."
    : status === "skipped" ? "No notifications due."
    : status === "suppressed" ? "Shadow Mode held all notifications."
    : `${accepted} notification request${accepted === 1 ? "" : "s"} accepted, ${failed} failed${suppressed ? `, ${suppressed} held` : ""}.` +
      (unknown ? ` ${unknown} unconfirmed. Check the destination before retrying.` : "");
  return { status, accepted, failed, unknown, destinations, summary };
}

function journalStorage(config: AgentConfig, storage = createStorageAdapter(config)): StorageAdapter {
  return storage.kind === "none" ? new LocalStorageAdapter(config.dataDir) : storage;
}

function prefix(runId: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(runId)) throw new Error("Invalid notification run ID.");
  return `${STORAGE_KEYS.deliveryPrefix}/${runId}/`;
}

function report(journal: DeliveryJournal) {
  return summarizeDelivery(journal.targets.map((t) => t.result));
}

export async function readDeliveryJournal(key: DeliveryKey): Promise<DeliveryJournal | undefined> {
  const storage = journalStorage(key.config, key.storage);
  const dir = prefix(key.runId);
  const keys = await storage.listObjects(dir);
  const revisions = keys.filter((k) => k.endsWith(".json")).sort();
  if (!keys.length) return undefined;
  const latest = revisions.at(-1);
  const object = latest && await storage.getObject(latest);
  if (!object) throw new Error("Notification history is incomplete.");
  const journal: DeliveryJournal = JSON.parse(object.data.toString("utf8"));
  if (journal.runId !== key.runId || journal.slug !== key.config.slug ||
      journal.revision !== revisions.length || !Array.isArray(journal.targets)) {
    throw new Error("Cannot verify the notification history for this workspace.");
  }
  return journal;
}

export async function readDeliveryReport(config: AgentConfig, runId: string, storage?: StorageAdapter) {
  const journal = await readDeliveryJournal({ config, runId, storage });
  return journal && report(journal);
}

export async function listUnresolvedDeliveries(config: AgentConfig, storage?: StorageAdapter) {
  const store = journalStorage(config, storage);
  const root = STORAGE_KEYS.deliveryPrefix + "/";
  const keys = await store.listObjects(root);
  const closed = new Set(keys.filter((k) => k.endsWith("/closed")).map((k) => k.slice(root.length, -7)));
  const runs = new Set(keys.map((k) => k.slice(root.length).split("/")[0]!));
  const results: Array<{ runId: string; delivery: NotificationDeliveryReport }> = [];
  for (const runId of [...runs].sort().reverse()) {
    if (closed.has(runId)) continue;
    const delivery = await readDeliveryReport(config, runId, store);
    if (delivery && (delivery.failed || delivery.unknown)) results.push({ runId, delivery });
  }
  return results;
}

// Each revision has one possible successor. A concurrent sender must win that write before posting.
export async function appendDelivery(key: DeliveryKey, journal: DeliveryJournal): Promise<NotificationDeliveryReport> {
  const store = journalStorage(key.config, key.storage);
  const dir = prefix(key.runId);
  const revision = journal.revision + 1;
  const object = dir + String(revision).padStart(10, "0") + ".json";
  try {
    await store.putObject(object, JSON.stringify({ ...journal, revision }), {
      ifVersionMatch: "0", contentType: "application/json",
    });
  } catch {
    throw new Error("Could not save the notification update. Refresh the delivery history before continuing.");
  }
  journal.revision = revision;
  const delivery = report(journal);
  if (!delivery.failed && !delivery.unknown) {
    // Listing can skip closed runs. A missing marker only costs an extra read.
    await store.putObject(dir + "closed", "", { ifVersionMatch: "0" }).catch(() => {});
  }
  return delivery;
}

export async function selectedDelivery(opts: DeliverySelection) {
  const journal = await readDeliveryJournal(opts);
  const matches = journal?.targets.filter((t) => t.result.id === opts.destinationId);
  const target = matches?.[0];
  if (!journal || !target || matches?.length !== 1 || !Number.isSafeInteger(opts.attempt) ||
      target.result.attempt !== opts.attempt) {
    throw new Error("No matching delivery attempt. Refresh the delivery history.");
  }
  return { journal, target };
}

export async function resolveDelivery(opts: DeliverySelection & { outcome: "received" | "missing" | "dismiss" }) {
  const { journal, target } = await selectedDelivery(opts);
  if (opts.outcome === "dismiss" && target.result.status === "failed") {
    target.result = { ...target.result, status: "skipped", reason: "Operator closed the failure without sending." };
  } else if (target.result.status === "unknown" && (opts.outcome === "received" || opts.outcome === "missing")) {
    if (target.inFlightSince && Date.now() - target.inFlightSince < 120_000) {
      throw new Error("The sender may still be active. Wait two minutes and verify receipt before resolving.");
    }
    target.result = opts.outcome === "received"
      ? { ...target.result, status: "accepted", reason: "Operator confirmed receipt." }
      : { ...target.result, status: "failed", reason: "Operator confirmed non-delivery. Retry explicitly if needed." };
    delete target.inFlightSince;
  } else {
    throw new Error("Verify unconfirmed requests as received or missing. Only known failures can be dismissed.");
  }
  return appendDelivery(opts, journal);
}

export async function attemptNotification(
  key: DeliveryKey,
  journal: DeliveryJournal,
  target: PlannedNotification,
  send: () => Promise<NotificationDestination>,
) {
  if (target.result.status !== "failed") throw new Error("Only known failures can be retried.");
  const attempt = (target.result.attempt ?? 0) + 1;
  target.inFlightSince = Date.now();
  target.result = {
    ...target.result, attempt, status: "unknown",
    reason: "Request started without a saved receipt. Check the destination before resolving.",
  };
  await appendDelivery(key, journal);
  try {
    target.result = { ...await send(), attempt };
  } catch {
    target.result = { ...target.result, reason: "No confirmation from the destination. Verify receipt before resolving." };
  }
  delete target.inFlightSince;
  return appendDelivery(key, journal);
}
