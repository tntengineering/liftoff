import fs from "node:fs";
import path from "node:path";
import type { AgentConfig } from "../config.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import type { AgentDatabase, AgentItemRecord, RunRecord } from "../storage/db.ts";
import type { RawSignalItem } from "./collector.ts";

export type ConnectorSourceSpec =
  | {
      id: string;
      type: "slack";
      enabled?: boolean;
      tokenEnvVar?: string;
      channels: string[];
      limit?: number;
    }
  | {
      id: string;
      type: "clickup";
      enabled?: boolean;
      tokenEnvVar?: string;
      listIds: string[];
      includeClosed?: boolean;
    }
  | {
      id: string;
      type: "hubspot";
      enabled?: boolean;
      tokenEnvVar?: string;
      objectType?: "tickets" | "deals" | "contacts";
      limit?: number;
    }
  | {
      id: string;
      type: "linear";
      enabled?: boolean;
      tokenEnvVar?: string;
      teamKey?: string;
      limit?: number;
    }
  | {
      id: string;
      type: "github";
      enabled?: boolean;
      tokenEnvVar?: string;
      repo: string;
      state?: "open" | "all";
      limit?: number;
    }
  | {
      id: string;
      type: "jira";
      enabled?: boolean;
      baseUrl?: string;
      emailEnvVar?: string;
      tokenEnvVar?: string;
      jql?: string;
      limit?: number;
    }
  | {
      id: string;
      type: "http-json";
      enabled?: boolean;
      url: string;
      authEnvVar?: string;
      itemsPath?: string;
      idField?: string;
      titleField?: string;
      textField?: string;
    };

export type NotificationSinkSpec =
  | {
      id: string;
      type: "slack-webhook";
      enabled?: boolean;
      webhookEnvVar?: string;
      onlyWhenActionRequired?: boolean;
    }
  | {
      id: string;
      type: "slack-channel";
      enabled?: boolean;
      tokenEnvVar?: string;
      channel: string;
      onlyWhenActionRequired?: boolean;
    }
  | {
      id: string;
      type: "teams-webhook";
      enabled?: boolean;
      webhookEnvVar?: string;
      onlyWhenActionRequired?: boolean;
    }
  | {
      id: string;
      type: "webhook";
      enabled?: boolean;
      url?: string;
      urlEnvVar?: string;
      authHeaderEnvVar?: string;
      onlyWhenActionRequired?: boolean;
    };

export interface ConnectorsConfigFile {
  useSampleSignalsWhenEmpty?: boolean;
  sources: ConnectorSourceSpec[];
  notifications: NotificationSinkSpec[];
  mcpServers?: string[];
}

export interface McpServerPreset {
  id: string;
  label: string;
  requiredEnvVars: string[];
  mcpConfig: {
    command: string;
    args: string[];
    env?: Record<string, string>;
  };
}

export const MCP_SERVER_PRESETS: Record<string, McpServerPreset> = {
  slack: {
    id: "slack",
    label: "Slack Workspace MCP",
    requiredEnvVars: ["SLACK_BOT_TOKEN", "SLACK_TEAM_ID"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-slack"],
      env: {
        SLACK_BOT_TOKEN: "${SLACK_BOT_TOKEN}",
        SLACK_TEAM_ID: "${SLACK_TEAM_ID}",
      },
    },
  },
  github: {
    id: "github",
    label: "GitHub Repositories & PRs MCP",
    requiredEnvVars: ["GITHUB_TOKEN"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: {
        GITHUB_PERSONAL_ACCESS_TOKEN: "${GITHUB_TOKEN}",
      },
    },
  },
  hubspot: {
    id: "hubspot",
    label: "HubSpot CRM MCP",
    requiredEnvVars: ["HUBSPOT_ACCESS_TOKEN"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@hubspot/mcp-server"],
      env: {
        PRIVATE_APP_ACCESS_TOKEN: "${HUBSPOT_ACCESS_TOKEN}",
      },
    },
  },
  linear: {
    id: "linear",
    label: "Linear Issues & Projects MCP",
    requiredEnvVars: ["LINEAR_API_KEY"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "mcp-remote", "https://mcp.linear.app/sse"],
      env: {
        LINEAR_API_KEY: "${LINEAR_API_KEY}",
      },
    },
  },
  clickup: {
    id: "clickup",
    label: "ClickUp Tasks & Docs MCP",
    requiredEnvVars: ["CLICKUP_API_TOKEN", "CLICKUP_TEAM_ID"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@taazkareem/clickup-mcp-server"],
      env: {
        CLICKUP_API_KEY: "${CLICKUP_API_TOKEN}",
        CLICKUP_TEAM_ID: "${CLICKUP_TEAM_ID}",
      },
    },
  },
  notion: {
    id: "notion",
    label: "Notion Workspace MCP",
    requiredEnvVars: ["NOTION_API_TOKEN"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@notionhq/notion-mcp-server"],
      env: {
        OPENAPI_MCP_HEADERS: '{"Authorization":"Bearer ${NOTION_API_TOKEN}","Notion-Version":"2022-06-28"}',
      },
    },
  },
};

