import fs from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  connectorsConfigPath,
  type ConnectorsConfigFile,
  loadConnectorsConfig,
  saveConnectorsConfig,
} from "../agent/connectors.ts";
import { collectSignals, type RawSignalItem } from "../agent/collector.ts";
import { loadConfig, parseEnvFileContent } from "../config.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scrubSecrets } from "../security/redact.ts";
import { AgentDatabase } from "../storage/db.ts";
import { estimateAgentInfraCost } from "./cost.ts";
import { saveWizardSettings } from "./cloud-ops.ts";
import { resolvePackageRoot } from "./scaffolder.ts";
import { evaluateRecipeItem } from "./recipe-evaluation.ts";

export { evaluateRecipeItem };

export type StarterRecipeId =
  | "ad-spend-guard"
  | "call-lead-scorer"
  | "landing-page-qa"
  | "creative-search-audit"
  | "inbox-vip"
  | "lead-router"
  | "sla-watchdog"
  | "web-competitor"
  | "revenue-health"
  | "pr-incident-triage"
  | "portal-browser-ops"
  | "synter-cross-channel-ads";

export type StarterRecipeCategory = "marketing" | "revenue" | "ops";

export interface StarterRecipe {
  id: StarterRecipeId;
  category?: StarterRecipeCategory;
  title: string;
  tagline: string;
  plainEnglishWhatItDoes: string;
  defaultAgentName: string;
  scheduleInput: string;
  mode: "hybrid" | "team";
  uiEnabled: boolean;
  actionQueueEnabled: boolean;
  rubricMarkdown: string;
  connectors: ConnectorsConfigFile;
  sampleSignals: RawSignalItem[];
}

export interface PracticePreviewFinding {
  label: string;
  explanation: string;
  itemId: string;
  title: string;
  priority: "high" | "medium" | "low";
  actionRequired: boolean;
  owner: string;
  nextStep: string;
}

export interface PracticePreviewCard {
  agentName: string;
  recipeId?: StarterRecipeId;
  dataSource: "live_connectors" | "sample_preview" | "imported_file" | "not_configured" | "live_error" | "live_empty";
  scheduleSummary: string;
  monthlyInfraUsd: number;
  monthlyAiTokenUsd: number | null;
  itemsChecked: number;
  urgentCount: number;
  findings: PracticePreviewFinding[];
  digestPreviewText: string;
  plainEnglishSummary: string;
}

