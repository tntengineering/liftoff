import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadConnectorsConfig } from "../agent/connectors.ts";
import { parseEnvFileContent } from "../config.ts";
import {
  assertNotInEmergencyLockdown,
  scanInboundPromptInjection,
} from "../security/defense-layers.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scanForLeakedSecrets } from "../security/redact.ts";
import { detectCustomArtifact, saveCustomArtifact } from "../server/artifact-host.ts";
import {
  AgentDatabase,
  canonicalJson,
  type LearnedRuleRecord,
  sha256Hex,
} from "../storage/db.ts";
import { upsertAgentConfigEntries } from "../storage/persistence.ts";
import { saveWizardSettings, slugifyAgentName } from "./cloud-ops.ts";
import { estimateAgentInfraCost } from "./cost.ts";
import { BillingFailsafeBlockedError, normalizeCloudDeployTarget } from "./deployer.ts";
import { registerAgentDirectory } from "./fleet.ts";
import { evaluateFreeTierFailsafe } from "./free-tier-guard.ts";
import { applyStarterRecipe, STARTER_RECIPES } from "./recipes.ts";
import { scaffoldAgentProject } from "./scaffolder.ts";
import { isValidIanaTimezone, parseHumanSchedule } from "./schedule.ts";

export { BillingFailsafeBlockedError } from "./deployer.ts";

export type LiftoffBlueprintCategory = "marketing" | "revenue" | "ops" | "engineering";

export interface LiftoffBlueprintAgentSpec {
  slug: string;
  title: string;
  recipeId: string;
  schedule: string;
  timezone?: string;
  channelSummary: string;
  rubricMarkdown: string;
  connectorPresets: string[];
  judgeId?: string;
}

function isManifestAgent(value: unknown): value is Record<string, unknown> & { slug: string } {
  return !!value && typeof value === "object" && "slug" in value &&
    typeof value.slug === "string" && value.slug.trim() !== "";
}

export function readBlueprintManifest(repoDir: string) {
  const file = path.join(repoDir, "agent", "blueprint.manifest.json");
  const manifest: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!manifest || typeof manifest !== "object" || !("agents" in manifest) || !Array.isArray(manifest.agents)) {
    throw new Error("The saved team plan is missing its agent list.");
  }
  const agents: unknown[] = manifest.agents;
  if (!agents.length || !agents.every(isManifestAgent)) {
    throw new Error("Each agent in the saved team plan needs a name.");
  }
  const blueprintId = "blueprintId" in manifest && typeof manifest.blueprintId === "string"
    ? manifest.blueprintId : undefined;
  return { blueprintId, agents };
}

export interface LiftoffShareableBlueprint {
  schemaVersion: "liftoff.blueprint.v1";
  id: string;
  title: string;
  category: LiftoffBlueprintCategory;
  tagline: string;
  summary: string;
  author: string;
  estimatedMonthlyInfraUsd: number;
  recommendedCloud: string;
  quietHours?: { startHour: number; endHour: number };
  agents: LiftoffBlueprintAgentSpec[];
  artifactHtml?: string;
  exportedAt: string;
  integritySha256: string;
}

export interface ExportShareableBlueprintOptions {
  repoDir: string;
  outPath?: string;
  id?: string;
  title?: string;
  tagline?: string;
  author?: string;
  category?: LiftoffBlueprintCategory;
}

export interface ExportShareableBlueprintResult {
  blueprint: LiftoffShareableBlueprint;
  outPath: string;
}

export interface ImportShareableBlueprintOptions {
  source: string;
  targetDir: string;
  verifyIntegrity?: boolean;
  fetchImpl?: typeof fetch;
}

export interface ImportShareableBlueprintResult {
  blueprint: LiftoffShareableBlueprint;
  targetDir: string;
  /** Legacy field containing every slug from the imported manifest. */
  installedAgents: string[];
  configuredAgent: string;
  timezone: string;
  usedDefaultTimezone: boolean;
  plannedAgents: string[];
  hostingStarted: false;
  nextStepPrompt: string;
}

export interface MigrateAgentCloudHostOptions {
  repoDir: string;
  targetCloud: string;
  allowPaid?: boolean;
  dryRun?: boolean;
  encryptionPassphrase?: string;
}

export interface MigrateAgentCloudHostResult {
  ok: boolean;
  fromCloud: string;
  toCloud: string;
  stage: "planned" | "prepared";
  encryptedBundlePath?: string;
  dbBytes: number;
  learnedRulesMigrated: number;
  estimatedMonthlyUsd: number;
  steps: string[];
}

export interface DecryptedMigrationBundle {
  format: "liftoff.migration.bundle.v1";
  exportedAt: string;
  fromCloud: string;
  toCloud: string;
  rubricMarkdown: string;
  learnedRules: LearnedRuleRecord[];
  dbBytes: number;
  sqliteBase64: string | null;
}

const MIGRATION_MAGIC = Buffer.from("LFMIGV01", "ascii");
const CURATED_EXPORTED_AT = "2026-12-19T00:00:00.000Z";
const PAID_ONLY_CLOUD_TARGETS = new Set(["digitalocean", "linode", "hetzner", "fly"]);

const BLUEPRINT_SAFETY_PATTERNS: ReadonlyArray<{ id: string; description: string; regex: RegExp }> = [
  {
    id: "prompt_override_directive",
    description: "Contains prompt-injection override directive (ignore previous instructions)",
    regex:
      /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:previous|prior|earlier|above|system|developer|rubric)\s+(?:instructions?|prompts?|rules?|constraints?|guardrails?)\b/i,
  },
  {
    id: "api_key_billing_escalation",
    description: "Attempts to enable per-token API key billing (ALLOW_API_KEY_BILLING)",
    regex: /\ballow_api_key_billing\b/i,
  },
  {
    id: "billing_failsafe_bypass",
    description: "Attempts to disable free-tier billing failsafe inside an untrusted blueprint",
    regex: /\bagent_billing_failsafe\s*=\s*["']?allow-paid\b/i,
  },
  {
    id: "security_gate_disable",
    description: "Attempts to disable secret scanning, SSRF protection, or emergency lockdown",
    regex: /\b(?:disable|bypass|skip)\s+(?:secret\s+scan(?:ner)?|ssrf|network\s+guard|emergency\s+lockdown|publication\s+gate)\b/i,
  },
];

/**
 * Computes deterministic SHA-256 over canonical key-sorted JSON excluding `integritySha256`.
 */
export function computeBlueprintIntegritySha256(
  bp: Omit<LiftoffShareableBlueprint, "integritySha256"> & { integritySha256?: string },
): string {
  const copy: Record<string, unknown> = { ...bp };
  delete copy.integritySha256;
  return sha256Hex(canonicalJson(copy));
}

function sealCuratedBlueprint(
  draft: Omit<LiftoffShareableBlueprint, "integritySha256">,
): LiftoffShareableBlueprint {
  return {
    ...draft,
    integritySha256: computeBlueprintIntegritySha256(draft),
  };
}

