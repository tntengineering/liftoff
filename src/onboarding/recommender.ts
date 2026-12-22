import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { scrubSecrets } from "../security/redact.ts";
import { AgentDatabase, openReadOnlySqlite } from "../storage/db.ts";
import { parseHumanSchedule } from "./schedule.ts";
import { CLOUDFLARE_WORKERS_MONTHLY_USD, GCP_IPV4_MONTHLY_USD, LIGHTSAIL_BUNDLES } from "./hosting-estimates.ts";

/**
 * Natural-Language Stack Recommender & Missing-Connector Flagging Engine (`src/onboarding/recommender.ts`)
 *
 * Lets users describe what they want in plain English (in Claude/Codex plugins, CLI `liftoff recommend`,
 * `/setup`, or the landing page) and returns a stitched LiftOff stack:
 *   1. Matched built-in connectors, MCP servers, and safety guardrails (`Shadow Mode`, `Draft-First Staging`,
 *      `Formula-Lock`, `External Outbox Quarantine`, `DB & Spend Guard`).
 *   2. Recommended AI harness/model, schedule, and hosting estimate.
 *   3. Ready-to-run Claude/Codex Plugin prompt + exact `liftoff` CLI stitch script.
 *   4. Missing-connector detection with an immediate `http-json` / `webhook` / `computer-use` bridge workaround
 *      AND a 1-click GitHub Issue / local ledger request so users can flag missing integrations to the team.
 */

export interface MatchedConnectorRecommendation {
  id: string;
  label: string;
  category: "source" | "warehouse" | "cms" | "messaging" | "ads" | "portal";
  cliCommand: string;
  safetyNote: string;
}

export interface MissingConnectorFlag {
  slug: string;
  displayName: string;
  categoryHint: string;
  workaroundToday: string;
  workaroundCommand: string;
  flagIssueUrl: string;
}

export interface StackRecommendationPlan {
  goal: string;
  matchedConnectors: MatchedConnectorRecommendation[];
  missingConnectors: MissingConnectorFlag[];
  recommendedModel: {
    cli: string;
    label: string;
    openModelTag?: string;
    billingNote: string;
  };
  recommendedSchedule: {
    rawExpression: string;
    onCalendar: string;
    humanSummary: string;
  };
  recommendedCloud: {
    cloud: string;
    label: string;
    estimatedMonthlyUsd: number;
    reason: string;
  };
  recommendedTrustStage: "shadow" | "approval" | "autopilot";
  guardrails: string[];
  closestStarterRecipeId?: string;
  closestBlueprintId?: string;
  pluginInstallCommands: {
    claudeCode: string;
    codexAndAll: string;
  };
  copyPastePluginPrompt: string;
  cliStitchScript: string;
}

export interface MissingConnectorRequestRecord {
  id: string;
  connectorSlug: string;
  displayName: string;
  useCase: string;
  requestedBy: string;
  createdAt: string;
  flagIssueUrl: string;
}

const CONNECTOR_REQUESTS_KV_KEY = "missing_connector_requests_v1";
const GITHUB_ISSUE_BASE = "https://github.com/tntengineering/liftoff/issues/new";

interface NativeConnectorRule {
  id: string;
  label: string;
  category: MatchedConnectorRecommendation["category"];
  regex: RegExp;
  cliCommand: string;
  safetyNote: string;
}