export const STARTER_RECIPES: readonly StarterRecipe[] = [
  {
    id: "ad-spend-guard",
    category: "marketing",
    title: "Ad Spend Pacing, CPA & ROAS Guard",
    tagline: "Find campaigns spending too quickly or paying more per acquisition.",
    plainEnglishWhatItDoes:
      "Check campaign metrics you supply every four hours for sudden cost increases, overspending or disapproved ads.",
    defaultAgentName: "Ad Spend & ROAS Guard",
    scheduleInput: "every 4 hours",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Paid Media Spend, CPA & ROAS Guard Rubric",
      "",
      "- Flag campaigns where CPA spiked >30% above 7-day baseline, daily spend is >25% over pace, or active ads were disapproved as `high` priority (`action_required = true`).",
      "- Route paid search anomalies to `@paid-search` and paid social anomalies to `@paid-social`.",
      "- Log steady on-target campaigns as `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "paid-media-metrics",
          type: "inbound-webhook",
          enabled: true,
          webhookSourceId: "ad-metrics",
        },
      ],
      notifications: [
        {
          id: "marketing-slack-alert",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "ads-101",
        title: "Google Ads Brand-Competitor campaign CPA spike +64% ($218 vs $133 target)",
        source: "google-ads",
        status: "pacing_alert",
        updatedAt: "2026-12-18T13:00:00Z",
        ownerHint: "@paid-search",
        evidence: [
          {
            id: "ev-ads-101",
            timestamp: "2026-12-18T13:00:00Z",
            author: "google-ads-sync",
            text: "Urgent CPA spike on broad-match ad group; spent $1,940 by 1pm EST with 2 disapproved sitelinks.",
          },
        ],
      },
      {
        id: "ads-102",
        title: "Meta Retargeting Q4 ad set dropped to 0 impressions after URL edit",
        source: "meta-ads",
        status: "delivery_stopped",
        updatedAt: "2026-12-18T13:05:00Z",
        ownerHint: "@paid-social",
        evidence: [
          {
            id: "ev-ads-102",
            timestamp: "2026-12-18T13:05:00Z",
            author: "meta-ads-sync",
            text: "Ad set delivery dropped 100% since 9:15am UTC after destination URL parameter update.",
          },
        ],
      },
      {
        id: "ads-103",
        title: "Google Ads Exact-Match Core campaign pacing on target (3.8x ROAS)",
        source: "google-ads",
        status: "healthy",
        updatedAt: "2026-12-18T13:00:00Z",
        evidence: [
          {
            id: "ev-ads-103",
            timestamp: "2026-12-18T13:00:00Z",
            author: "google-ads-sync",
            text: "Routine pacing check: 51% daily budget spent at $112 CPA.",
          },
        ],
      },
    ],
  },
  {
    id: "call-lead-scorer",
    category: "marketing",
    title: "Call Tracking & Lead Quality Scorer",
    tagline: "Find missed calls and leads that need a follow-up.",
    plainEnglishWhatItDoes:
      "Review call summaries or transcripts you supply every 30 minutes for pricing requests, missed bookings and follow-ups.",
    defaultAgentName: "Call & Lead Scorer",
    scheduleInput: "every 30 minutes",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Call Tracking & Lead Attribution Rubric",
      "",
      "- Flag qualified inbound calls >60s that went to voicemail, missed scheduling, or requested pricing as `high` priority (`action_required = true`).",
      "- Tag campaign UTM source and assign follow-up to `@intake-lead` or `@ae-inbound`.",
      "- Mark wrong numbers, vendor pitches, and repeat IVR hangups under 15s as `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "ctm-calls",
          type: "inbound-webhook",
          enabled: true,
          webhookSourceId: "ctm-calls",
        },
      ],
      notifications: [
        {
          id: "intake-slack-alert",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "ctm-201",
        title: "Missed 2m40s CTM call from Google Ads [multi-location quote] (unreturned)",
        source: "ctm",
        status: "missed_qualified",
        updatedAt: "2026-12-18T14:10:00Z",
        ownerHint: "@intake-lead",
        evidence: [
          {
            id: "ev-ctm-201",
            timestamp: "2026-12-18T14:10:00Z",
            author: "ctm-transcript",
            text: "Urgent buyer voicemail: VP of Ops asking for 12-clinic rollout quote this week (utm_campaign=search_high_intent).",
          },
        ],
      },
      {
        id: "ctm-202",
        title: "9s hangup from toll-free directory robo-dialer",
        source: "ctm",
        status: "spam",
        updatedAt: "2026-12-18T14:18:00Z",
        evidence: [
          {
            id: "ev-ctm-202",
            timestamp: "2026-12-18T14:18:00Z",
            author: "ctm-transcript",
            text: "Routine automated IVR disconnect; zero buyer intent.",
          },
        ],
      },
    ],
  },
  {
    id: "landing-page-qa",
    category: "marketing",
    title: "Landing Page, Form & Tag Monitor",
    tagline: "Watch for changes to page copy, forms and tracking tags.",
    plainEnglishWhatItDoes:
      "Compare the public HTML of a landing page every two hours. Check changes to visible text, forms and tracking tag markers. Browser behavior still needs a separate test.",
    defaultAgentName: "Paid Landing Page QA",
    scheduleInput: "every 2 hours",
    mode: "hybrid",
    uiEnabled: false,
    actionQueueEnabled: false,
    rubricMarkdown: [
      "# Paid Landing Page & Conversion QA Rubric",
      "",
      "- Flag a drop in the form count or the loss of a previously present GTM, GA4 or Meta marker for review. HTML alone cannot establish whether a form works or a conversion fired.",
      "- Ignore unchanged baseline pages (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "paid-lp-watch",
          type: "web-diff",
          enabled: false,
          urls: [],
          monitorLandingPage: true,
          onlyWhenChanged: true,
          emitOnFirstRun: true,
        },
      ],
      notifications: [
        {
          id: "lp-qa-slack",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "lp-301",
        title: "Page changed: /book-demo paid landing page missing GTM container after CMS publish",
        source: "web-diff",
        status: "changed",
        updatedAt: "2026-12-18T14:30:00Z",
        ownerHint: "@growth-eng",
        evidence: [
          {
            id: "ev-lp-301",
            timestamp: "2026-12-18T14:30:00Z",
            author: "https://acme.example/book-demo?utm_source=google",
            text: "Urgent tag regression: GTM-XXXX script and form submit CTA text disappeared while Search campaign is spending $420/hr.",
          },
        ],
      },
      {
        id: "lp-302",
        title: "[Baseline] /pricing landing page with form and tracking markers",
        source: "web-diff",
        status: "baseline",
        updatedAt: "2026-12-18T14:30:00Z",
        evidence: [
          {
            id: "ev-lp-302",
            timestamp: "2026-12-18T14:30:00Z",
            author: "https://acme.example/pricing",
            text: "Baseline clean: HTTP 200, SHA-256 unchanged.",
          },
        ],
      },
    ],
  },
  {
    id: "creative-search-audit",
    category: "marketing",
    title: "Search Term Waste & Creative Fatigue Digest",
    tagline: "Flags wasted Google Ads search queries for negative-keyword approval and fatiguing Meta/YouTube ads.",
    plainEnglishWhatItDoes:
      "Reviews search term reports and paid social creative metrics each weekday morning, staging non-converting search queries as Reply-to-Approve negative keywords and flagging creatives whose CTR dropped.",
    defaultAgentName: "Search & Creative Audit",
    scheduleInput: "weekdays at 8:30am",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Search Waste & Creative Fatigue Rubric",
      "",
      "- Flag search queries with >$150 spend and 0 conversions for negative-keyword staging (`high` priority, `action_required = true`).",
      "- Flag Meta/YouTube creatives where frequency >4.2 and CTR dropped >35% WoW (`high` priority, `action_required = true`).",
      "- Summarize top-performing hooks as `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "search-creative-feed",
          type: "inbound-webhook",
          enabled: true,
          webhookSourceId: "creative-audit",
        },
      ],
      notifications: [
        {
          id: "creative-slack-digest",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "cr-401",
        title: "Wasted search terms ($640 spend, 0 conv): 'free open source crm login' & 'jobs'",
        source: "google-ads",
        status: "waste_detected",
        updatedAt: "2026-12-18T13:15:00Z",
        ownerHint: "@paid-search",
        evidence: [
          {
            id: "ev-cr-401",
            timestamp: "2026-12-18T13:15:00Z",
            author: "search-terms-report",
            text: "Urgent negative-keyword candidate: 148 clicks on 'login' and 'careers' queries with $640 spend and 0 qualified leads.",
          },
        ],
      },
      {
        id: "cr-402",
        title: "Meta Video Hook #4 CTR dropped 41% WoW (frequency 4.8)",
        source: "meta-ads",
        status: "fatigued",
        updatedAt: "2026-12-18T13:18:00Z",
        ownerHint: "@creative-strategist",
        evidence: [
          {
            id: "ev-cr-402",
            timestamp: "2026-12-18T13:18:00Z",
            author: "meta-creative-report",
            text: "Thumbstop ratio dropped from 31% to 18%; rotate fresh founder-cut variation.",
          },
        ],
      },
      {
        id: "cr-403",
        title: "YouTube Testimonial Cut B holding 2.4% CTR at 4.1x ROAS",
        source: "google-ads",
        status: "scaling",
        updatedAt: "2026-12-18T13:20:00Z",
        evidence: [
          {
            id: "ev-cr-403",
            timestamp: "2026-12-18T13:20:00Z",
            author: "youtube-ads",
            text: "Routine winner check: steady conversion rate across 14 days.",
          },
        ],
      },
    ],
  },
  {
    id: "inbox-vip",
    title: "Morning Inbox & VIP Follow-Up",
    tagline: "Checks unread Gmail or Outlook threads each morning and sends a 5-bullet Slack or Teams brief.",
    plainEnglishWhatItDoes:
      "Wakes up every weekday at 8:00 AM, reads unread emails, skips newsletters, and sends you only the customer or teammate threads that need a reply.",
    defaultAgentName: "Morning VIP Inbox Brief",
    scheduleInput: "weekdays at 8:00am",
    mode: "hybrid",
    uiEnabled: false,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Morning VIP Inbox Rubric",
      "",
      "- Flag customer blockers, contract renewals, billing issues, and executive replies as `high` priority (`action_required = true`).",
      "- Summarize routine status updates as `low` priority (`action_required = false`).",
      "- Ignore marketing newsletters, cold outreach, and automated calendar receipts.",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "vip-gmail",
          type: "gmail",
          enabled: false,
          query: "is:unread -category:promotions",
          limit: 25,
        },
      ],
      notifications: [
        {
          id: "morning-slack-brief",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: false,
        },
      ],
    },
    sampleSignals: [
      {
        id: "mail-vip-101",
        title: "Renewal contract redlines from Northstar Ops (closes Friday)",
        source: "gmail",
        status: "unread",
        updatedAt: "2026-12-18T12:15:00Z",
        ownerHint: "@account-lead",
        evidence: [
          {
            id: "ev-mail-101",
            timestamp: "2026-12-18T12:15:00Z",
            author: "vp-ops@northstar.example",
            text: "Attached our final MSA redlines on section 4. Can we sign before Friday 5pm EST?",
          },
        ],
      },
      {
        id: "mail-vip-102",
        title: "Webhook retry spike reported by Acme integration engineer",
        source: "gmail",
        status: "unread",
        updatedAt: "2026-12-18T12:40:00Z",
        ownerHint: "@oncall",
        evidence: [
          {
            id: "ev-mail-102",
            timestamp: "2026-12-18T12:40:00Z",
            author: "dev@acme.example",
            text: "Seeing urgent 502 timeouts on /api/events since 7am UTC, blocking our morning sync.",
          },
        ],
      },
      {
        id: "mail-vip-103",
        title: "Monthly SaaS industry digest newsletter",
        source: "gmail",
        status: "unread",
        updatedAt: "2026-12-18T11:00:00Z",
        evidence: [
          {
            id: "ev-mail-103",
            timestamp: "2026-12-18T11:00:00Z",
            author: "digest@newsletter.example",
            text: "Top 10 product stories from this month. No reply needed.",
          },
        ],
      },
    ],
  },
  {
    id: "lead-router",
    title: "Inbound Webhook & CRM Router",
    tagline: "Scores incoming webhook, product, or CRM events every 30 minutes, assigns owners, and stages chat alerts.",
    plainEnglishWhatItDoes:
      "Catches new inbound events from any signed webhook, form, Stripe, or CRM, spots high-priority items, assigns an owner on your shared board, and drafts a Slack or Teams heads-up you can approve by replying.",
    defaultAgentName: "Inbound Webhook & CRM Router",
    scheduleInput: "every 30 minutes",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Inbound Webhook & CRM Routing Rubric",
      "",
      "- Mark accounts with 50+ seats or active enterprise intent as `high` priority (`action_required = true`).",
      "- Assign enterprise accounts to `@ae-enterprise` and mid-market accounts to `@ae-growth`.",
      "- Ignore disposable test signups and automated sandbox events.",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "inbound-events",
          type: "inbound-webhook",
          enabled: true,
          webhookSourceId: "events",
        },
        {
          id: "hubspot-deals",
          type: "hubspot",
          enabled: false,
          objectType: "deals",
          limit: 25,
        },
      ],
      notifications: [
        {
          id: "lead-slack-alert",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "evt-lead-201",
        title: "Vanguard Logistics (420 seats) requested multi-team rollout",
        source: "inbound-webhook:events",
        status: "received",
        updatedAt: "2026-12-18T13:10:00Z",
        ownerHint: "@ae-enterprise",
        evidence: [
          {
            id: "ev-evt-201",
            timestamp: "2026-12-18T13:10:00Z",
            author: "webhook:events",
            text: "Urgent rollout request from Head of Operations; uses PostgreSQL + SSO.",
          },
        ],
      },
      {
        id: "evt-lead-202",
        title: "Harbor Studio (85 seats) upgraded trial workspace",
        source: "inbound-webhook:events",
        status: "received",
        updatedAt: "2026-12-18T13:22:00Z",
        ownerHint: "@ae-growth",
        evidence: [
          {
            id: "ev-evt-202",
            timestamp: "2026-12-18T13:22:00Z",
            author: "webhook:events",
            text: "Operations Director reviewed security docs and enabled 12 seats.",
          },
        ],
      },
      {
        id: "evt-lead-203",
        title: "test-user-99@example.org sandbox signup",
        source: "inbound-webhook:events",
        status: "received",
        updatedAt: "2026-12-18T13:25:00Z",
        evidence: [
          {
            id: "ev-evt-203",
            timestamp: "2026-12-18T13:25:00Z",
            author: "webhook:events",
            text: "Disposable test email with 0 active usage.",
          },
        ],
      },
    ],
  },
  {
    id: "sla-watchdog",
    title: "Support Ticket SLA Watchdog",
    tagline: "Polls Zendesk or ServiceNow every 15 minutes and alerts Slack or Teams before SLAs breach.",
    plainEnglishWhatItDoes:
      "Checks open customer tickets every 15 minutes around the clock and pings your support channel when a ticket is waiting too long.",
    defaultAgentName: "Support SLA Watchdog",
    scheduleInput: "every 15 minutes",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: false,
    rubricMarkdown: [
      "# Support SLA Watchdog Rubric",
      "",
      "- Flag any unanswered customer ticket older than 45 minutes or mentioning outage/billing failure as `high` priority (`action_required = true`).",
      "- Keep resolved or waiting-on-customer threads at `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "zendesk-open",
          type: "zendesk",
          enabled: false,
          query: "type:ticket status<solved",
          limit: 30,
        },
      ],
      notifications: [
        {
          id: "sla-teams-alert",
          type: "teams-webhook",
          enabled: true,
          webhookEnvVar: "TEAMS_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "zd-301",
        title: "Ticket #4821: SSO login loop blocking 35 seats (52m waiting)",
        source: "zendesk",
        status: "open",
        updatedAt: "2026-12-18T14:00:00Z",
        ownerHint: "@support-tier2",
        evidence: [
          {
            id: "ev-zd-301",
            timestamp: "2026-12-18T14:00:00Z",
            author: "it-admin@meridian.example",
            text: "Urgent: SAML callback returns 403 for all new team members; 60-minute SLA breaches in 8 minutes.",
          },
        ],
      },
      {
        id: "zd-302",
        title: "Ticket #4824: Question about exporting CSV history",
        source: "zendesk",
        status: "pending",
        updatedAt: "2026-12-18T13:50:00Z",
        ownerHint: "@support-tier1",
        evidence: [
          {
            id: "ev-zd-302",
            timestamp: "2026-12-18T13:50:00Z",
            author: "analyst@brightwave.example",
            text: "Already sent documentation link; waiting on customer confirmation.",
          },
        ],
      },
    ],
  },
  {
    id: "web-competitor",
    title: "Website & Competitor Change Monitor",
    tagline: "Zero-API web page watcher that hashes public URLs and alerts you only when pricing or copy changes.",
    plainEnglishWhatItDoes:
      "Visits any public web pages you list (competitor pricing, changelogs, vendor status pages, job boards) every morning with zero API keys needed and tells you what changed.",
    defaultAgentName: "Website & Pricing Watcher",
    scheduleInput: "every day at 7:30am",
    mode: "hybrid",
    uiEnabled: false,
    actionQueueEnabled: false,
    rubricMarkdown: [
      "# Website & Competitor Change Rubric",
      "",
      "- Flag pricing tier changes, new enterprise features, security advisories, or outage notices as `high` priority (`action_required = true`).",
      "- Treat minor footer copyright or typo edits as `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "watched-pages",
          type: "web-diff",
          enabled: false,
          urls: ["https://example.com"],
          onlyWhenChanged: true,
          emitOnFirstRun: true,
        },
      ],
      notifications: [
        {
          id: "web-diff-slack",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "web-pricing-401",
        title: "Page changed: Competitor Cloud Pricing",
        source: "web-diff:watched-pages",
        status: "changed",
        updatedAt: "2026-12-18T12:00:00Z",
        ownerHint: "@pmm",
        evidence: [
          {
            id: "ev-web-401",
            timestamp: "2026-12-18T12:00:00Z",
            author: "competitor.example",
            text: "Added (1): + Team plan $49/seat with SOC2\nRemoved (1): - Team plan $39/seat",
          },
        ],
      },
      {
        id: "web-changelog-402",
        title: "[Baseline] Watching Vendor Status Page",
        source: "web-diff:watched-pages",
        status: "baseline",
        updatedAt: "2026-12-18T12:00:00Z",
        evidence: [
          {
            id: "ev-web-402",
            timestamp: "2026-12-18T12:00:00Z",
            author: "status.example",
            text: "All systems operational. Initial snapshot recorded.",
          },
        ],
      },
    ],
  },
  {
    id: "revenue-health",
    title: "Weekly Revenue & Account Risk Radar",
    tagline: "Joins read-only Postgres usage metrics with HubSpot renewals on one shared team board.",
    plainEnglishWhatItDoes:
      "Reads account activity from your database without write access, flags accounts whose usage dropped before renewal, and gives your team one shared page to add notes.",
    defaultAgentName: "Account Retention & Revenue Radar",
    scheduleInput: "weekdays at 7:30am",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Account Retention & Revenue Health Rubric",
      "",
      "- Flag accounts renewing within 45 days whose weekly active usage dropped >25% as `high` priority (`action_required = true`).",
      "- Incorporate CSM context notes saved in the shared `/team` workspace before escalating.",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "warehouse-accounts",
          type: "sql-poll",
          enabled: false,
          engine: "postgres",
          connectionEnvVar: "POSTGRES_READONLY_URL",
          query: "SELECT id, title, summary, owner FROM account_health_view LIMIT 50",
        },
      ],
      notifications: [],
    },
    sampleSignals: [
      {
        id: "acct-501",
        title: "Cobalt Health ($72k ARR, renews in 28d): active seats down 42%",
        source: "sql:postgres:warehouse-accounts",
        status: "at-risk",
        updatedAt: "2026-12-18T11:30:00Z",
        ownerHint: "@csm-maya",
        evidence: [
          {
            id: "ev-acct-501",
            timestamp: "2026-12-18T11:30:00Z",
            author: "sql:postgres",
            text: "Urgent renewal risk: weekly active seats dropped from 38 to 22 after champion changed roles.",
          },
        ],
      },
      {
        id: "acct-502",
        title: "Summit Freight ($48k ARR, renews in 90d): seat utilization at 96%",
        source: "sql:postgres:warehouse-accounts",
        status: "healthy",
        updatedAt: "2026-12-18T11:30:00Z",
        ownerHint: "@csm-alex",
        evidence: [
          {
            id: "ev-acct-502",
            timestamp: "2026-12-18T11:30:00Z",
            author: "sql:postgres",
            text: "Healthy usage growth (+14% WoW); expansion candidate next quarter.",
          },
        ],
      },
    ],
  },
  {
    id: "pr-incident-triage",
    title: "Engineering PR & Incident Triage",
    tagline: "Multi-agent Orchestrator + Reviewer checking GitHub PRs and Linear/Jira blockers each morning.",
    plainEnglishWhatItDoes:
      "Reviews open pull requests and issue queues every weekday morning, separates blocked releases from routine PRs, and updates a shared engineering triage desk.",
    defaultAgentName: "Engineering PR & Incident Desk",
    scheduleInput: "weekdays at 8:30am",
    mode: "team",
    uiEnabled: true,
    actionQueueEnabled: false,
    rubricMarkdown: [
      "# Engineering PR & Incident Triage Rubric",
      "",
      "- Flag failing release PRs, regressions, and unowned P0/P1 issues waiting >24h as `high` priority (`action_required = true`).",
      "- Keep draft PRs and green dependency bumps at `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "github-prs",
          type: "github",
          enabled: false,
          repo: "owner/repo",
          state: "open",
          limit: 25,
        },
      ],
      notifications: [],
    },
    sampleSignals: [
      {
        id: "pr-601",
        title: "PR #418: Fix Stripe webhook idempotency lock (waiting 31h on review)",
        source: "github",
        status: "open",
        updatedAt: "2026-12-18T10:00:00Z",
        ownerHint: "@alex",
        evidence: [
          {
            id: "ev-pr-601",
            timestamp: "2026-12-18T10:00:00Z",
            author: "github",
            text: "Urgent hotfix for duplicate retry handling; CI checks green, needs 1 reviewer before deploy.",
          },
        ],
      },
      {
        id: "pr-602",
        title: "PR #421: Bump docs devDependencies",
        source: "github",
        status: "open",
        updatedAt: "2026-12-18T09:15:00Z",
        evidence: [
          {
            id: "ev-pr-602",
            timestamp: "2026-12-18T09:15:00Z",
            author: "dependabot",
            text: "Routine patch version bump; all checks passing.",
          },
        ],
      },
    ],
  },
  {
    id: "portal-browser-ops",
    category: "ops",
    title: "Portal & No-API Browser Agent",
    tagline:
      "Inspects legacy ad networks, call-tracking portals, and vendor billing dashboards in a read-only headless browser.",
    plainEnglishWhatItDoes:
      "Opens web portals that have no API inside an isolated read-only Xvfb and Chromium sandbox, extracts spend, invoice, or lead tables into SQLite, and stages any form submission or spend change for Reply-to-Approve.",
    defaultAgentName: "Portal Browser Agent",
    scheduleInput: "weekdays at 7:00am",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Portal & No-API Browser Agent Rubric",
      "",
      "- Flag unexpected invoice spikes (>20% over baseline), overdue vendor balances, stalled CSV exports, or paused portal campaigns as `high` priority (`action_required = true`).",
      "- Never submit forms or modify spend directly in the browser; stage recommended portal actions in `/actions` for human approval.",
      "- Log settled statements and unchanged portal tables as `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      sources: [
        {
          id: "legacy-vendor-portal",
          type: "computer-use",
          enabled: false,
          portalUrl: "https://example.com",
          goal: "Extract open invoice balances, campaign spend rows, and portal alert banners without submitting forms.",
          visionEngine: "qwen2.5-vl:3b",
          maxSteps: 6,
        },
      ],
      notifications: [
        {
          id: "ops-portal-slack",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "portal-301",
        title: "Regional Display Portal invoice #INV-9042 spike +38% ($4,820 vs $3,490 contract)",
        source: "computer-use",
        status: "changed",
        updatedAt: "2026-12-18T12:00:00Z",
        ownerHint: "@finops",
        evidence: [
          {
            id: "ev-portal-301",
            timestamp: "2026-12-18T12:00:00Z",
            author: "xvfb-chromium-observer",
            text: "Urgent billing spike extracted from read-only portal table; staged spend cap review in /actions.",
          },
        ],
      },
      {
        id: "portal-302",
        title: "Carrier Telecom Portal December statement settled ($1,120 baseline)",
        source: "computer-use",
        status: "routine",
        updatedAt: "2026-12-18T12:02:00Z",
        ownerHint: "none",
        evidence: [
          {
            id: "ev-portal-302",
            timestamp: "2026-12-18T12:02:00Z",
            author: "xvfb-chromium-observer",
            text: "Routine monthly statement matches baseline contract rate; no portal changes.",
          },
        ],
      },
    ],
  },
  {
    id: "synter-cross-channel-ads",
    category: "marketing",
    title: "Synter Cross-Channel Ad Ops",
    tagline:
      "Audits 43+ ad platforms via Synter MCP (Google, Meta, LinkedIn, TikTok, Reddit, Amazon DSP) and stages draft-first budget shifts.",
    plainEnglishWhatItDoes:
      "Connects Synter's $0 read-only MCP across Google Ads, Meta, LinkedIn, TikTok, Reddit, X, and Microsoft Ads, spots cross-channel marginal CAC drift and Shapley attribution gaps, and stages draft-first budget reallocations in Slack for 1-reply approval.",
    defaultAgentName: "Synter Cross-Channel Ad Ops",
    scheduleInput: "every 4 hours",
    mode: "hybrid",
    uiEnabled: true,
    actionQueueEnabled: true,
    rubricMarkdown: [
      "# Synter Cross-Channel Ad Ops & Attribution Rubric",
      "",
      "- Flag ad networks or campaigns where marginal CAC exceeds target by >25% or Shapley/Markov attribution diverges from platform-reported ROAS as `high` priority (`action_required = true`).",
      "- Stage all cross-network budget reallocations, campaign clones, and negative-keyword updates in Draft/Paused status for human Reply-to-Approve.",
      "- Log steady multi-channel campaigns within marginal CAC guardrails as `low` priority (`action_required = false`).",
    ].join("\n"),
    connectors: {
      useSampleSignalsWhenEmpty: false,
      mcpServers: ["synter"],
      sources: [
        {
          id: "synter-ad-ops-feed",
          type: "inbound-webhook",
          enabled: true,
          webhookSourceId: "synter-ads",
        },
      ],
      notifications: [
        {
          id: "synter-slack-approval",
          type: "slack-webhook",
          enabled: true,
          webhookEnvVar: "SLACK_WEBHOOK_URL",
          onlyWhenActionRequired: true,
        },
      ],
    },
    sampleSignals: [
      {
        id: "syn-501",
        title: "LinkedIn Retargeting marginal CAC $412 (+48% vs target); Reddit & Exact Search at $138 CAC",
        source: "synter",
        status: "reallocation_staged",
        updatedAt: "2026-12-20T14:00:00Z",
        ownerHint: "@paid-media",
        evidence: [
          {
            id: "ev-syn-501",
            timestamp: "2026-12-20T14:00:00Z",
            author: "synter-mcp-attribution",
            text: "Urgent cross-channel CAC spike on LinkedIn; staged draft $350/day shift to Reddit high-intent and Microsoft Exact Search.",
          },
        ],
      },
      {
        id: "syn-502",
        title: "TikTok & Meta Shapley attribution aligned (3.6x blended ROAS across 14d window)",
        source: "synter",
        status: "healthy",
        updatedAt: "2026-12-20T14:05:00Z",
        ownerHint: "none",
        evidence: [
          {
            id: "ev-syn-502",
            timestamp: "2026-12-20T14:05:00Z",
            author: "synter-mcp-attribution",
            text: "Routine multi-touch check: CAPI events and GTM Synter pixel firing cleanly with 0% double-count drift.",
          },
        ],
      },
    ],
  },
];

