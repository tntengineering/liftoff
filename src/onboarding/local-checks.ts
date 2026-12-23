import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { collectSignals, type RawSignalItem } from "../agent/collector.ts";
import { loadConnectorsConfig, saveConnectorsConfig } from "../agent/connectors.ts";
import { accountKey } from "../agent/business-accounts.ts";
import { removeVaultSecret } from "../security/vault.ts";
import { isEmergencyLockdownActive } from "../security/defense-layers.ts";
import { loadConfig, parseEnvFileContent } from "../config.ts";
import { AgentDatabase } from "../storage/db.ts";
import { evaluateRecipeItem, type PracticePreviewFinding } from "./recipes.ts";

export const LOCAL_INTERVALS = [1, 5, 15, 30, 60, 120, 240, 1440];

type Change = "New" | "Recurring" | "Resolved";

interface CheckResult {
  durationMs?: number;
  at: string;
  trigger: "start" | "manual" | "scheduled";
  count: number;
  attention: number;
  findings: (PracticePreviewFinding & { change?: Change })[];
  comparedTo?: string;
  error?: string;
}

function compareFindings(result: CheckResult, prior: CheckResult | undefined, source: Selection) {
  if (!result.count || result.count !== result.findings.length || prior && prior.count !== prior.findings.length) return;
  const sheet = source.snapshot || source.type === "google-sheets";
  if (!sheet && source.type !== "meta-spend") return;
  if (source.type === "google-sheets" && (result.count >= 100 || (prior?.count ?? 0) >= 100)) return;
  const key = (f: PracticePreviewFinding) => sheet ? f.title : f.itemId;
  const previous = new Map(prior?.findings.map(f => [key(f), f]));
  if (previous.size !== (prior?.count ?? 0) || new Set(result.findings.map(key)).size !== result.count) return;
  result.comparedTo = prior?.at;
  for (const row of result.findings) {
    const previousRow = previous.get(key(row));
    const wasFlagged = previousRow?.actionRequired;
    if (previousRow && source.recipe === "ad-spend-guard") {
      const currency = (item: PracticePreviewFinding) => item.explanation.match(/[$€£]/)?.[0] ?? "";
      if (currency(row) !== currency(previousRow) || row.title !== previousRow.title) continue;
    }
    if (row.actionRequired) row.change = wasFlagged ? "Recurring" : "New";
    else if (wasFlagged && row.priority === "low") row.change = "Resolved";
  }
  const rank = (f: CheckResult["findings"][number]) => f.change === "New" ? 0 : f.actionRequired ? 1 : f.change ? 2 : 3;
  result.findings.sort((a, b) => rank(a) - rank(b));
}

interface History {
  timer?: { pid: number; next: string };
  interval?: number;
  lastSuccess?: string;
  results: CheckResult[];
}

function selectedSource(repoDir: string) {
  const file = path.join(repoDir, "agent.config.env");
  if (!fs.existsSync(file)) return;
  const env = parseEnvFileContent(fs.readFileSync(file, "utf8"));
  const recipe = env.ACTIVE_RECIPE_ID;
  if (!recipe || !["ad-spend-guard", "call-lead-scorer", "landing-page-qa"].includes(recipe)) return;
  const sources = loadConnectorsConfig(repoDir).sources.filter(s => s.enabled !== false);
  const source = sources[0];
  const snapshot = env.AGENT_SIGNALS_FILE === ".agent-data/imported-signals.json";
  let label: string;
  if (snapshot && !sources.length && recipe !== "landing-page-qa") {
    label = "Pasted rows";
  } else if (env.AGENT_SIGNALS_FILE || !source || sources.length !== 1) {
    return;
  } else if (source.type === "web-diff" && source.monitorLandingPage && source.urls.length === 1 && source.urls[0]?.startsWith("https://")) {
    label = new URL(source.urls[0]).hostname;
  } else if (source.type === "http-json" && source.requireSignalRows && source.url.startsWith("https://")) {
    label = new URL(source.url).hostname;
  } else if (source.type === "google-sheets") {
    label = "Google Sheets";
  } else if (source.type === "meta-spend") {
    label = "Meta Ads";
  } else if (source.type === "hubspot-calls") {
    label = "HubSpot calls";
  } else {
    return;
  }
  const key = createHash("sha256").update(JSON.stringify([recipe, sources, snapshot])).digest("hex");
  const blocked = isEmergencyLockdownActive(env) || [env.AGENT_PAUSED, process.env.AGENT_PAUSED]
    .some(value => /^(?:true|1|yes|on)$/i.test(value ?? ""));
  const imported = path.join(repoDir, ".agent-data", "imported-signals.json");
  const importedAt = snapshot ? fs.statSync(imported, { throwIfNoEntry: false })?.mtime.toISOString() : undefined;
  return { key, env, recipe, label, snapshot, blocked, importedAt, type: source?.type };
}