export function connectorsConfigPath(repoDir: string): string {
  return process.env.AGENT_CONNECTORS_FILE
    ? path.resolve(process.env.AGENT_CONNECTORS_FILE)
    : path.join(repoDir, "agent", "connectors.json");
}

export function loadConnectorsConfig(repoDir: string): ConnectorsConfigFile {
  const filePath = connectorsConfigPath(repoDir);
  if (!fs.existsSync(filePath)) {
    return {
      useSampleSignalsWhenEmpty: true,
      sources: [],
      notifications: [],
      mcpServers: [],
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ConnectorsConfigFile>;
    return {
      useSampleSignalsWhenEmpty: raw.useSampleSignalsWhenEmpty ?? true,
      sources: Array.isArray(raw.sources) ? raw.sources : [],
      notifications: Array.isArray(raw.notifications) ? raw.notifications : [],
      mcpServers: Array.isArray(raw.mcpServers) ? raw.mcpServers : [],
    };
  } catch {
    return {
      useSampleSignalsWhenEmpty: true,
      sources: [],
      notifications: [],
      mcpServers: [],
    };
  }
}

export function saveConnectorsConfig(repoDir: string, cfg: ConnectorsConfigFile): string {
  const filePath = connectorsConfigPath(repoDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return filePath;
}

/**
 * Registers an official MCP preset into `agent/workspace/.mcp.json` (used automatically by
 * Claude Code / Codex / Gemini workspace & team runs) with zero code edits!
 */
export function enableMcpPreset(repoDir: string, workspaceDir: string, presetId: string): {
  mcpJsonPath: string;
  preset: McpServerPreset;
} {
  const preset = MCP_SERVER_PRESETS[presetId.toLowerCase()];
  if (!preset) {
    throw new Error(
      `Unknown MCP preset "${presetId}". Available presets: ${Object.keys(MCP_SERVER_PRESETS).join(", ")}`,
    );
  }

  fs.mkdirSync(workspaceDir, { recursive: true });
  const mcpJsonPath = path.join(workspaceDir, ".mcp.json");
  let existing: { mcpServers?: Record<string, unknown> } = { mcpServers: {} };
  if (fs.existsSync(mcpJsonPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8")) as {
        mcpServers?: Record<string, unknown>;
      };
    } catch {
      existing = { mcpServers: {} };
    }
  }
  existing.mcpServers = existing.mcpServers ?? {};
  existing.mcpServers[preset.id] = preset.mcpConfig;
  fs.writeFileSync(mcpJsonPath, JSON.stringify(existing, null, 2) + "\n", "utf8");

  const connCfg = loadConnectorsConfig(repoDir);
  const mcpList = new Set(connCfg.mcpServers ?? []);
  mcpList.add(preset.id);
  connCfg.mcpServers = [...mcpList];
  saveConnectorsConfig(repoDir, connCfg);

  return { mcpJsonPath, preset };
}

function getNestedValue(obj: unknown, dotPath: string): unknown {
  if (!dotPath) return obj;
  let cur: unknown = obj;
  for (const part of dotPath.split(".")) {
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

async function fetchFromSource(
  src: ConnectorSourceSpec,
  _db: AgentDatabase,
): Promise<RawSignalItem[]> {
  if (src.enabled === false) return [];

  switch (src.type) {
    case "slack": {
      const tokenEnv = src.tokenEnvVar ?? "SLACK_READ_TOKEN";
      const token = (process.env[tokenEnv] ?? process.env.SLACK_BOT_TOKEN ?? "").trim();
      if (!token) {
        throw new Error(`Connector "${src.id}" (slack) requires ${tokenEnv} to be set.`);
      }
      const items: RawSignalItem[] = [];
      const limit = Math.min(50, src.limit ?? 15);
      for (const channel of src.channels) {
        const url = `https://slack.com/api/conversations.history?channel=${encodeURIComponent(channel)}&limit=${limit}`;
        const resp = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(20_000),
        });
        const body = (await resp.json()) as {
          ok?: boolean;
          error?: string;
          messages?: Array<{ ts?: string; user?: string; text?: string }>;
        };
        if (!body.ok) {
          throw new Error(`Slack API error for channel ${channel}: ${body.error ?? resp.status}`);
        }
        for (const msg of body.messages ?? []) {
          if (!msg.ts || !msg.text?.trim()) continue;
          const iso = new Date(Number.parseFloat(msg.ts) * 1000).toISOString();
          const cleanText = scrubSecrets(msg.text.trim());
          items.push({
            id: `slack-${channel}-${msg.ts.replace(".", "")}`,
            title: cleanText.slice(0, 90),
            source: `slack:${channel}`,
            status: "open",
            updatedAt: iso,
            ownerHint: msg.user,
            evidence: [
              {
                id: `ev-${msg.ts.replace(".", "")}`,
                timestamp: iso,
                author: msg.user ?? "slack-user",
                text: cleanText,
              },
            ],
          });
        }
      }
      return items;
    }

    case "clickup": {
      const tokenEnv = src.tokenEnvVar ?? "CLICKUP_API_TOKEN";
      const token = (process.env[tokenEnv] ?? "").trim();
      if (!token) {
        throw new Error(`Connector "${src.id}" (clickup) requires ${tokenEnv} to be set.`);
      }
      const items: RawSignalItem[] = [];
      for (const listId of src.listIds) {
        const url = `https://api.clickup.com/api/v2/list/${encodeURIComponent(listId)}/task?include_closed=${src.includeClosed ? "true" : "false"}`;
        const resp = await fetch(url, {
          headers: { Authorization: token },
          signal: AbortSignal.timeout(30_000),
        });
        if (!resp.ok) {
          throw new Error(`ClickUp API HTTP ${resp.status} for list ${listId}`);
        }
        const body = (await resp.json()) as {
          tasks?: Array<{
            id?: string;
            name?: string;
            description?: string;
            url?: string;
            date_updated?: string;
            status?: { status?: string };
            assignees?: Array<{ username?: string }>;
          }>;
        };
        for (const t of body.tasks ?? []) {
          if (!t.id || !t.name) continue;
          const updatedIso = t.date_updated
            ? new Date(Number.parseInt(t.date_updated, 10)).toISOString()
            : new Date().toISOString();
          items.push({
            id: `cu-${t.id}`,
            title: scrubSecrets(t.name),
            source: "clickup",
            status: t.status?.status ?? "open",
            updatedAt: updatedIso,
            ownerHint: t.assignees?.[0]?.username,
            url: t.url,
            evidence: [
              {
                id: `ev-cu-${t.id}`,
                timestamp: updatedIso,
                author: t.assignees?.[0]?.username ?? "clickup",
                text: scrubSecrets((t.description ?? t.name).slice(0, 1200)),
              },
            ],
          });
        }
      }
      return items;
    }

    case "hubspot": {
      const tokenEnv = src.tokenEnvVar ?? "HUBSPOT_ACCESS_TOKEN";
      const token = (process.env[tokenEnv] ?? "").trim();
      if (!token) {
        throw new Error(`Connector "${src.id}" (hubspot) requires ${tokenEnv} to be set.`);
      }
      const objType = src.objectType ?? "tickets";
      const limit = Math.min(50, src.limit ?? 20);
      const props =
        objType === "deals"
          ? "dealname,dealstage,amount,hs_lastmodifieddate"
          : objType === "contacts"
            ? "email,firstname,lastname,lifecyclestage,lastmodifieddate"
            : "subject,content,hs_pipeline_stage,hs_ticket_priority,hs_lastmodifieddate";
      const url = `https://api.hubapi.com/crm/v3/objects/${objType}?limit=${limit}&properties=${encodeURIComponent(props)}`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(25_000),
      });
      if (!resp.ok) {
        throw new Error(`HubSpot API HTTP ${resp.status} for ${objType}`);
      }
      const body = (await resp.json()) as {
        results?: Array<{ id?: string; updatedAt?: string; properties?: Record<string, string | null> }>;
      };
      return (body.results ?? []).map((r) => {
        const p = r.properties ?? {};
        const title =
          p.subject || p.dealname || [p.firstname, p.lastname].filter(Boolean).join(" ") || p.email || `${objType}-${r.id}`;
        const detail = p.content || `Stage: ${p.dealstage ?? p.hs_pipeline_stage ?? p.lifecyclestage ?? "active"}`;
        const updatedIso = r.updatedAt ?? new Date().toISOString();
        return {
          id: `hs-${objType}-${r.id ?? "unknown"}`,
          title: scrubSecrets(title),
          source: `hubspot:${objType}`,
          status: p.hs_pipeline_stage ?? p.dealstage ?? "open",
          updatedAt: updatedIso,
          evidence: [
            {
              id: `ev-hs-${r.id ?? "1"}`,
              timestamp: updatedIso,
              author: "hubspot",
              text: scrubSecrets(detail.slice(0, 1200)),
            },
          ],
        };
      });
    }

    case "linear": {
      const tokenEnv = src.tokenEnvVar ?? "LINEAR_API_KEY";
      const token = (process.env[tokenEnv] ?? "").trim();
      if (!token) {
        throw new Error(`Connector "${src.id}" (linear) requires ${tokenEnv} to be set.`);
      }
      const limit = Math.min(50, src.limit ?? 20);
      const filterClause = src.teamKey
        ? `(first: ${limit}, filter: { team: { key: { eq: "${src.teamKey.replace(/"/g, "")}" } }, state: { type: { nin: ["completed", "canceled"] } } })`
        : `(first: ${limit}, filter: { state: { type: { nin: ["completed", "canceled"] } } })`;
      const query = `{ issues${filterClause} { nodes { id identifier title description updatedAt state { name } assignee { name } } } }`;
      const resp = await fetch("https://api.linear.app/graphql", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: token,
        },
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!resp.ok) {
        throw new Error(`Linear API HTTP ${resp.status}`);
      }
      const body = (await resp.json()) as {
        data?: {
          issues?: {
            nodes?: Array<{
              identifier?: string;
              title?: string;
              description?: string;
              updatedAt?: string;
              state?: { name?: string };
              assignee?: { name?: string };
            }>;
          };
        };
      };
      return (body.data?.issues?.nodes ?? []).map((n) => {
        const id = n.identifier ?? "LIN";
        const updatedIso = n.updatedAt ?? new Date().toISOString();
        return {
          id,
          title: scrubSecrets(n.title ?? id),
          source: "linear",
          status: n.state?.name ?? "open",
          updatedAt: updatedIso,
          ownerHint: n.assignee?.name,
          evidence: [
            {
              id: `ev-${id}`,
              timestamp: updatedIso,
              author: n.assignee?.name ?? "linear",
              text: scrubSecrets((n.description || n.title || "").slice(0, 1200)),
            },
          ],
        };
      });
    }

    case "github": {
      const tokenEnv = src.tokenEnvVar ?? "GITHUB_TOKEN";
      const token = (process.env[tokenEnv] ?? "").trim();
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": "liftoff-agent",
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const limit = Math.min(50, src.limit ?? 20);
      const state = src.state ?? "open";
      const url = `https://api.github.com/repos/${src.repo}/issues?state=${state}&per_page=${limit}`;
      const resp = await fetch(url, { headers, signal: AbortSignal.timeout(25_000) });
      if (!resp.ok) {
        throw new Error(`GitHub API HTTP ${resp.status} for ${src.repo}`);
      }
      const rows = (await resp.json()) as Array<{
        number?: number;
        title?: string;
        body?: string | null;
        state?: string;
        updated_at?: string;
        html_url?: string;
        user?: { login?: string };
        assignee?: { login?: string } | null;
      }>;
      return rows.map((r) => {
        const id = `gh-${r.number ?? 0}`;
        const updatedIso = r.updated_at ?? new Date().toISOString();
        return {
          id,
          title: scrubSecrets(r.title ?? id),
          source: `github:${src.repo}`,
          status: r.state ?? "open",
          updatedAt: updatedIso,
          ownerHint: r.assignee?.login ?? r.user?.login,
          url: r.html_url,
          evidence: [
            {
              id: `ev-${id}`,
              timestamp: updatedIso,
              author: r.user?.login ?? "github",
              text: scrubSecrets((r.body || r.title || "").slice(0, 1200)),
            },
          ],
        };
      });
    }

    case "jira": {
      const baseUrl = (src.baseUrl ?? process.env.JIRA_BASE_URL ?? "").trim().replace(/\/+$/, "");
      const email = (process.env[src.emailEnvVar ?? "JIRA_EMAIL"] ?? "").trim();
      const token = (process.env[src.tokenEnvVar ?? "JIRA_API_TOKEN"] ?? "").trim();
      if (!baseUrl || !email || !token) {
        throw new Error(
          `Connector "${src.id}" (jira) requires JIRA_BASE_URL, ${src.emailEnvVar ?? "JIRA_EMAIL"}, and ${src.tokenEnvVar ?? "JIRA_API_TOKEN"}.`,
        );
      }
      const limit = Math.min(50, src.limit ?? 20);
      const jql = src.jql ?? "statusCategory != Done ORDER BY updated DESC";
      const basicAuth = Buffer.from(`${email}:${token}`, "utf8").toString("base64");
      const url = `${baseUrl}/rest/api/3/search?jql=${encodeURIComponent(jql)}&maxResults=${limit}&fields=summary,status,assignee,updated,description`;
      const resp = await fetch(url, {
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${basicAuth}`,
        },
        signal: AbortSignal.timeout(25_000),
      });
      if (!resp.ok) {
        throw new Error(`Jira API HTTP ${resp.status}`);
      }
      const body = (await resp.json()) as {
        issues?: Array<{
          key?: string;
          fields?: {
            summary?: string;
            updated?: string;
            status?: { name?: string };
            assignee?: { displayName?: string; emailAddress?: string } | null;
          };
        }>;
      };
      return (body.issues ?? []).map((iss) => {
        const key = iss.key ?? "JIRA";
        const f = iss.fields ?? {};
        const updatedIso = f.updated ?? new Date().toISOString();
        const owner = f.assignee?.emailAddress ?? f.assignee?.displayName;
        const summary = scrubSecrets(f.summary ?? key);
        return {
          id: key,
          title: summary,
          source: "jira",
          status: f.status?.name ?? "open",
          updatedAt: updatedIso,
          ownerHint: owner,
          url: `${baseUrl}/browse/${key}`,
          evidence: [
            {
              id: `ev-${key}`,
              timestamp: updatedIso,
              author: owner ?? "jira",
              text: summary,
            },
          ],
        };
      });
    }

    case "http-json": {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (src.authEnvVar) {
        const tok = (process.env[src.authEnvVar] ?? "").trim();
        if (!tok) {
          throw new Error(`Connector "${src.id}" (http-json) requires ${src.authEnvVar} to be set.`);
        }
        headers.Authorization = tok.toLowerCase().startsWith("bearer ") ? tok : `Bearer ${tok}`;
      }
      const resp = await fetch(src.url, { headers, signal: AbortSignal.timeout(25_000) });
      if (!resp.ok) {
        throw new Error(`HTTP JSON connector "${src.id}" returned HTTP ${resp.status}`);
      }
      const body = await resp.json();
      const rawList = src.itemsPath ? getNestedValue(body, src.itemsPath) : body;
      const arr = Array.isArray(rawList) ? rawList : [rawList];
      const idField = src.idField ?? "id";
      const titleField = src.titleField ?? "title";
      const textField = src.textField ?? "description";

      return arr
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
        .map((row, idx) => {
          const id = String(row[idField] ?? `${src.id}-${idx + 1}`);
          const title = scrubSecrets(String(row[titleField] ?? row.name ?? id));
          const detail = scrubSecrets(
            String(row[textField] ?? row.text ?? row.summary ?? JSON.stringify(row)).slice(0, 1200),
          );
          const nowIso = new Date().toISOString();
          return scrubJsonValue({
            id,
            title,
            source: src.id,
            status: String(row.status ?? "open"),
            updatedAt: String(row.updatedAt ?? row.updated_at ?? nowIso),
            evidence: [
              {
                id: `ev-${id.replace(/[^a-zA-Z0-9_-]/g, "") || idx}`,
                timestamp: nowIso,
                author: src.id,
                text: detail,
              },
            ],
          });
        });
    }
  }
}

/**
 * Collects items across all enabled declarative `sources` in `agent/connectors.json`.
 */
export async function collectConfiguredConnectorSignals(
  config: AgentConfig,
  db: AgentDatabase,
): Promise<{ items: RawSignalItem[]; activeSourcesCount: number; useSampleFallback: boolean }> {
  const connCfg = loadConnectorsConfig(config.repoDir);
  const enabledSources = connCfg.sources.filter((s) => s.enabled !== false);
  if (enabledSources.length === 0) {
    return {
      items: [],
      activeSourcesCount: 0,
      useSampleFallback: connCfg.useSampleSignalsWhenEmpty !== false,
    };
  }

  const allItems: RawSignalItem[] = [];
  for (const src of enabledSources) {
    const batch = await fetchFromSource(src, db);
    allItems.push(...batch);
  }
  return {
    items: allItems,
    activeSourcesCount: enabledSources.length,
    useSampleFallback: false,
  };
}

/**
 * Dispatches zero-code outbound notifications (`slack-webhook`, `slack-channel`, or `webhook`)
 * declared in `agent/connectors.json` after a completed run.
 */
export async function dispatchConfiguredNotifications(opts: {
  config: AgentConfig;
  run: RunRecord;
  items: AgentItemRecord[];
}): Promise<number> {
  const { config, run, items } = opts;
  const connCfg = loadConnectorsConfig(config.repoDir);
  const sinks = connCfg.notifications.filter((n) => n.enabled !== false);
  if (sinks.length === 0) return 0;

  const urgentItems = items.filter((i) => i.actionRequired);
  const textLines = [
    `*${config.name}* — Run \`${run.runId}\` (${run.itemsActionRequired}/${run.itemsTotal} action required)`,
    run.summaryMarkdown.split(/\r?\n/)[0] ?? "",
    ...urgentItems
      .slice(0, 5)
      .map((i) => `• *[${i.priority.toUpperCase()}]* ${i.title} — _${i.nextStep}_ (${i.owner})`),
  ].filter(Boolean);
  const messageText = scrubSecrets(textLines.join("\n"));

  let sentCount = 0;
  for (const sink of sinks) {
    if (sink.onlyWhenActionRequired && run.itemsActionRequired === 0) {
      continue;
    }

    if (sink.type === "slack-webhook") {
      const url = (process.env[sink.webhookEnvVar ?? "SLACK_WEBHOOK_URL"] ?? "").trim();
      if (!url) continue;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: messageText }),
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.ok) sentCount += 1;
    } else if (sink.type === "slack-channel") {
      const token = (process.env[sink.tokenEnvVar ?? "SLACK_BOT_TOKEN"] ?? "").trim();
      if (!token) continue;
      const resp = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ channel: sink.channel, text: messageText }),
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.ok) sentCount += 1;
    } else if (sink.type === "teams-webhook") {
      const url = (process.env[sink.webhookEnvVar ?? "TEAMS_WEBHOOK_URL"] ?? "").trim();
      if (!url) continue;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          "@type": "MessageCard",
          "@context": "http://schema.org/extensions",
          summary: `${config.name} — Run ${run.runId}`,
          themeColor: run.itemsActionRequired > 0 ? "E11D48" : "10B981",
          title: `${config.name} (${run.itemsActionRequired}/${run.itemsTotal} action required)`,
          text: messageText.replace(/\n/g, "<br/>"),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.ok) sentCount += 1;
    } else if (sink.type === "webhook") {
      const targetUrl = (
        sink.url ?? (sink.urlEnvVar ? process.env[sink.urlEnvVar] : "") ?? ""
      ).trim();
      if (!targetUrl) continue;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (sink.authHeaderEnvVar && process.env[sink.authHeaderEnvVar]?.trim()) {
        headers.Authorization = process.env[sink.authHeaderEnvVar]!.trim();
      }
      const resp = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          agent: { slug: config.slug, name: config.name },
          run,
          items,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.ok) sentCount += 1;
    }
  }

  return sentCount;
}