const NATIVE_CONNECTOR_RULES: readonly NativeConnectorRule[] = [
  {
    id: "slack",
    label: "Slack (Channels & Thread Approvals)",
    category: "messaging",
    regex: /\bslack\b/i,
    cliCommand: "liftoff auth slack && liftoff connect slack",
    safetyNote: "Quarantines Slack Connect external client channels automatically.",
  },
  {
    id: "teams",
    label: "Microsoft Teams",
    category: "messaging",
    regex: /\b(?:microsoft\s+teams|ms\s+teams|\bteams\b)/i,
    cliCommand: "liftoff auth teams && liftoff connect teams",
    safetyNote: "HMAC-verified adaptive cards and two-way Approve/Undo replies.",
  },
  {
    id: "gmail",
    label: "Gmail / Google Workspace Inbox",
    category: "messaging",
    regex: /\bgmail\b|\bgoogle\s+mail\b/i,
    cliCommand: "liftoff auth gmail && liftoff connect gmail",
    safetyNote: "External Client Outbox Quarantine holds external client emails as Drafts.",
  },
  {
    id: "outlook",
    label: "Microsoft 365 / Outlook",
    category: "messaging",
    regex: /\boutlook\b|\bmicrosoft\s*365\b|\boffice\s*365\b/i,
    cliCommand: "liftoff auth outlook && liftoff connect outlook",
    safetyNote: "External Client Outbox Quarantine forces external sends into Drafts.",
  },
  {
    id: "clickup",
    label: "ClickUp Tasks & Lists",
    category: "source",
    regex: /\bclickup\b/i,
    cliCommand: "liftoff connect clickup",
    safetyNote: "Incremental cursor polling with SHA-256 unchanged-task skips.",
  },
  {
    id: "linear",
    label: "Linear Issues & Cycles",
    category: "source",
    regex: /\blinear\b/i,
    cliCommand: "liftoff auth linear && liftoff connect linear",
    safetyNote: "Read-only GraphQL cursor polling + staged issue mutations.",
  },
  {
    id: "jira",
    label: "Atlassian Jira",
    category: "source",
    regex: /\bjira\b/i,
    cliCommand: "liftoff connect jira",
    safetyNote: "Read-only JQL polling with secret scrubbing.",
  },
  {
    id: "github",
    label: "GitHub PRs, Issues & Actions",
    category: "source",
    regex: /\bgithub\b|\bpull\s+requests?\b|\bcode\s+reviews?\b/i,
    cliCommand: "liftoff auth github && liftoff connect github",
    safetyNote: "Read-only PR/issue feed + --tools github VM CLI toolpack.",
  },
  {
    id: "hubspot",
    label: "HubSpot CRM & Deals",
    category: "source",
    regex: /\bhubspot(?!\s*cms)\b/i,
    cliCommand: "liftoff auth hubspot && liftoff connect hubspot",
    safetyNote: "Connector firewall blocks bulk deletes (>10 records) and stages writes.",
  },
  {
    id: "hubspot-cms",
    label: "HubSpot CMS Pages",
    category: "cms",
    regex: /\bhubspot\s+cms\b|\bhubspot\s+landing\b|\bhubspot\s+pages?\b/i,
    cliCommand: "liftoff connect hubspot-cms",
    safetyNote: "Draft-First Staging Twin rewrites PUBLISHED -> DRAFT with visual preview.",
  },
  {
    id: "wordpress",
    label: "WordPress Site & Blog",
    category: "cms",
    regex: /\bwordpress\b|\bwp-json\b|\bgutenberg\b/i,
    cliCommand: "liftoff connect wordpress --target https://your-site.com",
    safetyNote: "Blocks live status='publish', runs Pre-Publish QA, and stages /actions/:id/preview.",
  },
  {
    id: "webflow",
    label: "Webflow CMS & Pages",
    category: "cms",
    regex: /\bwebflow\b/i,
    cliCommand: "liftoff connect webflow --target https://api.webflow.com",
    safetyNote: "Enforces isDraft=true staging twin with 1-click Undo live snapshot.",
  },
  {
    id: "shopify",
    label: "Shopify Storefront & Pages",
    category: "cms",
    regex: /\bshopify\b/i,
    cliCommand: "liftoff connect shopify --target https://your-store.myshopify.com",
    safetyNote: "Enforces published=false draft preview + Vault-scoped token resolution.",
  },
  {
    id: "ghost",
    label: "Ghost Publication",
    category: "cms",
    regex: /\bghost\s+(?:cms|blog|posts?|pages?)\b/i,
    cliCommand: "liftoff connect ghost --target https://your-publication.com",
    safetyNote: "Stages posts as draft with side-by-side Before/After preview.",
  },
  {
    id: "contentful",
    label: "Contentful Headless CMS",
    category: "cms",
    regex: /\bcontentful\b/i,
    cliCommand: "liftoff connect contentful",
    safetyNote: "Stages entry updates behind visual diff approval.",
  },
  {
    id: "strapi",
    label: "Strapi Headless CMS",
    category: "cms",
    regex: /\bstrapi\b/i,
    cliCommand: "liftoff connect strapi --target https://cms.yourteam.com",
    safetyNote: "Holds publishedAt=null in draft twin until approved.",
  },
  {
    id: "sheets",
    label: "Google Sheets / Excel Spreadsheets",
    category: "source",
    regex: /\b(?:google\s+sheets?|spreadsheets?|excel(?:\s*365)?|finance\s+2\.0|pacing\s+sheet)\b/i,
    cliCommand: "liftoff connect gdrive --mcp",
    safetyNote: "Formula-Lock hard-blocks overwriting =SUMIFS/=XLOOKUP cells and stages '<Tab> (Draft Preview)'.",
  },
  {
    id: "watched-folder",
    label: "Watched Folder / Google Drive Dropzone",
    category: "source",
    regex: /\b(?:google\s+drive|gdrive|watched\s+folder|shared\s+folder|drop\s+files?)\b/i,
    cliCommand: "liftoff connect watched-folder --target ./dropzone",
    safetyNote: "SHA-256 file cursor ingests each dropped CSV/MD/JSON once with secret scrubbing.",
  },
  {
    id: "bigquery",
    label: "Google BigQuery",
    category: "warehouse",
    regex: /\bbig\s*query\b/i,
    cliCommand: "liftoff connect bigquery --project <gcp-project> --dataset <dataset>",
    safetyNote: "Read-only SELECT guard + 1 GiB maximumBytesBilled scan-cost cap.",
  },
  {
    id: "snowflake",
    label: "Snowflake Data Cloud",
    category: "warehouse",
    regex: /\bsnowflake\b/i,
    cliCommand: "liftoff connect snowflake",
    safetyNote: "Single-statement read-only SQL v2 with incremental watermarks.",
  },
  {
    id: "databricks",
    label: "Databricks Unity Catalog",
    category: "warehouse",
    regex: /\bdatabricks\b/i,
    cliCommand: "liftoff connect databricks",
    safetyNote: "Read-only SQL Statement API with 1 GiB byte_limit guard.",
  },
  {
    id: "clickhouse",
    label: "ClickHouse OLAP",
    category: "warehouse",
    regex: /\bclickhouse\b/i,
    cliCommand: "liftoff connect clickhouse",
    safetyNote: "Enforces readonly=1 + 1 GiB max_bytes_to_read cap.",
  },
  {
    id: "dbt",
    label: "dbt Semantic Layer & Freshness",
    category: "warehouse",
    regex: /\bdbt\b/i,
    cliCommand: "liftoff connect dbt",
    safetyNote: "Halts downstream alerts automatically when upstream dbt models are stale.",
  },
  {
    id: "posthog",
    label: "PostHog Analytics & HogQL",
    category: "warehouse",
    regex: /\bposthog\b/i,
    cliCommand: "liftoff connect posthog",
    safetyNote: "Read-only HogQL event/funnel polling + LLM Analytics trace export.",
  },
  {
    id: "sql-postgres",
    label: "PostgreSQL / Supabase / Neon",
    category: "warehouse",
    regex: /\b(?:postgres(?:ql)?|supabase|neon\s+db)\b/i,
    cliCommand: "liftoff connect sql-postgres && liftoff db-guard sql-role -e postgres",
    safetyNote: "Read-only transaction + 10s statement_timeout + LIMIT 500 cap.",
  },
  {
    id: "sql-mysql",
    label: "MySQL / PlanetScale",
    category: "warehouse",
    regex: /\b(?:mysql|planetscale|mariadb)\b/i,
    cliCommand: "liftoff connect sql-mysql && liftoff db-guard sql-role -e mysql",
    safetyNote: "Read-only SELECT guard + MYSQL_PWD process-argv isolation.",
  },
  {
    id: "synter",
    label: "Synter Cross-Channel Ad-Ops (43+ Ad Networks)",
    category: "ads",
    regex: /\b(?:synter|google\s+ads|meta\s+ads|facebook\s+ads|linkedin\s+ads|tiktok\s+ads|reddit\s+ads|microsoft\s+ads|roas|ad\s+spend)\b/i,
    cliCommand: "liftoff connect synter",
    safetyNote: "Read-only ad-ops MCP + >20% daily budget delta staging firewall.",
  },
  {
    id: "stripe",
    label: "Stripe Billing & Subscriptions",
    category: "source",
    regex: /\bstripe\b/i,
    cliCommand: "liftoff connect stripe --mcp",
    safetyNote: "liftoff db-guard flags unrestricted sk_live_* keys and blocks unapproved refunds.",
  },
  {
    id: "notion",
    label: "Notion Workspace",
    category: "cms",
    regex: /\bnotion\b/i,
    cliCommand: "liftoff connect notion --mcp",
    safetyNote: "Draft-first page staging via Notion MCP.",
  },
  {
    id: "zendesk",
    label: "Zendesk Support Tickets",
    category: "source",
    regex: /\bzendesk\b/i,
    cliCommand: "liftoff connect zendesk",
    safetyNote: "Incremental ticket cursor polling for SLA watchdogs.",
  },
  {
    id: "servicenow",
    label: "ServiceNow Incidents",
    category: "source",
    regex: /\bservicenow\b/i,
    cliCommand: "liftoff connect servicenow",
    safetyNote: "Read-only table API polling with secret redaction.",
  },
  {
    id: "computer-use",
    label: "Read-Only Browser Portal (No API)",
    category: "portal",
    regex: /\b(?:no[- ]api|legacy\s+portal|browser\s+portal|scrape\s+portal|login\s+portal)\b/i,
    cliCommand: "liftoff connect computer-use --target https://portal.example.com",
    safetyNote: "Isolated Xvfb + Chromium sandbox; holds any submit/spend click in /actions.",
  },
];