export function getStarterRecipe(idRaw: string): StarterRecipe {
  const clean = idRaw.trim().toLowerCase();
  const found = STARTER_RECIPES.find((r) => r.id === clean);
  if (!found) {
    throw new Error(
      `Unknown starter recipe "${idRaw}". Available recipes: ${STARTER_RECIPES.map((r) => r.id).join(", ")}.`,
    );
  }
  return found;
}

export function getRecipeSourceGuide(recipeId: string): string | undefined {
  if (recipeId === "landing-page-qa") {
    return "Use a public HTTPS page without query parameters. LiftOff compares page text, form counts and GTM, GA4 and Meta markers in the HTML. It cannot confirm a form submission or pixel event.";
  }
  if (recipeId !== "ad-spend-guard" && recipeId !== "call-lead-scorer") return undefined;
  const ads = recipeId === "ad-spend-guard";
  const fields = ads
    ? 'campaign name, spend and budget for the same period and currency. Use three spreadsheet columns or put "spent 1250 budget 1000" in the description or summary'
    : "a name and a redacted note with the call outcome or follow-up request";
  return `Supply ${fields}. Use a local table or an HTTPS feed returning a JSON array with id, title and description. For private feeds, store the bearer token as LIFTOFF_FEED_TOKEN and enable feed authentication. Alternatively, sign JSON records with id, title and summary using INBOUND_WEBHOOK_SECRET and post to /api/webhooks/inbound/${ads ? "ad-metrics" : "ctm-calls"}.`;
}