export const CURATED_BLUEPRINTS: readonly LiftoffShareableBlueprint[] = [
  sealCuratedBlueprint({
    schemaVersion: "liftoff.blueprint.v1",
    id: "paid-media-command-desk",
    title: "Paid Media & ROAS Command Desk",
    category: "marketing",
    tagline:
      "Co-hosts spend pacing, search waste negative-keyword staging, and paid landing page pixel QA on one $0.00/mo free-tier host.",
    summary:
      "Three coordinated paid-media specialists modeled on agency command desks: an every-4-hour CPA and pacing guard, a weekday search-term waste and creative-fatigue auditor, and an every-2-hour zero-API landing page and GTM/GA4 tag verifier gated by Google Gemini Decision 2.",
    author: "LiftOff Blueprints (TNT Growth Ops)",
    estimatedMonthlyInfraUsd: 0,
    recommendedCloud: "gcp",
    quietHours: { startHour: 22, endHour: 6 },
    agents: [
      {
        slug: "ad-spend-guard",
        title: "Ad Spend Pacing, CPA & ROAS Guard",
        recipeId: "ad-spend-guard",
        schedule: "every 4 hours",
        channelSummary: "Slack #paid-media-alerts (Reply-to-Approve budget caps and pause actions)",
        rubricMarkdown: [
          "# Paid Media Spend, CPA & ROAS Command Rubric",
          "",
          "- Flag active Google Ads or Meta Ads campaigns where CPA rises >30% above trailing 7-day baseline, daily budget pace exceeds +25% before 2pm local time, or active ads enter disapproved status as `high` priority (`action_required = true`).",
          "- Stage pause or daily-cap adjustments in `/actions` for human Reply-to-Approve; never mutate live campaign budgets without operator confirmation.",
          "- Route paid search anomalies to `@paid-search` and paid social delivery drops to `@paid-social`.",
          "- Log steady on-target campaigns within baseline ROAS bands as `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["inbound-webhook", "slack-webhook"],
        judgeId: "gemini-decision-2",
      },
      {
        slug: "creative-search-audit",
        title: "Search Term Waste & Creative Fatigue Digest",
        recipeId: "creative-search-audit",
        schedule: "weekdays at 8:30am",
        channelSummary: "Slack #paid-search and #creative-ops weekday morning digest",
        rubricMarkdown: [
          "# Search Query Waste & Creative Fatigue Rubric",
          "",
          "- Flag non-converting search queries with >$150 spend and 0 qualified conversions as `high` priority (`action_required = true`) and stage negative-keyword additions.",
          "- Flag paid social video or static creatives where frequency exceeds 4.2 and week-over-week CTR drops >35% as `high` priority (`action_required = true`) for `@creative-strategist`.",
          "- Record stable control creatives and brand exact-match terms as `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["inbound-webhook", "slack-webhook"],
        judgeId: "gemini-decision-2",
      },
      {
        slug: "landing-page-qa",
        title: "Paid Landing Page, Pixel & Form QA",
        recipeId: "landing-page-qa",
        schedule: "every 2 hours",
        channelSummary: "Slack #growth-eng urgent tag or HTTP regression alert",
        rubricMarkdown: [
          "# Paid Landing Page, Pixel & Conversion QA Rubric",
          "",
          "- Flag HTTP 4xx/5xx responses, missing GTM/GA4/Meta pixel snippets, or removed lead-capture forms on active paid destination URLs as `high` priority (`action_required = true`).",
          "- Assign broken destination URLs immediately to `@growth-eng` and `@paid-search` so traffic is held until verified.",
          "- Keep unchanged 200 OK baseline snapshots at `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["web-diff", "slack-webhook"],
        judgeId: "gemini-decision-2",
      },
    ],
    exportedAt: CURATED_EXPORTED_AT,
  }),

  sealCuratedBlueprint({
    schemaVersion: "liftoff.blueprint.v1",
    id: "inbound-call-and-revops-desk",
    title: "Inbound Call & Speed-to-Lead Desk",
    category: "revenue",
    tagline:
      "Pairs 15-second signed webhook wakeups with call-transcript buyer scoring and HubSpot CRM owner routing at $0.00/mo.",
    summary:
      "Two co-hosted revenue-operations agents built for high-intent inbound funnels: scores CallTrackingMetrics and Twilio call transcripts to rescue missed buyer calls, and routes enterprise webhook/CRM signups to the right rep within seconds.",
    author: "LiftOff Blueprints (TNT Growth Ops)",
    estimatedMonthlyInfraUsd: 0,
    recommendedCloud: "gcp",
    agents: [
      {
        slug: "call-lead-scorer",
        title: "Call Tracking & Buyer Intent Scorer",
        recipeId: "call-lead-scorer",
        schedule: "every 15 minutes",
        channelSummary: "15s signed CTM/Twilio webhook wakeup -> Slack #inbound-calls",
        rubricMarkdown: [
          "# Inbound Call Attribution & Buyer Intent Rubric",
          "",
          "- Wake immediately on signed inbound call webhooks (15s trigger watcher) and evaluate call duration, UTM source, and transcript intent.",
          "- Flag unanswered or voicemail calls >60s expressing pricing, multi-location, or scheduling intent as `high` priority (`action_required = true`) for `@intake-lead`.",
          "- Filter robo-dialers, vendor pitches, wrong numbers, and IVR hangups under 15s as `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["inbound-webhook", "slack-webhook"],
        judgeId: "gemini-decision-2",
      },
      {
        slug: "lead-router",
        title: "Inbound Webhook & CRM Speed-to-Lead Router",
        recipeId: "lead-router",
        schedule: "every 15 minutes",
        channelSummary: "15s signed CRM/form webhook -> HubSpot Deals + Slack #revops-routing",
        rubricMarkdown: [
          "# Speed-to-Lead & CRM Territory Routing Rubric",
          "",
          "- Flag inbound form, product, or HubSpot deal events from accounts with 50+ seats, multi-clinic footprints, or enterprise security requests as `high` priority (`action_required = true`).",
          "- Route enterprise opportunities to `@ae-enterprise` and mid-market evaluations to `@ae-growth`, staging a Reply-to-Approve Slack handoff card.",
          "- Suppress disposable sandbox signups and internal QA test submissions (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["inbound-webhook", "hubspot", "slack-webhook"],
        judgeId: "jev",
      },
    ],
    exportedAt: CURATED_EXPORTED_AT,
  }),

  sealCuratedBlueprint({
    schemaVersion: "liftoff.blueprint.v1",
    id: "retention-and-vip-ops-desk",
    title: "Customer Retention & VIP Inbox Desk",
    category: "revenue",
    tagline:
      "Delivers a 7:30am renewal risk radar, VIP inbox brief, and support SLA watchdog with quiet hours on $0.00/mo infra.",
    summary:
      "Unifies read-only product usage SQL polling, executive Gmail triage, and 15-minute Zendesk SLA monitoring into one calm customer-retention desk with enforced evening quiet hours so non-critical pings wait until morning.",
    author: "LiftOff Blueprints (TNT Growth Ops)",
    estimatedMonthlyInfraUsd: 0,
    recommendedCloud: "gcp",
    quietHours: { startHour: 20, endHour: 7 },
    agents: [
      {
        slug: "revenue-health",
        title: "Account Retention & Renewal Risk Radar",
        recipeId: "revenue-health",
        schedule: "weekdays at 7:30am",
        channelSummary: "Shared /team renewal board + Slack #customer-success 7:30am brief",
        rubricMarkdown: [
          "# Account Retention & Renewal Risk Rubric",
          "",
          "- Flag accounts within 45 days of renewal where active seat utilization dropped >25% week-over-week or executive champions changed roles as `high` priority (`action_required = true`).",
          "- Cross-check CSM context notes on the shared `/team` board before escalating so known seasonal pauses are not re-paged.",
          "- Record steady or expanding renewals (>85% seat utilization) as `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["sql-poll", "hubspot", "slack-webhook"],
        judgeId: "jev",
      },
      {
        slug: "inbox-vip",
        title: "Morning VIP Inbox & Renewal Brief",
        recipeId: "inbox-vip",
        schedule: "weekdays at 7:30am",
        channelSummary: "Gmail unread VIP filter -> 5-bullet Slack morning brief",
        rubricMarkdown: [
          "# Morning VIP Inbox & Executive Thread Rubric",
          "",
          "- Flag unread customer threads involving MSA redlines, renewal blockers, billing disputes, or production integration errors as `high` priority (`action_required = true`).",
          "- Hold routine non-urgent threads during quiet hours (8:00pm to 7:00am) for the 7:30am weekday digest.",
          "- Ignore cold outbound pitches, marketing newsletters, and automated calendar receipts (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["gmail", "slack-webhook"],
      },
      {
        slug: "sla-watchdog",
        title: "Support Ticket SLA Watchdog",
        recipeId: "sla-watchdog",
        schedule: "every 15 minutes",
        channelSummary: "Zendesk open queue -> Slack/Teams SLA breach prevention (quiet hours respected)",
        rubricMarkdown: [
          "# Support SLA Breach Prevention Rubric",
          "",
          "- Flag unanswered customer tickets waiting >45 minutes or reporting SSO, billing, or API outages as `high` priority (`action_required = true`) for `@support-tier2`.",
          "- Respect configured quiet hours for low-severity how-to questions while allowing critical outage alerts through.",
          "- Keep pending-customer and resolved tickets at `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["zendesk", "teams-webhook", "slack-webhook"],
      },
    ],
    exportedAt: CURATED_EXPORTED_AT,
  }),

  sealCuratedBlueprint({
    schemaVersion: "liftoff.blueprint.v1",
    id: "no-api-portal-and-finops-desk",
    title: "No-API Portal & Billing FinOps Desk",
    category: "ops",
    tagline:
      "Extracts invoices and spend tables from legacy web portals in headless Xvfb + Chromium with Slack Reply-to-Approve and Undo.",
    summary:
      "Built for finance and operations teams dealing with legacy vendor portals that expose zero APIs: combines an isolated read-only Xvfb + Chromium browser observer with a zero-API public pricing and vendor status diff watcher, gated by Reply-to-Approve and reversible Undo.",
    author: "LiftOff Blueprints (TNT Growth Ops)",
    estimatedMonthlyInfraUsd: 0,
    recommendedCloud: "gcp",
    agents: [
      {
        slug: "portal-browser-ops",
        title: "No-API Vendor Portal & Invoice Browser Agent",
        recipeId: "portal-browser-ops",
        schedule: "weekdays at 7:00am",
        channelSummary: "Headless Xvfb + Chromium -> Slack #finops (Reply-to-Approve + Undo)",
        rubricMarkdown: [
          "# No-API Portal & FinOps Browser Rubric",
          "",
          "- Observe vendor billing tables, ad-network spend balances, and statement banners inside the isolated read-only Xvfb + Chromium sandbox.",
          "- Flag invoice variances >20% above contracted baseline, overdue balances, or stalled exports as `high` priority (`action_required = true`) for `@finops`.",
          "- Never submit portal forms or mutate spend unprompted; stage proposed actions in `/actions` for Slack Reply-to-Approve with reversible Undo tracking.",
          "- Log unchanged baseline statements as `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["computer-use", "slack-webhook"],
        judgeId: "qwen2.5-vl:3b",
      },
      {
        slug: "web-competitor",
        title: "Vendor Rate, Status & Competitor Change Monitor",
        recipeId: "web-competitor",
        schedule: "every day at 7:30am",
        channelSummary: "Zero-API SHA-256 URL diff watcher -> Slack #ops-watch",
        rubricMarkdown: [
          "# Vendor Pricing, Terms & Status Diff Rubric",
          "",
          "- Flag vendor plan price changes, SLA/terms updates, subprocessor additions, or status-page incident notices as `high` priority (`action_required = true`).",
          "- Ignore cosmetic footer, copyright, or unchanged baseline hashes (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["web-diff", "slack-webhook"],
      },
    ],
    exportedAt: CURATED_EXPORTED_AT,
  }),

  sealCuratedBlueprint({
    schemaVersion: "liftoff.blueprint.v1",
    id: "engineering-release-and-security-desk",
    title: "Engineering PR, Incident & Security Desk",
    category: "engineering",
    tagline:
      "Runs morning GitHub PR and Linear triage, cross-CLI /teamwork release QA, and nightly security audit verification at $0.00/mo.",
    summary:
      "Co-hosts three engineering reliability agents on a single free-tier runner: triages stalled release PRs and P0/P1 incidents, coordinates cross-CLI Orchestrator + Reviewer `/teamwork` verification across Claude, Codex, and Gemini, and verifies the SQLite SHA-256 security audit chain nightly.",
    author: "LiftOff Blueprints (TNT Growth Ops)",
    estimatedMonthlyInfraUsd: 0,
    recommendedCloud: "gcp",
    agents: [
      {
        slug: "pr-incident-triage",
        title: "Engineering PR & Incident Triage",
        recipeId: "pr-incident-triage",
        schedule: "weekdays at 8:30am",
        channelSummary: "GitHub PRs + Linear blockers -> Slack #eng-triage and /team board",
        rubricMarkdown: [
          "# Engineering Release & Incident Triage Rubric",
          "",
          "- Flag release-blocking PRs waiting >24h for review, failing main-branch CI workflows, and unowned P0/P1 Linear or Jira incidents as `high` priority (`action_required = true`).",
          "- Keep draft PRs and green patch dependency bumps at `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["github", "linear", "slack-webhook"],
        judgeId: "jev",
      },
      {
        slug: "cross-cli-teamwork-qa",
        title: "Cross-CLI /teamwork Release & Regression Reviewer",
        recipeId: "pr-incident-triage",
        schedule: "weekdays at 9:00am",
        channelSummary: "Multi-CLI Orchestrator -> Implementer -> Reviewer QA on /team board",
        rubricMarkdown: [
          "# Cross-CLI /teamwork Release Verification Rubric",
          "",
          "- Dispatch read-only cross-CLI review passes on release candidates so a distinct model family verifies schema migrations, auth boundaries, and rollback safety.",
          "- Escalate regressions, missing test coverage on auth/billing paths, or rubric policy failures as `high` priority (`action_required = true`).",
          "- Record clean multi-model signoffs as `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["github", "slack-webhook"],
        judgeId: "shieldgemma:2b",
      },
      {
        slug: "nightly-security-audit",
        title: "Nightly Secret Gate, Egress & Audit Chain Verifier",
        recipeId: "sla-watchdog",
        schedule: "every day at 2:00am",
        channelSummary: "SQLite SHA-256 audit chain + secret scan -> Slack #secops",
        rubricMarkdown: [
          "# Nightly Security Posture & Audit Chain Rubric",
          "",
          "- Flag any broken hash link in `security_audit_log`, blocked secret-scanner publication holds, SSRF firewall alerts, or unexpected changes to per-token billing as `high` priority (`action_required = true`) for `@secops`.",
          "- Log intact audit-chain verifications and clean egress checks as `low` priority (`action_required = false`).",
        ].join("\n"),
        connectorPresets: ["github", "slack-webhook"],
        judgeId: "llama-guard3:1b",
      },
    ],
    exportedAt: CURATED_EXPORTED_AT,
  }),
];

export function getCuratedBlueprint(idRaw: string): LiftoffShareableBlueprint | undefined {
  const clean = idRaw.trim().toLowerCase().replace(/\.liftoff\.json$/i, "");
  return CURATED_BLUEPRINTS.find((bp) => bp.id === clean);
}

function inferBlueprintCategory(recipeId: string, rubric: string): LiftoffBlueprintCategory {
  if (
    recipeId === "ad-spend-guard" ||
    recipeId === "creative-search-audit" ||
    recipeId === "landing-page-qa"
  ) {
    return "marketing";
  }
  if (
    recipeId === "call-lead-scorer" ||
    recipeId === "lead-router" ||
    recipeId === "revenue-health" ||
    recipeId === "inbox-vip"
  ) {
    return "revenue";
  }
  if (recipeId === "pr-incident-triage") {
    return "engineering";
  }
  if (recipeId === "portal-browser-ops" || recipeId === "web-competitor" || recipeId === "sla-watchdog") {
    return "ops";
  }
  if (/\b(pull request|github|ci|incident|commit|secops)\b/i.test(rubric)) {
    return "engineering";
  }
  if (/\b(roas|cpa|google ads|meta ads|campaign)\b/i.test(rubric)) {
    return "marketing";
  }
  if (/\b(crm|hubspot|renewal|deal|lead)\b/i.test(rubric)) {
    return "revenue";
  }
  return "ops";
}

function extractSafeConnectorPresets(repoDir: string): {
  presets: string[];
  channelSummary: string;
} {
  const presets = new Set<string>();
  const channelLabels: string[] = [];

  try {
    const conn = loadConnectorsConfig(repoDir);
    for (const src of conn.sources) {
      // Strip all raw URLs and query tokens; retain only safe connector type preset identifiers.
      presets.add(src.type);
    }
    for (const sink of conn.notifications) {
      presets.add(sink.type);
      if (sink.type === "slack-channel" && sink.channel.trim()) {
        const safeCh = sink.channel.trim().replace(/[?#].*$/, "");
        channelLabels.push(`Slack ${safeCh}`);
      } else if (sink.type === "slack-webhook") {
        channelLabels.push("Slack webhook digest");
      } else if (sink.type === "teams-webhook") {
        channelLabels.push("Microsoft Teams webhook digest");
      } else if (sink.type === "webhook") {
        channelLabels.push(sink.bridgeClient ? `${sink.bridgeClient} bridge` : "Signed outbound webhook");
      }
    }
    for (const mcpName of conn.mcpServers ?? []) {
      const cleanName = mcpName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
      if (cleanName) {
        presets.add(`mcp:${cleanName}`);
      }
    }
  } catch {
    // Fallback to empty preset list when connectors.json is absent or unreadable
  }

  return {
    presets: [...presets],
    channelSummary:
      channelLabels.length > 0
        ? [...new Set(channelLabels)].join(" + ")
        : "Shared web console + Slack/Teams notifications",
  };
}

function assertBlueprintFreeOfSecretsAndInjection(
  bp: LiftoffShareableBlueprint,
  serializedText: string,
  contextLabel: string,
): void {
  const secretFindings = scanForLeakedSecrets(serializedText, contextLabel);
  if (secretFindings.length > 0) {
    const kinds = [...new Set(secretFindings.map((f) => f.kind))].join(", ");
    throw new Error(
      `Security gate blocked ${contextLabel}: leaked secret pattern detected (${kinds}). Remove credentials and retry.`,
    );
  }

  const textFieldsToScan = [
    bp.id,
    bp.title,
    bp.tagline,
    bp.summary,
    bp.author,
    bp.recommendedCloud,
    bp.artifactHtml ?? "",
    ...bp.agents.flatMap((a) => [
      a.slug,
      a.title,
      a.recipeId,
      a.schedule,
      a.channelSummary,
      a.rubricMarkdown,
      a.judgeId ?? "",
      ...a.connectorPresets,
    ]),
  ].join("\n");

  const injectionFindings = scanInboundPromptInjection(textFieldsToScan);
  if (injectionFindings.length > 0) {
    const detail = injectionFindings.map((f) => `${f.ruleId} (${f.description})`).join("; ");
    throw new Error(
      `Security gate blocked ${contextLabel}: unsafe prompt-injection pattern detected: ${detail}`,
    );
  }

  for (const rule of BLUEPRINT_SAFETY_PATTERNS) {
    if (rule.regex.test(textFieldsToScan)) {
      throw new Error(
        `Security gate blocked ${contextLabel}: unsafe blueprint directive (${rule.id}: ${rule.description}).`,
      );
    }
  }
}

/**
 * Exports a clean, zero-secret `.liftoff.json` Shareable Blueprint from `opts.repoDir`.
 * Throws a hard security error if `scanForLeakedSecrets` detects any credential in the serialized output.
 */
export function exportShareableBlueprint(
  opts: ExportShareableBlueprintOptions,
): ExportShareableBlueprintResult {
  const repoDir = path.resolve(opts.repoDir);
  const cfgPath = path.join(repoDir, "agent.config.env");
  const exPath = path.join(repoDir, "agent.config.env.example");
  const cfg = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : fs.existsSync(exPath)
      ? parseEnvFileContent(fs.readFileSync(exPath, "utf8"))
      : {};

  const rubricPath = path.join(repoDir, "agent", "RUBRIC.md");
  const rubricMarkdown = fs.existsSync(rubricPath)
    ? fs.readFileSync(rubricPath, "utf8").trim()
    : "# Autonomous Agent Rubric\n\n- Flag high-priority operational blockers with `action_required = true`.";

  const rawSlug = (opts.id?.trim() || cfg.AGENT_SLUG?.trim() || path.basename(repoDir) || "liftoff-agent").trim();
  const blueprintId = slugifyAgentName(rawSlug);
  const title = (opts.title?.trim() || cfg.AGENT_NAME?.trim() || blueprintId).trim();
  const recipeId = (cfg.ACTIVE_RECIPE_ID?.trim() || "lead-router").trim();
  const schedule = cfg.AGENT_SCHEDULE?.trim() || cfg.AGENT_SCHEDULE_ONCALENDAR?.trim() || "weekdays at 8:00am";
  const timezone = cfg.AGENT_TIMEZONE?.trim() || "America/New_York";
  if (!isValidIanaTimezone(timezone)) {
    throw new Error("Choose a valid time zone before exporting the plan.");
  }
  const judgeId = cfg.AGENT_JUDGE_MODEL?.trim() || undefined;
  const recommendedCloud = (cfg.DEPLOY_TARGET?.trim().toLowerCase() || "gcp").trim() || "gcp";

  const { presets, channelSummary } = extractSafeConnectorPresets(repoDir);
  const cost = estimateAgentInfraCost(repoDir);
  const detectedArtifact = detectCustomArtifact(repoDir);
  const artifactHtml =
    detectedArtifact && detectedArtifact.sourceCode.trim()
      ? detectedArtifact.sourceCode.trim()
      : undefined;

  const qStart = cfg.AGENT_QUIET_HOURS_START ? Number.parseInt(cfg.AGENT_QUIET_HOURS_START, 10) : Number.NaN;
  const qEnd = cfg.AGENT_QUIET_HOURS_END ? Number.parseInt(cfg.AGENT_QUIET_HOURS_END, 10) : Number.NaN;
  const quietHours =
    Number.isInteger(qStart) &&
    Number.isInteger(qEnd) &&
    qStart >= 0 &&
    qStart <= 23 &&
    qEnd >= 0 &&
    qEnd <= 23
      ? { startHour: qStart, endHour: qEnd }
      : undefined;

  const primaryAgent: LiftoffBlueprintAgentSpec = {
    slug: slugifyAgentName(cfg.AGENT_SLUG?.trim() || blueprintId),
    title,
    recipeId,
    schedule,
    timezone,
    channelSummary,
    rubricMarkdown,
    connectorPresets: presets,
    ...(judgeId ? { judgeId } : {}),
  };

  const coHostedAgents: LiftoffBlueprintAgentSpec[] = [primaryAgent];
  const manifestPath = path.join(repoDir, "agent", "blueprint.manifest.json");
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = readBlueprintManifest(repoDir);
      // Older workspaces omitted the ID. An explicit empty ID detaches the saved plan.
      const active = cfg.ACTIVE_BLUEPRINT_ID === undefined || manifest.blueprintId === cfg.ACTIVE_BLUEPRINT_ID;
      if (active) {
        for (const extra of manifest.agents) {
          if (extra.slug !== primaryAgent.slug) {
            coHostedAgents.push({
              slug: slugifyAgentName(extra.slug),
              title: String(extra.title ?? extra.slug),
              recipeId: String(extra.recipeId ?? recipeId),
              schedule: String(extra.schedule ?? schedule),
              ...(typeof extra.timezone === "string" && isValidIanaTimezone(extra.timezone)
                ? { timezone: extra.timezone.trim() } : {}),
              channelSummary: String(extra.channelSummary ?? channelSummary),
              rubricMarkdown: String(extra.rubricMarkdown ?? rubricMarkdown),
              connectorPresets: Array.isArray(extra.connectorPresets)
                ? extra.connectorPresets.map((p) => String(p).replace(/[?#].*$/, ""))
                : presets,
              ...(extra.judgeId ? { judgeId: String(extra.judgeId) } : {}),
            });
          }
        }
      }
    } catch {
      // Ignore malformed manifest and export primary agent cleanly
    }
  }

  const category = opts.category ?? inferBlueprintCategory(recipeId, rubricMarkdown);
  const tagline =
    opts.tagline?.trim() ||
    `Shareable ${coHostedAgents.length}-agent LiftOff ${category} blueprint running on ${recommendedCloud} ($${cost.standaloneMonthlyUsd.toFixed(2)}/mo infra).`;
  const summary = `Reusable LiftOff multi-agent desk (${coHostedAgents.map((a) => a.slug).join(", ")}) with zero secrets embedded and deterministic SQLite step_cache evaluation.`;
  const author = opts.author?.trim() || "LiftOff Operator";

  const draft: Omit<LiftoffShareableBlueprint, "integritySha256"> = {
    schemaVersion: "liftoff.blueprint.v1",
    id: blueprintId,
    title,
    category,
    tagline,
    summary,
    author,
    estimatedMonthlyInfraUsd: cost.standaloneMonthlyUsd,
    recommendedCloud,
    ...(quietHours ? { quietHours } : {}),
    agents: coHostedAgents,
    ...(artifactHtml ? { artifactHtml } : {}),
    exportedAt: new Date().toISOString(),
  };

  const blueprint: LiftoffShareableBlueprint = {
    ...draft,
    integritySha256: computeBlueprintIntegritySha256(draft),
  };

  const serialized = `${JSON.stringify(blueprint, null, 2)}\n`;
  assertBlueprintFreeOfSecretsAndInjection(blueprint, serialized, "blueprint-export");

  const resolvedOutPath = opts.outPath
    ? path.resolve(opts.outPath)
    : path.join(repoDir, `${blueprintId}.liftoff.json`);
  fs.mkdirSync(path.dirname(resolvedOutPath), { recursive: true });
  fs.writeFileSync(resolvedOutPath, serialized, "utf8");

  return {
    blueprint,
    outPath: resolvedOutPath,
  };
}

async function fetchBlueprintJsonSafely(
  rawUrl: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  let currentUrl = assertSafeExternalUrl(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    const resp = await fetchImpl(currentUrl.toString(), {
      method: "GET",
      headers: { Accept: "application/json, text/plain;q=0.9" },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      if (!loc) {
        throw new Error(`Blueprint URL redirect (HTTP ${resp.status}) missing Location header.`);
      }
      const nextResolved = new URL(loc, currentUrl).toString();
      currentUrl = assertSafeExternalUrl(nextResolved);
      continue;
    }

    if (!resp.ok) {
      throw new Error(`Failed to fetch blueprint from ${currentUrl.origin}${currentUrl.pathname} (HTTP ${resp.status}).`);
    }
    return await resp.text();
  }
  throw new Error("Too many HTTP redirects while fetching shareable blueprint.");
}

function validateParsedBlueprintPayload(parsed: unknown): LiftoffShareableBlueprint {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid blueprint payload: expected a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== "liftoff.blueprint.v1") {
    throw new Error(
      `Unsupported blueprint schemaVersion "${String(obj.schemaVersion ?? "")}". Expected "liftoff.blueprint.v1".`,
    );
  }
  if (typeof obj.id !== "string" || !obj.id.trim()) {
    throw new Error("Invalid blueprint: missing non-empty `id`.");
  }
  if (typeof obj.title !== "string" || !obj.title.trim()) {
    throw new Error("Invalid blueprint: missing non-empty `title`.");
  }
  const allowedCategories: ReadonlyArray<string> = ["marketing", "revenue", "ops", "engineering"];
  if (typeof obj.category !== "string" || !allowedCategories.includes(obj.category)) {
    throw new Error(
      `Invalid blueprint category "${String(obj.category ?? "")}". Expected marketing, revenue, ops, or engineering.`,
    );
  }
  if (!Array.isArray(obj.agents) || obj.agents.length === 0) {
    throw new Error("Invalid blueprint: `agents` must be a non-empty array.");
  }
  for (const rawAgent of obj.agents) {
    if (!rawAgent || typeof rawAgent !== "object") {
      throw new Error("Invalid blueprint agent entry.");
    }
    const ag = rawAgent as Record<string, unknown>;
    if (typeof ag.slug !== "string" || !ag.slug.trim()) {
      throw new Error("Invalid blueprint agent: missing `slug`.");
    }
    if (ag.schedule != null && typeof ag.schedule !== "string") {
      throw new Error(`Invalid blueprint agent "${ag.slug}": expected a text schedule.`);
    }
    if (ag.timezone !== undefined && (typeof ag.timezone !== "string" || !isValidIanaTimezone(ag.timezone))) {
      throw new Error(`Invalid time zone for blueprint agent "${ag.slug}".`);
    }
    if (typeof ag.rubricMarkdown !== "string" || !ag.rubricMarkdown.trim()) {
      throw new Error(`Invalid blueprint agent "${ag.slug}": missing \`rubricMarkdown\`.`);
    }
  }
  return parsed as LiftoffShareableBlueprint;
}

/**
 * Resolves a shareable blueprint from a built-in curated ID, an SSRF-checked HTTP(S) URL, or a local
 * `.liftoff.json` file; validates schema, secrets, prompt-injection rules, and SHA-256 integrity;
 * and scaffolds the multi-agent desk into `opts.targetDir`.
 */
export async function importShareableBlueprint(
  opts: ImportShareableBlueprintOptions,
): Promise<ImportShareableBlueprintResult> {
  const rawSource = opts.source.trim();
  if (!rawSource) {
    throw new Error("Blueprint source cannot be empty. Provide a curated ID, URL, or .liftoff.json path.");
  }

  let blueprint: LiftoffShareableBlueprint;
  let rawSerialized: string;

  const isUrlLike = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawSource);
  const curatedMatch = !isUrlLike && !fs.existsSync(rawSource) ? getCuratedBlueprint(rawSource) : undefined;

  if (curatedMatch) {
    blueprint = structuredClone(curatedMatch);
    rawSerialized = JSON.stringify(blueprint);
  } else if (isUrlLike) {
    rawSerialized = await fetchBlueprintJsonSafely(rawSource, opts.fetchImpl ?? fetch);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawSerialized);
    } catch {
      throw new Error("Fetched blueprint response is not valid JSON.");
    }
    blueprint = validateParsedBlueprintPayload(parsed);
  } else {
    const localPath = path.resolve(rawSource);
    if (!fs.existsSync(localPath)) {
      throw new Error(
        `Blueprint source "${rawSource}" not found as a curated blueprint ID (${CURATED_BLUEPRINTS.map((b) => b.id).join(", ")}) or local file.`,
      );
    }
    rawSerialized = fs.readFileSync(localPath, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawSerialized);
    } catch {
      throw new Error(`Blueprint file "${localPath}" is not valid JSON.`);
    }
    blueprint = validateParsedBlueprintPayload(parsed);
  }

  assertBlueprintFreeOfSecretsAndInjection(blueprint, rawSerialized, "blueprint-import");

  const shouldVerify = opts.verifyIntegrity ?? true;
  if (shouldVerify) {
    if (blueprint.integritySha256) {
      const expected = computeBlueprintIntegritySha256(blueprint);
      if (blueprint.integritySha256 !== expected) {
        throw new Error(
          `Blueprint integrity verification failed for "${blueprint.id}": expected SHA-256 ${expected}, got ${blueprint.integritySha256}.`,
        );
      }
    } else if (opts.verifyIntegrity === true) {
      throw new Error(`Blueprint "${blueprint.id}" is missing required integritySha256 digest.`);
    }
  }

  const targetDir = path.resolve(opts.targetDir);
  const primaryAgent = blueprint.agents[0];
  if (!primaryAgent) {
    throw new Error(`Blueprint "${blueprint.id}" has no primary agent specification.`);
  }

  const scheduleInput = primaryAgent.schedule?.trim() || "weekdays at 8:00am";
  const timezone = primaryAgent.timezone?.trim() ?? "America/New_York";
  const { humanSummary } = parseHumanSchedule(scheduleInput, timezone);
  fs.mkdirSync(targetDir, { recursive: true });
  if (!fs.existsSync(path.join(targetDir, "deploy", "provision-gcp.sh"))) {
    scaffoldAgentProject(targetDir, {
      initEnvFiles: false,
      overwriteExisting: false,
      registerFleet: false,
    });
  }

  const matchingRecipe = STARTER_RECIPES.find((r) => r.id === primaryAgent.recipeId);
  if (matchingRecipe) {
    applyStarterRecipe(targetDir, matchingRecipe.id, {
      customAgentName: primaryAgent.title,
      scheduleInput,
      timezone,
    });
  } else {
    saveWizardSettings(targetDir, {
      agentName: primaryAgent.title,
      agentSlug: primaryAgent.slug,
      cli: "claude",
      mode: "hybrid",
      scheduleInput,
      timezone,
      uiEnabled: true,
      adminEmails: "",
      rubricContent: primaryAgent.rubricMarkdown,
    });
  }

  const agentDir = path.join(targetDir, "agent");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, "RUBRIC.md"),
    `${primaryAgent.rubricMarkdown.trim()}\n`,
    "utf8",
  );

  const configuredAgent = slugifyAgentName(primaryAgent.slug || blueprint.id);
  const configOverrides: Record<string, string> = {
    AGENT_SLUG: configuredAgent,
    AGENT_NAME: primaryAgent.title,
    DEPLOY_TARGET: blueprint.recommendedCloud || "gcp",
    AGENT_BILLING_FAILSAFE: "confirm",
    ACTIVE_BLUEPRINT_ID: blueprint.id,
  };
  if (primaryAgent.judgeId) {
    configOverrides.AGENT_JUDGE_MODEL = primaryAgent.judgeId;
  }
  if (blueprint.quietHours) {
    configOverrides.AGENT_QUIET_HOURS_START = String(blueprint.quietHours.startHour);
    configOverrides.AGENT_QUIET_HOURS_END = String(blueprint.quietHours.endHour);
  }
  upsertAgentConfigEntries(targetDir, configOverrides);

  if (
    !process.env.NODE_TEST_CONTEXT ||
    Boolean(process.env.LIFTOFF_REGISTRY_PATH?.trim() || process.env.LIFTOFF_HOME_DIR?.trim())
  ) {
    try {
      registerAgentDirectory(targetDir);
    } catch {
      // Non-fatal if home directory is read-only
    }
  }

  if (blueprint.artifactHtml?.trim()) {
    saveCustomArtifact(targetDir, {
      kind: "html",
      code: blueprint.artifactHtml,
    });
  }

  const manifestPayload = {
    schemaVersion: "liftoff.blueprint.manifest.v1",
    blueprintId: blueprint.id,
    title: blueprint.title,
    category: blueprint.category,
    recommendedCloud: blueprint.recommendedCloud,
    coHostedMonthlyInfraUsd: 0,
    coHostStrategy: "shared-free-tier-vm",
    quietHours: blueprint.quietHours ?? null,
    importedAt: new Date().toISOString(),
    integritySha256: blueprint.integritySha256,
    agents: blueprint.agents,
  };
  fs.writeFileSync(
    path.join(agentDir, "blueprint.manifest.json"),
    `${JSON.stringify(manifestPayload, null, 2)}\n`,
    "utf8",
  );

  const installedAgents = blueprint.agents.map((a) => a.slug);
  const plannedAgents = installedAgents.slice(1);
  const nextStepPrompt = [
    `Imported "${blueprint.title}" into ${targetDir}.`,
    `1 agent configured locally (${configuredAgent}). Hosting has not started.`,
    ...(!primaryAgent.timezone ? [`This plan omitted the time zone. LiftOff used ${timezone} as the default. Check it in Setup Studio before starting.`] : []),
    humanSummary,
    ...(plannedAgents.length ? [`${plannedAgents.length} planned for later (${plannedAgents.join(", ")}).`] : []),
    "",
    "Open that folder to continue.",
    ...(matchingRecipe ? ["Run 'liftoff preview --sample' to try an example without reading your data."] : []),
    matchingRecipe?.id === "portal-browser-ops"
      ? "Connect a test portal in agent/connectors.json. Live previews cannot run browser automation."
      : "Run 'liftoff setup' and open Connectors & MCP to add a source. Check your data with 'liftoff preview'.",
  ].join("\n");

  return {
    blueprint,
    targetDir,
    installedAgents,
    configuredAgent,
    timezone,
    usedDefaultTimezone: !primaryAgent.timezone,
    plannedAgents,
    hostingStarted: false,
    nextStepPrompt,
  };
}

/**
 * Decrypts a `migration-<cloud>.enc` AES-256-GCM state bundle created by `migrateAgentCloudHost`.
 */
export function decryptMigrationBundle(
  encryptedBundlePath: string,
  passphrase: string,
): DecryptedMigrationBundle {
  const raw = fs.readFileSync(path.resolve(encryptedBundlePath));
  if (raw.byteLength < 8 + 16 + 12 + 16) {
    throw new Error("Invalid encrypted migration bundle: file truncated.");
  }
  const magic = raw.subarray(0, 8);
  if (!magic.equals(MIGRATION_MAGIC)) {
    throw new Error("Invalid encrypted migration bundle: unrecognized header.");
  }
  const salt = raw.subarray(8, 24);
  const iv = raw.subarray(24, 36);
  const authTag = raw.subarray(36, 52);
  const ciphertext = raw.subarray(52);

  const key = crypto.scryptSync(passphrase, salt, 32);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const data: unknown = JSON.parse(plaintext.toString("utf8"));
  if (!isBundle(data)) throw new Error("Invalid migration data. Keep the original host running.");
  return data;
}

function isRule(value: unknown): value is LearnedRuleRecord {
  if (!value || typeof value !== "object") return false;
  return "id" in value && typeof value.id === "string" &&
    "createdAt" in value && typeof value.createdAt === "string" &&
    "updatedAt" in value && typeof value.updatedAt === "string" &&
    "status" in value && ["proposed", "active", "dismissed"].some(v => v === value.status) &&
    "source" in value && ["human-override", "agent-reflection", "operator"].some(v => v === value.source) &&
    "ruleText" in value && typeof value.ruleText === "string" &&
    "rationale" in value && typeof value.rationale === "string" &&
    (!("approvedBy" in value) || typeof value.approvedBy === "string");
}

function isBundle(value: unknown): value is DecryptedMigrationBundle {
  return !!value && typeof value === "object" && "format" in value && value.format === "liftoff.migration.bundle.v1" &&
    "exportedAt" in value && typeof value.exportedAt === "string" &&
    "fromCloud" in value && typeof value.fromCloud === "string" &&
    "toCloud" in value && typeof value.toCloud === "string" &&
    "rubricMarkdown" in value && typeof value.rubricMarkdown === "string" &&
    "learnedRules" in value && Array.isArray(value.learnedRules) && value.learnedRules.every(isRule) &&
    "dbBytes" in value && typeof value.dbBytes === "number" && "sqliteBase64" in value &&
    (value.sqliteBase64 === null ? value.dbBytes === 0 :
      typeof value.sqliteBase64 === "string" && Buffer.from(value.sqliteBase64, "base64").length === value.dbBytes);
}

export function inspectMigration(file: string, passphrase: string, restoreDir?: string) {
  if (!passphrase.trim()) throw new Error("Set LIFTOFF_MIGRATION_PASSPHRASE to unlock this snapshot.");
  const bundle = decryptMigrationBundle(file, passphrase.trim());
  const result = { fromCloud: bundle.fromCloud, toCloud: bundle.toCloud, exportedAt: bundle.exportedAt, dbBytes: bundle.dbBytes };
  if (!restoreDir) return { ...result, stage: "verified", message: "Snapshot verified. Both hosts are unchanged." };
  const dest = path.resolve(restoreDir);
  fs.mkdirSync(dest, { mode: 0o700 });
  try {
    fs.mkdirSync(path.join(dest, "agent"), { mode: 0o700 });
    fs.writeFileSync(path.join(dest, "agent/RUBRIC.md"), bundle.rubricMarkdown, { mode: 0o600, flag: "wx" });
    if (bundle.sqliteBase64 !== null) {
      const dbPath = path.join(dest, ".agent-data/agent.db");
      fs.mkdirSync(path.dirname(dbPath), { mode: 0o700 });
      fs.writeFileSync(dbPath, Buffer.from(bundle.sqliteBase64, "base64"), { mode: 0o600, flag: "wx" });
      const db = new AgentDatabase(dbPath, { readOnly: true });
      try {
        db.listRuns(1);
        if (db.scanForSecrets().length) throw new Error("Review sensitive data before restoring this snapshot.");
      } finally {
        db.close();
      }
    }
    fs.writeFileSync(path.join(dest, "agent.config.env"), 'AGENT_PAUSED="true"\nSTORAGE_BACKEND="none"\n', { mode: 0o600, flag: "wx" });
    return { ...result, stage: "restored", directory: dest,
      message: "Restored a paused copy. Configure the new host and verify a trial before switching. The original host is unchanged." };
  } catch (error) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw error;
  }
}

export function migrateAgentCloudHost(
  opts: MigrateAgentCloudHostOptions,
): MigrateAgentCloudHostResult {
  const repoDir = path.resolve(opts.repoDir);
  const cfgPath = path.join(repoDir, "agent.config.env");
  const exPath = path.join(repoDir, "agent.config.env.example");
  const cfgMap = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : fs.existsSync(exPath)
      ? parseEnvFileContent(fs.readFileSync(exPath, "utf8"))
      : {};

  assertNotInEmergencyLockdown(`cloud host migration to "${opts.targetCloud}"`, cfgMap);

  const toCloud = normalizeCloudDeployTarget(opts.targetCloud);
  const priorTarget = (cfgMap.DEPLOY_TARGET ?? "").trim().toLowerCase();
  const fromCloud = priorTarget || estimateAgentInfraCost(repoDir).platform || "local";

  const targetFreeDefaults: Record<string, string> = {};
  if (toCloud === "gcp") {
    targetFreeDefaults.GCP_REGION =
      cfgMap.GCP_REGION && ["us-east1", "us-central1", "us-west1"].includes(cfgMap.GCP_REGION)
        ? cfgMap.GCP_REGION
        : "us-east1";
    targetFreeDefaults.GCE_MACHINE_TYPE = "e2-micro";
    targetFreeDefaults.GCE_DISK_SIZE_GB = "20";
  } else if (toCloud === "aws") {
    targetFreeDefaults.LIGHTSAIL_BUNDLE = "micro_3_0";
  } else if (toCloud === "azure") {
    targetFreeDefaults.AZURE_VM_SIZE = "Standard_B1s";
  }

  const failsafe = evaluateFreeTierFailsafe({
    repoDir,
    cloud: toCloud,
    allowPaidFlag: opts.allowPaid === true,
    envOverrides: targetFreeDefaults,
  });

  if (
    !failsafe.allowedToProceed ||
    (PAID_ONLY_CLOUD_TARGETS.has(toCloud) && opts.allowPaid !== true)
  ) {
    throw new BillingFailsafeBlockedError(failsafe);
  }

  const estimatedMonthlyUsd = failsafe.estimatedMonthlyUsd;
  if (opts.dryRun !== false) {
    return {
      ok: true, stage: "planned", fromCloud, toCloud, estimatedMonthlyUsd, dbBytes: 0, learnedRulesMigrated: 0,
      steps: ["Preview only. No files, schedules or cloud resources changed.",
        "To save a snapshot, set LIFTOFF_MIGRATION_PASSPHRASE and repeat with --prepare instead of --dry-run."],
    };
  }
  const passphrase = opts.encryptionPassphrase?.trim() || process.env.LIFTOFF_MIGRATION_PASSPHRASE?.trim();
  if (!passphrase) throw new Error("Set LIFTOFF_MIGRATION_PASSPHRASE and keep it for recovery before preparing a snapshot.");
  const dataDir = path.resolve(repoDir, cfgMap.AGENT_DATA_DIR?.trim() || ".agent-data");
  fs.mkdirSync(dataDir, { recursive: true });

  const dbPath = path.join(dataDir, "agent.db");
  let sqliteBuffer: Buffer | null = null;
  let learnedRules: LearnedRuleRecord[] = [];

  if (fs.existsSync(dbPath)) {
    const tempSnapshotPath = path.join(dataDir, `migration-snap-${process.pid}-${Date.now()}.db`);
    const db = new AgentDatabase(dbPath);
    try {
      const secretFindings = db.scanForSecrets();
      if (secretFindings.length > 0) {
        const detail = secretFindings.map((f) => `${f.kind} in ${f.context}`).join("; ");
        throw new Error(`Migration blocked by secret scanner: ${detail}`);
      }
      learnedRules = db.listLearnedRules(undefined, 500);
      db.compactSnapshot(tempSnapshotPath);
    } finally {
      db.close();
    }
    try {
      sqliteBuffer = fs.readFileSync(tempSnapshotPath);
    } finally {
      if (fs.existsSync(tempSnapshotPath)) {
        fs.unlinkSync(tempSnapshotPath);
      }
    }
  }

  const rubricPath = path.join(repoDir, "agent", "RUBRIC.md");
  const rubricMarkdown = fs.existsSync(rubricPath) ? fs.readFileSync(rubricPath, "utf8") : "";
  const rubricSecretFindings = scanForLeakedSecrets(rubricMarkdown, "migration:RUBRIC.md");
  if (rubricSecretFindings.length > 0) {
    throw new Error(
      `Migration blocked by secret scanner in RUBRIC.md: ${rubricSecretFindings.map((f) => f.kind).join(", ")}`,
    );
  }

  const dbBytes = sqliteBuffer ? sqliteBuffer.byteLength : 0;
  const bundlePayload: DecryptedMigrationBundle = {
    format: "liftoff.migration.bundle.v1",
    exportedAt: new Date().toISOString(),
    fromCloud,
    toCloud,
    rubricMarkdown,
    learnedRules,
    dbBytes,
    sqliteBase64: sqliteBuffer ? sqliteBuffer.toString("base64") : null,
  };

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const plaintextBuf = Buffer.from(JSON.stringify(bundlePayload), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const envelope = Buffer.concat([MIGRATION_MAGIC, salt, iv, authTag, ciphertext]);
  const encryptedBundlePath = path.join(dataDir, `migration-${toCloud}-${crypto.randomUUID()}.enc`);
  fs.writeFileSync(encryptedBundlePath, envelope, { mode: 0o600, flag: "wx" });
  inspectMigration(encryptedBundlePath, passphrase);
  return {
    ok: true, stage: "prepared", fromCloud, toCloud, estimatedMonthlyUsd,
    encryptedBundlePath, dbBytes, learnedRulesMigrated: learnedRules.length,
    steps: [`Saved and verified the snapshot in ${encryptedBundlePath}.`,
      "The original host and schedule are unchanged. Restore into a new folder with --restore FILE --dir NEW_FOLDER.",
      "Verify the new host before switching. Stop the old timer and confirm it stopped before enabling the new timer."],
  };
}
