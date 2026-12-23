import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { latestScheduledSlot, shouldRunScheduledTick } from "./schedule.ts";

const minute = 60_000;
const file = (data: string) => path.join(data, "schedule.db");

function transaction<T>(data: string, apply: (db: DatabaseSync) => T) {
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file(data));
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS clock(id INTEGER PRIMARY KEY, calendar TEXT, observed INTEGER, minutes INTEGER);
      INSERT OR IGNORE INTO clock VALUES(1,'',0,0);
      CREATE TABLE IF NOT EXISTS slots(time INTEGER PRIMARY KEY, slot TEXT, recovered INTEGER, status TEXT, run_id TEXT);`);
    const value = apply(db);
    db.exec("COMMIT");
    return value;
  } finally {
    db.close();
  }
}

export function recoveryStatus(data: string) {
  if (!fs.existsSync(file(data))) return { minutes: 0, last: undefined };
  const db = new DatabaseSync(file(data), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const minutes = Number(db.prepare("SELECT minutes FROM clock WHERE id=1").get()?.minutes);
    const recent = db.prepare("SELECT * FROM slots ORDER BY time DESC LIMIT 1").get();
    const last = recent ? { slot: String(recent.slot), recovered: Boolean(recent.recovered),
      status: String(recent.status), runId: recent.run_id ? String(recent.run_id) : undefined } : undefined;
    return { minutes, last };
  } finally {
    db.close();
  }
}

export function configureRecovery(data: string, minutes: number, calendar: string, now = Date.now()) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
    throw new Error("Choose a whole number of minutes from 1 to 1440, or turn recovery off.");
  }
  transaction(data, db => db.prepare("UPDATE clock SET minutes=?,calendar=?,observed=? WHERE id=1")
    .run(minutes, calendar, now));
  return recoveryStatus(data);
}

export function resetRecovery(data: string) {
  if (fs.existsSync(file(data))) transaction(data, db => db.exec("UPDATE clock SET observed=0,calendar='' WHERE id=1"));
}

export async function scheduleTick(
  data: string, calendar: string, paused: boolean,
  execute: () => Promise<{ status?: string; runId?: string }>, now = Date.now(),
) {
  const current = shouldRunScheduledTick(calendar, new Date(now));
  const slot = transaction(data, db => {
    const clock = db.prepare("SELECT * FROM clock WHERE id=1").get();
    const observed = Number(clock?.observed);
    const minutes = Number(clock?.minutes);
    const same = clock?.calendar === calendar && observed > 0 && observed <= now;
    const lower = Math.max(observed + 1, now - minutes * minute);
    const candidate = paused ? undefined : current.due
      ? { time: Math.floor(now / minute) * minute, slotKey: current.slotKey }
      : same && minutes > 0 ? latestScheduledSlot(calendar, lower, now) : undefined;
    db.prepare("UPDATE clock SET calendar=?,observed=? WHERE id=1").run(paused ? "" : calendar, now);
    if (!candidate) return;
    const recovered = candidate.time < Math.floor(now / minute) * minute;
    const inserted = db.prepare("INSERT OR IGNORE INTO slots VALUES (?,?,?,'started',NULL)")
      .run(candidate.time, candidate.slotKey, Number(recovered));
    if (!inserted.changes) return;
    db.prepare("DELETE FROM slots WHERE time < ?").run(now - 32 * 86400000);
    return { ...candidate, recovered };
  });
  if (!slot) return { due: false, slotKey: current.slotKey };
  let status = "interrupted";
  let runId: string | undefined;
  try {
    const result = await execute();
    status = result.status ?? "unconfirmed";
    runId = result.runId;
    return { due: true, slotKey: slot.slotKey, recovered: slot.recovered, status, runId };
  } finally {
    transaction(data, db => {
      if (status === "skipped_locked") {
        db.prepare("DELETE FROM slots WHERE time=?").run(slot.time);
        db.prepare("UPDATE clock SET observed=? WHERE observed=? AND calendar=?").run(slot.time - 1, now, calendar);
      } else {
        db.prepare("UPDATE slots SET status=?,run_id=? WHERE time=?").run(status, runId ?? null, slot.time);
      }
    });
  }
}