export function recipeNeedsReplacement(repoDir: string): boolean {
  const cfg = path.join(repoDir, "agent.config.env");
  const template = path.join(resolvePackageRoot(), "agent.config.env.example");
  if (fs.existsSync(cfg) && (!fs.existsSync(template) || !fs.readFileSync(cfg).equals(fs.readFileSync(template)))) {
    return true;
  }
  const connectors = connectorsConfigPath(repoDir);
  if (fs.existsSync(connectors)) {
    try {
      const file = JSON.parse(fs.readFileSync(connectors, "utf8")) as ConnectorsConfigFile;
      if (Object.keys(file).some((key) => !["useSampleSignalsWhenEmpty", "sources", "notifications", "mcpServers"].includes(key)) ||
          [file.sources, file.notifications, file.mcpServers ?? []].some((list) => !Array.isArray(list) || list.length > 0)) {
        return true;
      }
    } catch {
      return true;
    }
  }
  // The package itself can be the editable workspace, so compare with the shipped starter content.
  for (const [name, digest] of Object.entries({
    "RUBRIC.md": "9b692532d88552ee759834dc5d16fdf00a34def6966f4c81f88ef72d9323bbb1",
    "sample-signals.json": "cc6246c67bc7bba8b29c143acec28e1d5153394c5fd414957fd77f3fdfb23edf",
  })) {
    const file = path.join(repoDir, "agent", name);
    if (fs.existsSync(file) && createHash("sha256").update(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex") !== digest) {
      return true;
    }
  }
  return fs.existsSync(path.join(repoDir, ".agent-data", "imported-signals.json"));
}

export interface ApplyStarterRecipeOptions {
  customAgentName?: string;
  scheduleInput?: string;
  timezone?: string;
  sourceUrl?: string;
  sourceAuth?: boolean;
  sourceFile?: string;
  googleSheets?: import("../agent/google-sheets.ts").GoogleSheetsSource;
  accountSource?: import("../agent/business-accounts.ts").BusinessSource;
  replace?: boolean;
}

function configuredRecipe(recipe: StarterRecipe, opts: ApplyStarterRecipeOptions): StarterRecipe {
  const configured = structuredClone(recipe);
  if (opts.scheduleInput) configured.scheduleInput = opts.scheduleInput;
  const isPage = recipe.id === "landing-page-qa";
  const isFeed = recipe.id === "ad-spend-guard" || recipe.id === "call-lead-scorer";
  const url = opts.sourceUrl?.trim();
  if (opts.sourceAuth && (!isFeed || !url)) {
    throw new Error("Feed authentication requires an HTTPS campaign or call feed.");
  }
  if (opts.sourceFile) {
    if (!isFeed || url || opts.sourceFile !== ".agent-data/imported-signals.json") {
      throw new Error("Choose a single local import for an ad spend or call scoring recipe.");
    }
    configured.connectors.sources = [];
  }
  if (opts.googleSheets) {
    if (!isFeed || url || opts.sourceFile || opts.googleSheets.recipeId !== recipe.id) {
      throw new Error("Choose only one Google Sheet for a matching campaign or call recipe.");
    }
    configured.connectors.sources = [opts.googleSheets];
  }
  if (opts.accountSource) {
    const expected = opts.accountSource.type === "meta-spend" ? "ad-spend-guard" : "call-lead-scorer";
    if (recipe.id !== expected || opts.googleSheets || opts.sourceFile || url) {
      throw new Error("Choose a single account that matches your task.");
    }
    configured.connectors.sources = [opts.accountSource];
  }
  if (!url) return configured;
  const source = configured.connectors.sources[0];
  if ((!isFeed && !isPage) || !source) {
    throw new Error("Choose a guided campaign, call or landing page recipe to use a URL.");
  }
  let validated: URL;
  try {
    validated = assertSafeExternalUrl(url, { blockLoopback: true, allowPrivateNetworks: false });
    if (validated.protocol !== "https:" || /[?#]/.test(url) || scrubSecrets(url) !== url) {
      throw new Error();
    }
  } catch {
    throw new Error("Enter a public HTTPS URL without credentials, secrets, query parameters or a fragment.");
  }
  if (source.type === "web-diff") {
    source.enabled = true;
    source.urls = [validated.href];
  } else {
    configured.connectors.sources = [{
      type: "http-json",
      id: source.id,
      enabled: true,
      requireSignalRows: true,
      url: validated.href,
      authEnvVar: opts.sourceAuth ? "LIFTOFF_FEED_TOKEN" : undefined,
    }];
  }
  return configured;
}

export function applyStarterRecipe(
  repoDir: string,
  recipeIdRaw: string,
  opts: ApplyStarterRecipeOptions = {},
): {
  recipe: StarterRecipe;
  configPath: string;
  connectorsPath: string;
  sampleSignalsPath: string;
  scheduleSummary: string;
} {
  const recipe = configuredRecipe(getStarterRecipe(recipeIdRaw), opts);
  if (!opts.replace && recipeNeedsReplacement(repoDir)) {
    throw new Error("This folder already contains agent settings or data. Use a new folder, or back up your work and confirm replacement of the schedule, rules and connectors with --replace.");
  }
  const cfgPath = path.join(repoDir, "agent.config.env");
  const existing = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};

  const saved = saveWizardSettings(repoDir, {
    agentName: opts?.customAgentName?.trim() || recipe.defaultAgentName,
    cli: (existing.AGENT_CLI as "claude" | "codex" | "gemini" | "ollama" | "mock") || "claude",
    fallbackChain: existing.AGENT_FALLBACK_CLIS ?? "",
    quotaPolicy: existing.AGENT_QUOTA_POLICY === "pause" ? "pause" : "automatic",
    mode: recipe.mode,
    selfImproveMode:
      (existing.AGENT_SELF_IMPROVE_MODE as "off" | "propose" | "autonomous") || "propose",
    scheduleInput: recipe.scheduleInput,
    timezone: opts?.timezone ?? existing.AGENT_TIMEZONE ?? "America/New_York",
    uiEnabled: recipe.uiEnabled,
    adminEmails: existing.UI_ADMIN_EMAILS ?? "",
    gcpProjectId: existing.GCP_PROJECT_ID,
    rubricContent: recipe.rubricMarkdown,
  });

  const rawAfter = fs.readFileSync(saved.configPath, "utf8");
  const extraLines: Record<string, string> = {
    AGENT_SIGNALS_FILE: opts.sourceFile ?? "",
    ACTION_QUEUE_ENABLED: recipe.actionQueueEnabled ? "true" : "false",
    ACTIVE_RECIPE_ID: recipe.id,
  };
  if (opts.replace && (existing.ACTIVE_BLUEPRINT_ID || fs.existsSync(path.join(repoDir, "agent", "blueprint.manifest.json")))) {
    extraLines.ACTIVE_BLUEPRINT_ID = "";
  }
  let updatedCfg = rawAfter;
  for (const [k, v] of Object.entries(extraLines)) {
    const re = new RegExp(`^\\s*(?:export\\s+)?${k}\\s*=.*$`, "gm");
    updatedCfg = `${updatedCfg.replace(re, "").trimEnd()}\n${k}="${v}"\n`;
  }
  fs.writeFileSync(saved.configPath, updatedCfg, "utf8");

  const connectorsPath = saveConnectorsConfig(repoDir, structuredClone(recipe.connectors));
  const agentDir = path.join(repoDir, "agent");
  fs.mkdirSync(agentDir, { recursive: true });
  const sampleSignalsPath = path.join(agentDir, "sample-signals.json");
  fs.writeFileSync(sampleSignalsPath, JSON.stringify(recipe.sampleSignals, null, 2) + "\n", "utf8");

  return {
    recipe,
    configPath: saved.configPath,
    connectorsPath,
    sampleSignalsPath,
    scheduleSummary: saved.scheduleSummary,
  };
}

export async function runPracticePreview(opts: {
  repoDir: string;
  recipeId?: string;
  maxItems?: number;
  skipLiveFetch?: boolean;
}): Promise<PracticePreviewCard> {
  const cfgPath = path.join(opts.repoDir, "agent.config.env");
  const rawEnv = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const recipeId = opts.recipeId?.trim() || rawEnv.ACTIVE_RECIPE_ID;
  const recipe = recipeId ? getStarterRecipe(recipeId) : undefined;
  const guided = Boolean(getRecipeSourceGuide(recipe?.id ?? ""));
  const maxItems = Math.max(1, Math.min(100, opts.maxItems ?? (guided ? 100 : 3)));
  const demo = opts.skipLiveFetch === true;
  const cost = estimateAgentInfraCost(opts.repoDir);
  const agentName = (demo ? recipe?.defaultAgentName : rawEnv.AGENT_NAME) || recipe?.defaultAgentName || cost.name;
  const activeRecipe = !opts.recipeId || recipe?.id === rawEnv.ACTIVE_RECIPE_ID;
  const scheduleSummary = (activeRecipe && rawEnv.AGENT_SCHEDULE) || recipe?.scheduleInput || "unscheduled";

  function card(
    dataSource: PracticePreviewCard["dataSource"],
    message: string,
    items: RawSignalItem[] = [],
  ): PracticePreviewCard {
    const priority = { high: 0, medium: 1, low: 2 };
    const findings = items.slice(0, maxItems)
      .map((item) => evaluateRecipeItem(recipe?.id, item))
      .sort((a, b) => priority[a.priority] - priority[b.priority]);
    const urgent = findings.filter((item) => item.actionRequired);
    const details = findings.length
      ? ` Local checks flagged ${urgent.length} of ${findings.length} records for review. No AI evaluation ran.` +
        (items.length > findings.length ? ` Checked only the first ${findings.length} of ${items.length} records.` : "")
      : "";
    return {
      agentName,
      recipeId: recipe?.id,
      dataSource,
      scheduleSummary,
      monthlyInfraUsd: cost.standaloneMonthlyUsd,
      monthlyAiTokenUsd: null,
      itemsChecked: findings.length,
      urgentCount: urgent.length,
      findings,
      digestPreviewText: [
        findings.length ? `${dataSource === "sample_preview" ? "Sample" : "Preview"} · ${agentName}` : message,
        ...findings.map((item) => `- [${item.label}] ${item.title} · ${item.explanation} ${item.nextStep}`),
      ].join("\n"),
      plainEnglishSummary: message + details,
    };
  }

  if (demo) {
    const samplePath = path.join(opts.repoDir, "agent", "sample-signals.json");
    const examples = recipe?.sampleSignals ?? (fs.existsSync(samplePath)
      ? JSON.parse(fs.readFileSync(samplePath, "utf8")) as RawSignalItem[]
      : []);
    return card("sample_preview", "Sample preview only. No connected data was read.", examples);
  }
  if (opts.recipeId && recipe && recipe.id !== rawEnv.ACTIVE_RECIPE_ID) {
    return card("not_configured", `This recipe is not active here. Use liftoff preview ${recipe.id} --sample to see examples.`);
  }

  const config = loadConfig({
    ...rawEnv,
    AGENT_REPO_DIR: opts.repoDir,
    AGENT_DATA_DIR: rawEnv.AGENT_DATA_DIR || path.join(opts.repoDir, ".agent-data"),
  });
  const enabled = loadConnectorsConfig(opts.repoDir).sources.filter((source) => source.enabled !== false);
  if (!config.signalsFile) {
    if (!enabled.length || enabled.some((source) => source.type === "web-diff" &&
        (!source.urls.length || source.urls.some((url) => /^https?:\/\/example\.com\/?$/i.test(url.trim()))))) {
      return card("not_configured", getRecipeSourceGuide(recipe?.id ?? "") ?? "Connect a data source, then check again.");
    }
    if (enabled.some((source) => source.type === "computer-use")) {
      return card("live_error", "A read-only preview cannot run browser automation. Use a dedicated test workspace.");
    }
  }

  // Preview reads must never advance the scheduled run's cursors.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-preview-"));
  try {
    const tempDb = new AgentDatabase(path.join(tmpDir, "preview.db"));
    try {
      const records = await collectSignals(config, tempDb);
      if (config.signalsFile) {
        if (!records.length) return card("live_empty", "The input file has no records. Import a table with data rows.");
        if (path.resolve(config.repoDir, config.signalsFile) === path.join(config.repoDir, "agent", "sample-signals.json")) {
          return card("sample_preview", "This file contains sample records.", records);
        }
        return card("imported_file", "Imported file snapshot. Import a new file to refresh these records.", records);
      }
      if (!records.length) {
        if (enabled.every((source) => source.type === "inbound-webhook" || source.type === "clay")) {
          return card("live_empty", "No signed records found. Check the signing secret and send a record from your source.");
        }
        return card("live_empty", "The source returned no records. Check the date range and filters.");
      }
      return card("live_connectors", "Read records from your configured sources.", records);
    } catch {
      return card("live_error", config.signalsFile
        ? "Could not read the input file. Check its location and format or import it again."
        : "Could not read your source. Check the URL, credentials, access permissions and data format, then retry.");
    } finally {
      tempDb.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
