import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type AgentConfig, parseEnvFileContent } from "../config.ts";
import { assertSafeExternalUrl, safeExternalFetch } from "../security/network-guard.ts";
import { assertNotInEmergencyLockdown } from "../security/defense-layers.ts";
import { CMS_CONNECTOR_CATALOG } from "../security/draft-staging.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import { loadUnlockedVaultSecrets, withScopedVaultSecrets } from "../security/vault.ts";
import {
  readInboundWebhookEvents,
  signOutboundWebhookHeaders,
} from "../security/webhook-verify.ts";
import {
  AgentDatabase,
  canonicalJson,
  sha256Hex,
  type AgentItemRecord,
  type NotificationDeliveryReport,
  type NotificationDestination,
  openReadOnlySqlite,
  type RunRecord,
  type StagedActionRecord,
} from "../storage/db.ts";
import { createStorageAdapter, STORAGE_KEYS, type StorageAdapter } from "../storage/index.ts";
import {
  appendDelivery, attemptNotification, readDeliveryReport, selectedDelivery, summarizeDelivery,
  type DeliveryJournal, type DeliverySelection, type PlannedNotification,
} from "./delivery.ts";
import { shouldHoldOutbound } from "./trust-dial.ts";
import {
  type BotBridgeProvider,
  configureBotBridge,
  type ConfigureBotBridgeResult,
  normalizeBotBridgeProvider,
} from "./bot-bridges.ts";
import type { RawSignalItem } from "./collector.ts";
import { readBusinessAccount, type BusinessSource } from "./business-accounts.ts";
import { collectGoogleSheetsSignals, type GoogleSheetsSource } from "./google-sheets.ts";
import { collectTableRowDiffSignals, type TableRowsSourceSpec } from "./table-rows.ts";
import {
  type ComputerUseVisionEngine,
  configureComputerUse,
  type ConfigureComputerUseResult,
  inspectComputerUseEnvironment,
  normalizeComputerUseVisionEngine,
  PlaywrightXvfbSandboxRunner,
  runComputerUseAgent,
  SimulatedBrowserSandboxRunner,
} from "./computer-use.ts";
import { fetchPeerAgentState, resolveMeshSecret } from "./peer-mesh.ts";
import { collectWatchedFolderSignals } from "./watched-folder.ts";
import { collectWebDiffSignals, type WebDiffSourceSpec } from "./web-watcher.ts";

export type ConnectorSourceSpec =
  | BusinessSource
  | GoogleSheetsSource
  | TableRowsSourceSpec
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
      type: "gmail";
      enabled?: boolean;
      tokenEnvVar?: string;
      query?: string;
      limit?: number;
    }
  | {
      id: string;
      type: "outlook";
      enabled?: boolean;
      tokenEnvVar?: string;
      mailbox?: string;
      filter?: string;
      limit?: number;
    }
  | {
      id: string;
      type: "zendesk";
      enabled?: boolean;
      subdomain?: string;
      baseUrl?: string;
      emailEnvVar?: string;
      tokenEnvVar?: string;
      query?: string;
      limit?: number;
    }
  | {
      id: string;
      type: "servicenow";
      enabled?: boolean;
      instanceUrl?: string;
      tokenEnvVar?: string;
      userEnvVar?: string;
      passwordEnvVar?: string;
      table?: string;
      query?: string;
      limit?: number;
    }
  | {
      id: string;
      type: "sql-poll";
      enabled?: boolean;
      engine:
        | "postgres"
        | "mysql"
        | "sqlite"
        | "bigquery"
        | "snowflake"
        | "databricks"
        | "clickhouse"
        | "posthog";
      connectionEnvVar?: string;
      sqlitePath?: string;
      projectId?: string;
      datasetId?: string;
      location?: string;
      maxBytesBilled?: number;
      snowflakeAccount?: string;
      databricksHost?: string;
      warehouseId?: string;
      catalog?: string;
      clickhouseUrl?: string;
      clickhouseUser?: string;
      posthogHost?: string;
      warehouse?: string;
      database?: string;
      schema?: string;
      role?: string;
      cursorColumn?: string;
      initialCursor?: string;
      query: string;
      idColumn?: string;
      titleColumn?: string;
      textColumn?: string;
      ownerColumn?: string;
    }
  | {
      id: string;
      type: "dbt";
      enabled?: boolean;
      accountId?: string;
      environmentId?: string;
      jobId?: string;
      host?: string;
      semanticLayerUrl?: string;
      tokenEnvVar?: string;
      manifestPath?: string;
      runResultsPath?: string;
      metrics?: string[];
      groupBy?: string[];
      onlyFailuresOrAnomalies?: boolean;
      limit?: number;
    }
  | {
      id: string;
      type: "clay" | "inbound-webhook";
      enabled?: boolean;
      webhookSourceId?: string;
      secretEnvVar?: string;
      idField?: string;
      titleField?: string;
      textField?: string;
      ownerField?: string;
      limit?: number;
    }
  | {
      id: string;
      type: "agent-peer";
      enabled?: boolean;
      peerUrl: string;
      secretEnvVar?: string;
      onlyActionRequired?: boolean;
      limit?: number;
    }
  | {
      id: string;
      type: "http-json";
      enabled?: boolean;
      url: string;
      requireSignalRows?: boolean;
      authEnvVar?: string;
      itemsPath?: string;
      idField?: string;
      titleField?: string;
      textField?: string;
    }
  | {
      id: string;
      type: "computer-use";
      enabled?: boolean;
      portalUrl: string;
      goal?: string;
      visionEngine?: ComputerUseVisionEngine;
      maxSteps?: number;
    }
  | {
      id: string;
      type: "watched-folder" | "gdrive-folder";
      enabled?: boolean;
      folderPath?: string;
      mode?: "auto" | "local" | "gdrive";
      authEnvVar?: string;
      maxFilesPerPoll?: number;
      maxBytesPerFile?: number;
    }
  | WebDiffSourceSpec;

export type InboundSourceSpec = ConnectorSourceSpec;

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
      hmacSecretEnvVar?: string;
      bridgeClient?: BotBridgeProvider;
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
  clay: {
    id: "clay",
    label: "Clay Enrichment & GTM Tables MCP",
    requiredEnvVars: ["CLAY_API_KEY"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@clayhq/clay-mcp"],
      env: {
        CLAY_API_KEY: "${CLAY_API_KEY}",
      },
    },
  },
  postgres: {
    id: "postgres",
    label: "Read-Only PostgreSQL / Warehouse MCP",
    requiredEnvVars: ["POSTGRES_READONLY_URL"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres", "${POSTGRES_READONLY_URL}"],
    },
  },
  gdrive: {
    id: "gdrive",
    label: "Google Drive & Workspace Docs MCP",
    requiredEnvVars: ["GDRIVE_CREDENTIALS_PATH"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-gdrive"],
      env: {
        GDRIVE_CREDENTIALS_PATH: "${GDRIVE_CREDENTIALS_PATH}",
      },
    },
  },
  stripe: {
    id: "stripe",
    label: "Stripe Billing & Subscriptions MCP",
    requiredEnvVars: ["STRIPE_RESTRICTED_KEY"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@stripe/mcp", "--tools=all"],
      env: {
        STRIPE_SECRET_KEY: "${STRIPE_RESTRICTED_KEY}",
      },
    },
  },
  "google-ads": {
    id: "google-ads",
    label: "Google Ads Campaigns, Search Terms & Pacing MCP",
    requiredEnvVars: ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_CUSTOMER_ID"],
    mcpConfig: {
      command: "uvx",
      args: ["google-ads-mcp-server"],
      env: {
        GOOGLE_ADS_DEVELOPER_TOKEN: "${GOOGLE_ADS_DEVELOPER_TOKEN}",
        GOOGLE_ADS_CUSTOMER_ID: "${GOOGLE_ADS_CUSTOMER_ID}",
      },
    },
  },
  "meta-ads": {
    id: "meta-ads",
    label: "Meta Ads Spend, Creative Fatigue & ROAS MCP",
    requiredEnvVars: ["META_ACCESS_TOKEN", "META_AD_ACCOUNT_ID"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "meta-ads-mcp"],
      env: {
        META_ACCESS_TOKEN: "${META_ACCESS_TOKEN}",
        META_AD_ACCOUNT_ID: "${META_AD_ACCOUNT_ID}",
      },
    },
  },
  ga4: {
    id: "ga4",
    label: "Google Analytics 4 Traffic & Conversion Funnel MCP",
    requiredEnvVars: ["GA4_PROPERTY_ID", "GOOGLE_APPLICATION_CREDENTIALS"],
    mcpConfig: {
      command: "uvx",
      args: ["analytics-mcp"],
      env: {
        GA4_PROPERTY_ID: "${GA4_PROPERTY_ID}",
        GOOGLE_APPLICATION_CREDENTIALS: "${GOOGLE_APPLICATION_CREDENTIALS}",
      },
    },
  },
  ctm: {
    id: "ctm",
    label: "CallTrackingMetrics (CTM) Call Attribution & Transcripts",
    requiredEnvVars: ["CTM_API_AUTH_TOKEN", "CTM_ACCOUNT_ID"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        CTM_API_AUTH_TOKEN: "${CTM_API_AUTH_TOKEN}",
        CTM_ACCOUNT_ID: "${CTM_ACCOUNT_ID}",
      },
    },
  },
  "claude-duet": {
    id: "claude-duet",
    label: "Anthropic Claude Duet Proactive Brief & Approval Bridge",
    requiredEnvVars: ["REPLY_WEBHOOK_SECRET"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "claude-duet",
        REPLY_WEBHOOK_SECRET: "${REPLY_WEBHOOK_SECRET}",
      },
    },
  },
  dots: {
    id: "dots",
    label: "OpenAI Dots Background Agent & Shared Memory Bridge",
    requiredEnvVars: ["REPLY_WEBHOOK_SECRET"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "openai-dots",
        REPLY_WEBHOOK_SECRET: "${REPLY_WEBHOOK_SECRET}",
      },
    },
  },
  openbot: {
    id: "openbot",
    label: "OpenBot Local-First Workspace, ACP & Shared Memory Bridge",
    requiredEnvVars: ["REPLY_WEBHOOK_SECRET"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "openbot",
        REPLY_WEBHOOK_SECRET: "${REPLY_WEBHOOK_SECRET}",
      },
    },
  },
  glm: {
    id: "glm",
    label: "Z.ai GLM-5 Flat-Rate Coding Plan & SQLite Bridge",
    requiredEnvVars: ["GLM_CODING_PLAN_KEY"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "zai-glm",
      },
    },
  },
  kimi: {
    id: "kimi",
    label: "Moonshot Kimi K2 Code Subscription & SQLite Bridge",
    requiredEnvVars: ["KIMI_CODING_PLAN_KEY"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "moonshot-kimi",
      },
    },
  },
  "amazon-ergo": {
    id: "amazon-ergo",
    label: "Amazon Ergo-1.0 (Kiro / AWS Bedrock) Workspace Bridge",
    requiredEnvVars: [],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "amazon-ergo",
      },
    },
  },
  "nous-hermes": {
    id: "nous-hermes",
    label: "Nous Hermes 3 / Hermes 4 Workspace & Skill Bridge",
    requiredEnvVars: [],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "nous-hermes",
      },
    },
  },
  grok: {
    id: "grok",
    label: "xAI Grok Build Workspace & SQLite Bridge",
    requiredEnvVars: [],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "grok-build",
      },
    },
  },
  muse: {
    id: "muse",
    label: "Meta Muse Code Workspace & SQLite Bridge",
    requiredEnvVars: [],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        LIFTOFF_BRIDGE_CLIENT: "meta-muse",
      },
    },
  },
  synter: {
    id: "synter",
    label: "Synter Cross-Channel Paid Media & Ad-Ops MCP (synterai.com / synter.dev, 43+ Ad Networks)",
    requiredEnvVars: ["SYNTER_API_KEY"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@synterai/mcp-server@latest", "--read-only"],
      env: {
        SYNTER_API_KEY: "${SYNTER_API_KEY}",
      },
    },
  },
  bigquery: {
    id: "bigquery",
    label: "Google BigQuery Read-Only Warehouse MCP (maximumBytesBilled Guard)",
    requiredEnvVars: ["BIGQUERY_PROJECT_ID", "GOOGLE_APPLICATION_CREDENTIALS"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        BIGQUERY_PROJECT_ID: "${BIGQUERY_PROJECT_ID}",
        GOOGLE_APPLICATION_CREDENTIALS: "${GOOGLE_APPLICATION_CREDENTIALS}",
      },
    },
  },
  snowflake: {
    id: "snowflake",
    label: "Snowflake Read-Only Cloud Data Warehouse MCP",
    requiredEnvVars: ["SNOWFLAKE_ACCOUNT", "SNOWFLAKE_ACCESS_TOKEN"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        SNOWFLAKE_ACCOUNT: "${SNOWFLAKE_ACCOUNT}",
        SNOWFLAKE_ACCESS_TOKEN: "${SNOWFLAKE_ACCESS_TOKEN}",
      },
    },
  },
  databricks: {
    id: "databricks",
    label: "Databricks Unity Catalog & Read-Only SQL Warehouse MCP (1 GiB Byte Cap)",
    requiredEnvVars: ["DATABRICKS_HOST", "DATABRICKS_WAREHOUSE_ID", "DATABRICKS_TOKEN"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        DATABRICKS_HOST: "${DATABRICKS_HOST}",
        DATABRICKS_WAREHOUSE_ID: "${DATABRICKS_WAREHOUSE_ID}",
        DATABRICKS_TOKEN: "${DATABRICKS_TOKEN}",
      },
    },
  },
  clickhouse: {
    id: "clickhouse",
    label: "ClickHouse Cloud & Real-Time HTTP Analytics MCP (readonly=1 + 1 GiB Cap)",
    requiredEnvVars: ["CLICKHOUSE_URL", "CLICKHOUSE_PASSWORD"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        CLICKHOUSE_URL: "${CLICKHOUSE_URL}",
        CLICKHOUSE_USER: "${CLICKHOUSE_USER}",
        CLICKHOUSE_PASSWORD: "${CLICKHOUSE_PASSWORD}",
      },
    },
  },
  dbt: {
    id: "dbt",
    label: "dbt Semantic Layer (MetricFlow) & Upstream Freshness Circuit-Breaker MCP",
    requiredEnvVars: ["DBT_SERVICE_TOKEN"],
    mcpConfig: {
      command: "npx",
      args: ["-y", "@tntgrowth/liftoff", "mcp"],
      env: {
        DBT_CLOUD_ACCOUNT_ID: "${DBT_CLOUD_ACCOUNT_ID}",
        DBT_ENVIRONMENT_ID: "${DBT_ENVIRONMENT_ID}",
        DBT_SERVICE_TOKEN: "${DBT_SERVICE_TOKEN}",
      },
    },
  },
  posthog: {
    id: "posthog",
    label: "PostHog Official MCP & Read-Only HogQL Product Analytics Bridge",
    requiredEnvVars: ["POSTHOG_PERSONAL_API_KEY"],
    mcpConfig: {
      command: "npx",
      args: [
        "-y",
        "mcp-remote@latest",
        "https://mcp.posthog.com/mcp",
        "--header",
        "Authorization:Bearer ${POSTHOG_PERSONAL_API_KEY}",
      ],
      env: {
        POSTHOG_PERSONAL_API_KEY: "${POSTHOG_PERSONAL_API_KEY}",
      },
    },
  },
};

const FORBIDDEN_SQL_KEYWORD_RE =
  /\b(INSERT|UPDATE|DELETE|MERGE|DROP|UNDROP|ALTER|TRUNCATE|CREATE|REPLACE|GRANT|REVOKE|COPY|EXPORT\s+DATA|CALL|EXEC|EXECUTE|ATTACH|DETACH|VACUUM|PRAGMA|INTO\s+OUTFILE|INTO\s+DUMPFILE|LOAD_FILE|LOAD_EXTENSION|SET|RESET|SET_CONFIG|LOCK|UNLOCK|FLUSH|KILL|HANDLER|DO|FOR\s+UPDATE|FOR\s+NO\s+KEY\s+UPDATE|FOR\s+SHARE|FOR\s+KEY\s+SHARE|LOCK\s+IN\s+SHARE\s+MODE|PG_SLEEP|PG_TERMINATE_BACKEND|PG_CANCEL_BACKEND|SLEEP|BENCHMARK|WAITFOR|LO_(?:IMPORT|EXPORT|UNLINK|FROM_BYTEA|PUT)|PG_(?:READ_(?:BINARY_)?FILE|LS_DIR|STAT_FILE|EXECUTE_SERVER_PROGRAM))\b/i;

