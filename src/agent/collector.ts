import fs from "node:fs";
import path from "node:path";
import type { AgentConfig } from "../config.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import type { AgentDatabase } from "../storage/db.ts";
import { collectConfiguredConnectorSignals } from "./connectors.ts";
import type { LandingPageInspection } from "./web-watcher.ts";

export interface EvidenceEntry {
  id: string;
  timestamp: string;
  author: string;
  text: string;
}

export interface RawSignalItem {
  id: string;
  title: string;
  source: string;
  status: string;
  updatedAt: string;
  ownerHint?: string;
  url?: string;
  fields?: Record<string, string>;
  landingPage?: LandingPageInspection;
  evidence: EvidenceEntry[];
}

/**
 * Collects inbound items for the current run and scrubs any embedded URL tokens/secrets
 * immediately upon arrival.
 *
 * MIGRATION HOOK: Replace or extend this function with your own data sources
 * (e.g., GitHub PRs/Issues, Linear, ClickUp, Slack channels, Gmail, Postgres, or REST APIs).
 * Use `db.getState("watermark")` / `db.setState("watermark", ...)` for incremental cursors!
 */
export async function collectSignals(
  config: AgentConfig,
  db: AgentDatabase,
): Promise<RawSignalItem[]> {
  if (!config.signalsFile) {
    return (await collectConfiguredConnectorSignals(config, db)).items;
  }

  const customFile = path.resolve(config.repoDir, config.signalsFile);
  const rawText = fs.readFileSync(customFile, "utf8");
  const parsed = JSON.parse(rawText) as RawSignalItem[];
  if (!Array.isArray(parsed) || parsed.some((item) =>
    !item || typeof item.id !== "string" || typeof item.title !== "string" ||
    !Array.isArray(item.evidence) || item.evidence.some((ev) => !ev || typeof ev.text !== "string")
  )) {
    throw new Error("Expected a JSON array of records with an id, title and evidence.");
  }

  return parsed.map((item) =>
    scrubJsonValue({
      ...item,
      title: scrubSecrets(item.title),
      evidence: (item.evidence ?? []).map((ev) => ({
        ...ev,
        text: scrubSecrets(ev.text),
      })),
    }),
  );
}

/**
 * Renders a signal into a plain-text evidence packet for structured LLM evaluation.
 */
export function renderSignalPacket(item: RawSignalItem): string {
  const lines = [
    `ID: ${item.id}`,
    `Title: ${item.title}`,
    `Source: ${item.source}`,
    `Status: ${item.status}`,
    `Updated: ${item.updatedAt}`,
  ];
  if (item.ownerHint) {
    lines.push(`Owner Hint: ${item.ownerHint}`);
  }
  lines.push("Evidence:");
  for (const ev of item.evidence) {
    lines.push(`  - [${ev.id}] (${ev.timestamp} by ${ev.author}): ${ev.text}`);
  }
  return lines.join("\n");
}