interface KnownMissingToolCatalogEntry {
  slug: string;
  displayName: string;
  categoryHint: string;
  regex: RegExp;
  workaroundMode: "http-json" | "webhook" | "mcp" | "computer-use";
}

const KNOWN_EXTERNAL_TOOLS_WITHOUT_NATIVE_PRESET: readonly KnownMissingToolCatalogEntry[] = [
  { slug: "fathom", displayName: "Fathom Call Recorder", categoryHint: "Call Transcripts", regex: /\bfathom\b/i, workaroundMode: "http-json" },
  { slug: "gong", displayName: "Gong Revenue Intelligence", categoryHint: "Call Transcripts", regex: /\bgong\b/i, workaroundMode: "http-json" },
  { slug: "fireflies", displayName: "Fireflies.ai", categoryHint: "Call Transcripts", regex: /\bfireflies(?:\.ai)?\b/i, workaroundMode: "http-json" },
  { slug: "chorus", displayName: "Chorus.ai", categoryHint: "Call Transcripts", regex: /\bchorus(?:\.ai)?\b/i, workaroundMode: "http-json" },
  { slug: "otter", displayName: "Otter.ai", categoryHint: "Call Transcripts", regex: /\botter(?:\.ai)?\b/i, workaroundMode: "http-json" },
  { slug: "netsuite", displayName: "Oracle NetSuite ERP", categoryHint: "Finance & ERP", regex: /\bnetsuite\b/i, workaroundMode: "http-json" },
  { slug: "quickbooks", displayName: "QuickBooks Online", categoryHint: "Finance & Accounting", regex: /\bquickbooks\b/i, workaroundMode: "http-json" },
  { slug: "xero", displayName: "Xero Accounting", categoryHint: "Finance & Accounting", regex: /\bxero\b/i, workaroundMode: "http-json" },
  { slug: "ramp", displayName: "Ramp Spend Management", categoryHint: "Finance & Cards", regex: /\bramp\b/i, workaroundMode: "http-json" },
  { slug: "brex", displayName: "Brex", categoryHint: "Finance & Cards", regex: /\bbrex\b/i, workaroundMode: "http-json" },
  { slug: "workday", displayName: "Workday HRIS", categoryHint: "HR & People", regex: /\bworkday\b/i, workaroundMode: "http-json" },
  { slug: "bamboohr", displayName: "BambooHR", categoryHint: "HR & People", regex: /\bbamboohr\b/i, workaroundMode: "http-json" },
  { slug: "rippling", displayName: "Rippling", categoryHint: "HR & IT", regex: /\brippling\b/i, workaroundMode: "http-json" },
  { slug: "pipedrive", displayName: "Pipedrive CRM", categoryHint: "CRM", regex: /\bpipedrive\b/i, workaroundMode: "http-json" },
  { slug: "close-crm", displayName: "Close CRM", categoryHint: "CRM", regex: /\bclose\s+crm\b/i, workaroundMode: "http-json" },
  { slug: "attio", displayName: "Attio CRM", categoryHint: "CRM", regex: /\battio\b/i, workaroundMode: "http-json" },
  { slug: "zoho", displayName: "Zoho CRM", categoryHint: "CRM", regex: /\bzoho\b/i, workaroundMode: "http-json" },
  { slug: "salesforce", displayName: "Salesforce CRM", categoryHint: "CRM", regex: /\bsalesforce\b/i, workaroundMode: "mcp" },
  { slug: "monday", displayName: "Monday.com", categoryHint: "Project Management", regex: /\bmonday(?:\.com)?\b(?!\s+(?:at|morning|evening|night|for))/i, workaroundMode: "http-json" },
  { slug: "asana", displayName: "Asana", categoryHint: "Project Management", regex: /\basana\b/i, workaroundMode: "mcp" },
  { slug: "trello", displayName: "Trello", categoryHint: "Project Management", regex: /\btrello\b/i, workaroundMode: "http-json" },
  { slug: "airtable", displayName: "Airtable", categoryHint: "Spreadsheets & Databases", regex: /\bairtable\b/i, workaroundMode: "mcp" },
  { slug: "smartsheet", displayName: "Smartsheet", categoryHint: "Spreadsheets & Databases", regex: /\bsmartsheet\b/i, workaroundMode: "http-json" },
  { slug: "coda", displayName: "Coda", categoryHint: "Docs & Tables", regex: /\bcoda\b/i, workaroundMode: "http-json" },
  { slug: "intercom", displayName: "Intercom", categoryHint: "Customer Support", regex: /\bintercom\b/i, workaroundMode: "http-json" },
  { slug: "freshdesk", displayName: "Freshdesk", categoryHint: "Customer Support", regex: /\bfreshdesk\b/i, workaroundMode: "http-json" },
  { slug: "front", displayName: "Front Shared Inbox", categoryHint: "Customer Support", regex: /\bfront\s+(?:app|inbox)\b/i, workaroundMode: "http-json" },
  { slug: "gorgias", displayName: "Gorgias eCommerce Helpdesk", categoryHint: "Customer Support", regex: /\bgorgias\b/i, workaroundMode: "http-json" },
  { slug: "klaviyo", displayName: "Klaviyo Lifecycle Email/SMS", categoryHint: "Lifecycle Marketing", regex: /\bklaviyo\b/i, workaroundMode: "http-json" },
  { slug: "braze", displayName: "Braze", categoryHint: "Lifecycle Marketing", regex: /\bbraze\b/i, workaroundMode: "http-json" },
  { slug: "mailchimp", displayName: "Mailchimp", categoryHint: "Lifecycle Marketing", regex: /\bmailchimp\b/i, workaroundMode: "http-json" },
  { slug: "activecampaign", displayName: "ActiveCampaign", categoryHint: "Lifecycle Marketing", regex: /\bactivecampaign\b/i, workaroundMode: "http-json" },
  { slug: "segment", displayName: "Twilio Segment", categoryHint: "CDP & Events", regex: /\bsegment\b/i, workaroundMode: "webhook" },
  { slug: "amplitude", displayName: "Amplitude", categoryHint: "Product Analytics", regex: /\bamplitude\b/i, workaroundMode: "http-json" },
  { slug: "mixpanel", displayName: "Mixpanel", categoryHint: "Product Analytics", regex: /\bmixpanel\b/i, workaroundMode: "http-json" },
  { slug: "looker", displayName: "Looker", categoryHint: "BI & Dashboards", regex: /\blooker\b/i, workaroundMode: "http-json" },
  { slug: "tableau", displayName: "Tableau", categoryHint: "BI & Dashboards", regex: /\btableau\b/i, workaroundMode: "http-json" },
  { slug: "ga4", displayName: "Google Analytics 4 (GA4)", categoryHint: "Web Analytics", regex: /\b(?:ga4|google\s+analytics)\b/i, workaroundMode: "mcp" },
  { slug: "ahrefs", displayName: "Ahrefs SEO", categoryHint: "SEO Intelligence", regex: /\bahrefs\b/i, workaroundMode: "http-json" },
  { slug: "semrush", displayName: "Semrush SEO", categoryHint: "SEO Intelligence", regex: /\bsemrush\b/i, workaroundMode: "http-json" },
  { slug: "callrail", displayName: "CallRail", categoryHint: "Call Attribution", regex: /\bcallrail\b/i, workaroundMode: "webhook" },
  { slug: "whatconverts", displayName: "WhatConverts", categoryHint: "Call Attribution", regex: /\bwhatconverts\b/i, workaroundMode: "webhook" },
  { slug: "ringba", displayName: "Ringba", categoryHint: "Call Attribution", regex: /\bringba\b/i, workaroundMode: "webhook" },
  { slug: "triple-whale", displayName: "Triple Whale", categoryHint: "eCommerce Attribution", regex: /\btriple\s*whale\b/i, workaroundMode: "http-json" },
  { slug: "northbeam", displayName: "Northbeam", categoryHint: "eCommerce Attribution", regex: /\bnorthbeam\b/i, workaroundMode: "http-json" },
  { slug: "woocommerce", displayName: "WooCommerce", categoryHint: "eCommerce", regex: /\bwoocommerce\b/i, workaroundMode: "http-json" },
  { slug: "wix", displayName: "Wix", categoryHint: "Website Builder", regex: /\bwix\b/i, workaroundMode: "http-json" },
  { slug: "squarespace", displayName: "Squarespace", categoryHint: "Website Builder", regex: /\bsquarespace\b/i, workaroundMode: "computer-use" },
  { slug: "framer", displayName: "Framer", categoryHint: "Website Builder", regex: /\bframer\b/i, workaroundMode: "mcp" },
  { slug: "dropbox", displayName: "Dropbox", categoryHint: "Cloud Files", regex: /\bdropbox\b/i, workaroundMode: "http-json" },
  { slug: "box", displayName: "Box", categoryHint: "Cloud Files", regex: /\bbox\.com\b/i, workaroundMode: "http-json" },
  { slug: "sharepoint", displayName: "Microsoft SharePoint / OneDrive", categoryHint: "Cloud Files", regex: /\b(?:sharepoint|onedrive)\b/i, workaroundMode: "http-json" },
  { slug: "pagerduty", displayName: "PagerDuty", categoryHint: "Incident Alerting", regex: /\bpagerduty\b/i, workaroundMode: "webhook" },
  { slug: "datadog", displayName: "Datadog", categoryHint: "Observability", regex: /\bdatadog\b/i, workaroundMode: "http-json" },
  { slug: "sentry", displayName: "Sentry", categoryHint: "Error Tracking", regex: /\bsentry\b/i, workaroundMode: "webhook" },
];