type Selection = NonNullable<ReturnType<typeof selectedSource>>;

// Each setup process owns its timer. An SQLite write lock releases automatically on process exit.
export class LocalChecks {
  private repoDir: string;
  private dir: string;
  private timer?: NodeJS.Timeout;
  private lease?: DatabaseSync;
  private activeKey?: string;
  private busy = false;
  private nextAt?: string;
  private pausedKey?: string;
  private problem?: string;
  private closed = false;

  constructor(repoDir: string) {
    this.repoDir = repoDir;
    this.dir = path.join(repoDir, ".agent-data", "local-checks");
  }

  private acquire() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lease = new DatabaseSync(path.join(this.dir, "timer.db"));
    try {
      lease.exec("BEGIN IMMEDIATE");
      this.lease = lease;
    } catch {
      lease.close();
      throw new Error("Another Setup Studio owns the local checks. Pause them there first.");
    }
  }

  private release() {
    this.lease?.close();
    this.lease = undefined;
  }

  private history(key: string): History {
    const file = path.join(this.dir, key + ".db");
    if (!fs.existsSync(file)) return { results: [] };
    const db = new AgentDatabase(file, { readOnly: true });
    try {
      return db.getState<History>("checks") ?? { results: [] };
    } finally {
      db.close();
    }
  }

  status() {
    const source = selectedSource(this.repoDir);
    if (this.activeKey && (!source || source.key !== this.activeKey || source.blocked)) this.pause();
    if (!source) return;
    const { key, snapshot, label, blocked } = source;
    const history = this.history(key);
    return {
      key, label, snapshot, blocked, ...history, recipe: source.recipe, type: source.type, importedAt: source.importedAt,
      active: this.activeKey === key,
      paused: this.pausedKey === key,
      busy: this.busy,
      nextAt: this.nextAt,
      problem: this.problem,
    };
  }

  pause() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.nextAt = undefined;
    if (this.activeKey && this.lease) {
      const file = path.join(this.dir, this.activeKey + ".db");
      if (fs.existsSync(file)) {
        const db = new AgentDatabase(file);
        try {
          const history = db.getState<History>("checks");
          if (history?.timer?.pid === process.pid) {
            delete history.timer;
            db.setState("checks", history);
          }
        } finally {
          db.close();
        }
      }
    }
    this.pausedKey = this.activeKey ?? this.pausedKey;
    this.activeKey = undefined;
    if (!this.busy) this.release();
  }

  close() {
    this.closed = true;
    this.pause();
  }

  disconnect(key: string) {
    const source = selectedSource(this.repoDir);
    if (!source || source.snapshot || source.key !== key || this.busy) {
      throw new Error("Refresh the page and wait for current checks to finish first.");
    }
    if (!this.lease) this.acquire();
    this.pause();
    const connections = loadConnectorsConfig(this.repoDir);
    const current = connections.sources.find(s => s.enabled !== false);
    if (!current) throw new Error("No active connection.");
    connections.sources = connections.sources.filter(s => s !== current);
    saveConnectorsConfig(this.repoDir, connections);
    try {
      if (current.type === "meta-spend" || current.type === "hubspot-calls") {
        removeVaultSecret(this.repoDir, accountKey(current));
      } else if (current.type === "google-sheets") {
        removeVaultSecret(this.repoDir, "GOOGLE_SHEETS_REFRESH_TOKEN");
      }
    } catch {
      throw new Error("Source disconnected. Unlock the vault to remove the saved account token manually.");
    }
  }

  async control(action: string, key: string, interval?: number, firstRead?: RawSignalItem[]) {
    const source = selectedSource(this.repoDir);
    if (!source || source.key !== key) throw new Error("The source changed. Refresh the page before continuing.");
    if (action === "pause") {
      this.pause();
      return;
    }
    if (this.closed || this.busy) throw new Error("A check is already in progress. Refresh in a moment.");
    if (source.blocked) throw new Error("This agent is paused or locked. Review its settings first.");
    if (action !== "start" && action !== "check") throw new Error("Choose a local check action.");
    if (this.activeKey && (action === "start" || this.activeKey !== key)) {
      throw new Error("Pause the current schedule first.");
    }
    if (action === "start" && !LOCAL_INTERVALS.includes(interval ?? 0)) throw new Error("Choose a check frequency.");
    if (!this.lease) this.acquire();
    if (action === "start") {
      this.activeKey = key;
      this.pausedKey = undefined;
    }
    this.problem = undefined;
    await this.run(source, action === "start" ? "start" : "manual", action === "start" ? interval : undefined, firstRead);
  }

  private schedule(key: string, interval: number) {
    clearTimeout(this.timer);
    const delay = interval * 60_000;
    this.nextAt = new Date(Date.now() + delay).toISOString();
    this.timer = setTimeout(async () => {
      try {
        const source = selectedSource(this.repoDir);
        if (!source || source.key !== key || source.blocked || this.activeKey !== key) return this.pause();
        if (this.busy) return this.schedule(key, interval);
        this.nextAt = undefined;
        await this.run(source, "scheduled", interval);
      } catch {
        this.pause();
        this.problem = "Could not save the check. Check available disk space and folder permissions, then resume.";
      }
    }, delay);
    this.timer.unref();
  }

  private async run(source: Selection, trigger: CheckResult["trigger"], interval?: number, firstRead?: RawSignalItem[]) {
    this.busy = true;
    let db: AgentDatabase | undefined;
    try {
      db = new AgentDatabase(path.join(this.dir, source.key + ".db"));
      const history = db.getState<History>("checks") ?? { results: [] };
      if (interval) history.interval = interval;
      const started = Date.now();
      const result: CheckResult = { trigger, at: "", count: 0, attention: 0, findings: [] };
      try {
        const config = loadConfig({
          ...source.env,
          AGENT_REPO_DIR: this.repoDir,
          AGENT_SIGNALS_FILE: source.env.AGENT_SIGNALS_FILE || "",
          STORAGE_BACKEND: "local",
        });
        const rows = firstRead ?? await collectSignals(config, db);
        const findings = rows.map(row => evaluateRecipeItem(source.recipe, row));
        result.count = findings.length;
        result.attention = findings.filter(f => f.actionRequired).length;
        result.findings = findings.sort((a, b) => Number(b.actionRequired) - Number(a.actionRequired)).slice(0, 100);
        compareFindings(result, history.results.find(row => !row.error && row.count > 0), source);
      } catch {
        result.error = source.snapshot ? "Could not read the saved rows. Paste the spreadsheet again and retry."
          : source.type === "google-sheets" ? "Check tab access, column formats and Google sign-in before retrying."
          : source.type === "meta-spend" ? "Check your campaign ID and Meta ads_read permission before retrying."
          : source.type === "hubspot-calls" ? "Check your HubSpot token and permission to read calls before retrying."
          : "Could not read the source. Check the address, connection and account access, then retry.";
      }
      result.durationMs = Math.max(0, Date.now() - started);
      result.at = new Date().toISOString();
      if (!result.error) history.lastSuccess = result.at;
      history.results = [result, ...history.results.slice(0, 9)];
      if (this.activeKey === source.key && interval) this.schedule(source.key, interval);
      history.timer = this.nextAt && this.activeKey === source.key ? { pid: process.pid, next: this.nextAt } : undefined;
      db.setState("checks", history);
    } catch {
      this.pause();
      throw new Error("Could not save the check. Check disk space and folder permissions.");
    } finally {
      db?.close();
      this.busy = false;
      if (!this.activeKey) this.release();
    }
  }
}

export type LocalCheckStatus = ReturnType<LocalChecks["status"]>;