/**
 * Strictly validates that a `sql-poll` or `vpc_sql_query` query is a single read-only `SELECT` or `WITH` statement.
 * Strips block/line comments and normalizes dialect-specific quotes/identifiers using a quote-aware scanner so
 * SQLite, PostgreSQL, and MySQL never desynchronize on quote or comment boundaries.
 */
export function assertReadOnlySqlQuery(rawQuery: string): string {
  let cleaned = "";
  let scrubbedLiterals = "";
  let i = 0;
  const len = rawQuery.length;

  while (i < len) {
    const ch = rawQuery[i];
    if (ch === undefined) break;
    const next = rawQuery[i + 1];

    if (
      (ch === "u" || ch === "U") &&
      next === "&" &&
      /^\s*['"]/.test(rawQuery.slice(i + 2))
    ) {
      throw new Error(
        "Unicode-escaped SQL literals (U&'...') are rejected by the read-only SQL guard.",
      );
    }

    if (ch === "'") {
      cleaned += ch;
      scrubbedLiterals += "'str'";
      i += 1;
      let closed = false;
      while (i < len) {
        const c = rawQuery[i];
        if (c === undefined) break;
        if (c === "\\") {
          throw new Error(
            "Backslash escapes inside SQL quotes are rejected by the read-only SQL guard (use doubled quotes).",
          );
        }
        cleaned += c;
        if (c === "'") {
          if (rawQuery[i + 1] === "'") {
            cleaned += "'";
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error("Unclosed SQL string literal rejected by the read-only SQL guard.");
      }
      continue;
    }

    if (ch === '"') {
      cleaned += ch;
      scrubbedLiterals += '"ident"';
      i += 1;
      let closed = false;
      while (i < len) {
        const c = rawQuery[i];
        if (c === undefined) break;
        if (c === "\\") {
          throw new Error(
            "Backslash escapes inside SQL quotes are rejected by the read-only SQL guard (use doubled quotes).",
          );
        }
        cleaned += c;
        if (c === '"') {
          if (rawQuery[i + 1] === '"') {
            cleaned += '"';
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error("Unclosed SQL quoted identifier rejected by the read-only SQL guard.");
      }
      continue;
    }

    if (ch === "`") {
      cleaned += ch;
      scrubbedLiterals += '"ident"';
      i += 1;
      const spanStart = i;
      let closed = false;
      while (i < len) {
        const c = rawQuery[i];
        if (c === undefined) break;
        const cNext = rawQuery[i + 1];
        if (
          c === "'" ||
          c === '"' ||
          c === "\\" ||
          c === ";" ||
          c === "\r" ||
          c === "\n" ||
          c === "$" ||
          c === "#" ||
          (c === "-" && cNext === "-") ||
          (c === "/" && cNext === "*")
        ) {
          throw new Error(
            "Unsafe quote, comment, or delimiter inside SQL identifier/subscript rejected by the read-only SQL guard.",
          );
        }
        cleaned += c;
        if (c === "`") {
          if (i === spanStart || cNext === "`") {
            throw new Error(
              "Unsafe quote, comment, or delimiter inside SQL identifier/subscript rejected by the read-only SQL guard.",
            );
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error("Unclosed SQL backtick identifier rejected by the read-only SQL guard.");
      }
      continue;
    }

    if (ch === "[") {
      cleaned += ch;
      scrubbedLiterals += '"ident"';
      i += 1;
      let closed = false;
      while (i < len) {
        const c = rawQuery[i];
        if (c === undefined) break;
        const cNext = rawQuery[i + 1];
        if (
          c === "'" ||
          c === '"' ||
          c === "`" ||
          c === "\\" ||
          c === ";" ||
          c === "\r" ||
          c === "\n" ||
          c === "[" ||
          c === "$" ||
          c === "#" ||
          (c === "-" && cNext === "-") ||
          (c === "/" && cNext === "*")
        ) {
          throw new Error(
            "Unsafe quote, comment, or delimiter inside SQL identifier/subscript rejected by the read-only SQL guard.",
          );
        }
        cleaned += c;
        if (c === "]") {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error("Unclosed SQL bracket identifier rejected by the read-only SQL guard.");
      }
      continue;
    }

    if (
      ch === "$" &&
      /^(?:\$|[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*\$)/.test(rawQuery.slice(i + 1))
    ) {
      throw new Error("Dollar-quoted SQL strings are rejected by the read-only SQL guard.");
    }

    if (ch === "/" && next === "*") {
      const endIdx = rawQuery.indexOf("*/", i + 2);
      if (endIdx === -1) {
        throw new Error("Unclosed SQL block comment rejected by the read-only SQL guard.");
      }
      const commentBody = rawQuery.slice(i + 2, endIdx);
      if (
        commentBody.includes("/*") ||
        rawQuery[i + 2] === "!" ||
        (rawQuery[i + 2] === "M" && rawQuery[i + 3] === "!")
      ) {
        throw new Error(
          "Nested or conditional SQL block comments are rejected by the read-only SQL guard.",
        );
      }
      cleaned += " ";
      scrubbedLiterals += " ";
      i = endIdx + 2;
      continue;
    }

    if (ch === "#") {
      throw new Error(
        "Ambiguous '#' SQL comment or operator is rejected by the read-only SQL guard (use ANSI '-- ' or '/* */' comments).",
      );
    }

    if (ch === "-" && next === "-") {
      const afterDash = rawQuery[i + 2];
      if (
        afterDash !== undefined &&
        afterDash !== " " &&
        afterDash !== "\t" &&
        afterDash !== "\n" &&
        afterDash !== "\r"
      ) {
        throw new Error(
          "Ambiguous '--' without trailing whitespace is rejected by the read-only SQL guard.",
        );
      }
      const nlIdx = rawQuery.indexOf("\n", i + 2);
      const lineCommentBody = rawQuery.slice(i + 2, nlIdx === -1 ? len : nlIdx);
      const bodyWithoutCrlf =
        nlIdx !== -1 && lineCommentBody.endsWith("\r")
          ? lineCommentBody.slice(0, -1)
          : lineCommentBody;
      if (bodyWithoutCrlf.includes("\r")) {
        throw new Error(
          "Ambiguous '--' without trailing whitespace is rejected by the read-only SQL guard.",
        );
      }
      cleaned += " ";
      scrubbedLiterals += " ";
      i = nlIdx === -1 ? len : nlIdx + 1;
      continue;
    }

    if (ch === "\\") {
      throw new Error(
        "Backslash characters and client meta-commands are rejected by the read-only SQL guard.",
      );
    }

    cleaned += ch;
    scrubbedLiterals += ch;
    i += 1;
  }

  const withoutComments = cleaned.trim().replace(/;+\s*$/, "").trim();
  const inspectionTarget = scrubbedLiterals.trim().replace(/;+\s*$/, "").trim();

  if (!withoutComments || !inspectionTarget) {
    throw new Error("SQL query cannot be empty.");
  }
  if (inspectionTarget.includes(";")) {
    throw new Error("Multi-statement SQL queries (';') are rejected by the read-only SQL guard.");
  }
  if (!/^(SELECT|WITH)\b/i.test(inspectionTarget)) {
    throw new Error("Only read-only SELECT / WITH queries are permitted in sql-poll connectors.");
  }
  if (FORBIDDEN_SQL_KEYWORD_RE.test(inspectionTarget)) {
    throw new Error("Mutating or administrative SQL keyword rejected by the read-only SQL guard.");
  }
  return withoutComments;
}

export const DEFAULT_BIGQUERY_MAX_BYTES_BILLED = 1_073_741_824; // 1 GiB (~$0.005 on-demand scan cap)
const SAFE_ISO_TIMESTAMP_CURSOR_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const SAFE_SINGLE_TOKEN_CURSOR_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const FORBIDDEN_CURSOR_KEYWORD_RE =
  /^(?:OR|AND|NOT|UNION|SELECT|FROM|WHERE|NULL|TRUE|FALSE|JOIN|HAVING|GROUP|ORDER|LIMIT|OFFSET)$/i;

export function isSafeSqlCursorValue(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (SAFE_ISO_TIMESTAMP_CURSOR_RE.test(trimmed)) return true;
  return SAFE_SINGLE_TOKEN_CURSOR_RE.test(trimmed) && !FORBIDDEN_CURSOR_KEYWORD_RE.test(trimmed);
}

export function substituteSafeSqlCursor(
  rawQuery: string,
  cursorValue?: string,
): { renderedQuery: string; safeCursor?: string; usesNamedCursorParam: boolean } {
  if (cursorValue === undefined) {
    return {
      renderedQuery: rawQuery,
      usesNamedCursorParam: /@cursor\b/.test(rawQuery),
    };
  }
  const trimmedCursor = cursorValue.trim();
  if (!isSafeSqlCursorValue(trimmedCursor)) {
    throw new Error(
      "Unsafe SQL cursor watermark rejected: cursor values must be an ISO-8601 timestamp or single-token identifier with no spaces or SQL keywords.",
    );
  }
  // Safely quote unquoted {{cursor}} occurrences unless purely numeric or already quoted
  const isPureNumeric = /^-?\d+(?:\.\d+)?$/.test(trimmedCursor);
  const renderedQuery = rawQuery.replace(
    /'\{\{cursor\}\}'|"\{\{cursor\}\}"|\{\{cursor\}\}/g,
    (match) => {
      if (match === "'{{cursor}}'") {
        return `'${trimmedCursor}'`;
      }
      if (match === '"{{cursor}}"') {
        return `"${trimmedCursor}"`;
      }
      return isPureNumeric ? trimmedCursor : `'${trimmedCursor}'`;
    },
  );
  return {
    renderedQuery,
    safeCursor: trimmedCursor,
    usesNamedCursorParam: /@cursor\b/.test(renderedQuery),
  };
}

export interface SafeSqlCliInvocation {
  args: string[];
  env: NodeJS.ProcessEnv;
  host: string;
  user: string;
  database: string;
}

export function buildSafePostgresCliInvocation(
  connUrlRaw: string,
  extraArgs: string[],
  timeoutMs = 10_000,
): SafeSqlCliInvocation {
  const pgOpts = `-c default_transaction_read_only=on -c statement_timeout=${Math.max(1000, Math.floor(timeoutMs))} -c lock_timeout=2000 -c idle_in_transaction_session_timeout=5000`;
  try {
    const parsed = new URL(connUrlRaw);
    if (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") {
      const host = parsed.hostname || "127.0.0.1";
      const port = parsed.port || "5432";
      const user = decodeURIComponent(parsed.username || "");
      const password = decodeURIComponent(parsed.password || "");
      const database = decodeURIComponent(parsed.pathname.replace(/^\//, "") || "postgres");
      const sslmode = parsed.searchParams.get("sslmode") ?? "";
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PGHOST: host,
        PGPORT: port,
        PGDATABASE: database,
        PGOPTIONS: pgOpts,
      };
      if (user) env.PGUSER = user;
      if (password) env.PGPASSWORD = password;
      if (sslmode) env.PGSSLMODE = sslmode;
      return {
        args: ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", ...extraArgs],
        env,
        host,
        user,
        database,
      };
    }
  } catch {
    // Non-URL libpq DSN fallback
  }
  return {
    args: [connUrlRaw, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", ...extraArgs],
    env: { ...process.env, PGOPTIONS: pgOpts },
    host: "custom-dsn",
    user: "",
    database: "",
  };
}

export function buildSafeMysqlCliInvocation(
  connUrlRaw: string,
  sqlCommand: string,
  timeoutMs = 10_000,
): SafeSqlCliInvocation {
  const maxExecMs = Math.max(1000, Math.floor(timeoutMs));
  const guardedSql = `SET SESSION transaction_read_only = 1; SET SESSION max_execution_time = ${maxExecMs}; ${sqlCommand}`;
  try {
    const parsed = new URL(connUrlRaw);
    if (parsed.protocol === "mysql:") {
      const host = parsed.hostname || "127.0.0.1";
      const port = parsed.port || "3306";
      const user = decodeURIComponent(parsed.username || "");
      const password = decodeURIComponent(parsed.password || "");
      const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
      const cliArgs = [
        `--host=${host}`,
        `--port=${port}`,
        "--batch",
        "--raw",
        "--default-character-set=utf8mb4",
      ];
      if (user) cliArgs.push(`--user=${user}`);
      if (database) cliArgs.push(database);
      cliArgs.push("-e", guardedSql);
      const env: NodeJS.ProcessEnv = { ...process.env };
      if (password) env.MYSQL_PWD = password;
      return { args: cliArgs, env, host, user, database };
    }
  } catch {
    // Non-URL fallback
  }
  return {
    args: [connUrlRaw, "--batch", "--raw", "--default-character-set=utf8mb4", "-e", guardedSql],
    env: { ...process.env },
    host: "custom-dsn",
    user: "",
    database: "",
  };
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function computeNextSqlCursor(
  rows: Array<Record<string, unknown>>,
  cursorColumn?: string,
): string | undefined {
  if (!cursorColumn || rows.length === 0) return undefined;
  let maxVal: string | undefined;
  for (const row of rows) {
    const raw = row[cursorColumn];
    if (raw === null || raw === undefined) continue;
    const str = String(raw).trim();
    if (!str || !isSafeSqlCursorValue(str)) continue;
    if (maxVal === undefined) {
      maxVal = str;
      continue;
    }
    const asNumA = Number(str);
    const asNumB = Number(maxVal);
    if (!Number.isNaN(asNumA) && !Number.isNaN(asNumB)) {
      if (asNumA > asNumB) maxVal = str;
    } else if (str > maxVal) {
      maxVal = str;
    }
  }
  return maxVal;
}

interface BigQueryFieldSchema {
  name?: string;
  type?: string;
  mode?: string;
  fields?: BigQueryFieldSchema[];
}

function decodeBigQueryValue(rawVal: unknown, field: BigQueryFieldSchema): unknown {
  if (rawVal === null || rawVal === undefined) return null;
  if (field.mode === "REPEATED" && Array.isArray(rawVal)) {
    return rawVal.map((item) => {
      const unwrapped =
        item && typeof item === "object" && "v" in (item as Record<string, unknown>)
          ? (item as { v: unknown }).v
          : item;
      return decodeBigQueryValue(unwrapped, { ...field, mode: "NULLABLE" });
    });
  }
  const t = (field.type ?? "STRING").toUpperCase();
  if ((t === "RECORD" || t === "STRUCT") && field.fields && typeof rawVal === "object") {
    const cells = (rawVal as { f?: Array<{ v?: unknown }> }).f ?? [];
    const nested: Record<string, unknown> = {};
    field.fields.forEach((sub, idx) => {
      nested[sub.name ?? `col_${idx}`] = decodeBigQueryValue(cells[idx]?.v, sub);
    });
    return nested;
  }
  const str = String(rawVal);
  if (t === "INTEGER" || t === "INT64") {
    const n = Number(str);
    return Number.isSafeInteger(n) ? n : str;
  }
  if (t === "FLOAT" || t === "FLOAT64" || t === "NUMERIC" || t === "BIGNUMERIC") {
    const n = Number(str);
    return Number.isFinite(n) ? n : str;
  }
  if (t === "BOOLEAN" || t === "BOOL") {
    return str.toLowerCase() === "true";
  }
  if (t === "TIMESTAMP") {
    const epochSeconds = Number(str);
    if (Number.isFinite(epochSeconds) && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(str)) {
      return new Date(Math.round(epochSeconds * 1000)).toISOString();
    }
    return str;
  }
  return str;
}

export async function resolveBigQueryCredentials(opts?: {
  projectId?: string;
  connectionEnvVar?: string;
  accessToken?: string;
  repoDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accessToken: string; projectId: string }> {
  const fetchFn = opts?.fetchImpl ?? fetch;
  const envVarName = opts?.connectionEnvVar ?? "BIGQUERY_ACCESS_TOKEN";
  const directToken = (
    opts?.accessToken ??
    process.env[envVarName] ??
    process.env.GOOGLE_OAUTH_ACCESS_TOKEN ??
    ""
  ).trim();

  let saJson:
    | {
        client_email?: string;
        private_key?: string;
        project_id?: string;
        token_uri?: string;
      }
    | undefined;

  const inlineSa = (process.env.BIGQUERY_SERVICE_ACCOUNT_JSON ?? "").trim();
  const saFileRaw = (process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "").trim();
  if (inlineSa) {
    saJson = JSON.parse(inlineSa) as typeof saJson;
  } else if (saFileRaw) {
    const saPath =
      path.isAbsolute(saFileRaw) || !opts?.repoDir
        ? saFileRaw
        : path.resolve(opts.repoDir, saFileRaw);
    if (fs.existsSync(saPath)) {
      saJson = JSON.parse(fs.readFileSync(saPath, "utf8")) as typeof saJson;
    }
  }

  const resolvedProjectId = (
    opts?.projectId ??
    process.env.BIGQUERY_PROJECT_ID ??
    process.env.GCP_PROJECT_ID ??
    process.env.GOOGLE_CLOUD_PROJECT ??
    saJson?.project_id ??
    ""
  ).trim();

  if (!resolvedProjectId) {
    throw new Error(
      "BigQuery connector requires projectId or BIGQUERY_PROJECT_ID (or GOOGLE_APPLICATION_CREDENTIALS with project_id).",
    );
  }

  if (directToken) {
    return { accessToken: directToken, projectId: resolvedProjectId };
  }

  if (saJson?.client_email && saJson?.private_key) {
    const tokenUri = (
      process.env.GOOGLE_OAUTH_TOKEN_URL ??
      saJson.token_uri ??
      "https://oauth2.googleapis.com/token"
    ).trim();
    const nowSec = Math.floor(Date.now() / 1000);
    const headerB64 = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claimB64 = base64UrlEncode(
      JSON.stringify({
        iss: saJson.client_email,
        scope: "https://www.googleapis.com/auth/bigquery.readonly",
        aud: tokenUri,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    );
    const signingInput = `${headerB64}.${claimB64}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(signingInput);
    signer.end();
    const sigB64 = base64UrlEncode(signer.sign(saJson.private_key));
    const assertion = `${signingInput}.${sigB64}`;

    const resp = await fetchFn(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      throw new Error(`BigQuery service-account OAuth token exchange failed with HTTP ${resp.status}.`);
    }
    const tokenJson = (await resp.json()) as { access_token?: string };
    if (tokenJson.access_token) {
      return { accessToken: tokenJson.access_token, projectId: resolvedProjectId };
    }
  }

  const refreshToken = (process.env.BIGQUERY_REFRESH_TOKEN ?? "").trim();
  const clientId = (
    process.env.BIGQUERY_CLIENT_ID ??
    process.env.GOOGLE_OAUTH_CLIENT_ID ??
    process.env.LIFTOFF_GOOGLE_CLIENT_ID ??
    ""
  ).trim();
  const clientSecret = (process.env.BIGQUERY_CLIENT_SECRET ?? "").trim();
  if (refreshToken && clientId) {
    const tokenUrl = (
      process.env.GOOGLE_OAUTH_TOKEN_URL ?? "https://oauth2.googleapis.com/token"
    ).trim();
    const params = new URLSearchParams({
      client_id: clientId,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    if (clientSecret) params.set("client_secret", clientSecret);
    const resp = await fetchFn(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { access_token?: string };
      if (json.access_token) {
        return { accessToken: json.access_token, projectId: resolvedProjectId };
      }
    }
  }

  throw new Error(
    `BigQuery connector requires GOOGLE_APPLICATION_CREDENTIALS (read-only service account), BIGQUERY_SERVICE_ACCOUNT_JSON, or ${envVarName}.`,
  );
}

export interface BigQueryPollResult {
  rows: Array<Record<string, unknown>>;
  totalBytesProcessed: number;
  cacheHit: boolean;
  maxBytesBilled: number;
  nextCursor?: string;
}

/**
 * Zero-dependency read-only Google BigQuery SQL poller with mandatory `maximumBytesBilled`
 * scan-cost guardrail (default 1 GiB / ~$0.005 cap) and incremental cursor support.
 */
export async function executeReadOnlyBigQueryPoll(opts: {
  query: string;
  projectId?: string;
  datasetId?: string;
  location?: string;
  maxBytesBilled?: number;
  connectionEnvVar?: string;
  accessToken?: string;
  cursorColumn?: string;
  cursorValue?: string;
  apiBaseUrl?: string;
  repoDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<BigQueryPollResult> {
  const { renderedQuery, safeCursor, usesNamedCursorParam } = substituteSafeSqlCursor(
    opts.query,
    opts.cursorValue,
  );
  const safeQuery = assertReadOnlySqlQuery(renderedQuery);

  const envCap = Number.parseInt((process.env.BIGQUERY_MAX_BYTES_BILLED ?? "").trim(), 10);
  const effectiveMaxBytesBilled =
    opts.maxBytesBilled !== undefined && Number.isFinite(opts.maxBytesBilled) && opts.maxBytesBilled > 0
      ? Math.floor(opts.maxBytesBilled)
      : Number.isFinite(envCap) && envCap > 0
        ? envCap
        : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;

  const fetchFn = opts.fetchImpl ?? fetch;
  const { accessToken, projectId } = await resolveBigQueryCredentials({
    projectId: opts.projectId,
    connectionEnvVar: opts.connectionEnvVar,
    accessToken: opts.accessToken,
    repoDir: opts.repoDir,
    fetchImpl: fetchFn,
  });

  const apiBase = (
    opts.apiBaseUrl ??
    process.env.BIGQUERY_API_BASE_URL ??
    "https://bigquery.googleapis.com"
  )
    .trim()
    .replace(/\/+$/, "");

  const datasetId = (opts.datasetId ?? process.env.BIGQUERY_DATASET_ID ?? "").trim();
  const location = (opts.location ?? process.env.BIGQUERY_LOCATION ?? "").trim();

  const requestPayload: Record<string, unknown> = {
    query: safeQuery,
    useLegacySql: false,
    maximumBytesBilled: String(effectiveMaxBytesBilled),
    timeoutMs: 25_000,
    maxResults: 100,
  };
  if (datasetId) {
    requestPayload.defaultDataset = { projectId, datasetId };
  }
  if (location) {
    requestPayload.location = location;
  }
  if (usesNamedCursorParam && safeCursor !== undefined) {
    requestPayload.parameterMode = "NAMED";
    requestPayload.queryParameters = [
      {
        name: "cursor",
        parameterType: { type: "STRING" },
        parameterValue: { value: safeCursor },
      },
    ];
  }

  const endpoint = `${apiBase}/bigquery/v2/projects/${encodeURIComponent(projectId)}/queries`;
  const resp = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(requestPayload),
    signal: AbortSignal.timeout(30_000),
  });

  const rawText = await resp.text();
  let parsed: {
    jobComplete?: boolean;
    schema?: { fields?: BigQueryFieldSchema[] };
    rows?: Array<{ f?: Array<{ v?: unknown }> }>;
    totalBytesProcessed?: string;
    cacheHit?: boolean;
    error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
    errors?: Array<{ reason?: string; message?: string }>;
  } = {};
  try {
    parsed = rawText ? (JSON.parse(rawText) as typeof parsed) : {};
  } catch {
    parsed = {};
  }

  if (!resp.ok || parsed.error || (parsed.errors && parsed.errors.length > 0)) {
    const errReason =
      parsed.error?.errors?.[0]?.reason ?? parsed.errors?.[0]?.reason ?? "";
    const errMsg = scrubSecrets(
      parsed.error?.message ??
        parsed.errors?.[0]?.message ??
        rawText.slice(0, 260) ??
        `HTTP ${resp.status}`,
    );
    if (
      errReason === "bytesBilledLimitExceeded" ||
      /bytesBilledLimitExceeded|Query exceeded limit for bytes billed/i.test(errMsg)
    ) {
      throw new Error(
        `BigQuery scan-cost guardrail blocked query above maximumBytesBilled=${effectiveMaxBytesBilled} bytes ($0.00 billed). Partition/filter by date or raise maxBytesBilled explicitly.`,
      );
    }
    throw new Error(`BigQuery API HTTP ${resp.status}: ${errMsg}`);
  }

  const fields = parsed.schema?.fields ?? [];
  const rows: Array<Record<string, unknown>> = (parsed.rows ?? []).map((r) => {
    const cells = r.f ?? [];
    const obj: Record<string, unknown> = {};
    fields.forEach((f, idx) => {
      obj[f.name ?? `col_${idx}`] = decodeBigQueryValue(cells[idx]?.v, f);
    });
    return obj;
  });

  return {
    rows,
    totalBytesProcessed: Number.parseInt(parsed.totalBytesProcessed ?? "0", 10) || 0,
    cacheHit: Boolean(parsed.cacheHit),
    maxBytesBilled: effectiveMaxBytesBilled,
    nextCursor: computeNextSqlCursor(rows, opts.cursorColumn),
  };
}

export interface SnowflakePollResult {
  rows: Array<Record<string, unknown>>;
  nextCursor?: string;
}

/**
 * Zero-dependency read-only Snowflake SQL API v2 poller (`SINGLE STATEMENT SELECT/WITH` enforced).
 */
export async function executeReadOnlySnowflakePoll(opts: {
  query: string;
  snowflakeAccount?: string;
  warehouse?: string;
  database?: string;
  schema?: string;
  role?: string;
  connectionEnvVar?: string;
  accessToken?: string;
  cursorColumn?: string;
  cursorValue?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<SnowflakePollResult> {
  const { renderedQuery } = substituteSafeSqlCursor(opts.query, opts.cursorValue);
  const safeQuery = assertReadOnlySqlQuery(renderedQuery);

  const account = (opts.snowflakeAccount ?? process.env.SNOWFLAKE_ACCOUNT ?? "").trim();
  const envVarName = opts.connectionEnvVar ?? "SNOWFLAKE_ACCESS_TOKEN";
  const token = (opts.accessToken ?? process.env[envVarName] ?? "").trim();
  const apiBase = (
    opts.apiBaseUrl ??
    process.env.SNOWFLAKE_API_BASE_URL ??
    (account ? `https://${account}.snowflakecomputing.com` : "")
  )
    .trim()
    .replace(/\/+$/, "");

  if (!apiBase || !token) {
    throw new Error(
      `Snowflake connector requires SNOWFLAKE_ACCOUNT (or SNOWFLAKE_API_BASE_URL) and ${envVarName}.`,
    );
  }

  const tokenType = (process.env.SNOWFLAKE_TOKEN_TYPE ?? "OAUTH").trim();
  const warehouse = (opts.warehouse ?? process.env.SNOWFLAKE_WAREHOUSE ?? "").trim();
  const database = (opts.database ?? process.env.SNOWFLAKE_DATABASE ?? "").trim();
  const schema = (opts.schema ?? process.env.SNOWFLAKE_SCHEMA ?? "").trim();
  const role = (opts.role ?? process.env.SNOWFLAKE_ROLE ?? "").trim();

  const payload: Record<string, unknown> = {
    statement: safeQuery,
    timeout: 25,
    parameters: {
      MULTI_STATEMENT_COUNT: "1",
    },
  };
  if (warehouse) payload.warehouse = warehouse;
  if (database) payload.database = database;
  if (schema) payload.schema = schema;
  if (role) payload.role = role;

  const fetchFn = opts.fetchImpl ?? fetch;
  const resp = await fetchFn(`${apiBase}/api/v2/statements`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Snowflake-Authorization-Token-Type": tokenType,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });

  const rawText = await resp.text();
  if (!resp.ok) {
    throw new Error(`Snowflake SQL API HTTP ${resp.status}: ${scrubSecrets(rawText.slice(0, 240))}`);
  }
  const parsed = (rawText ? JSON.parse(rawText) : {}) as {
    resultSetMetaData?: { rowType?: Array<{ name?: string }> };
    data?: unknown[][];
  };
  const colNames = (parsed.resultSetMetaData?.rowType ?? []).map(
    (c, idx) => c.name?.toLowerCase() ?? `col_${idx}`,
  );
  const rows: Array<Record<string, unknown>> = (parsed.data ?? []).map((tuple) => {
    const obj: Record<string, unknown> = {};
    colNames.forEach((col, idx) => {
      obj[col] = tuple[idx] ?? null;
    });
    return obj;
  });

  return {
    rows,
    nextCursor: computeNextSqlCursor(rows, opts.cursorColumn?.toLowerCase()),
  };
}

export interface DatabricksPollResult {
  rows: Array<Record<string, unknown>>;
  byteLimit: number;
  nextCursor?: string;
}

/**
 * Zero-dependency read-only Databricks SQL Statement Execution API v2.0 poller
 * with Unity Catalog support, single-statement `SELECT`/`WITH` guard, and `byte_limit` cost cap.
 */
export async function executeReadOnlyDatabricksPoll(opts: {
  query: string;
  databricksHost?: string;
  warehouseId?: string;
  catalog?: string;
  schema?: string;
  maxBytesBilled?: number;
  connectionEnvVar?: string;
  accessToken?: string;
  cursorColumn?: string;
  cursorValue?: string;
  fetchImpl?: typeof fetch;
}): Promise<DatabricksPollResult> {
  const { renderedQuery } = substituteSafeSqlCursor(opts.query, opts.cursorValue);
  const safeQuery = assertReadOnlySqlQuery(renderedQuery);

  const rawHost = (opts.databricksHost ?? process.env.DATABRICKS_HOST ?? "").trim();
  const warehouseId = (
    opts.warehouseId ??
    process.env.DATABRICKS_WAREHOUSE_ID ??
    process.env.DATABRICKS_HTTP_PATH?.split("/").pop() ??
    ""
  ).trim();
  const envVarName = opts.connectionEnvVar ?? "DATABRICKS_TOKEN";
  const token = (opts.accessToken ?? process.env[envVarName] ?? "").trim();

  if (!rawHost || !warehouseId || !token) {
    throw new Error(
      `Databricks connector requires DATABRICKS_HOST, DATABRICKS_WAREHOUSE_ID, and ${envVarName}.`,
    );
  }

  const normalizedHost = /^https?:\/\//i.test(rawHost) ? rawHost : `https://${rawHost}`;
  const apiBase = normalizedHost.replace(/\/+$/, "");
  if (!opts.fetchImpl) {
    assertSafeExternalUrl(apiBase);
  }

  const effectiveByteLimit =
    opts.maxBytesBilled && opts.maxBytesBilled > 0
      ? Math.floor(opts.maxBytesBilled)
      : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;
  const catalog = (opts.catalog ?? process.env.DATABRICKS_CATALOG ?? "").trim();
  const schema = (opts.schema ?? process.env.DATABRICKS_SCHEMA ?? "").trim();

  const payload: Record<string, unknown> = {
    warehouse_id: warehouseId,
    statement: safeQuery,
    wait_timeout: "25s",
    on_wait_timeout: "CANCEL",
    disposition: "INLINE",
    format: "JSON_ARRAY",
    byte_limit: effectiveByteLimit,
    row_limit: 250,
  };
  if (catalog) payload.catalog = catalog;
  if (schema) payload.schema = schema;

  const fetchFn = opts.fetchImpl ?? safeExternalFetch;
  const resp = await fetchFn(`${apiBase}/api/2.0/sql/statements`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });

  const rawText = await resp.text();
  if (!resp.ok) {
    throw new Error(
      `Databricks SQL API HTTP ${resp.status}: ${scrubSecrets(rawText.slice(0, 260))}`,
    );
  }
  const parsed = (rawText ? JSON.parse(rawText) : {}) as {
    status?: { state?: string; error?: { message?: string } };
    manifest?: { schema?: { columns?: Array<{ name?: string }> } };
    result?: { data_array?: unknown[][] };
  };
  if (parsed.status?.state === "FAILED" || parsed.status?.error?.message) {
    throw new Error(
      `Databricks SQL statement failed: ${scrubSecrets(parsed.status?.error?.message ?? "FAILED")}`,
    );
  }

  const colNames = (parsed.manifest?.schema?.columns ?? []).map(
    (c, idx) => c.name?.toLowerCase() ?? `col_${idx}`,
  );
  const rows: Array<Record<string, unknown>> = (parsed.result?.data_array ?? []).map((tuple) => {
    const obj: Record<string, unknown> = {};
    colNames.forEach((col, idx) => {
      obj[col] = tuple[idx] ?? null;
    });
    return obj;
  });

  return {
    rows,
    byteLimit: effectiveByteLimit,
    nextCursor: computeNextSqlCursor(rows, opts.cursorColumn?.toLowerCase()),
  };
}

export interface ClickHousePollResult {
  rows: Array<Record<string, unknown>>;
  bytesRead: number;
  maxBytesToRead: number;
  nextCursor?: string;
}

/**
 * Zero-dependency read-only ClickHouse HTTP interface poller (`readonly=1` + `max_bytes_to_read`
 * kernel scan cap + single-statement `SELECT`/`WITH` guard).
 */
export async function executeReadOnlyClickHousePoll(opts: {
  query: string;
  clickhouseUrl?: string;
  clickhouseUser?: string;
  database?: string;
  maxBytesBilled?: number;
  connectionEnvVar?: string;
  password?: string;
  cursorColumn?: string;
  cursorValue?: string;
  fetchImpl?: typeof fetch;
}): Promise<ClickHousePollResult> {
  const { renderedQuery } = substituteSafeSqlCursor(opts.query, opts.cursorValue);
  const safeQuery = assertReadOnlySqlQuery(renderedQuery);

  const rawUrl = (opts.clickhouseUrl ?? process.env.CLICKHOUSE_URL ?? "").trim();
  const user = (opts.clickhouseUser ?? process.env.CLICKHOUSE_USER ?? "default").trim() || "default";
  const envVarName = opts.connectionEnvVar ?? "CLICKHOUSE_PASSWORD";
  const password = (opts.password ?? process.env[envVarName] ?? "").trim();
  const database = (opts.database ?? process.env.CLICKHOUSE_DATABASE ?? "default").trim() || "default";

  if (!rawUrl) {
    throw new Error(`ClickHouse connector requires CLICKHOUSE_URL (e.g. https://<host>:8443).`);
  }

  const effectiveMaxBytes =
    opts.maxBytesBilled && opts.maxBytesBilled > 0
      ? Math.floor(opts.maxBytesBilled)
      : DEFAULT_BIGQUERY_MAX_BYTES_BILLED;

  const parsedUrl = opts.fetchImpl ? new URL(rawUrl) : assertSafeExternalUrl(rawUrl);
  parsedUrl.searchParams.set("database", database);
  parsedUrl.searchParams.set("default_format", "JSON");
  parsedUrl.searchParams.set("readonly", "1");
  parsedUrl.searchParams.set("max_result_rows", "250");
  parsedUrl.searchParams.set("max_bytes_to_read", String(effectiveMaxBytes));

  const headers: Record<string, string> = {
    "X-ClickHouse-User": user,
    "Content-Type": "text/plain; charset=utf-8",
    Accept: "application/json",
  };
  if (password) {
    headers["X-ClickHouse-Key"] = password;
  }

  const fetchFn = opts.fetchImpl ?? safeExternalFetch;
  const resp = await fetchFn(parsedUrl.toString(), {
    method: "POST",
    headers,
    body: safeQuery,
    signal: AbortSignal.timeout(30_000),
  });

  const rawText = await resp.text();
  if (!resp.ok) {
    if (/MAX_BYTES_TO_READ|Code:\s*158\b/i.test(rawText)) {
      throw new Error(
        `ClickHouse scan-cost guardrail blocked query above max_bytes_to_read=${effectiveMaxBytes} bytes. Filter by partition key or raise maxBytesBilled.`,
      );
    }
    throw new Error(`ClickHouse HTTP ${resp.status}: ${scrubSecrets(rawText.slice(0, 260))}`);
  }

  let rows: Array<Record<string, unknown>> = [];
  let bytesRead = 0;
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        data?: Array<Record<string, unknown>>;
        statistics?: { bytes_read?: number };
      };
      if (Array.isArray(parsed.data)) {
        rows = parsed.data;
        bytesRead = Number(parsed.statistics?.bytes_read ?? 0) || 0;
      } else {
        rows = trimmed
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>);
      }
    } catch {
      rows = trimmed
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    }
  }

  return {
    rows,
    bytesRead,
    maxBytesToRead: effectiveMaxBytes,
    nextCursor: computeNextSqlCursor(rows, opts.cursorColumn),
  };
}

export interface PostHogPollResult {
  rows: Array<Record<string, unknown>>;
  nextCursor?: string;
}

/**
 * Zero-dependency read-only PostHog HogQL poller (`POST /api/projects/<id>/query/`).
 * Evaluates product analytics funnels, conversion drops, and error spikes on the host so
 * SQLite `step_cache` skips unchanged metrics at $0 LLM token cost across all 17+ engines.
 */
export async function executeReadOnlyPostHogPoll(opts: {
  query: string;
  projectId?: string;
  posthogHost?: string;
  connectionEnvVar?: string;
  apiKey?: string;
  cursorColumn?: string;
  cursorValue?: string;
  fetchImpl?: typeof fetch;
}): Promise<PostHogPollResult> {
  const { renderedQuery } = substituteSafeSqlCursor(opts.query, opts.cursorValue);
  const safeQuery = assertReadOnlySqlQuery(renderedQuery);

  const projectId = (opts.projectId ?? process.env.POSTHOG_PROJECT_ID ?? "").trim();
  const host = (opts.posthogHost ?? process.env.POSTHOG_HOST ?? "https://us.posthog.com")
    .trim()
    .replace(/\/+$/, "");
  const envVarName = opts.connectionEnvVar ?? "POSTHOG_PERSONAL_API_KEY";
  const apiKey = (opts.apiKey ?? process.env[envVarName] ?? "").trim();

  if (!projectId || !apiKey) {
    throw new Error(
      `PostHog HogQL connector requires POSTHOG_PROJECT_ID and ${envVarName}.`,
    );
  }
  if (!opts.fetchImpl) {
    assertSafeExternalUrl(host);
  }

  const fetchFn = opts.fetchImpl ?? safeExternalFetch;
  const resp = await fetchFn(`${host}/api/projects/${encodeURIComponent(projectId)}/query/`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      query: {
        kind: "HogQLQuery",
        query: safeQuery,
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });

  const rawText = await resp.text();
  if (!resp.ok) {
    throw new Error(`PostHog HogQL API HTTP ${resp.status}: ${scrubSecrets(rawText.slice(0, 260))}`);
  }
  const parsed = (rawText ? JSON.parse(rawText) : {}) as {
    columns?: string[];
    results?: unknown[][];
  };
  const cols = (parsed.columns ?? []).map((c, idx) => String(c || `col_${idx}`));
  const rows: Array<Record<string, unknown>> = (parsed.results ?? []).map((tuple) => {
    const obj: Record<string, unknown> = {};
    cols.forEach((col, idx) => {
      obj[col] = Array.isArray(tuple) ? (tuple[idx] ?? null) : null;
    });
    return obj;
  });

  return {
    rows,
    nextCursor: computeNextSqlCursor(rows, opts.cursorColumn),
  };
}

export interface DbtSignalSummary {
  items: RawSignalItem[];
  upstreamHealthy: boolean;
  failedOrStaleCount: number;
  governedMetricCount: number;
}

/**
 * Zero-dependency dbt connector combining:
 * 1. Upstream Freshness & Job Circuit-Breaker (`dbt Core` local `manifest.json`/`run_results.json` or
 *    `dbt Cloud` Runs API v2) so warehouse agents pause false-alarm spend/revenue alerts when an overnight
 *    ETL or `dbt build` failed, and
 * 2. dbt Semantic Layer (`MetricFlow` GraphQL) governed metric snapshots so agents evaluate finance-approved
 *    `ROAS` / `CAC` / `Net ARR` definitions without hallucinating SQL joins.
 */
export async function executeReadOnlyDbtPoll(opts: {
  sourceId: string;
  repoDir: string;
  accountId?: string;
  environmentId?: string;
  jobId?: string;
  host?: string;
  semanticLayerUrl?: string;
  tokenEnvVar?: string;
  apiToken?: string;
  manifestPath?: string;
  runResultsPath?: string;
  metrics?: string[];
  groupBy?: string[];
  onlyFailuresOrAnomalies?: boolean;
  limit?: number;
  fetchImpl?: typeof fetch;
}): Promise<DbtSignalSummary> {
  const items: RawSignalItem[] = [];
  let failedOrStaleCount = 0;
  let governedMetricCount = 0;
  const nowIso = new Date().toISOString();
  const maxItems = Math.min(50, Math.max(1, opts.limit ?? 20));
  const onlyFailures = opts.onlyFailuresOrAnomalies ?? false;

  // 1. Local dbt Core manifest.json + run_results.json inspection ($0 self-hosted dbt Core)
  if (opts.manifestPath || opts.runResultsPath) {
    const rrCandidate = opts.runResultsPath
      ? path.isAbsolute(opts.runResultsPath)
        ? opts.runResultsPath
        : path.resolve(opts.repoDir, opts.runResultsPath)
      : path.resolve(
          path.dirname(
            path.isAbsolute(opts.manifestPath!)
              ? opts.manifestPath!
              : path.resolve(opts.repoDir, opts.manifestPath!),
          ),
          "run_results.json",
        );

    let modelMeta: Record<string, { name?: string; description?: string }> = {};
    if (opts.manifestPath) {
      const manFull = path.isAbsolute(opts.manifestPath)
        ? opts.manifestPath
        : path.resolve(opts.repoDir, opts.manifestPath);
      if (fs.existsSync(manFull)) {
        const manJson = JSON.parse(fs.readFileSync(manFull, "utf8")) as {
          nodes?: Record<string, { name?: string; description?: string }>;
          metrics?: Record<string, { name?: string; label?: string; description?: string }>;
        };
        modelMeta = manJson.nodes ?? {};
        for (const [mKey, mDef] of Object.entries(manJson.metrics ?? {})) {
          if (opts.metrics && opts.metrics.length > 0 && !opts.metrics.includes(mDef.name ?? mKey)) {
            continue;
          }
          governedMetricCount += 1;
          if (!onlyFailures) {
            const cleanId = `dbt-metric-${(mDef.name ?? mKey).replace(/[^A-Za-z0-9_-]/g, "-")}`;
            items.push({
              id: cleanId,
              title: `Governed dbt metric: ${mDef.label ?? mDef.name ?? mKey}`,
              source: `dbt:manifest:${opts.sourceId}`,
              status: "governed_definition",
              updatedAt: nowIso,
              evidence: [
                {
                  id: `ev-${cleanId}`,
                  timestamp: nowIso,
                  author: "dbt-manifest",
                  text: scrubSecrets(
                    `Metric "${mDef.name ?? mKey}": ${mDef.description ?? "Approved MetricFlow definition"}`,
                  ),
                },
              ],
            });
          }
        }
      }
    }

    if (fs.existsSync(rrCandidate)) {
      const rrJson = JSON.parse(fs.readFileSync(rrCandidate, "utf8")) as {
        metadata?: { generated_at?: string };
        results?: Array<{
          unique_id?: string;
          status?: string;
          message?: string;
          execution_time?: number;
        }>;
      };
      const generatedAt = rrJson.metadata?.generated_at ?? nowIso;
      for (const r of (rrJson.results ?? []).slice(0, maxItems)) {
        const statusLower = (r.status ?? "unknown").toLowerCase();
        const isFailure = ["error", "fail", "warn", "runtime error"].includes(statusLower);
        if (isFailure) failedOrStaleCount += 1;
        if (onlyFailures && !isFailure) continue;
        const uid = r.unique_id ?? "dbt.node";
        const nodeInfo = modelMeta[uid];
        const cleanId = `dbt-run-${uid.replace(/[^A-Za-z0-9_-]/g, "-")}`;
        items.push({
          id: cleanId,
          title: isFailure
            ? `[CIRCUIT BREAKER] Upstream dbt node failed: ${nodeInfo?.name ?? uid} (${statusLower})`
            : `dbt node ${nodeInfo?.name ?? uid}: ${statusLower}`,
          source: `dbt:freshness:${opts.sourceId}`,
          status: isFailure ? "upstream_failed" : "healthy",
          updatedAt: generatedAt,
          evidence: [
            {
              id: `ev-${cleanId}`,
              timestamp: generatedAt,
              author: "dbt-core",
              text: scrubSecrets(
                `${uid} finished with status=${statusLower}${r.message ? `: ${r.message}` : ""}`,
              ),
            },
          ],
        });
      }
    }
  }

  // 2. dbt Cloud Runs API v2 (upstream job health & freshness circuit-breaker)
  const envVarName = opts.tokenEnvVar ?? "DBT_SERVICE_TOKEN";
  const token = (opts.apiToken ?? process.env[envVarName] ?? "").trim();
  const accountId = (opts.accountId ?? process.env.DBT_CLOUD_ACCOUNT_ID ?? "").trim();
  const environmentId = (opts.environmentId ?? process.env.DBT_ENVIRONMENT_ID ?? "").trim();
  const fetchFn = opts.fetchImpl ?? safeExternalFetch;

  if (accountId && token) {
    const cloudHost = (opts.host ?? process.env.DBT_CLOUD_HOST ?? "https://cloud.getdbt.com")
      .trim()
      .replace(/\/+$/, "");
    if (!opts.fetchImpl) {
      assertSafeExternalUrl(cloudHost);
    }
    const runsUrl = new URL(
      `${cloudHost}/api/v2/accounts/${encodeURIComponent(accountId)}/runs/`,
    );
    runsUrl.searchParams.set("limit", String(Math.min(15, maxItems)));
    runsUrl.searchParams.set("order_by", "-finished_at");
    const jobId = (opts.jobId ?? process.env.DBT_JOB_ID ?? "").trim();
    if (jobId) {
      runsUrl.searchParams.set("job_definition_id", jobId);
    }

    const resp = await fetchFn(runsUrl.toString(), {
      headers: {
        Authorization: `Token ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(25_000),
    });
    const rawTxt = await resp.text();
    if (!resp.ok) {
      throw new Error(`dbt Cloud API HTTP ${resp.status}: ${scrubSecrets(rawTxt.slice(0, 240))}`);
    }
    const parsed = (rawTxt ? JSON.parse(rawTxt) : {}) as {
      data?: Array<{
        id?: number | string;
        status_humanized?: string;
        is_error?: boolean;
        is_cancelled?: boolean;
        finished_at?: string;
        status_message?: string;
        job_id?: number | string;
      }>;
    };
    for (const run of parsed.data ?? []) {
      const isErr = Boolean(
        run.is_error ||
          run.is_cancelled ||
          /error|fail|cancel/i.test(run.status_humanized ?? ""),
      );
      if (isErr) failedOrStaleCount += 1;
      if (onlyFailures && !isErr) continue;
      const runId = String(run.id ?? "latest");
      const ts = run.finished_at ?? nowIso;
      items.push({
        id: `dbt-cloud-run-${runId}`,
        title: isErr
          ? `[CIRCUIT BREAKER] dbt Cloud job #${run.job_id ?? "job"} failed (run #${runId}: ${run.status_humanized ?? "Error"})`
          : `dbt Cloud job #${run.job_id ?? "job"} healthy (run #${runId})`,
        source: `dbt:cloud:${opts.sourceId}`,
        status: isErr ? "upstream_failed" : "healthy",
        updatedAt: ts,
        evidence: [
          {
            id: `ev-dbt-run-${runId}`,
            timestamp: ts,
            author: "dbt-cloud",
            text: scrubSecrets(
              `dbt Cloud run #${runId} status=${run.status_humanized ?? "unknown"}${run.status_message ? ` (${run.status_message})` : ""}`,
            ),
          },
        ],
      });
    }
  }

  // 3. dbt Semantic Layer (MetricFlow GraphQL) governed metric query
  if (opts.metrics && opts.metrics.length > 0 && environmentId && token) {
    const slUrl = (
      opts.semanticLayerUrl ??
      process.env.DBT_SEMANTIC_LAYER_URL ??
      "https://semantic-layer.cloud.getdbt.com/api/graphql"
    ).trim();
    if (!opts.fetchImpl) {
      assertSafeExternalUrl(slUrl);
    }
    const metricInputs = opts.metrics.map((m) => ({ name: m.trim() })).filter((m) => m.name);
    const groupByInputs = (opts.groupBy ?? []).map((g) => ({ name: g.trim() })).filter((g) => g.name);
    const gqlQuery = [
      "mutation CreateGovernedMetricQuery($environmentId: BigInt!, $metrics: [MetricInput!]!, $groupBy: [GroupByInput!]) {",
      "  createQuery(environmentId: $environmentId, metrics: $metrics, groupBy: $groupBy, limit: 50) {",
      "    queryId",
      "  }",
      "}",
    ].join("\n");

    const createResp = await fetchFn(slUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: gqlQuery,
        variables: {
          environmentId: Number.isFinite(Number(environmentId)) ? Number(environmentId) : environmentId,
          metrics: metricInputs,
          groupBy: groupByInputs,
        },
      }),
      signal: AbortSignal.timeout(25_000),
    });
    const createRaw = await createResp.text();
    if (!createResp.ok) {
      throw new Error(
        `dbt Semantic Layer HTTP ${createResp.status}: ${scrubSecrets(createRaw.slice(0, 240))}`,
      );
    }
    const createJson = (createRaw ? JSON.parse(createRaw) : {}) as {
      data?: {
        createQuery?: { queryId?: string };
        query?: { status?: string; jsonResult?: string };
      };
      errors?: Array<{ message?: string }>;
    };
    if (createJson.errors && createJson.errors.length > 0) {
      throw new Error(
        `dbt Semantic Layer GraphQL error: ${scrubSecrets(createJson.errors[0]?.message ?? "unknown")}`,
      );
    }

    let jsonRows: Array<Record<string, unknown>> = [];
    const inlineJson = createJson.data?.query?.jsonResult;
    const queryId = createJson.data?.createQuery?.queryId;
    if (inlineJson) {
      const decoded = Buffer.from(inlineJson, "base64").toString("utf8");
      const parsedTable = JSON.parse(decoded) as { data?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
      jsonRows = Array.isArray(parsedTable) ? parsedTable : (parsedTable.data ?? []);
    } else if (queryId) {
      const pollGql = [
        "query FetchGovernedMetricResult($environmentId: BigInt!, $queryId: String!) {",
        "  query(environmentId: $environmentId, queryId: $queryId) {",
        "    status",
        "    error",
        "    jsonResult",
        "  }",
        "}",
      ].join("\n");
      const resResp = await fetchFn(slUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          query: pollGql,
          variables: {
            environmentId: Number.isFinite(Number(environmentId)) ? Number(environmentId) : environmentId,
            queryId,
          },
        }),
        signal: AbortSignal.timeout(25_000),
      });
      const resRaw = await resResp.text();
      if (resResp.ok && resRaw) {
        const resJson = JSON.parse(resRaw) as {
          data?: { query?: { status?: string; error?: string; jsonResult?: string } };
        };
        if (resJson.data?.query?.error) {
          throw new Error(`dbt Semantic Layer query failed: ${scrubSecrets(resJson.data.query.error)}`);
        }
        const b64 = resJson.data?.query?.jsonResult;
        if (b64) {
          const decoded = Buffer.from(b64, "base64").toString("utf8");
          const parsedTable = JSON.parse(decoded) as
            | { data?: Array<Record<string, unknown>> }
            | Array<Record<string, unknown>>;
          jsonRows = Array.isArray(parsedTable) ? parsedTable : (parsedTable.data ?? []);
        }
      }
    }

    for (const [idx, row] of jsonRows.slice(0, maxItems).entries()) {
      governedMetricCount += 1;
      const metricSummary = scrubSecrets(JSON.stringify(row).slice(0, 900));
      const rowId = `dbt-sl-${opts.sourceId}-${idx + 1}`;
      items.push({
        id: rowId,
        title: `Governed MetricFlow snapshot (${opts.metrics.join(", ")}) #${idx + 1}`,
        source: `dbt:semantic-layer:${opts.sourceId}`,
        status: failedOrStaleCount > 0 ? "upstream_stale_warning" : "governed_verified",
        updatedAt: nowIso,
        evidence: [
          {
            id: `ev-${rowId}`,
            timestamp: nowIso,
            author: "dbt-semantic-layer",
            text: metricSummary,
          },
        ],
      });
    }
  }

  if (!opts.manifestPath && !opts.runResultsPath && !(accountId && token) && !(opts.metrics?.length && environmentId && token)) {
    throw new Error(
      `dbt connector "${opts.sourceId}" requires either local manifestPath/runResultsPath (dbt Core) or DBT_SERVICE_TOKEN + DBT_CLOUD_ACCOUNT_ID / DBT_ENVIRONMENT_ID.`,
    );
  }

  return {
    items,
    upstreamHealthy: failedOrStaleCount === 0,
    failedOrStaleCount,
    governedMetricCount,
  };
}

async function resolveGmailAccessToken(tokenEnvVar?: string): Promise<string> {
  const direct = (process.env[tokenEnvVar ?? "GMAIL_ACCESS_TOKEN"] ?? "").trim();
  const refreshToken = (process.env.GMAIL_REFRESH_TOKEN ?? "").trim();
  const clientId = (
    process.env.GMAIL_CLIENT_ID ??
    process.env.GOOGLE_OAUTH_CLIENT_ID ??
    process.env.LIFTOFF_GOOGLE_CLIENT_ID ??
    ""
  ).trim();
  const clientSecret = (process.env.GMAIL_CLIENT_SECRET ?? "").trim();

  if (refreshToken && clientId) {
    const tokenUrl = (
      process.env.GOOGLE_OAUTH_TOKEN_URL ?? "https://oauth2.googleapis.com/token"
    ).trim();
    const params = new URLSearchParams({
      client_id: clientId,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    if (clientSecret) {
      params.set("client_secret", clientSecret);
    }
    const resp = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { access_token?: string };
      if (json.access_token) {
        return json.access_token;
      }
    } else if (!direct) {
      throw new Error(`Gmail OAuth refresh failed with HTTP ${resp.status}`);
    }
  }

  if (direct) return direct;
  throw new Error(
    `Gmail connector needs Browser OAuth ('liftoff auth gmail') or developer fallback ${tokenEnvVar ?? "GMAIL_ACCESS_TOKEN"}.`,
  );
}

async function resolveMsGraphAccessToken(tokenEnvVar?: string): Promise<string> {
  const direct = (process.env[tokenEnvVar ?? "MS_GRAPH_ACCESS_TOKEN"] ?? "").trim();
  const tenantId = (process.env.MS_TENANT_ID ?? "common").trim() || "common";
  const clientId = (process.env.MS_CLIENT_ID ?? process.env.LIFTOFF_MS_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.MS_CLIENT_SECRET ?? "").trim();
  const refreshToken = (process.env.MS_GRAPH_REFRESH_TOKEN ?? "").trim();

  // Prefer Browser OAuth delegated refresh_token when available
  if (refreshToken && clientId) {
    const tokenUrl = (
      process.env.MS_OAUTH_TOKEN_URL ??
      `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`
    ).trim();
    const params = new URLSearchParams({
      client_id: clientId,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    if (clientSecret) {
      params.set("client_secret", clientSecret);
    }
    const resp = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { access_token?: string };
      if (json.access_token) {
        return json.access_token;
      }
    } else if (!direct) {
      throw new Error(`Microsoft 365 OAuth refresh failed with HTTP ${resp.status}`);
    }
  }

  if (direct) return direct;

  if (!clientId || !clientSecret || tenantId === "common") {
    throw new Error(
      `Microsoft 365 / Teams connector needs Browser OAuth ('liftoff auth outlook' / 'liftoff auth teams') or developer fallback ${tokenEnvVar ?? "MS_GRAPH_ACCESS_TOKEN"}.`,
    );
  }
  const tokenUrl = (
    process.env.MS_OAUTH_TOKEN_URL ??
    `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`
  ).trim();
  const resp = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    throw new Error(`Microsoft Graph OAuth token exchange failed with HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new Error("Microsoft Graph OAuth response did not contain access_token");
  }
  return json.access_token;
}

async function resolveSlackAccessToken(tokenEnvVar?: string): Promise<string> {
  const refreshToken = (process.env.SLACK_REFRESH_TOKEN ?? "").trim();
  const clientId = (process.env.SLACK_CLIENT_ID ?? process.env.LIFTOFF_SLACK_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.SLACK_CLIENT_SECRET ?? "").trim();
  const direct = (
    process.env[tokenEnvVar ?? "SLACK_READ_TOKEN"] ??
    process.env.SLACK_BOT_TOKEN ??
    ""
  ).trim();

  if (refreshToken && clientId && clientSecret) {
    const resp = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as { ok?: boolean; access_token?: string };
      if (json.ok && json.access_token) {
        return json.access_token;
      }
    }
  }

  if (direct) return direct;
  throw new Error(
    `Slack connector needs Browser OAuth ('liftoff auth slack') or developer fallback ${tokenEnvVar ?? "SLACK_READ_TOKEN"}.`,
  );
}

export function connectorsConfigPath(repoDir: string): string {
  return process.env.AGENT_CONNECTORS_FILE
    ? path.resolve(process.env.AGENT_CONNECTORS_FILE)
    : path.join(repoDir, "agent", "connectors.json");
}

export function normalizeConnectorsConfig(
  raw: Partial<ConnectorsConfigFile> | Record<string, unknown>,
): ConnectorsConfigFile {
  const rawSources = Array.isArray(raw.sources) ? raw.sources : [];
  const normalizedSources: ConnectorSourceSpec[] = rawSources
    .filter((s): s is ConnectorSourceSpec => Boolean(s && typeof s === "object"))
    .map((src) => {
      if (src.type === "computer-use") {
        return {
          ...src,
          portalUrl: String(src.portalUrl ?? "").trim(),
          ...(typeof src.goal === "string" && src.goal.trim() ? { goal: src.goal.trim() } : {}),
          ...(typeof src.visionEngine === "string" && src.visionEngine.trim()
            ? { visionEngine: normalizeComputerUseVisionEngine(src.visionEngine) }
            : {}),
          ...(typeof src.maxSteps === "number" && Number.isFinite(src.maxSteps)
            ? { maxSteps: Math.max(1, Math.min(30, Math.round(src.maxSteps))) }
            : {}),
        };
      }
      return { ...src };
    });

  const rawNotifications = Array.isArray(raw.notifications) ? raw.notifications : [];
  const normalizedNotifications: NotificationSinkSpec[] = rawNotifications
    .filter((n): n is NotificationSinkSpec => Boolean(n && typeof n === "object"))
    .map((sink) => {
      if (sink.type === "webhook") {
        const rawBridge =
          typeof sink.bridgeClient === "string"
            ? normalizeBotBridgeProvider(sink.bridgeClient)
            : null;
        const cleanHmacEnv =
          typeof sink.hmacSecretEnvVar === "string" && sink.hmacSecretEnvVar.trim()
            ? sink.hmacSecretEnvVar.trim()
            : undefined;
        return {
          ...sink,
          ...(cleanHmacEnv ? { hmacSecretEnvVar: cleanHmacEnv } : {}),
          ...(rawBridge ? { bridgeClient: rawBridge } : {}),
        };
      }
      return { ...sink };
    });

  return {
    useSampleSignalsWhenEmpty: false,
    sources: normalizedSources,
    notifications: normalizedNotifications,
    mcpServers: Array.isArray(raw.mcpServers)
      ? raw.mcpServers.filter((m): m is string => typeof m === "string")
      : [],
  };
}

export function loadConnectorsConfig(repoDir: string): ConnectorsConfigFile {
  const filePath = connectorsConfigPath(repoDir);
  if (!fs.existsSync(filePath)) {
    return {
      useSampleSignalsWhenEmpty: false,
      sources: [],
      notifications: [],
      mcpServers: [],
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ConnectorsConfigFile>;
    return normalizeConnectorsConfig(raw);
  } catch {
    return {
      useSampleSignalsWhenEmpty: false,
      sources: [],
      notifications: [],
      mcpServers: [],
    };
  }
}

export function saveConnectorsConfig(repoDir: string, cfg: ConnectorsConfigFile): string {
  const filePath = connectorsConfigPath(repoDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const normalized = normalizeConnectorsConfig(cfg);
  fs.writeFileSync(filePath, JSON.stringify(normalized, null, 2) + "\n", "utf8");
  return filePath;
}

export interface AddConnectorPresetOptions {
  target?: string;
  mcp?: boolean;
  goal?: string;
  visionEngine?: string;
  maxSteps?: number;
  webhookSecret?: string;
  secretEnvVar?: string;
  projectId?: string;
  datasetId?: string;
  maxBytesBilled?: number;
  snowflakeAccount?: string;
  databricksHost?: string;
  warehouseId?: string;
  clickhouseUrl?: string;
  posthogHost?: string;
  dbtAccountId?: string;
  dbtEnvironmentId?: string;
  manifestPath?: string;
  metrics?: string[];
  warehouse?: string;
  cursorColumn?: string;
}

export interface AddConnectorPresetResult {
  mode: "bot-bridge" | "computer-use" | "mcp" | "connector";
  provider: string;
  connectorsPath: string;
  mcpJsonPath?: string;
  bridge?: ConfigureBotBridgeResult;
  computerUse?: ConfigureComputerUseResult;
}

/**
 * Unified zero-code connector & bridge preset helper supporting `claude-duet`, `dots`,
 * `computer-use` (read-only Xvfb + Chromium portal runner), `.mcp.json` presets, and inbound/outbound sources.
 */
export function addConnectorPreset(
  repoDir: string,
  workspaceDir: string,
  providerRaw: string,
  opts?: AddConnectorPresetOptions,
): AddConnectorPresetResult {
  const clean = providerRaw.trim().toLowerCase();
  const targetVal = (opts?.target ?? "").trim();

  const bridgeProvider = normalizeBotBridgeProvider(clean);
  if (bridgeProvider) {
    const bridge = configureBotBridge(repoDir, workspaceDir, bridgeProvider, {
      targetUrl: targetVal || undefined,
      secretEnvVar: opts?.secretEnvVar,
      webhookSecret: opts?.webhookSecret,
    });
    return {
      mode: "bot-bridge",
      provider: bridgeProvider,
      connectorsPath: bridge.connectorsFilePath,
      mcpJsonPath: bridge.mcpJsonPath,
      bridge,
    };
  }

  if (clean === "computer-use" || clean === "browser-portal") {
    const portalUrl = assertSafeExternalUrl(targetVal || "https://example.com").toString();
    const cuConfigured = configureComputerUse({
      repoDir,
      enabled: true,
      visionEngine: opts?.visionEngine,
      maxSteps: opts?.maxSteps,
      dryRun: true,
    });
    const connCfg = loadConnectorsConfig(repoDir);
    const sourceEntry: ConnectorSourceSpec = {
      id: `computer-use-${connCfg.sources.length + 1}`,
      type: "computer-use",
      enabled: true,
      portalUrl,
      ...(opts?.goal?.trim() ? { goal: opts.goal.trim() } : {}),
      ...(opts?.visionEngine?.trim()
        ? { visionEngine: normalizeComputerUseVisionEngine(opts.visionEngine) }
        : {}),
      ...(opts?.maxSteps !== undefined ? { maxSteps: cuConfigured.maxSteps } : {}),
    };
    const existingIdx = connCfg.sources.findIndex(
      (s) => s.type === "computer-use" && s.portalUrl === portalUrl,
    );
    if (existingIdx >= 0) {
      connCfg.sources[existingIdx] = {
        ...connCfg.sources[existingIdx]!,
        ...sourceEntry,
        id: connCfg.sources[existingIdx]!.id,
      };
    } else {
      connCfg.sources.push(sourceEntry);
    }
    const connectorsPath = saveConnectorsConfig(repoDir, connCfg);
    return {
      mode: "computer-use",
      provider: "computer-use",
      connectorsPath,
      computerUse: cuConfigured,
    };
  }

  if (
    opts?.mcp ||
    clean === "notion" ||
    clean === "gdrive" ||
    clean === "stripe" ||
    clean === "grok" ||
    clean === "muse" ||
    clean === "synter" ||
    clean === "synterai" ||
    clean === "synter-ads"
  ) {
    const presetKey = clean === "synterai" || clean === "synter-ads" ? "synter" : clean;
    const { mcpJsonPath, preset } = enableMcpPreset(repoDir, workspaceDir, presetKey);
    return {
      mode: "mcp",
      provider: preset.id,
      connectorsPath: connectorsConfigPath(repoDir),
      mcpJsonPath,
    };
  }

  const connCfg = loadConnectorsConfig(repoDir);
  const nextIdx = connCfg.sources.length + 1;
  if (clean === "watched-folder" || clean === "gdrive-folder") {
    connCfg.sources.push({
      id: `${clean}-${nextIdx}`,
      type: "watched-folder",
      folderPath: targetVal || "./agent/workspace/inbox",
      mode: clean === "gdrive-folder" ? "gdrive" : "auto",
      ...(opts?.secretEnvVar?.trim() ? { authEnvVar: opts.secretEnvVar.trim() } : {}),
    });
  } else if (clean === "web-diff" || clean === "web-watcher") {
    const urls = targetVal
      ? targetVal.split(",").map((u) => assertSafeExternalUrl(u.trim()).toString())
      : ["https://example.com"];
    connCfg.sources.push({
      id: `web-diff-${nextIdx}`,
      type: "web-diff",
      urls,
      onlyWhenChanged: true,
      emitOnFirstRun: true,
    });
  } else if (clean === "http-json") {
    const safeUrl = assertSafeExternalUrl(targetVal || "https://example.com/api/events").toString();
    connCfg.sources.push({
      id: `http-${nextIdx}`,
      type: "http-json",
      url: safeUrl,
    });
  } else if (clean === "inbound-webhook" || clean === "clay") {
    const srcId = targetVal || (clean === "clay" ? "clay" : `hook-${nextIdx}`);
    connCfg.sources.push({
      id: srcId,
      type: clean,
      webhookSourceId: srcId,
    });
  } else if (clean === "bigquery" || clean === "sql-bigquery") {
    connCfg.sources.push({
      id: `sql-bigquery-${nextIdx}`,
      type: "sql-poll",
      engine: "bigquery",
      ...(opts?.projectId?.trim() ? { projectId: opts.projectId.trim() } : {}),
      ...(opts?.datasetId?.trim() ? { datasetId: opts.datasetId.trim() } : {}),
      maxBytesBilled:
        opts?.maxBytesBilled && opts.maxBytesBilled > 0
          ? Math.floor(opts.maxBytesBilled)
          : DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
      ...(opts?.cursorColumn?.trim() ? { cursorColumn: opts.cursorColumn.trim() } : {}),
      query:
        targetVal ||
        "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` ORDER BY updated_at DESC LIMIT 25",
    });
  } else if (clean === "snowflake" || clean === "sql-snowflake") {
    connCfg.sources.push({
      id: `sql-snowflake-${nextIdx}`,
      type: "sql-poll",
      engine: "snowflake",
      ...(opts?.snowflakeAccount?.trim() ? { snowflakeAccount: opts.snowflakeAccount.trim() } : {}),
      ...(opts?.warehouse?.trim() ? { warehouse: opts.warehouse.trim() } : {}),
      ...(opts?.cursorColumn?.trim() ? { cursorColumn: opts.cursorColumn.trim() } : {}),
      query:
        targetVal ||
        "SELECT id, title, summary, status, updated_at FROM ANALYTICS.PUBLIC.SIGNALS ORDER BY updated_at DESC LIMIT 25",
    });
  } else if (clean === "databricks" || clean === "sql-databricks") {
    connCfg.sources.push({
      id: `sql-databricks-${nextIdx}`,
      type: "sql-poll",
      engine: "databricks",
      ...(opts?.databricksHost?.trim() ? { databricksHost: opts.databricksHost.trim() } : {}),
      ...(opts?.warehouseId?.trim() ? { warehouseId: opts.warehouseId.trim() } : {}),
      maxBytesBilled:
        opts?.maxBytesBilled && opts.maxBytesBilled > 0
          ? Math.floor(opts.maxBytesBilled)
          : DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
      ...(opts?.cursorColumn?.trim() ? { cursorColumn: opts.cursorColumn.trim() } : {}),
      query:
        targetVal ||
        "SELECT id, title, summary, status, updated_at FROM main.analytics.signals ORDER BY updated_at DESC LIMIT 25",
    });
  } else if (clean === "clickhouse" || clean === "sql-clickhouse") {
    connCfg.sources.push({
      id: `sql-clickhouse-${nextIdx}`,
      type: "sql-poll",
      engine: "clickhouse",
      ...(opts?.clickhouseUrl?.trim() ? { clickhouseUrl: opts.clickhouseUrl.trim() } : {}),
      maxBytesBilled:
        opts?.maxBytesBilled && opts.maxBytesBilled > 0
          ? Math.floor(opts.maxBytesBilled)
          : DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
      ...(opts?.cursorColumn?.trim() ? { cursorColumn: opts.cursorColumn.trim() } : {}),
      query:
        targetVal ||
        "SELECT id, title, summary, status, updated_at FROM events_signals ORDER BY updated_at DESC LIMIT 25",
    });
  } else if (clean === "posthog" || clean === "sql-posthog") {
    connCfg.sources.push({
      id: `sql-posthog-${nextIdx}`,
      type: "sql-poll",
      engine: "posthog",
      ...(opts?.projectId?.trim() ? { projectId: opts.projectId.trim() } : {}),
      ...(opts?.posthogHost?.trim() ? { posthogHost: opts.posthogHost.trim() } : {}),
      ...(opts?.cursorColumn?.trim() ? { cursorColumn: opts.cursorColumn.trim() } : {}),
      query:
        targetVal ||
        "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events ORDER BY timestamp DESC LIMIT 25",
    });
  } else if (clean === "dbt" || clean === "dbt-cloud") {
    const isJsonPath = targetVal.endsWith(".json") || targetVal.startsWith("./") || targetVal.startsWith("/");
    const parsedMetrics =
      opts?.metrics && opts.metrics.length > 0
        ? opts.metrics
        : !isJsonPath && targetVal
          ? targetVal.split(",").map((s) => s.trim()).filter(Boolean)
          : undefined;
    connCfg.sources.push({
      id: `dbt-${nextIdx}`,
      type: "dbt",
      ...(opts?.dbtAccountId?.trim() ? { accountId: opts.dbtAccountId.trim() } : {}),
      ...(opts?.dbtEnvironmentId?.trim() ? { environmentId: opts.dbtEnvironmentId.trim() } : {}),
      ...(isJsonPath
        ? { manifestPath: targetVal }
        : opts?.manifestPath?.trim()
          ? { manifestPath: opts.manifestPath.trim() }
          : {}),
      ...(parsedMetrics && parsedMetrics.length > 0 ? { metrics: parsedMetrics } : {}),
    });
  } else if (clean === "sql-postgres" || clean === "sql-mysql" || clean === "sql-sqlite") {
    const engine =
      clean === "sql-postgres" ? "postgres" : clean === "sql-mysql" ? "mysql" : "sqlite";
    connCfg.sources.push({
      id: `${clean}-${nextIdx}`,
      type: "sql-poll",
      engine,
      ...(opts?.cursorColumn?.trim() ? { cursorColumn: opts.cursorColumn.trim() } : {}),
      query:
        targetVal ||
        "SELECT id, title, summary, status, updated_at FROM signals ORDER BY updated_at DESC LIMIT 25",
    });
  } else if (
    clean === "wordpress" ||
    clean === "webflow" ||
    clean === "shopify" ||
    clean === "hubspot-cms" ||
    clean === "ghost" ||
    clean === "contentful" ||
    clean === "strapi" ||
    clean === "cms-rest"
  ) {
    const catalogEntry =
      clean === "cms-rest"
        ? {
            defaultPathSuffix: "/api/pages",
            defaultAuthEnvVar: "CMS_API_TOKEN",
            itemsPath: undefined,
            idField: "id",
            titleField: "title",
            textField: "content",
          }
        : CMS_CONNECTOR_CATALOG[clean];
    const baseOrFullUrl = targetVal || "https://example.com";
    const resolvedUrl =
      baseOrFullUrl.includes("/wp-json/") ||
      baseOrFullUrl.includes("/v2/") ||
      baseOrFullUrl.includes("/admin/api/") ||
      baseOrFullUrl.includes("/cms/v3/") ||
      baseOrFullUrl.includes("/ghost/api/") ||
      baseOrFullUrl.includes("/entries") ||
      baseOrFullUrl.includes("/api/")
        ? assertSafeExternalUrl(baseOrFullUrl).toString()
        : assertSafeExternalUrl(
            `${baseOrFullUrl.replace(/\/+$/, "")}${catalogEntry.defaultPathSuffix}`,
          ).toString();
    connCfg.sources.push({
      id: `${clean}-${nextIdx}`,
      type: "http-json",
      url: resolvedUrl,
      authEnvVar: opts?.secretEnvVar?.trim() || catalogEntry.defaultAuthEnvVar,
      ...(catalogEntry.itemsPath ? { itemsPath: catalogEntry.itemsPath } : {}),
      idField: catalogEntry.idField,
      titleField: catalogEntry.titleField,
      textField: catalogEntry.textField,
    });
  } else {
    throw new Error(`Unsupported connector preset "${providerRaw}".`);
  }

  const saved = saveConnectorsConfig(repoDir, connCfg);
  return {
    mode: "connector",
    provider: clean,
    connectorsPath: saved,
  };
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
  db: AgentDatabase,
  config: AgentConfig,
): Promise<RawSignalItem[]> {
  if (src.enabled === false) return [];

  switch (src.type) {
    case "hubspot-calls":
    case "meta-spend":
      return readBusinessAccount(config.repoDir, src);
    case "google-sheets":
      return collectGoogleSheetsSignals(config.repoDir, src, db);
    case "table-rows":
      return collectTableRowDiffSignals({ repoDir: config.repoDir, source: src, db });
    case "slack": {
      const token = await resolveSlackAccessToken(src.tokenEnvVar);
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
      const safeJiraBase = assertSafeExternalUrl(baseUrl).toString().replace(/\/+$/, "");
      const limit = Math.min(50, src.limit ?? 20);
      const jql = src.jql ?? "statusCategory != Done ORDER BY updated DESC";
      const basicAuth = Buffer.from(`${email}:${token}`, "utf8").toString("base64");
      const url = `${safeJiraBase}/rest/api/3/search?jql=${encodeURIComponent(jql)}&maxResults=${limit}&fields=summary,status,assignee,updated,description`;
      const resp = await safeExternalFetch(url, {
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

    case "gmail": {
      const token = await resolveGmailAccessToken(src.tokenEnvVar);
      const apiBase = (process.env.GMAIL_API_BASE_URL ?? "https://gmail.googleapis.com")
        .trim()
        .replace(/\/+$/, "");
      const q = src.query ?? "is:unread newer_than:2d";
      const limit = Math.min(30, src.limit ?? 15);
      const listResp = await fetch(
        `${apiBase}/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=${limit}`,
        {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (!listResp.ok) {
        throw new Error(`Gmail API list returned HTTP ${listResp.status}`);
      }
      const listJson = (await listResp.json()) as { messages?: Array<{ id?: string }> };
      const items: RawSignalItem[] = [];
      for (const m of listJson.messages ?? []) {
        if (!m.id) continue;
        const msgResp = await fetch(
          `${apiBase}/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
          {
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (!msgResp.ok) continue;
        const msg = (await msgResp.json()) as {
          id?: string;
          snippet?: string;
          internalDate?: string;
          payload?: { headers?: Array<{ name?: string; value?: string }> };
        };
        const hdrs = Object.fromEntries(
          (msg.payload?.headers ?? []).map((h) => [(h.name ?? "").toLowerCase(), h.value ?? ""]),
        );
        const subject = scrubSecrets(hdrs.subject || "(No subject)");
        const from = scrubSecrets(hdrs.from || "gmail");
        const iso = msg.internalDate
          ? new Date(Number.parseInt(msg.internalDate, 10)).toISOString()
          : new Date().toISOString();
        const snippet = scrubSecrets((msg.snippet ?? subject).slice(0, 1200));
        items.push({
          id: `gmail-${msg.id ?? m.id}`,
          title: subject,
          source: "gmail",
          status: "unread",
          updatedAt: iso,
          ownerHint: from,
          evidence: [
            {
              id: `ev-gmail-${msg.id ?? m.id}`,
              timestamp: iso,
              author: from,
              text: snippet,
            },
          ],
        });
      }
      return items;
    }

    case "outlook": {
      const token = await resolveMsGraphAccessToken(src.tokenEnvVar);
      const graphBase = (process.env.MS_GRAPH_BASE_URL ?? "https://graph.microsoft.com")
        .trim()
        .replace(/\/+$/, "");
      const mailboxPath = src.mailbox?.trim()
        ? src.mailbox.startsWith("users/")
          ? src.mailbox
          : `users/${encodeURIComponent(src.mailbox)}`
        : "me";
      const limit = Math.min(40, src.limit ?? 15);
      const filter = src.filter ?? "isRead eq false";
      const url = `${graphBase}/v1.0/${mailboxPath}/messages?$top=${limit}&$select=id,subject,bodyPreview,from,receivedDateTime,webLink&$filter=${encodeURIComponent(filter)}`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!resp.ok) {
        throw new Error(`Microsoft Graph Outlook API returned HTTP ${resp.status}`);
      }
      const body = (await resp.json()) as {
        value?: Array<{
          id?: string;
          subject?: string;
          bodyPreview?: string;
          receivedDateTime?: string;
          webLink?: string;
          from?: { emailAddress?: { address?: string; name?: string } };
        }>;
      };
      return (body.value ?? []).map((msg, idx) => {
        const rawId = (msg.id ?? `${idx + 1}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
        const sender =
          msg.from?.emailAddress?.address || msg.from?.emailAddress?.name || "outlook";
        const iso = msg.receivedDateTime ?? new Date().toISOString();
        const subject = scrubSecrets(msg.subject || "(No subject)");
        const preview = scrubSecrets((msg.bodyPreview || subject).slice(0, 1200));
        return {
          id: `m365-${rawId}`,
          title: subject,
          source: "outlook",
          status: "unread",
          updatedAt: iso,
          ownerHint: scrubSecrets(sender),
          url: msg.webLink,
          evidence: [
            {
              id: `ev-m365-${rawId}`,
              timestamp: iso,
              author: scrubSecrets(sender),
              text: preview,
            },
          ],
        };
      });
    }

    case "zendesk": {
      const subdomain = (src.subdomain ?? process.env.ZENDESK_SUBDOMAIN ?? "").trim();
      const baseUrl = (
        src.baseUrl ??
        process.env.ZENDESK_BASE_URL ??
        (subdomain ? `https://${subdomain}.zendesk.com` : "")
      )
        .trim()
        .replace(/\/+$/, "");
      const email = (process.env[src.emailEnvVar ?? "ZENDESK_EMAIL"] ?? "").trim();
      const token = (process.env[src.tokenEnvVar ?? "ZENDESK_API_TOKEN"] ?? "").trim();
      if (!baseUrl || !email || !token) {
        throw new Error(
          `Connector "${src.id}" (zendesk) requires ZENDESK_SUBDOMAIN (or baseUrl), ZENDESK_EMAIL, and ZENDESK_API_TOKEN.`,
        );
      }
      const safeZendeskBase = assertSafeExternalUrl(baseUrl).toString().replace(/\/+$/, "");
      const query = src.query ?? "type:ticket status<solved";
      const limit = Math.min(50, src.limit ?? 20);
      const basic = Buffer.from(`${email}/token:${token}`, "utf8").toString("base64");
      const resp = await safeExternalFetch(
        `${safeZendeskBase}/api/v2/search.json?query=${encodeURIComponent(query)}&per_page=${limit}`,
        {
          headers: { Authorization: `Basic ${basic}`, Accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (!resp.ok) {
        throw new Error(`Zendesk API returned HTTP ${resp.status}`);
      }
      const body = (await resp.json()) as {
        results?: Array<{
          id?: number | string;
          subject?: string;
          description?: string;
          status?: string;
          priority?: string;
          updated_at?: string;
        }>;
      };
      return (body.results ?? []).map((t) => {
        const id = `zd-${t.id ?? "ticket"}`;
        const iso = t.updated_at ?? new Date().toISOString();
        const title = scrubSecrets(t.subject ?? id);
        return {
          id,
          title,
          source: "zendesk",
          status: t.status ?? "open",
          updatedAt: iso,
          url: `${baseUrl}/agent/tickets/${t.id ?? ""}`,
          evidence: [
            {
              id: `ev-${id}`,
              timestamp: iso,
              author: "zendesk",
              text: scrubSecrets((t.description ?? title).slice(0, 1200)),
            },
          ],
        };
      });
    }

    case "servicenow": {
      const instanceUrl = (src.instanceUrl ?? process.env.SERVICENOW_INSTANCE_URL ?? "")
        .trim()
        .replace(/\/+$/, "");
      const bearer = (process.env[src.tokenEnvVar ?? "SERVICENOW_TOKEN"] ?? "").trim();
      const user = (process.env[src.userEnvVar ?? "SERVICENOW_USER"] ?? "").trim();
      const pass = (process.env[src.passwordEnvVar ?? "SERVICENOW_PASSWORD"] ?? "").trim();
      if (!instanceUrl || (!bearer && (!user || !pass))) {
        throw new Error(
          `Connector "${src.id}" (servicenow) requires SERVICENOW_INSTANCE_URL and SERVICENOW_TOKEN (or SERVICENOW_USER + SERVICENOW_PASSWORD).`,
        );
      }
      const safeSnowBase = assertSafeExternalUrl(instanceUrl).toString().replace(/\/+$/, "");
      const table = (src.table ?? "incident").replace(/[^a-zA-Z0-9_]/g, "");
      const query = src.query ?? "active=true^ORDERBYDESCsys_updated_on";
      const limit = Math.min(50, src.limit ?? 20);
      const authHeader = bearer
        ? `Bearer ${bearer}`
        : `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
      const resp = await safeExternalFetch(
        `${safeSnowBase}/api/now/table/${table}?sysparm_query=${encodeURIComponent(query)}&sysparm_limit=${limit}`,
        {
          headers: { Authorization: authHeader, Accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (!resp.ok) {
        throw new Error(`ServiceNow API returned HTTP ${resp.status}`);
      }
      const body = (await resp.json()) as {
        result?: Array<{
          sys_id?: string;
          number?: string;
          short_description?: string;
          description?: string;
          state?: string;
          sys_updated_on?: string;
        }>;
      };
      return (body.result ?? []).map((r, idx) => {
        const key = r.number || r.sys_id || `snow-${idx + 1}`;
        const iso = r.sys_updated_on
          ? new Date(r.sys_updated_on).toISOString()
          : new Date().toISOString();
        const title = scrubSecrets(r.short_description || key);
        return {
          id: key,
          title,
          source: `servicenow:${table}`,
          status: r.state ?? "active",
          updatedAt: iso,
          evidence: [
            {
              id: `ev-${key.replace(/[^A-Za-z0-9_-]/g, "")}`,
              timestamp: iso,
              author: "servicenow",
              text: scrubSecrets((r.description || title).slice(0, 1200)),
            },
          ],
        };
      });
    }

    case "sql-poll": {
      const cursorStateKey = `sql_cursor:${src.id}`;
      const savedCursor = db.getState<string>(cursorStateKey);
      const activeCursor: string | undefined = src.cursorColumn
        ? (typeof savedCursor === "string" ? savedCursor : (src.initialCursor ?? "1970-01-01T00:00:00Z"))
        : undefined;
      const { renderedQuery } = substituteSafeSqlCursor(src.query, activeCursor);
      const safeQuery = assertReadOnlySqlQuery(renderedQuery);
      let rows: Array<Record<string, unknown>> = [];
      let nextCursor: string | undefined;

      if (src.engine === "bigquery") {
        const bqRes = await executeReadOnlyBigQueryPoll({
          query: src.query,
          projectId: src.projectId,
          datasetId: src.datasetId,
          location: src.location,
          maxBytesBilled: src.maxBytesBilled,
          connectionEnvVar: src.connectionEnvVar,
          cursorColumn: src.cursorColumn,
          cursorValue: activeCursor,
          repoDir: config.repoDir,
        });
        rows = bqRes.rows;
        nextCursor = bqRes.nextCursor;
      } else if (src.engine === "snowflake") {
        const sfRes = await executeReadOnlySnowflakePoll({
          query: src.query,
          snowflakeAccount: src.snowflakeAccount,
          warehouse: src.warehouse,
          database: src.database,
          schema: src.schema,
          role: src.role,
          connectionEnvVar: src.connectionEnvVar,
          cursorColumn: src.cursorColumn,
          cursorValue: activeCursor,
        });
        rows = sfRes.rows;
        nextCursor = sfRes.nextCursor;
      } else if (src.engine === "databricks") {
        const dbxRes = await executeReadOnlyDatabricksPoll({
          query: src.query,
          databricksHost: src.databricksHost,
          warehouseId: src.warehouseId,
          catalog: src.catalog,
          schema: src.schema,
          maxBytesBilled: src.maxBytesBilled,
          connectionEnvVar: src.connectionEnvVar,
          cursorColumn: src.cursorColumn,
          cursorValue: activeCursor,
        });
        rows = dbxRes.rows;
        nextCursor = dbxRes.nextCursor;
      } else if (src.engine === "clickhouse") {
        const chRes = await executeReadOnlyClickHousePoll({
          query: src.query,
          clickhouseUrl: src.clickhouseUrl,
          clickhouseUser: src.clickhouseUser,
          database: src.database,
          maxBytesBilled: src.maxBytesBilled,
          connectionEnvVar: src.connectionEnvVar,
          cursorColumn: src.cursorColumn,
          cursorValue: activeCursor,
        });
        rows = chRes.rows;
        nextCursor = chRes.nextCursor;
      } else if (src.engine === "posthog") {
        const phRes = await executeReadOnlyPostHogPoll({
          query: src.query,
          projectId: src.projectId,
          posthogHost: src.posthogHost,
          connectionEnvVar: src.connectionEnvVar,
          cursorColumn: src.cursorColumn,
          cursorValue: activeCursor,
        });
        rows = phRes.rows;
        nextCursor = phRes.nextCursor;
      } else if (src.engine === "sqlite") {
        const sqliteFile =
          src.sqlitePath ??
          (process.env[src.connectionEnvVar ?? "SQLITE_READONLY_PATH"] ?? "").trim();
        if (!sqliteFile) {
          throw new Error(`Connector "${src.id}" (sql-poll sqlite) requires sqlitePath or SQLITE_READONLY_PATH.`);
        }
        const resolvedPath = path.isAbsolute(sqliteFile)
          ? sqliteFile
          : path.resolve(config.repoDir, sqliteFile);
        const roDb = openReadOnlySqlite(resolvedPath);
        try {
          const cappedSqlite = `SELECT * FROM (${safeQuery.replace(/;\s*$/, "")}) AS liftoff_ro_sub LIMIT 500`;
          rows = roDb.prepare(cappedSqlite).all() as Array<Record<string, unknown>>;
        } finally {
          roDb.close();
        }
        nextCursor = computeNextSqlCursor(rows, src.cursorColumn);
      } else if (src.engine === "postgres") {
        const connUrl = (process.env[src.connectionEnvVar ?? "POSTGRES_READONLY_URL"] ?? "").trim();
        if (!connUrl) {
          throw new Error(
            `Connector "${src.id}" (sql-poll postgres) requires ${src.connectionEnvVar ?? "POSTGRES_READONLY_URL"}.`,
          );
        }
        const wrapped = `SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT * FROM (${safeQuery.replace(/;\s*$/, "")}) liftoff_pg_sub LIMIT 500) t`;
        let out: string;
        try {
          const pgInv = buildSafePostgresCliInvocation(connUrl, ["-c", wrapped], 10_000);
          out = execFileSync("psql", pgInv.args, {
            encoding: "utf8",
            timeout: 15_000,
            env: pgInv.env,
          }).trim();
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          const sanitized = connUrl ? rawMsg.split(connUrl).join("[REDACTED_DB_URL]") : rawMsg;
          throw new Error(scrubSecrets(sanitized));
        }
        rows = out ? (JSON.parse(out) as Array<Record<string, unknown>>) : [];
        nextCursor = computeNextSqlCursor(rows, src.cursorColumn);
      } else {
        const connUrl = (process.env[src.connectionEnvVar ?? "MYSQL_READONLY_URL"] ?? "").trim();
        if (!connUrl) {
          throw new Error(
            `Connector "${src.id}" (sql-poll mysql) requires ${src.connectionEnvVar ?? "MYSQL_READONLY_URL"}.`,
          );
        }
        const cappedMysql = `SELECT * FROM (${safeQuery.replace(/;\s*$/, "")}) AS liftoff_my_sub LIMIT 500`;
        let out: string;
        try {
          const myInv = buildSafeMysqlCliInvocation(connUrl, cappedMysql, 10_000);
          out = execFileSync("mysql", myInv.args, {
            encoding: "utf8",
            timeout: 15_000,
            env: myInv.env,
          });
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          const sanitized = connUrl ? rawMsg.split(connUrl).join("[REDACTED_DB_URL]") : rawMsg;
          throw new Error(scrubSecrets(sanitized));
        }
        const lines = out.split(/\r?\n/).filter(Boolean);
        if (lines.length >= 2) {
          const cols = lines[0]!.split("\t");
          rows = lines.slice(1).map((ln) => {
            const vals = ln.split("\t");
            return Object.fromEntries(cols.map((c, idx) => [c, vals[idx] ?? ""]));
          });
        }
        nextCursor = computeNextSqlCursor(rows, src.cursorColumn);
      }

      if (src.cursorColumn && nextCursor) {
        db.setState(cursorStateKey, nextCursor);
      }

      const idCol = src.idColumn ?? "id";
      const titleCol = src.titleColumn ?? "title";
      const textCol = src.textColumn ?? "summary";
      const ownerCol = src.ownerColumn ?? "owner";
      const nowIso = new Date().toISOString();

      return rows.slice(0, 100).map((row, idx) => {
        const rawId = String(row[idCol] ?? `${src.id}-${idx + 1}`).replace(/[^A-Za-z0-9_-]/g, "-");
        const title = scrubSecrets(
          String(row[titleCol] ?? row.name ?? row.subject ?? rawId).slice(0, 180),
        );
        const detail = scrubSecrets(
          String(row[textCol] ?? row.description ?? JSON.stringify(row)).slice(0, 1200),
        );
        return scrubJsonValue({
          id: rawId,
          title,
          source: `sql:${src.engine}:${src.id}`,
          status: String(row.status ?? "open"),
          updatedAt: String(row.updated_at ?? row.updatedAt ?? nowIso),
          ownerHint: row[ownerCol] ? String(row[ownerCol]) : undefined,
          evidence: [
            {
              id: `ev-${rawId}`,
              timestamp: nowIso,
              author: `sql:${src.engine}`,
              text: detail,
            },
          ],
        });
      });
    }

    case "dbt": {
      const dbtRes = await executeReadOnlyDbtPoll({
        sourceId: src.id,
        repoDir: config.repoDir,
        accountId: src.accountId,
        environmentId: src.environmentId,
        jobId: src.jobId,
        host: src.host,
        semanticLayerUrl: src.semanticLayerUrl,
        tokenEnvVar: src.tokenEnvVar,
        manifestPath: src.manifestPath,
        runResultsPath: src.runResultsPath,
        metrics: src.metrics,
        groupBy: src.groupBy,
        onlyFailuresOrAnomalies: src.onlyFailuresOrAnomalies,
        limit: src.limit,
      });
      return dbtRes.items;
    }

    case "clay":
    case "inbound-webhook": {
      const sourceKey = src.webhookSourceId ?? (src.type === "clay" ? "clay" : src.id);
      const storage = createStorageAdapter(config);
      const events = await readInboundWebhookEvents({
        dataDir: config.dataDir,
        storage,
        sourceId: sourceKey,
      });
      const limit = Math.min(100, src.limit ?? 40);
      const recent = events.slice(-limit);
      const idField = src.idField ?? "id";
      const titleField = src.titleField ?? "company_name";
      const textField = src.textField ?? "summary";
      const ownerField = src.ownerField ?? "owner";

      return recent.map((ev) => {
        const p = ev.payload;
        const customId = p[idField] ?? p.domain ?? p.email ?? p.lead_id ?? ev.eventId;
        const cleanId = `${src.type}-${String(customId).replace(/[^A-Za-z0-9_.-]/g, "-")}`;
        const title = scrubSecrets(
          String(
            p[titleField] ??
              p.title ??
              p.name ??
              p.full_name ??
              p.company ??
              p.email ??
              cleanId,
          ).slice(0, 160),
        );
        const detail = scrubSecrets(
          String(p[textField] ?? p.notes ?? JSON.stringify(p)).slice(0, 1500),
        );
        return scrubJsonValue({
          id: cleanId,
          title,
          source: src.type === "clay" ? "clay" : `webhook:${sourceKey}`,
          status: String(p.status ?? "enriched"),
          updatedAt: ev.receivedAt,
          ownerHint: p[ownerField] ? String(p[ownerField]) : undefined,
          evidence: [
            {
              id: `ev-${ev.eventId.replace(/[^A-Za-z0-9_-]/g, "")}`,
              timestamp: ev.receivedAt,
              author: src.type,
              text: detail,
            },
          ],
        });
      });
    }

    case "agent-peer": {
      const secret = resolveMeshSecret(src.secretEnvVar);
      if (!secret) {
        throw new Error(
          `Connector "${src.id}" (agent-peer) requires ${src.secretEnvVar ?? "AGENT_MESH_SECRET"} to authenticate cross-VM communication.`,
        );
      }
      const remoteState = await fetchPeerAgentState({
        fromSlug: config.slug,
        peerUrl: src.peerUrl,
        secret,
        onlyActionRequired: src.onlyActionRequired ?? false,
        limit: src.limit ?? 25,
      });

      const pulledItems: RawSignalItem[] = remoteState.items.map((item) => ({
        id: `peer-${remoteState.agent.slug}-${item.itemId}`,
        title: scrubSecrets(`[${remoteState.agent.name}] ${item.title}`),
        source: `peer:${remoteState.agent.slug}`,
        status: item.status,
        updatedAt: item.updatedAt,
        ownerHint: item.owner,
        evidence: [
          {
            id: `ev-peer-${remoteState.agent.slug}-${item.itemId.replace(/[^A-Za-z0-9_-]/g, "")}`,
            timestamp: item.updatedAt,
            author: `peer:${remoteState.agent.slug}`,
            text: scrubSecrets(`${item.summary} - Next step: ${item.nextStep}`.slice(0, 1400)),
          },
        ],
      }));

      // Also include any direct POST /api/mesh/dispatch messages sent by remote peer VMs
      const storage = createStorageAdapter(config);
      const dispatched = await readInboundWebhookEvents({
        dataDir: config.dataDir,
        storage,
        sourceId: "mesh",
      });
      for (const ev of dispatched.slice(-25)) {
        const p = ev.payload;
        const fromSlug = String(p.fromAgent ?? "peer");
        pulledItems.push({
          id: `mesh-${ev.eventId}`,
          title: scrubSecrets(String(p.title ?? `Handoff from ${fromSlug}`)),
          source: `mesh:${fromSlug}`,
          status: "dispatched",
          updatedAt: ev.receivedAt,
          evidence: [
            {
              id: `ev-${ev.eventId.replace(/[^A-Za-z0-9_-]/g, "")}`,
              timestamp: ev.receivedAt,
              author: `mesh:${fromSlug}`,
              text: scrubSecrets(String(p.summary ?? JSON.stringify(p)).slice(0, 1400)),
            },
          ],
        });
      }

      return pulledItems;
    }

    case "http-json": {
      const safeSourceUrl = assertSafeExternalUrl(src.url);
      const headers: Record<string, string> = { Accept: "application/json" };
      if (src.authEnvVar) {
        const tok = (process.env[src.authEnvVar] ?? "").trim();
        if (!tok) {
          throw new Error(`Connector "${src.id}" (http-json) requires ${src.authEnvVar} to be set.`);
        }
        headers.Authorization = tok.toLowerCase().startsWith("bearer ") ? tok : `Bearer ${tok}`;
      }
      const resp = await safeExternalFetch(safeSourceUrl.toString(), {
        headers,
        signal: AbortSignal.timeout(25_000),
      });
      if (!resp.ok) {
        throw new Error(`HTTP JSON connector "${src.id}" returned HTTP ${resp.status}`);
      }
      const body = await resp.json();
      const rawList = src.itemsPath ? getNestedValue(body, src.itemsPath) : body;
      const arr = Array.isArray(rawList) ? rawList : [rawList];
      const idField = src.idField ?? "id";
      const titleField = src.titleField ?? "title";
      const textField = src.textField ?? "description";
      if (src.requireSignalRows) {
        const seen = new Set<string>();
        if (!Array.isArray(rawList)) throw new Error("The source must return a JSON array.");
        for (const row of rawList) {
          const id = row?.[idField];
          if ((typeof id !== "string" && typeof id !== "number") || !String(id).trim() ||
              seen.has(String(id)) || typeof row[titleField] !== "string" || !row[titleField].trim() ||
              typeof row[textField] !== "string" || !row[textField].trim()) {
            throw new Error("Supply a unique id, title and description for each feed record.");
          }
          seen.add(String(id));
        }
      }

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

    case "web-diff": {
      return collectWebDiffSignals(src, db);
    }

    case "watched-folder":
    case "gdrive-folder": {
      const folderPathOrDriveId = (src.folderPath ?? "").trim();
      if (!folderPathOrDriveId) {
        return [];
      }
      return collectWatchedFolderSignals({
        repoDir: config.repoDir,
        db,
        source: {
          id: src.id,
          folderPathOrDriveId,
          mode: src.type === "gdrive-folder" ? (src.mode ?? "gdrive") : (src.mode ?? "auto"),
          authEnvVar: src.authEnvVar,
          maxFilesPerPoll: src.maxFilesPerPoll,
          maxBytesPerFile: src.maxBytesPerFile,
        },
      });
    }

    case "computer-use": {
      const safePortalUrl = assertSafeExternalUrl(src.portalUrl).toString();
      const envInfo = await inspectComputerUseEnvironment({ cwd: config.repoDir });
      const useSimulated = config.cli === "mock" || !envInfo.readyForLiveSandbox;
      const runner = useSimulated
        ? new SimulatedBrowserSandboxRunner({
            allowLiveFetch: config.cli !== "mock",
          })
        : new PlaywrightXvfbSandboxRunner({ cwd: config.repoDir });
      const cuResult = await runComputerUseAgent({
        repoDir: config.repoDir,
        db,
        initialUrl: safePortalUrl,
        goal:
          src.goal?.trim() ||
          "Inspect the portal in read-only mode and summarize operational status.",
        visionEngine:
          src.visionEngine ??
          (config.cli === "mock" ? "mock" : config.computerUse.visionEngine),
        maxSteps: src.maxSteps ?? config.computerUse.maxSteps,
        runner,
        dryRun: config.cli === "mock" || useSimulated,
      });
      const nowIso = new Date().toISOString();
      const itemId = `cu-portal-${src.id.replace(/[^A-Za-z0-9_-]/g, "-")}`;
      const evId = `ev-cu-${cuResult.finalObservation.screenshotSha256.slice(0, 10)}`;
      const bodyExcerpt = scrubSecrets(
        `${cuResult.summary}\n${cuResult.finalObservation.visibleText}`.trim().slice(0, 1400),
      );
      return [
        {
          id: itemId,
          title: scrubSecrets(cuResult.finalTitle || src.id),
          source: `computer-use:${src.id}`,
          status: cuResult.status === "staged_for_approval" ? "staged_approval" : "open",
          updatedAt: nowIso,
          url: cuResult.finalUrl,
          evidence: [
            {
              id: evId,
              timestamp: nowIso,
              author: `computer-use:${cuResult.visionEngine}`,
              text: bodyExcerpt,
            },
          ],
        },
      ];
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
      useSampleFallback: false,
    };
  }

  return withScopedVaultSecrets(config.repoDir, async () => {
    const allItems: RawSignalItem[] = [];
    for (const src of enabledSources) {
      const batch = await fetchFromSource(src, db, config);
      allItems.push(...batch);
    }
    return {
      items: allItems,
      activeSourcesCount: enabledSources.length,
      useSampleFallback: false,
    };
  });
}

export const collectFromConnectorSources = collectConfiguredConnectorSignals;

function readPendingStagedActionsForNotification(dataDir: string): StagedActionRecord[] {
  const dbPath = path.join(dataDir, "agent.db");
  if (!fs.existsSync(dbPath)) {
    return [];
  }
  try {
    const db = new AgentDatabase(dbPath, { readOnly: true });
    try {
      return db.listStagedActions({ status: "pending", limit: 50 });
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

function resolveWebhookSigningSecret(
  repoDir: string,
  sink: Extract<NotificationSinkSpec, { type: "webhook" }>,
): string {
  const vaultSecrets = loadUnlockedVaultSecrets(repoDir);
  const fileSecrets = fs.existsSync(path.join(repoDir, ".secrets.env"))
    ? parseEnvFileContent(fs.readFileSync(path.join(repoDir, ".secrets.env"), "utf8"))
    : {};
  const fileDotEnv = fs.existsSync(path.join(repoDir, ".env"))
    ? parseEnvFileContent(fs.readFileSync(path.join(repoDir, ".env"), "utf8"))
    : {};

  const lookup = (key: string | undefined): string => {
    if (!key) return "";
    const fromEnv = (process.env[key] ?? "").trim();
    if (fromEnv) return fromEnv;
    const fromVault = (vaultSecrets[key] ?? "").trim();
    if (fromVault) return fromVault;
    const fromSecrets = (fileSecrets[key] ?? "").trim();
    if (fromSecrets) return fromSecrets;
    return (fileDotEnv[key] ?? "").trim();
  };

  const candidateKeys: Array<string | undefined> = [];
  if (sink.hmacSecretEnvVar && sink.hmacSecretEnvVar !== "REPLY_WEBHOOK_SECRET") {
    candidateKeys.push(sink.hmacSecretEnvVar);
  }
  if (sink.bridgeClient === "claude-duet") {
    candidateKeys.push("CLAUDE_DUET_WEBHOOK_SECRET", sink.hmacSecretEnvVar, "REPLY_WEBHOOK_SECRET");
  } else if (sink.bridgeClient === "dots") {
    candidateKeys.push("OPENAI_DOTS_WEBHOOK_SECRET", sink.hmacSecretEnvVar, "REPLY_WEBHOOK_SECRET");
  } else if (sink.bridgeClient === "openbot") {
    candidateKeys.push("OPENBOT_WEBHOOK_SECRET", sink.hmacSecretEnvVar, "REPLY_WEBHOOK_SECRET");
  } else if (sink.hmacSecretEnvVar) {
    candidateKeys.push(sink.hmacSecretEnvVar);
  }

  for (const key of candidateKeys) {
    const val = lookup(key);
    if (val) return val;
  }
  return "";
}

interface NotificationRequest {
  config: AgentConfig;
  run: RunRecord;
  items: AgentItemRecord[];
  stagedActions?: StagedActionRecord[];
  storage?: StorageAdapter;
  shadowRun?: boolean;
}

export async function dispatchConfiguredNotifications(opts: NotificationRequest): Promise<number> {
  return (await deliverConfiguredNotifications(opts)).accepted;
}

function destinationResult(
  sink: NotificationSinkSpec,
  status: NotificationDestination["status"],
  reason: string,
): NotificationDestination {
  const id = typeof sink.id === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(sink.id)
    ? scrubSecrets(sink.id) : "unnamed";
  return { id, type: sink.type, status, reason };
}

function runFingerprint({ config, run, items }: NotificationRequest) {
  return sha256Hex(canonicalJson([config.slug, config.name, run, items]));
}

function endpointFingerprint(sink: NotificationSinkSpec): string | undefined {
  const endpoint = sink.type === "webhook" ? sink.url ?? process.env[sink.urlEnvVar ?? ""]
    : sink.type === "slack-channel" ? sink.channel
    : process.env[sink.webhookEnvVar ?? (sink.type === "slack-webhook" ? "SLACK_WEBHOOK_URL" : "TEAMS_WEBHOOK_URL")];
  return endpoint?.trim() ? sha256Hex(endpoint.trim()) : undefined;
}

function loadNotificationSinks(config: AgentConfig): NotificationSinkSpec[] {
  try {
    const file = connectorsConfigPath(config.repoDir);
    const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    if (raw.notifications !== undefined && !Array.isArray(raw.notifications)) throw new Error();
    return normalizeConnectorsConfig(raw).notifications.filter((n) => n.enabled !== false);
  } catch {
    throw new Error("Check agent/connectors.json.");
  }
}

function configuredSink(config: AgentConfig, target: PlannedNotification) {
  const matches = loadNotificationSinks(config).filter((s) => s.id === target.result.id);
  const sink = matches[0];
  if (!sink || matches.length !== 1 || sha256Hex(canonicalJson(sink)) !== target.binding ||
      (target.endpoint && target.endpoint !== endpointFingerprint(sink))) {
    throw new Error("The destination changed or was disabled. No notification sent.");
  }
  return sink;
}

async function holdNotification(config: AgentConfig, storage: StorageAdapter, retry: boolean) {
  const file = path.join(config.repoDir, "agent.config.env");
  const live = fs.existsSync(file) ? parseEnvFileContent(fs.readFileSync(file, "utf8")) : {};
  assertNotInEmergencyLockdown("notification delivery", live);
  if (retry && (config.paused || /^(true|1|yes|on)$/i.test(live.AGENT_PAUSED ?? ""))) {
    throw new Error("Resume the paused agent before retrying notifications.");
  }
  return shouldHoldOutbound({
    storage, repoDir: config.repoDir, dbPath: path.join(config.dataDir, "agent.db"),
    trustMode: live.AGENT_TRUST_MODE === "shadow" ? "shadow" : config.trustMode,
  });
}

async function sendPlanned(
  opts: NotificationRequest, storage: StorageAdapter, journal: DeliveryJournal, target: PlannedNotification, retry = false,
) {
  const { config } = opts;
  const key = { config, storage, runId: journal.runId };
  return withScopedVaultSecrets(config.repoDir, async () => {
    const sink = configuredSink(config, target);
    target.endpoint ??= endpointFingerprint(sink);
    return attemptNotification(key, journal, target, async () => {
      try {
        if (await holdNotification(config, storage, retry)) {
          return destinationResult(sink, "suppressed", "Shadow Mode is active.");
        }
        configuredSink(config, target);
        if (!target.inFlightSince || Date.now() - target.inFlightSince > 60_000) {
          return destinationResult(sink, "failed", "The send window expired. Nothing sent.");
        }
      } catch {
        return destinationResult(sink, "failed", "Delivery settings changed or could not be verified. Nothing sent.");
      }
      return deliverToDestination(opts, sink);
    });
  });
}

function deliveryProblem(reason: string) {
  return summarizeDelivery([{ id: "connectors", type: "configuration", status: "failed", reason }]);
}

// Persist all intended destinations before publication. A restarted run may inspect this plan but never resend it.
export async function prepareConfiguredNotifications(opts: NotificationRequest): Promise<() => Promise<NotificationDeliveryReport>> {
  const { config, run } = opts;
  const storage = opts.storage ?? createStorageAdapter(config);
  const key = { config, storage, runId: run.runId };
  let sinks: NotificationSinkSpec[];
  try {
    sinks = loadNotificationSinks(config);
  } catch {
    return async () => deliveryProblem("Check agent/connectors.json.");
  }
  if (!sinks.length) return async () => summarizeDelivery([]);
  const journal: DeliveryJournal = {
    slug: config.slug, runId: run.runId, revision: 0, fingerprint: runFingerprint(opts), targets: [],
  };
  const recover = async () => {
    try {
      const saved = await readDeliveryReport(config, run.runId, storage);
      if (saved) return saved;
    } catch { /* The delivery store may be unavailable. */ }
    return journal.revision === 0
      ? deliveryProblem("Delivery history unavailable. No new requests sent.")
      : summarizeDelivery(journal.targets.map(({ result }) => ({
          ...result, status: "unknown", reason: "Cannot verify the saved receipt. Check delivery history.",
        })));
  };
  try {
    await withScopedVaultSecrets(config.repoDir, async () => {
      for (const [index, sink] of sinks.entries()) {
        if (!["webhook", "teams-webhook", "slack-channel", "slack-webhook"].includes(sink.type) ||
            !sink.id || sink.id !== destinationResult(sink, "failed", "").id ||
            sinks.filter((s) => s.id === sink.id).length !== 1) {
          journal.targets.push({ result: {
            id: `configuration:${index}`, type: "configuration", status: "failed", attempt: 0,
            reason: "Check notification type and unique destination ID.",
          } });
          continue;
        }
        const result = opts.shadowRun
          ? destinationResult(sink, "suppressed", "Shadow Mode is active.")
          : sink.onlyWhenActionRequired && run.itemsActionRequired === 0
            ? destinationResult(sink, "skipped", "No items need action.")
            : destinationResult(sink, "failed", "No request started.");
        journal.targets.push({
          result: { ...result, attempt: 0 },
          binding: sha256Hex(canonicalJson(sink)), endpoint: endpointFingerprint(sink),
        });
      }
    });
    await appendDelivery(key, journal);
  } catch {
    return recover;
  }
  return async () => {
    try {
      for (const target of journal.targets) {
        if (!target.binding || target.result.status !== "failed" || target.result.attempt !== 0) continue;
        if (journal.targets.some((entry) => entry.result.status === "suppressed")) {
          target.result = { ...target.result, status: "suppressed", reason: "Shadow Mode is active." };
          await appendDelivery(key, journal);
          continue;
        }
        await sendPlanned(opts, storage, journal, target);
      }
      return summarizeDelivery(journal.targets.map((target) => target.result));
    } catch {
      return recover();
    }
  };
}

export async function deliverConfiguredNotifications(opts: NotificationRequest) {
  const deliver = await prepareConfiguredNotifications(opts);
  return deliver();
}

export async function retryNotification(selection: DeliverySelection): Promise<NotificationDeliveryReport> {
  const { config, runId } = selection;
  const storage = selection.storage ?? createStorageAdapter(config);
  const { journal, target } = await selectedDelivery({ ...selection, storage });
  if (!target.binding || target.result.status !== "failed") {
    throw new Error("Only a known delivery failure can be retried. Verify unknown requests first.");
  }
  if (await holdNotification(config, storage, true)) throw new Error("Shadow Mode is active. No notification sent.");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-delivery-"));
  try {
    let dbPath = path.join(config.dataDir, "agent.db");
    if (storage.kind !== "none") {
      const snapshot = await storage.getObject(STORAGE_KEYS.db);
      if (!snapshot) throw new Error("The published database is unavailable.");
      dbPath = path.join(temp, "agent.db");
      fs.writeFileSync(dbPath, snapshot.data, { mode: 0o600 });
    }
    const db = new AgentDatabase(dbPath, { readOnly: true });
    try {
      const run = db.getRun(runId);
      if (!run || run.status !== "completed") throw new Error("No completed run found for this delivery.");
      const request = { config, run, items: db.queryItems({ runId }), storage };
      if (runFingerprint(request) !== journal.fingerprint || db.scanForSecrets().length) {
        throw new Error("Cannot verify the original notification data. Nothing sent.");
      }
      const sink = loadNotificationSinks(config).find((s) => s.id === selection.destinationId);
      if (sink?.type === "webhook" && sink.bridgeClient) {
        throw new Error("Bridge notifications include live actions. Review those actions separately.");
      }
      return await sendPlanned(request, storage, journal, target, true);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function deliverToDestination(opts: NotificationRequest, sink: NotificationSinkSpec): Promise<NotificationDestination> {
  const { config, run, items } = opts;
  const urgentItems = items.filter((i) => i.actionRequired);
  const replyReady = Boolean(
    (process.env.REPLY_WEBHOOK_SECRET ?? process.env.INBOUND_WEBHOOK_SECRET ?? "").trim(),
  );
  const textLines = [
    `*${config.name}* | Run \`${run.runId}\` (${run.itemsActionRequired}/${run.itemsTotal} action required)`,
    run.summaryMarkdown.split(/\r?\n/)[0] ?? "",
    ...urgentItems
      .slice(0, 5)
      .map((i) => `• *[${i.priority.toUpperCase()}]* ${i.title}: _${i.nextStep}_ (${i.owner})`),
    ...(urgentItems.length > 0 && replyReady
      ? [
          "_Reply 'Approve', 'Assign <id> to @owner', or 'Learn: <new rule>' directly to update LiftOff._",
        ]
      : []),
  ].filter(Boolean);
  const messageText = scrubSecrets(textLines.join("\n"));

  const failed = (reason: string) => destinationResult(sink, "failed", reason);
  const post = (url: string, body: string, headers?: Record<string, string>) =>
    safeExternalFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
      signal: AbortSignal.timeout(15_000),
    }, { maxRedirects: 0 });
  let resp: Response;
  if (sink.type === "slack-webhook") {
    const url = (process.env[sink.webhookEnvVar ?? "SLACK_WEBHOOK_URL"] ?? "").trim();
    if (!url) return failed("Configure the Slack webhook URL.");
    resp = await post(url, JSON.stringify({ text: messageText }));
  } else if (sink.type === "slack-channel") {
    const token = (process.env[sink.tokenEnvVar ?? "SLACK_BOT_TOKEN"] ?? "").trim();
    if (!token || !sink.channel?.trim()) return failed("Configure a Slack token and channel.");
    resp = await post("https://slack.com/api/chat.postMessage",
      JSON.stringify({ channel: sink.channel, text: messageText }), { Authorization: `Bearer ${token}` });
  } else if (sink.type === "teams-webhook") {
    const url = (process.env[sink.webhookEnvVar ?? "TEAMS_WEBHOOK_URL"] ?? "").trim();
    if (!url) return failed("Configure the Teams webhook URL.");
    resp = await post(url, JSON.stringify({
      "@type": "MessageCard",
      "@context": "http://schema.org/extensions",
      summary: `${config.name} - Run ${run.runId}`,
      themeColor: run.itemsActionRequired > 0 ? "E11D48" : "10B981",
      title: `${config.name} (${run.itemsActionRequired}/${run.itemsTotal} action required)`,
      text: messageText.replace(/\n/g, "<br/>"),
    }));
  } else {
    const targetUrl = (sink.url ?? (sink.urlEnvVar ? process.env[sink.urlEnvVar] : "") ?? "").trim();
    if (!targetUrl) return failed("Configure the webhook URL.");
    const headers: Record<string, string> = {};
    if (sink.authHeaderEnvVar) {
      const auth = process.env[sink.authHeaderEnvVar]?.trim();
      if (!auth) return failed("Configure the webhook authorization header.");
      headers.Authorization = auth;
    }
    const payload: Record<string, unknown> = { agent: { slug: config.slug, name: config.name }, run, items };
    if (sink.bridgeClient) {
      const pending = opts.stagedActions ?? readPendingStagedActionsForNotification(config.dataDir);
      payload.bridgeClient = sink.bridgeClient;
      payload.stagedActionsCount = pending.length;
      payload.stagedActions = scrubJsonValue(pending);
    }
    const rawBody = JSON.stringify(payload);
    const signingSecret = resolveWebhookSigningSecret(config.repoDir, sink);
    if (sink.hmacSecretEnvVar && !signingSecret) return failed("Configure the webhook signing secret.");
    if (signingSecret) Object.assign(headers, signOutboundWebhookHeaders(rawBody, signingSecret));
    resp = await post(targetUrl, rawBody, headers);
  }
  if (resp.status >= 500 || resp.status === 408) {
    return destinationResult(sink, "unknown", `HTTP ${resp.status}. Verify receipt before retrying.`);
  }
  if (!resp.ok) return failed(`Destination returned HTTP ${resp.status}.`);
  if (sink.type === "slack-channel") {
    const ok = (await resp.json() as { ok?: boolean })?.ok;
    if (ok === false) return failed("Slack did not accept the message. Check the channel and token permissions.");
    if (ok !== true) return destinationResult(sink, "unknown", "Slack did not confirm receipt.");
  }
  if (sink.type === "slack-webhook" && (await resp.text()).trim() !== "ok") {
    return destinationResult(sink, "unknown", "Slack did not confirm receipt.");
  }
  if (sink.type === "teams-webhook" && /Microsoft Teams endpoint returned HTTP error/i.test(await resp.text())) {
    return failed("Teams reported an error. Check the webhook and rate limits.");
  }
  return destinationResult(sink, "accepted", `Destination accepted the request (HTTP ${resp.status}).`);
}