const IGNORED_PROPER_WORDS = new Set([
  "claude",
  "codex",
  "chatgpt",
  "openai",
  "gemini",
  "grok",
  "muse",
  "ollama",
  "qwen",
  "deepseek",
  "mistral",
  "llama",
  "glm",
  "kimi",
  "hermes",
  "copilot",
  "antigravity",
  "cursor",
  "google",
  "cloud",
  "aws",
  "lightsail",
  "azure",
  "cloudflare",
  "hetzner",
  "digitalocean",
  "linode",
  "fly",
  "docker",
  "render",
  "railway",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "every",
  "daily",
  "weekly",
  "hourly",
  "pull",
  "sync",
  "watch",
  "check",
  "send",
  "post",
  "draft",
  "stage",
  "liftoff",
  "shadow",
  "mode",
  "team",
  "desk",
  "acme",
]);

export function buildConnectorRequestIssueUrl(opts: {
  displayName: string;
  slug: string;
  categoryHint?: string;
  useCase?: string;
}): string {
  const title = `Connector Request: ${opts.displayName} (${opts.slug})`;
  const bodyLines = [
    "### Requested Connector",
    `- **Platform / Tool:** ${opts.displayName} (\`${opts.slug}\`)`,
    `- **Category:** ${opts.categoryHint ?? "Inbound / Outbound Integration"}`,
    "",
    "### Workflow / Use Case",
    opts.useCase?.trim()
      ? scrubSecrets(opts.useCase.trim())
      : `Native 1-command \`liftoff connect ${opts.slug}\` preset with incremental SQLite cursors and safety guardrails.`,
    "",
    "### Desired Direction",
    "- [x] Read-only incremental signal polling (`sources`)",
    "- [ ] Draft-first staged mutations (`/actions` approval + `Undo`)",
    "- [ ] Workspace `.mcp.json` preset",
  ];
  const params = new URLSearchParams({
    labels: "connector-request",
    title,
    body: bodyLines.join("\n"),
  });
  return `${GITHUB_ISSUE_BASE}?${params.toString()}`;
}

