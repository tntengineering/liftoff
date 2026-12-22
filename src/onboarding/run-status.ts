import fs from "node:fs";
import path from "node:path";
import { LocalChecks } from "./local-checks.ts";
import { STORAGE_KEYS } from "../storage/adapter.ts";
import { AgentDatabase } from "../storage/db.ts";
import { nextScheduledRuns, parseHumanSchedule } from "./schedule.ts";

function read(file: string) {
  if (!fs.existsSync(file)) return {};
  const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!value || typeof value !== "object") throw new Error("Unreadable run status");
  return value;
}

function liveProcess(value: unknown) {
  if (!value || typeof value !== "object") return false;
  if (!("pid" in value) || typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid <= 0) return false;
  try {
    process.kill(value.pid, 0);
    return true;
  } catch {
    return false;
  }
}

const timerFile = "scheduler-status.json";

export function recordScheduler(dataDir: string, calendar?: string) {
  const file = path.join(dataDir, timerFile);
  try {
    if (calendar) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, calendar, at: Date.now() }), { mode: 0o600 });
    } else {
      const old = read(file);
      if ("pid" in old && old.pid === process.pid) fs.unlinkSync(file);
    }
  } catch {
    // A missing heartbeat leaves the schedule unconfirmed.
  }
}

export interface RunStatus {
  state: string;
  lastSuccess?: string;
  next?: string;
  expected?: string;
  delivery?: string;
  location: string;
  localCheck?: { last?: string; next?: string; failed: boolean };
}

export function readRunStatus(dir: string, env: Record<string, string>, paused: boolean, hosted: boolean, now = new Date()): RunStatus {
  const result: RunStatus = {
    state: paused ? "Paused" : "Status unknown",
    location: hosted ? "Hosted · last local evidence" : "This computer",
  };
  try {
    const local = new LocalChecks(dir).status();
    if (local) {
      result.localCheck = {
        last: local.lastSuccess,
        next: !local.blocked && local.timer && Date.parse(local.timer.next) > now.getTime() && liveProcess(local.timer)
          ? local.timer.next : undefined,
        failed: Boolean(local.results[0]?.error),
      };
    }
    const dataDir = path.resolve(dir, env.AGENT_DATA_DIR || ".agent-data");
    const file = path.join(dataDir, "agent.db");
    if (fs.existsSync(file)) {
      const db = new AgentDatabase(file, { readOnly: true });
      try {
        result.lastSuccess = db.lastCompletedAt();
      } finally {
        db.close();
      }
    }
    const storage = env.STORAGE_BACKEND === "none" ? dataDir : path.join(dataDir, "bucket");
    const recent = read(path.join(storage, STORAGE_KEYS.pipelineStatus));
    const status = "state" in recent && !("preview" in recent && recent.preview) ? recent.state : undefined;
    if (status && "delivery" in recent && recent.delivery && typeof recent.delivery === "object" &&
        "status" in recent.delivery && typeof recent.delivery.status === "string") result.delivery = recent.delivery.status;
    if (paused) return result;
    const timer = read(path.join(dataDir, timerFile));
    const live = "at" in timer && typeof timer.at === "number" && Math.abs(now.getTime() - timer.at) <= 60_000 &&
      "calendar" in timer && typeof timer.calendar === "string" && liveProcess(timer) ? timer.calendar : undefined;
    const calendar = live || env.AGENT_SCHEDULE_ONCALENDAR ||
      (env.AGENT_SCHEDULE ? parseHumanSchedule(env.AGENT_SCHEDULE, env.AGENT_TIMEZONE).onCalendar : undefined);
    if (live) result.next = nextScheduledRuns(live, now).runs[0]?.toISOString();
    if (result.lastSuccess && calendar) {
      result.expected = nextScheduledRuns(calendar, new Date(result.lastSuccess)).runs[0]?.toISOString();
    }
    if (status === "running") {
      const age = "updatedAt" in recent && typeof recent.updatedAt === "string" ? now.getTime() - Date.parse(recent.updatedAt) : Infinity;
      result.state = age >= 0 && age < 900_000 && liveProcess(read(path.join(dataDir, ".liftoff-runner.lock"))) ? "Running" : "Stale";
    } else if (status === "failed" || status === "held") {
      result.state = status === "failed" ? "Failed" : "Held";
    } else if (result.expected && Date.parse(result.expected) + 300_000 < now.getTime()) {
      result.state = hosted && !live ? "Stale" : "Overdue";
    } else if (live && result.next) result.state = "Scheduled";
    else if (!hosted) result.state = result.lastSuccess ? "Last run completed" :
      calendar && calendar !== "disabled" ? "Schedule saved" : "Never run";
  } catch {
    result.next = undefined;
  }
  return result;
}

export function describeRunStatus(status: RunStatus) {
  const next = status.next ? "Next " + status.next : "Next run unconfirmed";
  const local = status.localCheck;
  return [status.location, "AI last success " + (status.lastSuccess ?? "unconfirmed"), next,
    local ? "Local check " + (local.failed ? "failed · " : "") + "last success " + (local.last ?? "none") +
      (local.next ? " · next " + local.next : " · no confirmed timer") : "",
    "Delivery at finish " + (status.delivery ?? "unconfirmed"),
    ["failed", "partial", "unknown"].includes(status.delivery ?? "") ? "Review notifications in Setup Studio" : ""].filter(Boolean).join(" · ");
}