function buildMissingFlagFromEntry(
  entry: { slug: string; displayName: string; categoryHint: string; workaroundMode: "http-json" | "webhook" | "mcp" | "computer-use" },
  goalPrompt: string,
): MissingConnectorFlag {
  let workaroundToday = "";
  let workaroundCommand = "";
  const envName = `${entry.slug.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_TOKEN`;

  if (entry.workaroundMode === "webhook") {
    workaroundToday = `Bridge ${entry.displayName} today via LiftOff's HMAC-verified inbound webhook (/api/webhooks/${entry.slug}) while native preset support is queued.`;
    workaroundCommand = `liftoff vault set INBOUND_WEBHOOK_SECRET && liftoff connect http-json --target https://api.${entry.slug}.com`;
  } else if (entry.workaroundMode === "mcp") {
    workaroundToday = `Bridge ${entry.displayName} today by importing your local Claude/Codex MCP server (liftoff connect sync-local) wrapped behind liftoff db-guard.`;
    workaroundCommand = `liftoff connect sync-local && liftoff db-guard wrap-mcp`;
  } else if (entry.workaroundMode === "computer-use") {
    workaroundToday = `Bridge ${entry.displayName} today using LiftOff's isolated read-only Computer-Use browser agent (holds any form/publish click in /actions).`;
    workaroundCommand = `liftoff connect computer-use --target https://www.${entry.slug}.com`;
  } else {
    workaroundToday = `Bridge ${entry.displayName} today via LiftOff's universal read-only JSON poller (http-json) with ${envName} stored in liftoff vault.`;
    workaroundCommand = `liftoff vault set ${envName} && liftoff connect http-json --target https://api.${entry.slug}.com/v1/items`;
  }

  return {
    slug: entry.slug,
    displayName: entry.displayName,
    categoryHint: entry.categoryHint,
    workaroundToday,
    workaroundCommand,
    flagIssueUrl: buildConnectorRequestIssueUrl({
      displayName: entry.displayName,
      slug: entry.slug,
      categoryHint: entry.categoryHint,
      useCase: goalPrompt,
    }),
  };
}

const DAY = "(?:mon(?:days?)?|tue(?:sdays?)?|wed(?:nesdays?)?|thu(?:rsdays?)?|fri(?:days?)?|sat(?:urdays?)?|sun(?:days?)?)";
const DAY_LIST = `${DAY}(?: *(?:, *(?:and )?|and |& *)${DAY})*`;
const SCOPE = `(?:weekly on |every )?(?:monday through friday|mon-fri|weekdays?|business days?|daily|day|morning|evening|night|${DAY_LIST})`;
const CLOCK = String.raw`\d{1,2}(?::\d{2})?(?: *(?:am|pm))?`;
const TIMED = `${SCOPE} (?:at )?${CLOCK}(?: *(?:and |& *|, *)${CLOCK})?`;
const INTERVAL = String.raw`(?:(?:business|work) hours,? )?every (?:\d+ *(?:m|mins?|minutes?|h|hrs?|hours?)|hour|minute)(?: during (?:business|work) hours)?`;
const ZONE = "(?:et|est|edt|eastern|ct|cst|cdt|central|mt|mst|mdt|mountain|pt|pst|pdt|pacific|utc|gmt)";
const SCHEDULE_PHRASE = new RegExp(String.raw`\b(?:${TIMED}|${INTERVAL}|hourly|at ${CLOCK})(?: ${ZONE})?\b`);
const OTHER_DAY = new RegExp(String.raw`\b(?:${DAY}|weekends?)\b(?!\.com)`);

const MANUAL_REQUEST = /\b(?:always[- ]on|no[- ]schedule|on[- ]demand|webhooks? only|manually|manual(?! (?:review|approval|check)\b))\b/;
const EXTRA_TIME = /\b(?:every (?:other|\d+|hour|minute)|(?:daily|weekdays?) at|at (?:noon|midnight)|(?:business|work) hours|hourly|(?:weekly|monthly)(?= on| at|[.!?]|$))\b/;
const TIME_MODIFIER = /^(?:[:+-]\d| *(?:,|&|and\b) *(?:at )?\d| (?:except|until|during|(?:from|to) \d+|[a-z_]+\/[a-z_]+)\b)/;
const WEEKDAY_REQUEST = /\b(?:weekdays?|business days?)\b/;
const LEADING_AT = /^at /;
const EVENING_REQUEST = /\bevery (?:evening|night)\b/;
const MORNING_REQUEST = /\bevery (?:day|morning)\b|\bdaily\b/;

function extractScheduleFromNaturalPrompt(prompt: string): {
  rawExpression: string;
  onCalendar: string;
  humanSummary: string;
} {
  const lower = prompt.toLowerCase().replace(/\s+/g, " ");
  const manual = MANUAL_REQUEST.test(lower);
  const match = SCHEDULE_PHRASE.exec(lower);
  const tail = match ? lower.slice(match.index + match[0].length) : "";
  const rest = match ? lower.slice(0, match.index) + " " + tail : lower;
  const extraTime = EXTRA_TIME.test(rest);
  const modifier = TIME_MODIFIER.test(tail);
  const conflict = match && (manual || SCHEDULE_PHRASE.test(rest) || WEEKDAY_REQUEST.test(rest));
  if (extraTime || modifier || conflict || OTHER_DAY.test(rest)) {
    throw new Error("Please clarify the schedule. Use one supported schedule, such as weekdays at 9am and 5pm, or on demand.");
  }

  let candidate = "weekdays at 8:00am";
  if (manual) {
    candidate = "always-on";
  } else if (match) {
    candidate = match[0].replace("hourly", "every hour").replace(LEADING_AT, "");
  } else if (EVENING_REQUEST.test(lower)) {
    candidate = "daily at 7pm";
  } else if (MORNING_REQUEST.test(lower)) {
    candidate = "daily at 8am";
  }
  const parsed = parseHumanSchedule(candidate, "America/New_York");
  return { rawExpression: candidate, ...parsed };
}

export function recommendAgentArchitecture(rawGoal: string): StackRecommendationPlan {
  const goal = scrubSecrets(rawGoal.trim() || "Monitor daily operations and summarize urgent items in Slack");

  // 1. Match native connectors
  const matchedConnectors: MatchedConnectorRecommendation[] = [];
  const matchedIds = new Set<string>();
  for (const rule of NATIVE_CONNECTOR_RULES) {
    if (rule.regex.test(goal)) {
      matchedConnectors.push({
        id: rule.id,
        label: rule.label,
        category: rule.category,
        cliCommand: rule.cliCommand,
        safetyNote: rule.safetyNote,
      });
      matchedIds.add(rule.id);
    }
  }

  // 2. Detect missing connectors (catalog + heuristic proper-noun tool mentions like `from AcmeCRM` / `with Gong`)
  const missingConnectors: MissingConnectorFlag[] = [];
  const missingSlugs = new Set<string>();
  for (const entry of KNOWN_EXTERNAL_TOOLS_WITHOUT_NATIVE_PRESET) {
    if (entry.regex.test(goal) && !matchedIds.has(entry.slug)) {
      missingConnectors.push(buildMissingFlagFromEntry(entry, goal));
      missingSlugs.add(entry.slug);
    }
  }

  // Dynamic proper-noun tool detector for unknown SaaS names after prepositions (`from <Tool>`, `connect <Tool>`, `sync <Tool>`)
  const dynamicMatches = goal.matchAll(
    /\b(?:from|into|connect|integrate|sync|poll|using)\s+([A-Z][A-Za-z0-9.+-]{2,22})\b/g,
  );
  for (const m of dynamicMatches) {
    const candidateName = (m[1] ?? "").replace(/[.,;:!?]+$/, "").trim();
    const candidateSlug = candidateName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (
      !candidateSlug ||
      candidateSlug.length < 3 ||
      IGNORED_PROPER_WORDS.has(candidateSlug) ||
      matchedIds.has(candidateSlug) ||
      missingSlugs.has(candidateSlug) ||
      NATIVE_CONNECTOR_RULES.some((r) => r.regex.test(candidateName))
    ) {
      continue;
    }
    missingSlugs.add(candidateSlug);
    missingConnectors.push(
      buildMissingFlagFromEntry(
        {
          slug: candidateSlug,
          displayName: candidateName,
          categoryHint: "Custom SaaS / API Connector",
          workaroundMode: "http-json",
        },
        goal,
      ),
    );
  }

  // 3. Choose AI model / harness
  let recommendedModel: StackRecommendationPlan["recommendedModel"] = {
    cli: "claude",
    label: "Claude (Subscription / Claude Code)",
    billingNote: "$0.00 per-token API bills (uses flat-rate subscription with API keys stripped)",
  };
  if (/\bcodex\b|\bchatgpt\b|\bopenai\b/i.test(goal)) {
    recommendedModel = {
      cli: "codex",
      label: "OpenAI Codex / ChatGPT Subscription",
      billingNote: "$0.00 per-token API bills (uses flat-rate ChatGPT/Codex seat)",
    };
  } else if (/\bgemini\b/i.test(goal)) {
    recommendedModel = {
      cli: "gemini",
      label: "Google Gemini Subscription",
      billingNote: "$0.00 per-token API bills (uses flat-rate Gemini seat)",
    };
  } else if (/\bglm\b/i.test(goal)) {
    recommendedModel = {
      cli: "ollama",
      label: "Open-Weight GLM-4 9B on VM",
      openModelTag: "glm4:9b",
      billingNote: "$0.00 token bills (100% self-hosted weights on loopback 127.0.0.1:11434)",
    };
  } else if (/\bqwen\b|\bopen[- ]source\s+model\b|\bollama\b/i.test(goal)) {
    const fitsFree = /\b0\.6b\b|\bfree\s+tier\b|\$0\b/i.test(goal);
    recommendedModel = {
      cli: "ollama",
      label: fitsFree ? "Open-Weight Qwen 3 0.6B (1 GB VM)" : "Open-Weight Qwen 2.5 Coder 7B",
      openModelTag: fitsFree ? "qwen3:0.6b" : "qwen2.5-coder:7b",
      billingNote: "$0.00 token bills (100% self-hosted weights on loopback 127.0.0.1:11434)",
    };
  }

  // 4. Schedule
  const recommendedSchedule = extractScheduleFromNaturalPrompt(goal);

  // 5. Cloud sizing (check parallel fan-out or heavy open weights)
  const parallelCountMatch = goal.match(/\b(\d+)\s+(?:parallel\s+)?(?:claude\s+|ai\s+)?(?:agents?|workers?)\b/i);
  const parallelWorkers = parallelCountMatch ? Number.parseInt(parallelCountMatch[1] ?? "1", 10) : 1;
  const needsLargerRam =
    Boolean(recommendedModel.openModelTag && recommendedModel.openModelTag !== "qwen3:0.6b") ||
    parallelWorkers >= 4;

  let recommendedCloud: StackRecommendationPlan["recommendedCloud"] = {
    cloud: "gcp",
    label: "Google Cloud e2-micro",
    estimatedMonthlyUsd: GCP_IPV4_MONTHLY_USD,
    reason: "Includes a public IPv4 address for 730 hours. Assumes your free compute and disk allowances are available. Other usage can cost extra.",
  };
  if (/\bcloudflare\b/i.test(goal)) {
    recommendedCloud = {
      cloud: "cloudflare",
      label: "Cloudflare Containers + R2",
      estimatedMonthlyUsd: CLOUDFLARE_WORKERS_MONTHLY_USD,
      reason: "Workers Paid base price per account. Additional usage can cost extra.",
    };
  } else if (/\baws\b|\blightsail\b/i.test(goal)) {
    recommendedCloud = {
      cloud: "aws", label: "AWS Lightsail micro_3_0",
      estimatedMonthlyUsd: LIGHTSAIL_BUNDLES.micro_3_0!.usd,
      reason: "Linux with public IPv4 before credits or extra storage and traffic.",
    };
  } else if (/\bazure\b/i.test(goal)) {
    recommendedCloud = {
      cloud: "azure", label: "Microsoft Azure Standard_B1s", estimatedMonthlyUsd: 7.59,
      reason: "Compute estimate before credits. Check your region, storage and network charges.",
    };
  }

  if (needsLargerRam) {
    recommendedCloud = {
      cloud: "hetzner",
      label: "Hetzner CX32 (8 GB RAM)",
      estimatedMonthlyUsd: 8.5,
      reason: recommendedModel.openModelTag
        ? `Open-weight model ${recommendedModel.openModelTag} needs >=4-8 GB RAM (Free-Tier Failsafe asks before provisioning).`
        : `Check available memory before running ${parallelWorkers} workers in parallel.`,
    };
  }

  // 6. Trust Stage & Guardrails
  const wantsShadow =
    /\b(?:shadow(?:\s+mode)?|post(?:s)?\s+nothing|silent(?:ly)?|compare\s+(?:a\s+few\s+)?runs|side\s+by\s+side|test\s+first)\b/i.test(
      goal,
    );
  const hasCmsSurface = matchedConnectors.some((c) => c.category === "cms");
  const hasSheets = matchedIds.has("sheets") || missingSlugs.has("airtable") || missingSlugs.has("smartsheet");
  const hasExternalComms =
    matchedIds.has("gmail") ||
    matchedIds.has("outlook") ||
    /\b(?:client\s+emails?|external\s+clients?|customer\s+emails?|slack\s+connect)\b/i.test(goal);
  const hasSqlOrAds = matchedConnectors.some((c) => c.category === "warehouse" || c.category === "ads");

  const recommendedTrustStage: StackRecommendationPlan["recommendedTrustStage"] = wantsShadow
    ? "shadow"
    : "approval";

  const guardrails: string[] = [
    "Zero-.env AES-256-GCM Encrypted Secret Vault (liftoff vault)",
    "Subscription-Only Billing Isolation (strips ANTHROPIC_API_KEY / OPENAI_API_KEY)",
  ];
  if (wantsShadow) {
    guardrails.unshift(
      "Stage 1 Silent Shadow Mode (posts nothing externally until human match/mismatch signoff reaches >=90%)",
    );
  }
  if (hasCmsSurface) {
    guardrails.unshift(
      "Draft-First CMS Staging Twin (blocks live publish, runs Pre-Publish QA, serves /actions/:id/preview + 1-click Undo)",
    );
  }
  if (hasSheets) {
    guardrails.unshift(
      "Spreadsheet Formula-Lock & '<Tab> (Draft Preview)' Guard (hard-blocks overwriting =SUMIFS / =XLOOKUP cells)",
    );
  }
  if (hasExternalComms) {
    guardrails.unshift(
      "External Client Outbox Quarantine (forces external domains & confidential margin/churn terms into Drafts)",
    );
  }
  if (hasSqlOrAds) {
    guardrails.push(
      "Universal DB & Spend Firewall (liftoff db-guard: blocks DELETE/DROP, caps 1 GiB scans & >20% ad-budget jumps)",
    );
  }

  // 7. Closest Starter Recipe / Blueprint
  let closestStarterRecipeId: string | undefined;
  let closestBlueprintId: string | undefined;
  if (/\b(?:retention|churn|vip)\b/i.test(goal)) {
    closestStarterRecipeId = "inbox-vip";
    closestBlueprintId = "retention-and-vip-ops-desk";
  } else if (hasSqlOrAds && /\b(?:ad|roas|cpa|synter|campaign|spend)\b/i.test(goal)) {
    closestStarterRecipeId = matchedIds.has("synter") ? "synter-cross-channel-ads" : "ad-spend-guard";
    closestBlueprintId = "paid-media-command-desk";
  } else if (/\b(?:call|transcript|lead|speed[- ]to[- ]lead|hubspot)\b/i.test(goal)) {
    closestStarterRecipeId = "call-lead-scorer";
    closestBlueprintId = "inbound-call-and-revops-desk";
  } else if (/\b(?:github|pr|pull\s+request|incident|code\s+review)\b/i.test(goal)) {
    closestStarterRecipeId = "pr-incident-triage";
    closestBlueprintId = "engineering-release-and-security-desk";
  } else if (matchedIds.has("computer-use")) {
    closestStarterRecipeId = "portal-browser-ops";
    closestBlueprintId = "no-api-portal-and-finops-desk";
  }

  const pluginInstallCommands = {
    claudeCode: "/plugin marketplace add tntengineering/liftoff\n/plugin install cloud-agent@liftoff",
    codexAndAll: "npx --yes @tntgrowth/liftoff@latest plugin install",
  };

  // 8. Build CLI Stitch Script & Copy-Paste Plugin Prompt
  const cliLines: string[] = [
    "# 1. Install unified Claude + OpenAI Codex plugin & initialize workspace",
    "npx --yes @tntgrowth/liftoff@latest plugin install",
    'npx --yes @tntgrowth/liftoff@latest init "Custom Stitched Agent"',
  ];
  for (const conn of matchedConnectors) {
    cliLines.push(conn.cliCommand);
  }
  for (const miss of missingConnectors) {
    cliLines.push(`# Immediate bridge for ${miss.displayName} (flag native connector: liftoff request-connector ${miss.slug})`);
    cliLines.push(miss.workaroundCommand);
  }
  if (wantsShadow) {
    cliLines.push("liftoff trust set shadow");
  }
  if (hasCmsSurface || hasSheets || hasExternalComms) {
    cliLines.push("liftoff guard enroll --role marketer");
  }
  const deploySchedulePart =
    recommendedSchedule.rawExpression === "always-on"
      ? "--always-on"
      : `--schedule "${recommendedSchedule.rawExpression}"`;
  const modelPart = recommendedModel.openModelTag
    ? `--model ${recommendedModel.openModelTag}`
    : `--harness ${recommendedModel.cli}`;
  cliLines.push(`liftoff preview`);
  const machinePart = recommendedCloud.cloud === "hetzner" ? " --machine cx32" : "";
  cliLines.push(`liftoff deploy -c ${recommendedCloud.cloud} ${modelPart} ${deploySchedulePart}${machinePart} --dry-run`);

  const matchedNames =
    matchedConnectors.length > 0
      ? matchedConnectors.map((c) => c.label).join(", ")
      : "plain-code or on-demand inputs";
  const missingNote =
    missingConnectors.length > 0
      ? ` Connect ${missingConnectors.map((m) => m.displayName).join(", ")} via http-json/webhook today and request native support via liftoff request-connector.`
      : "";

  const copyPastePluginPrompt =
    `Set up and preview this workflow with LiftOff: "${goal}". ` +
    `Connect ${matchedNames}, set schedule to "${recommendedSchedule.rawExpression}", ` +
    `use ${recommendedModel.label} in ${recommendedTrustStage === "shadow" ? "Shadow Mode (post nothing externally until side-by-side comparison passes)" : "Approval Required mode"}, ` +
    `store credentials in liftoff vault, and preview on my computer first. Show me the cost of ${recommendedCloud.cloud} and wait for my approval before deployment.${missingNote}`;

  return {
    goal,
    matchedConnectors,
    missingConnectors,
    recommendedModel,
    recommendedSchedule,
    recommendedCloud,
    recommendedTrustStage,
    guardrails,
    ...(closestStarterRecipeId ? { closestStarterRecipeId } : {}),
    ...(closestBlueprintId ? { closestBlueprintId } : {}),
    pluginInstallCommands,
    copyPastePluginPrompt,
    cliStitchScript: cliLines.join("\n"),
  };
}

export function recordMissingConnectorRequest(opts: {
  repoDir: string;
  connectorName: string;
  useCase?: string;
  requestedBy?: string;
}): MissingConnectorRequestRecord {
  const repoDir = path.resolve(opts.repoDir);
  const displayName = scrubSecrets(opts.connectorName.trim() || "Custom Integration");
  const connectorSlug =
    displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "custom-connector";
  const useCase = scrubSecrets(
    opts.useCase?.trim() || `Requested native 1-command connector preset for ${displayName}.`,
  );
  const requestedBy = scrubSecrets((opts.requestedBy?.trim() || "operator").toLowerCase());
  const nowIso = new Date().toISOString();
  const id = `creq-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const flagIssueUrl = buildConnectorRequestIssueUrl({
    displayName,
    slug: connectorSlug,
    useCase,
  });

  const record: MissingConnectorRequestRecord = {
    id,
    connectorSlug,
    displayName,
    useCase,
    requestedBy,
    createdAt: nowIso,
    flagIssueUrl,
  };

  const dataDir = path.join(repoDir, ".agent-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "agent.db");
  const db = new AgentDatabase(dbPath);
  try {
    const existing = db.getState<MissingConnectorRequestRecord[]>(CONNECTOR_REQUESTS_KV_KEY) ?? [];
    const filtered = Array.isArray(existing)
      ? existing.filter((r) => r.connectorSlug !== connectorSlug)
      : [];
    const next = [record, ...filtered].slice(0, 200);
    db.setState(CONNECTOR_REQUESTS_KV_KEY, next);
    fs.writeFileSync(
      path.join(dataDir, "connector-requests.json"),
      `${JSON.stringify(next, null, 2)}\n`,
      "utf8",
    );
  } finally {
    db.close();
  }

  return record;
}

export function listMissingConnectorRequests(repoDir: string): MissingConnectorRequestRecord[] {
  const resolved = path.resolve(repoDir);
  const dbPath = path.join(resolved, ".agent-data", "agent.db");
  if (!fs.existsSync(dbPath)) return [];
  try {
    const ro = openReadOnlySqlite(dbPath);
    try {
      const hasKv = ro
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'kv_state'")
        .get();
      if (!hasKv) return [];
      const row = ro
        .prepare("SELECT value_json FROM kv_state WHERE key = ?")
        .get(CONNECTOR_REQUESTS_KV_KEY) as { value_json?: string } | undefined;
      return row?.value_json ? (JSON.parse(row.value_json) as MissingConnectorRequestRecord[]) : [];
    } finally {
      ro.close();
    }
  } catch {
    return [];
  }
}

export function formatRecommendationCardText(plan: StackRecommendationPlan): string {
  const lines: string[] = [
    "=== LiftOff Recommended Setup ===",
    `Goal:          ${plan.goal}`,
    `AI Engine:     ${plan.recommendedModel.label} (${plan.recommendedModel.billingNote})`,
    `Schedule:      ${plan.recommendedSchedule.rawExpression} -> ${plan.recommendedSchedule.onCalendar}`,
    "First step:    Preview on this computer with liftoff setup. Keep it awake for local runs.",
    `Cloud option:  ${plan.recommendedCloud.label} (estimated $${plan.recommendedCloud.estimatedMonthlyUsd.toFixed(2)}/mo plus usage)`,
    `               ${plan.recommendedCloud.reason}`,
    `Trust Stage:   ${plan.recommendedTrustStage.toUpperCase()}`,
  ];

  if (plan.matchedConnectors.length > 0) {
    lines.push("\nMatched Connectors:");
    for (const c of plan.matchedConnectors) {
      lines.push(`  [READY] ${c.label} -> \`${c.cliCommand}\``);
      lines.push(`          Safety: ${c.safetyNote}`);
    }
  }

  if (plan.missingConnectors.length > 0) {
    lines.push("\nNot Built In Yet (Connect Today + Request Integration):");
    for (const m of plan.missingConnectors) {
      lines.push(`  [REQUEST] ${m.displayName} (${m.categoryHint})`);
      lines.push(`          Today:   ${m.workaroundToday}`);
      lines.push(`          Request: liftoff request-connector ${m.slug}  (or open ${m.flagIssueUrl})`);
    }
  }

  lines.push("\nSafety Guardrails:");
  for (const g of plan.guardrails) {
    lines.push(`  - ${g}`);
  }

  lines.push(
    "\nInstall as a Claude or OpenAI Codex Plugin:",
    "  Claude Code:   /plugin marketplace add tntengineering/liftoff && /plugin install cloud-agent@liftoff",
    `  Codex & All:   ${plan.pluginInstallCommands.codexAndAll}`,
    "\nPrompt for Claude / Codex:",
    `  ${plan.copyPastePluginPrompt}`,
    "\nCLI Setup Commands:",
    ...plan.cliStitchScript.split("\n").map((l) => `  ${l}`),
  );

  return lines.join("\n");
}
