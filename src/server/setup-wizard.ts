import { renderOffboard, type Review } from "./offboard.ts";
import fs from "node:fs";
import path from "node:path";
import { loadConnectorsConfig } from "../agent/connectors.ts";
import { escapeHtml } from "../agent/report.ts";
import { parseEnvFileContent } from "../config.ts";
import { readBlueprintManifest } from "../onboarding/blueprints.ts";
import { configuredGcpProject, slugifyAgentName, type PreflightReport } from "../onboarding/cloud-ops.ts";
import { estimateAgentInfraCost } from "../onboarding/cost.ts";
import { isSpreadsheetRecipe } from "../onboarding/guided-table.ts";
import { inspectAllOAuthProviders } from "../onboarding/oauth-connect.ts";
import {
  getRecipeSourceGuide,
  recipeNeedsReplacement,
  type PracticePreviewCard,
  STARTER_RECIPES,
} from "../onboarding/recipes.ts";
import { SCHEDULE_PRESETS } from "../onboarding/schedule.ts";
import { previewSchedule, previewTimer, savedScheduleWarning, type RunAccess } from "../onboarding/run-review.ts";
import { detectCustomArtifact } from "./artifact-host.ts";
import type { LocalCheckStatus } from "../onboarding/local-checks.ts";
import { renderCheckCenter, renderFindings, renderPendingDeliveries, type PendingDelivery } from "./check-center.ts";
import { renderSheetsSetup } from "./sheets-setup.ts";
import { renderAccountChoice } from "./business-setup.ts";

const COMMON_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Tokyo",
  "Australia/Sydney",
];

function statusBadge(ok: boolean, yesLabel: string, noLabel: string): string {
  const cls = ok ? "badge badge-ok" : "badge badge-warn";
  const prefix = ok ? "Ready: " : "Check: ";
  return `<span class="${cls}">${escapeHtml(prefix + (ok ? yesLabel : noLabel))}</span>`;
}

function renderImportedPlan(repoDir: string, cfg: Record<string, string>): string {
  if (!cfg.ACTIVE_BLUEPRINT_ID) return "";
  try {
    const { blueprintId, agents } = readBlueprintManifest(repoDir);
    const [primary, ...planned] = agents;
    if (blueprintId !== cfg.ACTIVE_BLUEPRINT_ID || !primary || slugifyAgentName(primary.slug) !== cfg.AGENT_SLUG) return "";
    const remaining = planned.map(agent => typeof agent.title === "string" ? agent.title : agent.slug);
    return `<p>One agent is set up on this computer. Hosting requires a separate step.</p>
      ${remaining.length ? `<p><strong>Planned for later</strong> · ${escapeHtml(remaining.join(", "))}</p>` : ""}`;
  } catch {
    return "<p>Cannot read the saved team plan. Check the blueprint manifest in this folder.</p>";
  }
}

function renderSourceChoices(repoDir: string, recipeId: string, replace: boolean, currentSheet: boolean): string {
  const guide = getRecipeSourceGuide(recipeId);
  const form = (body: string, label: string, refresh = false) => `
    <form method="POST" action="/setup/apply-recipe" data-busy-label="Checking source...">
      <input type="hidden" name="recipe_id" value="${escapeHtml(recipeId)}" />
      ${body}
      ${refresh ? '<input type="hidden" name="refresh" value="yes" />' : ""}
      ${replace ? `<label class="consent"><input type="checkbox" name="replace" value="yes" required />
        ${refresh ? "Replace only the saved rows. Keep my schedule, rules and connections." :
          "Replace this agent's schedule, rules, connections and any spreadsheet used by this recipe. Save a copy of your work first."}</label>` : ""}
      <button type="submit" class="btn btn-primary">${label}</button>
    </form>`;
  if (!guide) return form("<p>After saving, connect your own data in Advanced setup.</p>", "Save template");
  const page = recipeId === "landing-page-qa";
  const url = form(`
    <div class="field">
      <label for="source-url">${page ? "Public landing page address" : "HTTPS address of your data feed"}</label>
      <input id="source-url" type="url" name="source_url" required pattern="https://.+" aria-describedby="source-guide" />
      <p id="source-guide">${escapeHtml(guide)}</p>
      ${page ? "" : `<label class="consent"><input type="checkbox" name="source_auth" value="yes" /> Use the feed token saved in the vault</label>`}
    </div>`, page ? "Save and check this page" : "Save and check feed");
  if (page) return url;
  const spend = recipeId === "ad-spend-guard";
  const columns = spend
    ? "campaign name, spend and budget for the same period and currency"
    : "lead reference and a brief call summary";
  return `
    ${form(`<div class="field">
      <label for="sheet-rows">Paste ${spend ? "three" : "two"} spreadsheet columns</label>
      <p id="sheet-help">Copy up to 100 rows of ${columns}. Skip headings and personal details. Keep each entry on one line. LiftOff saves a snapshot on this computer. Paste again to refresh it.</p>
      <textarea id="sheet-rows" name="rows" maxlength="20000" aria-describedby="sheet-help" required></textarea>
      <p>Local checks use rules. A separate AI run can send these rows to your chosen model.</p>
    </div>`, "Save and check rows", currentSheet)}
    ${renderAccountChoice(recipeId, replace)}
    ${renderSheetsSetup(repoDir, recipeId, replace)}
    <details><summary>Connect an automatic feed instead</summary>
      ${url}
      ${form("<p>If your team already sends signed events, choose the webhook option and connect the sender after saving.</p>", "Use a signed webhook")}
    </details>`;
}

export function renderSetupWizardPage(opts: {
  repoDir: string;
  preflight: PreflightReport;
  access: RunAccess;
  previewCard?: PracticePreviewCard;
  checks?: LocalCheckStatus;
  offboard?: Review;
  canOffboard?: boolean;
  trial?: { key: string; stage: string; name: string; provider: string; explanation?: string };
  pending?: PendingDelivery[] | null;
  flashMessage?: string;
  errorMessage?: string;
}): string {
  const { repoDir, preflight, previewCard, flashMessage, errorMessage, access } = opts;

  const configPath = path.join(repoDir, "agent.config.env");
  const templatePath = path.join(repoDir, "agent.config.env.example");
  const configured = fs.existsSync(configPath);
  const rawConfig = configured
    ? fs.readFileSync(configPath, "utf8")
    : fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, "utf8")
      : "";
  const cfg = parseEnvFileContent(rawConfig);

  const rubricPath = path.join(repoDir, "agent", "RUBRIC.md");
  const rubricText = fs.existsSync(rubricPath) ? fs.readFileSync(rubricPath, "utf8") : "";
  const connCfg = loadConnectorsConfig(repoDir);
  const oauthStatuses = inspectAllOAuthProviders(repoDir).filter((s) =>
    ["slack", "teams", "gmail", "outlook"].includes(s.provider),
  );
  const customArtifact = detectCustomArtifact(repoDir);
  const costPreview = estimateAgentInfraCost(repoDir);
  const activeConnectorBadges = [
    ...connCfg.sources.filter(s => s.enabled !== false).map((s) => `${s.type} (${s.id})`),
    ...connCfg.notifications.filter(n => n.enabled !== false).map((n) => `notify:${n.type}`),
    ...(connCfg.mcpServers ?? []).map((m) => `mcp:${m}`),
  ];

  const currentName = cfg.AGENT_NAME || "My Autonomous Agent";
  const currentCli =
    cfg.AGENT_CLI ||
    (preflight.claudeAuthenticated
      ? "claude"
      : preflight.codexAuthenticated
        ? "codex"
        : preflight.geminiAuthenticated
          ? "gemini"
          : "mock");
  const currentMode = cfg.AGENT_MODE || "hybrid";
  const currentSelfImprove = cfg.AGENT_SELF_IMPROVE_MODE || "propose";
  const currentFallbackChain = cfg.AGENT_FALLBACK_CLIS || "";
  const currentQuotaPolicy = cfg.AGENT_QUOTA_POLICY === "pause" ? "pause" : "automatic";
  const currentTimezone = cfg.AGENT_TIMEZONE || "America/New_York";
  const currentSchedule = cfg.AGENT_SCHEDULE || cfg.AGENT_SCHEDULE_ONCALENDAR || "weekdays at 8:00am";
  const currentUiEnabled = (cfg.UI_ENABLED ?? "true").toLowerCase() !== "false";
  const currentEmails = configured ? cfg.UI_ADMIN_EMAILS ?? "" :
    cfg.UI_ADMIN_EMAILS && cfg.UI_ADMIN_EMAILS !== "you@example.com" ? cfg.UI_ADMIN_EMAILS : preflight.gcloudAccount ?? "";
  const currentProject = configuredGcpProject(cfg.GCP_PROJECT_ID);
  const activeRecipeId = (cfg.ACTIVE_RECIPE_ID ?? "").trim();
  const activeRecipe = STARTER_RECIPES.find((r) => r.id === activeRecipeId);
  const replace = recipeNeedsReplacement(repoDir);
  const demo = previewCard?.dataSource === "sample_preview";

  const plan = renderImportedPlan(repoDir, cfg);
  const timerWarning = savedScheduleWarning(cfg);
  let schedulePreview = "";
  let scheduleError = false;
  try {
    schedulePreview = previewSchedule(currentSchedule, currentTimezone).description;
  } catch (err) {
    schedulePreview = err instanceof Error ? err.message : "Check the schedule and time zone.";
    scheduleError = true;
  }

  const projects = preflight.gcpProjects.filter(project => configuredGcpProject(project.projectId));
  if (currentProject && !projects.some(project => project.projectId === currentProject)) {
    projects.unshift({ projectId: currentProject, name: currentProject });
  }
  projects.unshift({ projectId: "", name: "No project selected" });
  const projectOptions = projects
    .map(
      (p) =>
        `<option value="${escapeHtml(p.projectId)}" ${p.projectId === currentProject ? "selected" : ""}>${escapeHtml(
          p.name === p.projectId || !p.projectId ? p.name : `${p.name} (${p.projectId})`,
        )}</option>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='0.5' y='0.5' width='31' height='31' rx='4' fill='%23111110' stroke='%23282828'/%3E%3Cpolygon points='16,17.5 26.5,21.5 16,25.5 5.5,21.5' fill='%23F5F5F3'/%3E%3Cpolygon points='16,6.5 26.5,11 16,15.5 5.5,11' fill='%23E32A01'/%3E%3C/svg%3E" />
  <title>LiftOff Setup Studio | 127.0.0.1</title>
  <script>
    (function () {
      try {
        const saved = sessionStorage.getItem("liftoff-session-theme");
        const theme = saved === "light" || saved === "dark" ? saved : "dark";
        document.documentElement.setAttribute("data-theme", theme);
      } catch (e) {}
    })();
  </script>
  <style>
    :root {
      --bg-canvas: #F8F8F6;
      --bg-surface: #FFFFFF;
      --bg-subtle: #EFEFEC;
      --bg-inverse: #111110;
      --text-primary: #111110;
      --text-secondary: #444440;
      --text-inverse: #F5F5F3;
      --accent: #E32A01;
      --accent-hover: #BF2400;
      --accent-text: #C22500;
      --on-accent: #FFFFFF;
      --outline: #E2E1DC;
      --outline-strong: #73726D;
      --focus-ring: #C22500;
      --ok-bg: #DCFCE7;
      --ok-fg: #14532D;
      --ok-border: #15803D;
      --warn-bg: #FFEDD5;
      --warn-fg: #7C2D12;
      --warn-border: #C2410C;
      --err-bg: #FEE2E2;
      --err-fg: #991B1B;
      --err-border: #B91C1C;
      --font-sans: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "Commit Mono", ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
      --radius-sm: 2px;
      --radius-md: 4px;
    }

    [data-theme="dark"] {
      --bg-canvas: #0E0E0E;
      --bg-surface: #161616;
      --bg-subtle: #202020;
      --bg-inverse: #F5F5F3;
      --text-primary: #F5F5F3;
      --text-secondary: #C4C4BE;
      --text-inverse: #0E0E0E;
      --accent: #E32A01;
      --accent-hover: #FF471A;
      --accent-text: #FF8A65;
      --on-accent: #FFFFFF;
      --outline: #282828;
      --outline-strong: #8A8A84;
      --focus-ring: #FF8A65;
      --ok-bg: #14261C;
      --ok-fg: #86EFAC;
      --ok-border: #22C55E;
      --warn-bg: #291811;
      --warn-fg: #FDBA74;
      --warn-border: #F97316;
      --err-bg: #2B1414;
      --err-fg: #FCA5A5;
      --err-border: #EF4444;
    }

    *, *::before, *::after { box-sizing: border-box; }

    body {
      margin: 0;
      font-family: var(--font-sans);
      background: var(--bg-canvas);
      color: var(--text-primary);
      line-height: 1.55;
      font-size: 0.95rem;
    }

    a[href], button:not(:disabled), summary, select:not(:disabled), input[type="checkbox"]:not(:disabled), label[for] {
      cursor: pointer;
    }
    button:disabled, input:disabled, select:disabled, textarea:disabled {
      cursor: not-allowed;
      opacity: 0.6;
    }
    input[type="search"], input[type="text"], input[type="url"], input[type="email"], textarea {
      cursor: text;
    }

    :focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    code, pre {
      font-family: var(--font-mono);
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .skip-link {
      position: absolute;
      left: -9999px;
      top: 8px;
      z-index: 120;
      background: var(--accent);
      color: var(--on-accent);
      padding: 10px 16px;
      border-radius: var(--radius-sm);
      font-weight: 600;
      text-decoration: none;
    }
    .skip-link:focus { left: 12px; }

    /* Console App Shell (Sidebar Rail + Top Utility Bar + Spacious Workspace) */
    .console-layout {
      min-height: 100dvh;
      display: grid;
      grid-template-columns: 1fr;
    }
    @media (min-width: 980px) {
      .console-layout {
        grid-template-columns: 248px minmax(0, 1fr);
      }
    }

    aside.console-sidebar {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
      display: none;
      flex-direction: column;
      justify-content: space-between;
      padding: 16px 0;
    }
    aside.console-sidebar.is-open {
      display: flex;
    }
    @media (min-width: 980px) {
      aside.console-sidebar {
        display: flex;
        position: sticky;
        top: 0;
        height: 100dvh;
        overflow-y: auto;
        border-bottom: none;
        border-right: 1px solid var(--outline);
      }
    }

    .sidebar-brand {
      padding: 4px 20px 18px;
      border-bottom: 1px solid var(--outline);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .brand-lockup {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
      color: var(--text-primary);
      min-height: 44px;
    }
    .brand-square {
      width: 10px;
      height: 10px;
      background: var(--accent);
      display: inline-block;
      flex-shrink: 0;
    }
    .brand-word {
      font-size: 1.15rem;
      font-weight: 600;
      letter-spacing: -0.025em;
    }
    .brand-chip {
      font-family: var(--font-mono);
      font-size: 0.7rem;
      padding: 2px 6px;
      background: var(--bg-subtle);
      border: 1px solid var(--outline);
      border-radius: var(--radius-sm);
      color: var(--text-secondary);
    }

    .nav-group {
      padding: 18px 12px 6px;
    }
    .nav-group-label {
      padding: 0 10px 8px;
      font-family: var(--font-mono);
      font-size: 0.7rem;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-secondary);
    }
    .nav-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 2px;
    }
    .nav-link {
      min-height: 44px;
      padding: 8px 12px;
      border-radius: var(--radius-sm);
      display: flex;
      align-items: center;
      justify-content: space-between;
      color: var(--text-primary);
      text-decoration: none;
      font-size: 0.88rem;
      font-weight: 500;
      transition: background-color 180ms cubic-bezier(0.4, 0, 0, 1), color 180ms cubic-bezier(0.4, 0, 0, 1);
    }
    .nav-link:hover {
      background: var(--bg-subtle);
    }
    .nav-link[aria-current="true"] {
      background: var(--accent);
      color: var(--on-accent);
      font-weight: 600;
    }

    .sidebar-foot {
      padding: 16px 20px 4px;
      border-top: 1px solid var(--outline);
      font-family: var(--font-mono);
      font-size: 0.74rem;
      color: var(--text-secondary);
      display: grid;
      gap: 4px;
    }

    .console-body {
      min-width: 0;
      display: flex;
      flex-direction: column;
    }

    /* Sticky Top Utility Bar */
    header.console-topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
      padding: 10px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    @media (min-width: 640px) {
      header.console-topbar {
        padding: 10px 32px;
      }
    }

    .topbar-left {
      display: flex;
      align-items: center;
      gap: 10px;
      flex: 1 1 180px;
      min-width: 0;
      max-width: 520px;
    }
    .mobile-menu-btn {
      min-height: 44px;
      padding: 0 12px;
      border: 1px solid var(--outline-strong);
      border-radius: var(--radius-sm);
      background: var(--bg-surface);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 0.8rem;
    }
    @media (min-width: 980px) {
      .mobile-menu-btn {
        display: none;
      }
    }

    .topbar-search {
      width: 100%;
      min-height: 44px;
      padding: 8px 14px;
      border: 1px solid var(--outline);
      border-radius: var(--radius-sm);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font: inherit;
      font-size: 0.88rem;
    }
    .topbar-search:hover {
      border-color: var(--outline-strong);
    }

    .topbar-right {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .env-chip {
      min-height: 44px;
      padding: 0 12px;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      border: 1px solid var(--outline);
      border-radius: var(--radius-sm);
      background: var(--bg-canvas);
      font-family: var(--font-mono);
      font-size: 0.76rem;
      color: var(--text-secondary);
    }
    .env-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--accent);
      display: inline-block;
    }

    .theme-btn {
      min-height: 44px;
      padding: 4px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--outline-strong);
      background: var(--bg-surface);
      color: var(--text-primary);
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .theme-btn:hover { background: var(--bg-subtle); border-color: var(--text-primary); }
    .theme-icon-slot {
      width: 34px;
      height: 34px;
      border-radius: var(--radius-sm);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--text-secondary);
    }
    :root:not([data-theme="dark"]) .theme-btn .theme-slot-sun {
      background: var(--bg-inverse);
      color: var(--text-inverse);
    }
    [data-theme="dark"] .theme-btn .theme-slot-moon {
      background: var(--bg-inverse);
      color: var(--text-inverse);
    }

    /* Spacious Centered Console Workspace */
    main.console-main {
      width: 100%;
      max-width: 1120px;
      margin: 0 auto;
      padding: 28px 16px 64px;
      display: flex;
      flex-direction: column;
      gap: 26px;
    }
    @media (min-width: 640px) {
      main.console-main {
        padding: 40px 36px 72px;
        gap: 32px;
      }
    }

    .studio-intro h1 {
      font-size: clamp(1.9rem, 3.2vw, 2.55rem);
      font-weight: 300;
      line-height: 1.08;
      letter-spacing: -0.026em;
      margin: 0;
      color: var(--text-primary);
    }
    .studio-intro p {
      margin: 10px 0 0;
      font-size: 0.96rem;
      color: var(--text-secondary);
      max-width: 66ch;
    }
    .guide p {
      color: var(--text-secondary);
      line-height: 1.5;
      margin: 0 0 12px;
      max-width: 72ch;
    }
    .guide, .preview-card, .preview-finding-row { overflow-wrap: anywhere; }
    .guide .btn { white-space: normal; text-align: center; }
    .guide form + details, .guide details form + form, .guide .field { margin-top: 16px; }
    .guide summary, #advanced-setup > summary {
      cursor: pointer;
      padding: 12px 0;
      font-weight: 500;
      min-height: 44px;
    }
    .guide summary:hover, #advanced-setup > summary:hover { color: var(--accent-text); }
    #advanced-setup > * + * { margin-top: 22px; }
    .guide .consent { display: flex; gap: 10px; align-items: center; min-height: 44px; margin-bottom: 10px; }
    .guide .consent input { flex-shrink: 0; width: 18px; height: 18px; }
    .guide .quick-actions-row { margin: 16px 0; }
    .guide .preview-card { margin-top: 18px; }
    .guide .code-block { white-space: pre-wrap; overflow-wrap: anywhere; }
    .console-main a:not(.btn) { color: var(--accent-text); text-underline-offset: 3px; }
    .console-main a:not(.btn):hover { color: var(--text-primary); }
    @media (max-width: 700px) {
      .topbar-right .env-chip { display: none; }
      header.console-topbar .topbar-left { flex: 1 1 116px; }
      .guide .preview-card { padding: 14px; }
      .guide .quick-actions-row .btn { width: 100%; }
    }
    #offboard { overflow-wrap: anywhere; }
    #offboard summary { padding-block: 12px; cursor: pointer; min-height: 44px; }
    #offboard select, #offboard input, #offboard button { max-width: 100%; min-height: 44px; margin-block: 10px; }
    #offboard, #trial, #use-data, [id^="step-"], #practice-preview-card, #advanced-setup, #local-checks, [id^="google-sheets-"] { scroll-margin-top: 86px; }
    .check-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit,minmax(min(185px,100%),1fr));
      gap: 16px;
      margin: 18px 0;
    }
    .check-grid dt { font-size: 0.85rem; color: var(--text-secondary); }
    .check-grid dd { margin: 4px 0 0; line-height: 1.45; }
    .run-review {
      border-top: 1px solid var(--outline);
      padding: 16px 0;
      overflow-wrap: anywhere;
      font-size: .93rem;
      line-height: 1.55;
    }
    .run-review p { color: var(--text-secondary); margin: 6px 0 0; }
    .run-review .check-grid { grid-template-columns: repeat(auto-fit, minmax(min(155px, 100%), 1fr)); }
    @media (min-width: 1180px) {
      .run-review .check-grid { grid-template-columns: 1fr 1fr 1.55fr 1fr 1fr; }
    }
    .run-review dt { font-weight: 600; }
    #schedule-preview { margin: 0 0 16px; line-height: 1.6; overflow-wrap: anywhere; }
    #schedule-preview[data-error="true"] { color: var(--err-fg); }
    .timer-warning { color: var(--warn-fg); background: var(--warn-bg); overflow-wrap: anywhere; }
    #step-settings .timer-warning { margin-bottom: 16px; line-height: 1.55; }
    #step-settings .timer-warning .checkbox-row { margin: 4px 0 0; }
    .check-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .check-controls select { width: auto; max-width: 100%; min-height: 44px; }
    #local-checks .quick-actions-row { align-items: end; }
    #local-checks form { min-width: 0; }
    .finding-detail { flex-basis: 100%; line-height: 1.5; color: var(--text-secondary); }
    .guide .badge { white-space: normal; }
    .guide details > form { margin: 12px 0 18px; }
    @media (max-width: 600px) {
      #local-checks form, .check-controls select { width: 100%; }
    }

    /* Featured Isometric Readiness & Cost Banner */
    .readiness-hero {
      border: 1px solid var(--outline);
      background: var(--bg-surface);
      display: grid;
      grid-template-columns: 1fr;
    }
    @media (min-width: 860px) {
      .readiness-hero {
        grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.75fr);
      }
      .readiness-left {
        border-right: 1px solid var(--outline);
      }
    }
    .readiness-left {
      padding: 24px 20px;
      min-width: 0;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 18px;
    }
    @media (min-width: 640px) {
      .readiness-left {
        padding: 30px 32px;
      }
    }
    .readiness-right {
      background: var(--bg-canvas);
      padding: 20px;
      min-width: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      border-top: 1px solid var(--outline);
    }
    .readiness-right svg {
      display: block;
      width: 100%;
      max-width: 320px;
      height: auto;
    }
    @media (min-width: 860px) {
      .readiness-right {
        border-top: none;
      }
    }

    @keyframes studio-pulse {
      0%, 100% { fill-opacity: 0.22; }
      50% { fill-opacity: 0.85; }
    }
    @keyframes studio-flow {
      from { stroke-dashoffset: 36; }
      to { stroke-dashoffset: 0; }
    }
    @media (prefers-reduced-motion: no-preference) {
      .studio-iso-pulse { animation: studio-pulse 2.8s ease-in-out infinite; }
      .studio-iso-flow { stroke-dasharray: 5 9; animation: studio-flow 1.3s linear infinite; }
    }

    .check-list {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      grid-template-columns: 1fr;
      background: var(--outline);
      border: 1px solid var(--outline);
      gap: 1px;
    }
    @media (min-width: 560px) {
      .check-list {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .check-row {
      background: var(--bg-surface);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      font-size: 0.84rem;
    }

    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: 0.72rem;
      font-weight: 600;
      border: 1px solid transparent;
    }
    .badge-ok {
      background: var(--ok-bg);
      color: var(--ok-fg);
      border-color: var(--ok-border);
    }
    .badge-warn {
      background: var(--warn-bg);
      color: var(--warn-fg);
      border-color: var(--warn-border);
    }

    .cost-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 18px;
      font-family: var(--font-mono);
      font-size: 0.8rem;
      color: var(--text-secondary);
    }
    .cost-strip strong { color: var(--text-primary); font-weight: 600; }

    /* Quick Actions Bar */
    .quick-actions-wrap {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .quick-actions-label {
      font-family: var(--font-mono);
      font-size: 0.74rem;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--text-secondary);
    }
    .quick-actions-row {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }

    /* Studio Panels */
    .studio-panel {
      background: var(--bg-surface);
      border: 1px solid var(--outline);
      padding: 24px 20px;
      min-width: 0;
    }
    @media (min-width: 640px) {
      .studio-panel {
        padding: 32px 34px;
      }
    }
    .studio-panel[hidden] {
      display: none;
    }

    .dual-panel-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 26px;
    }
    @media (min-width: 960px) {
      .dual-panel-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    h2 {
      margin: 0 0 20px;
      font-size: 1.25rem;
      font-weight: 400;
      letter-spacing: -0.018em;
      line-height: 1.2;
      color: var(--text-primary);
    }

    .grid-2 {
      display: grid;
      grid-template-columns: 1fr;
      gap: 16px;
    }
    @media (min-width: 640px) {
      .grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-bottom: 16px;
      min-width: 0;
    }
    .field label {
      font-size: 0.85rem;
      font-weight: 500;
      color: var(--text-primary);
    }
    .field-meta {
      font-family: var(--font-mono);
      font-size: 0.75rem;
      color: var(--text-secondary);
    }

    input[type="text"], input[type="email"], input[type="url"], select, textarea {
      font: inherit;
      font-size: 0.92rem;
      min-height: 44px;
      padding: 10px 12px;
      border: 1px solid var(--outline-strong);
      border-radius: var(--radius-sm);
      background: var(--bg-canvas);
      color: var(--text-primary);
      width: 100%;
      max-width: 100%;
      min-width: 0;
    }
    textarea { min-height: 128px; resize: vertical; }
    input:hover, select:hover, textarea:hover { border-color: var(--text-primary); }

    .inline-form {
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
      align-items: end;
    }
    @media (min-width: 640px) {
      .inline-form { grid-template-columns: minmax(0, 1fr) auto; }
    }
    .inline-form .field { margin-bottom: 0; }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 10px 18px;
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: 0.82rem;
      font-weight: 500;
      text-decoration: none;
      border: 1px solid transparent;
      white-space: nowrap;
      transition: transform 200ms cubic-bezier(0.23, 1, 0.32, 1), background-color 200ms cubic-bezier(0.4, 0, 0, 1), border-color 200ms cubic-bezier(0.4, 0, 0, 1);
    }
    .btn-accent {
      background: var(--accent);
      color: var(--on-accent);
      border-color: var(--accent);
    }
    .btn-accent:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    .btn-accent:active { transform: scale(0.97); }

    .btn-primary {
      background: var(--bg-inverse);
      color: var(--text-inverse);
      border-color: var(--bg-inverse);
    }
    .btn-primary:hover { opacity: 0.88; }
    .btn-primary:active { transform: scale(0.97); }

    .btn-outline {
      background: var(--bg-surface);
      color: var(--text-primary);
      border-color: var(--outline-strong);
    }
    .btn-outline:hover { background: var(--bg-subtle); border-color: var(--text-primary); }
    .btn-outline:active { transform: scale(0.97); }

    .checkbox-row {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-height: 44px;
      padding: 8px 0;
      margin-bottom: 12px;
      font-size: 0.9rem;
      font-weight: 500;
    }
    .checkbox-row input[type="checkbox"] {
      width: 18px;
      height: 18px;
      margin-top: 3px;
      accent-color: var(--accent);
      flex-shrink: 0;
    }

    .status-banner {
      padding: 14px 18px;
      border: 1px solid var(--outline);
      border-radius: var(--radius-sm);
      font-size: 0.9rem;
      font-weight: 500;
    }
    .status-ok {
      background: var(--ok-bg);
      color: var(--ok-fg);
      border-color: var(--ok-border);
    }
    .status-err {
      background: var(--err-bg);
      color: var(--err-fg);
      border-color: var(--err-border);
    }
    .status-ok a { color: inherit; font-weight: 600; margin-left: 8px; }

    .empty-note, .active-list {
      padding: 12px 14px;
      border-radius: var(--radius-sm);
      background: var(--bg-canvas);
      border: 1px solid var(--outline);
      font-family: var(--font-mono);
      font-size: 0.8rem;
      color: var(--text-secondary);
      margin-bottom: 16px;
    }
    .active-list strong { color: var(--text-primary); }

    details.fallback-box {
      margin-top: 14px;
      border-top: 1px solid var(--outline);
      padding-top: 10px;
    }
    details.fallback-box summary {
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      font-size: 0.85rem;
      font-weight: 500;
      color: var(--text-primary);
    }

    /* Starter Recipes Ledger + Safe Practice Preview Card */
    .recipe-grid {
      display: grid;
      grid-template-columns: 1fr;
      background: var(--outline);
      border: 1px solid var(--outline);
      gap: 1px;
      margin-bottom: 22px;
    }
    @media (min-width: 620px) {
      .recipe-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (min-width: 980px) {
      .recipe-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
    .recipe-cell {
      background: var(--bg-canvas);
      padding: 18px 18px 16px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 14px;
      min-width: 0;
    }
    .recipe-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 0.72rem;
      color: var(--text-secondary);
    }
    .recipe-title {
      margin: 6px 0 6px;
      font-size: 1rem;
      font-weight: 500;
      color: var(--text-primary);
      line-height: 1.3;
    }
    .recipe-desc {
      margin: 0;
      font-size: 0.85rem;
      color: var(--text-secondary);
      line-height: 1.48;
    }
    .preview-card {
      border: 1px solid var(--outline-strong);
      background: var(--bg-canvas);
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .preview-card-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--outline);
    }
    .preview-findings {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 1px;
      background: var(--outline);
      border: 1px solid var(--outline);
    }
    .preview-finding-row {
      background: var(--bg-surface);
      padding: 10px 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 0.85rem;
    }

    /* Deploy Cloud Tabs inside Setup Studio */
    .cloud-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 16px;
    }
    .cloud-tab {
      min-height: 44px;
      padding: 0 12px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--outline-strong);
      background: var(--bg-surface);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 0.78rem;
    }
    .cloud-tab[aria-selected="true"] {
      background: var(--accent);
      color: var(--on-accent);
      border-color: var(--accent);
      font-weight: 700;
    }
    .deploy-split {
      display: grid;
      grid-template-columns: 1fr;
      background: var(--outline);
      border: 1px solid var(--outline);
      gap: 1px;
    }
    @media (min-width: 720px) {
      .deploy-split {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .deploy-box {
      background: var(--bg-canvas);
      padding: 16px;
      min-width: 0;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 10px;
    }
    .deploy-box-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 0.75rem;
      font-weight: 700;
      color: var(--text-primary);
    }
    pre.code-block {
      background: var(--bg-subtle);
      color: var(--text-primary);
      border: 1px solid var(--outline);
      padding: 12px 14px;
      border-radius: var(--radius-md);
      font-family: var(--font-mono);
      font-size: 0.82rem;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
      margin: 0;
    }

    .live-region {
      margin-top: 8px;
      font-family: var(--font-mono);
      font-size: 0.8rem;
      color: var(--accent-text);
      min-height: 1.3em;
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition: none !important;
        animation: none !important;
      }
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <div class="console-layout">
    <aside class="console-sidebar" id="console-sidebar" aria-label="Studio navigation">
      <div>
        <div class="sidebar-brand">
          <a class="brand-lockup" href="/setup">
            <span class="brand-square" aria-hidden="true"></span>
            <span class="brand-word">LiftOff</span>
          </a>
          <span class="brand-chip">STUDIO</span>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">Setup Studio</div>
          <ul class="nav-list">
            <li><a class="nav-link studio-nav-link" href="#step-guided" aria-current="true">Guided setup</a></li>
            ${opts.checks ? '<li><a class="nav-link studio-nav-link" href="#local-checks">Local checks</a></li>' : ""}
            ${opts.pending?.length ? '<li><a class="nav-link studio-nav-link" href="#delivery-review">Review notifications</a></li>' : ""}
            <li><a class="nav-link studio-nav-link" href="#step-readiness">Readiness &amp; cost</a></li>
            <li><a class="nav-link studio-nav-link" href="#step-recipes">Starter recipes &amp; preview</a></li>
            <li><a class="nav-link studio-nav-link" href="#step-settings">Model &amp; failover</a></li>
            <li><a class="nav-link studio-nav-link" href="#step-import">Import &amp; Artifacts</a></li>
            <li><a class="nav-link studio-nav-link" href="#step-connectors">Connectors &amp; MCP</a></li>
            <li><a class="nav-link studio-nav-link" href="#step-launch">Hosting estimates</a></li>
            ${opts.canOffboard ? '<li><a class="nav-link studio-nav-link" href="#offboard">Remove an agent</a></li>' : ""}
          </ul>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">Live Workspace</div>
          <ul class="nav-list">
            <li><a class="nav-link" href="/">Overview</a></li>
            <li><a class="nav-link" href="/items">Items explorer</a></li>
            <li><a class="nav-link" href="/actions">Action queue</a></li>
            <li><a class="nav-link" href="/team">Team &amp; playbook</a></li>
            <li><a class="nav-link" href="/memory">Memory &amp; rules</a></li>
            <li><a class="nav-link" href="/agents">Agents &amp; cost</a></li>
          </ul>
        </div>
      </div>

      <div class="sidebar-foot">
        <span>Local-only studio (127.0.0.1)</span>
        <span>node:sqlite &middot; 0 runtime deps</span>
      </div>
    </aside>

    <div class="console-body">
      <header class="console-topbar">
        <div class="topbar-left">
          <button type="button" class="mobile-menu-btn" id="sidebar-toggle" aria-expanded="false" aria-controls="console-sidebar">
            Menu
          </button>
          <label for="studio-filter-input" class="sr-only">Filter studio sections and settings</label>
          <input
            id="studio-filter-input"
            class="topbar-search"
            type="search"
            placeholder="Search settings"
          />
        </div>

        <div class="topbar-right">
          <button type="button" class="theme-btn" id="theme-toggle" aria-label="Switch to dark theme" aria-pressed="false" title="Switch light and dark theme">
            <span class="theme-icon-slot theme-slot-sun" aria-hidden="true">
              <svg class="theme-icon theme-icon-sun" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="4.2" />
                <line x1="12" y1="2.5" x2="12" y2="5" />
                <line x1="12" y1="19" x2="12" y2="21.5" />
                <line x1="2.5" y1="12" x2="5" y2="12" />
                <line x1="19" y1="12" x2="21.5" y2="12" />
                <line x1="5.3" y1="5.3" x2="7.1" y2="7.1" />
                <line x1="16.9" y1="16.9" x2="18.7" y2="18.7" />
                <line x1="18.7" y1="5.3" x2="16.9" y2="7.1" />
                <line x1="7.1" y1="16.9" x2="5.3" y2="18.7" />
              </svg>
            </span>
            <span class="theme-icon-slot theme-slot-moon" aria-hidden="true">
              <svg class="theme-icon theme-icon-moon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M20.5 14.4A8.5 8.5 0 0 1 9.6 3.5a8.5 8.5 0 1 0 10.9 10.9Z" />
              </svg>
            </span>
          </button>
          <span class="env-chip">
            <span class="env-dot" aria-hidden="true"></span>
            <span>127.0.0.1 / setup</span>
          </span>
        </div>
      </header>

      <main id="main-content" class="console-main">
        <div class="studio-intro">
          <h1>${opts.checks && !demo ? "Your saved check" : "What should LiftOff check?"}</h1>
          <p>
            ${opts.checks && !demo ? "Review your latest result below. You can close this page and reopen Setup Studio to see it again."
              : "Choose a task, try an example and check your own data. You can finish here without sending a message or renting a server."}
          </p>
        </div>

        ${
          flashMessage
            ? `<div class="status-banner status-ok" role="status">${escapeHtml(flashMessage)} <a href="/">Open dashboard</a></div>`
            : ""
        }
        ${
          errorMessage
            ? `<div class="status-banner status-err" role="alert">${escapeHtml(errorMessage)}</div>`
            : ""
        }

        ${renderPendingDeliveries(opts.pending === undefined ? [] : opts.pending)}
        ${renderCheckCenter(opts.checks)}
        ${timerWarning ? '<div class="status-banner timer-warning" role="alert">Your saved AI timer differs from the schedule text. <a href="#step-settings">Review the timer</a></div>' : ""}
        <section class="studio-panel guide" id="step-guided" aria-labelledby="guide-title">
          <h2 id="guide-title">${plan ? escapeHtml(currentName) : opts.checks ? "Try another task" : "Step 1 of 3 · Choose a task"}</h2>
          ${plan ? '<details><summary>Explore other tasks</summary>' : ""}
          <div class="quick-actions-row">
            <a class="btn btn-primary" href="/setup?demo=ad-spend-guard#practice-preview-card">Review ad spend</a>
            <a class="btn btn-outline" href="/setup?demo=landing-page-qa#practice-preview-card">Check a landing page</a>
            <a class="btn btn-outline" href="/setup?demo=call-lead-scorer#practice-preview-card">Find leads to call back</a>
          </div>
          <p><a href="#step-recipes">Browse all templates</a> or <a href="#advanced-setup">open advanced setup</a> to choose your models, integrations and hosting.</p>
          ${plan ? "</details>" : ""}
          ${activeRecipe || plan ? `${plan || `<p><strong>Saved here</strong> · ${escapeHtml(currentName)}</p>`}
          ${opts.checks ? '<p><a href="#local-checks">Check saved data and see history</a></p>' : `<div class="quick-actions-row">
            ${activeRecipe && !demo ? `<a class="btn btn-primary" href="/setup?demo=${encodeURIComponent(activeRecipe.id)}#practice-preview-card">Try this agent’s example</a>` : ""}
            <form method="POST" action="/setup/practice-preview" data-busy-label="Checking saved data...">
              <button type="submit" class="btn btn-outline">Check saved data</button>
            </form>
            <a class="btn btn-outline" href="#step-settings">Review AI runs</a>
          </div>`}` : ""}
          <div id="practice-preview-card"${previewCard ? ' class="preview-card"' : ""}>
            ${previewCard ? `
              <h2>${demo ? "Example" : previewCard.dataSource === "imported_file" ? "Spreadsheet snapshot" : "Source check"} · ${escapeHtml(previewCard.agentName)}</h2>
              <p role="status">${escapeHtml(previewCard.plainEnglishSummary)}</p>
              ${previewCard.findings.length ? `${renderFindings(previewCard.findings)}
              <details><summary>See the draft summary</summary><pre class="code-block">${escapeHtml(previewCard.digestPreviewText)}</pre></details>` : ""}
              ${demo && previewCard.recipeId && !(plan && previewCard.recipeId === activeRecipeId)
                ? `<h3 id="use-data">Step 2 of 3 · Use your own data</h3>
                  <p>Choose one source. When you save it, LiftOff will check it once and show your result in step 3. The example stays separate.</p>${renderSourceChoices(repoDir, previewCard.recipeId, replace, isSpreadsheetRecipe(cfg, previewCard.recipeId))}`
                : `<p>${opts.checks ? "Run local checks from this screen or configure a separate AI agent." : "Review your connections and AI settings before starting your agent."}</p>
                  <div class="quick-actions-row">${opts.checks ? '<a class="btn btn-primary" href="#local-checks">Manage local checks</a>' : ""}
                  <a class="btn btn-outline" href="#step-settings">Review AI and schedule</a>
                  <a class="btn btn-outline" href="#step-connectors">Manage connections</a></div>`}
            ` : ""}
          </div>
        </section>
        <section id="trial" class="studio-panel guide">
          <h2>Optional AI trial</h2>
          ${opts.trial ? `<h3>${escapeHtml(opts.trial.name)} · ${escapeHtml(opts.trial.stage)}</h3>
          <p>${escapeHtml(access.actions)} An AI run can share your data with the model you choose. Local checks above use no AI.</p>
          ${opts.trial.stage === "shadow" && opts.checks?.results[0]?.findings.length ? `
            <form method="POST" action="/setup/explain" data-busy-label="Reading findings...">
              <input type="hidden" name="key" value="${opts.trial.key}" />
              <label class="consent"><input type="checkbox" name="agree" value="yes" required />
                Send up to three of the latest findings to ${escapeHtml(opts.trial.provider)} once. My AI plan may charge for this.</label>
              <button type="submit" class="btn btn-primary">Explain my results</button>
            </form>
            ${opts.trial.explanation ? `<h3>AI explanation</h3><p role="status">${escapeHtml(opts.trial.explanation)}</p><p>Check this against your source. No message or action was sent.</p>` : ""}
          ` : ""}
          <p>Digest destinations in approval mode · <strong>${escapeHtml(access.digests)}</strong></p>
          <form method="POST" action="/setup/trust" data-busy-label="Saving...">
            <input type="hidden" name="key" value="${opts.trial.key}" />
            ${opts.trial.stage === "shadow" ? `<label class="consent"><input type="checkbox" name="agree" value="yes" required /> Allow internal summaries to go out automatically on future runs.</label>
              <button type="submit" class="btn btn-outline" name="stage" value="approval">Switch to approval mode</button>` :
              '<button type="submit" class="btn btn-primary" name="stage" value="shadow">Run silently</button>'}
          </form>
          <p>This changes future AI runs on this computer. Saving a mode does not start a run. <a href="#step-settings">Review AI setup and schedule</a></p>`
            : "<p>To change a shared agent, ask a team editor to review its mode in the dashboard. Local settings could not be confirmed here.</p>"}
        </section>
        <div class="studio-intro"${opts.checks ? " hidden" : ""}>
          <h2>Start on this computer</h2>
          <p>Save a spreadsheet, public page or connected account above to start local checks without AI. To run while this computer sleeps, <a href="#step-launch">compare hosting options</a>. Hosting and AI plan fees may apply.</p>
        </div>
        <details id="advanced-setup">
        <summary>Advanced setup · models, connections and deployment</summary>
        <section class="readiness-hero" id="step-readiness" data-filter-text="readiness auth claude codex gemini gcloud github cost free tier tmpfs secrets" aria-labelledby="heading-readiness">
          <div class="readiness-left">
            <div>
              <h2 id="heading-readiness" style="margin-bottom:14px;">Accounts and estimated costs</h2>
              <ul class="check-list">
                <li class="check-row">
                  <span><strong>Claude</strong> (<code>claude</code>)</span>
                  ${
                    preflight.claudeAuthenticated
                      ? statusBadge(true, "Signed in", "")
                      : `<form method="POST" action="/setup/prepare-tool" style="margin:0;" data-busy-label="Setting up Claude..."><input type="hidden" name="target" value="claude" /><button type="submit" class="btn btn-outline" style="min-height:44px;padding:4px 12px;font-size:0.75rem;">Set up &amp; sign in</button></form>`
                  }
                </li>
                <li class="check-row">
                  <span><strong>Codex</strong> (<code>codex</code>)</span>
                  ${
                    preflight.codexAuthenticated
                      ? statusBadge(true, "Signed in", "")
                      : `<form method="POST" action="/setup/prepare-tool" style="margin:0;" data-busy-label="Setting up Codex..."><input type="hidden" name="target" value="codex" /><button type="submit" class="btn btn-outline" style="min-height:44px;padding:4px 12px;font-size:0.75rem;">Set up &amp; sign in</button></form>`
                  }
                </li>
                <li class="check-row">
                  <span><strong>Gemini</strong> (<code>gemini</code>)</span>
                  ${
                    preflight.geminiAuthenticated
                      ? statusBadge(true, "Signed in", "")
                      : `<form method="POST" action="/setup/prepare-tool" style="margin:0;" data-busy-label="Setting up Gemini..."><input type="hidden" name="target" value="gemini" /><button type="submit" class="btn btn-outline" style="min-height:44px;padding:4px 12px;font-size:0.75rem;">Set up &amp; sign in</button></form>`
                  }
                </li>
                <li class="check-row">
                  <span><strong>Google Cloud</strong></span>
                  ${
                    preflight.gcloudAuthenticated
                      ? statusBadge(true, preflight.gcloudAccount ?? "Connected", "")
                      : `<form method="POST" action="/setup/prepare-tool" style="margin:0;" data-busy-label="Setting up Google Cloud..."><input type="hidden" name="target" value="gcp" /><button type="submit" class="btn btn-outline" style="min-height:44px;padding:4px 12px;font-size:0.75rem;">${preflight.gcloudInstalled ? "Sign in in browser" : "Auto-install &amp; sign in"}</button></form>`
                  }
                </li>
                <li class="check-row">
                  <span><strong>Cloudflare</strong></span>
                  <form method="POST" action="/setup/prepare-tool" style="margin:0;" data-busy-label="Opening Cloudflare sign-in..."><input type="hidden" name="target" value="cloudflare" /><button type="submit" class="btn btn-outline" style="min-height:44px;padding:4px 12px;font-size:0.75rem;">Connect in browser</button></form>
                </li>
                <li class="check-row">
                  <span><strong>GitHub / gh CLI</strong></span>
                  ${statusBadge(true, "Not needed", "")}
                </li>
              </ul>
            </div>

            <div class="cost-strip">
              <div><strong>Estimated hosting (${escapeHtml(costPreview.platformLabel)})</strong> · $${costPreview.standaloneMonthlyUsd.toFixed(2)}/mo before additional usage</div>
              <div>Check your provider's current pricing, credits and AI subscription separately.</div>
            </div>
          </div>

          <div class="readiness-right" aria-hidden="true">
            <svg viewBox="0 0 320 184" width="320" height="184">
              <g stroke="var(--outline-strong)" stroke-width="1" stroke-dasharray="3 4">
                <line x1="100" y1="48" x2="100" y2="142" />
                <line x1="160" y1="38" x2="160" y2="132" />
                <line x1="220" y1="48" x2="220" y2="142" />
              </g>
              <!-- Bottom Chassis -->
              <polygon points="54,136 160,168 160,178 54,146" fill="var(--bg-subtle)" stroke="var(--text-primary)" stroke-width="1" />
              <polygon points="266,136 160,168 160,178 266,146" fill="var(--bg-surface)" stroke="var(--text-primary)" stroke-width="1" />
              <polygon points="160,104 266,136 160,168 54,136" fill="var(--bg-surface)" stroke="var(--text-primary)" stroke-width="1.1" />
              <!-- Middle Isolation Wafer -->
              <polygon points="64,90 160,120 160,128 64,98" fill="var(--bg-subtle)" stroke="var(--accent)" stroke-width="1.1" />
              <polygon points="256,90 160,120 160,128 256,98" fill="var(--bg-surface)" stroke="var(--accent)" stroke-width="1.1" />
              <polygon points="160,60 256,90 160,120 64,90" fill="var(--bg-surface)" stroke="var(--accent)" stroke-width="1.4" />
              <polygon class="studio-iso-pulse" points="160,72 204,86 160,100 116,86" fill="var(--accent)" />
              <polyline class="studio-iso-flow" points="86,90 160,113 234,90" fill="none" stroke="var(--accent)" stroke-width="1.8" />
              <!-- Top Model Deck -->
              <polygon points="76,44 160,70 160,77 76,51" fill="var(--bg-subtle)" stroke="var(--text-primary)" stroke-width="1" />
              <polygon points="244,44 160,70 160,77 244,51" fill="var(--bg-surface)" stroke="var(--text-primary)" stroke-width="1" />
              <polygon points="160,18 244,44 160,70 76,44" fill="var(--bg-surface)" stroke="var(--text-primary)" stroke-width="1.1" />
              <circle cx="160" cy="44" r="3.5" fill="var(--accent)" />
            </svg>
          </div>
        </section>

        <div class="quick-actions-wrap">
          <span class="quick-actions-label">Quick actions</span>
          <div class="quick-actions-row">
            <form method="POST" action="/setup/install-mcp" style="margin:0;" data-busy-label="Connecting Claude, Codex &amp; Gemini MCP...">
              <button type="submit" class="btn btn-primary">Connect local AI (MCP)</button>
            </form>
            <form method="POST" action="/setup/sync-local-mcps" style="margin:0;" data-busy-label="Importing local MCP connectors...">
              <button type="submit" class="btn btn-outline">Import Claude &amp; Codex MCPs</button>
            </form>
            <form method="POST" action="/setup/practice-preview" style="margin:0;" data-busy-label="Building practice preview...">
              <button type="submit" class="btn btn-outline">Practice preview card</button>
            </form>
            <a class="btn btn-outline" href="#step-recipes">Starter recipes</a>
            <a class="btn btn-outline" href="#step-connectors">Add connector</a>
            <a class="btn btn-outline" href="#step-launch">Multi-cloud deploy CLI</a>
            <a class="btn btn-outline" href="/agents">Manage fleet &amp; cost</a>
          </div>
          <div id="form-live-status" class="live-region" aria-live="polite"></div>
        </div>

        <div class="empty-note" id="studio-filter-empty" hidden>
          No studio sections match that filter. <button type="button" class="btn btn-outline" id="clear-studio-filter" style="min-height:44px;padding:6px 12px;margin-left:8px;">Clear filter</button>
        </div>

        <section class="studio-panel" id="step-recipes" data-filter-text="starter recipes template inbox vip webhook crm router sla zendesk website competitor pricing watcher revenue postgres pr triage practice preview card" aria-labelledby="heading-recipes">
          <h2 id="heading-recipes">Preview a template before saving</h2>

          <div class="recipe-grid">
            ${STARTER_RECIPES.map(
              (r) => `<div class="recipe-cell">
              <div>
                <div class="recipe-head">
                  <span>${escapeHtml(r.scheduleInput)}</span>
                  ${
                    activeRecipeId === r.id
                      ? `<span class="badge badge-ok">Selected</span>`
                      : `<span>${r.uiEnabled ? "Team board" : "Chat digest"}</span>`
                  }
                </div>
                <h3 class="recipe-title">${escapeHtml(r.title)}</h3>
                <p class="recipe-desc">${escapeHtml(r.plainEnglishWhatItDoes)}</p>
              </div>
              <a class="btn btn-outline" href="/setup?demo=${encodeURIComponent(r.id)}#practice-preview-card">Preview example</a>
            </div>`,
            ).join("")}
          </div>

        </section>

        <section class="studio-panel" id="step-settings" data-filter-text="schedule model engine claude codex gemini ollama failover chain quota timezone rubric playbook admin email" aria-labelledby="heading-settings">
          <h2 id="heading-settings">Schedule, model &amp; multi-account failover</h2>

          <form method="POST" action="/setup/save" data-busy-label="Saving agent settings...">
            <div class="grid-2">
              <div class="field">
                <label for="agent-name-input">Agent name</label>
                <input id="agent-name-input" type="text" name="agent_name" value="${escapeHtml(currentName)}" required />
              </div>

              <div class="field">
                <label for="cli-select">Primary engine</label>
                <select id="cli-select" name="cli">
                  <option value="claude" ${currentCli === "claude" ? "selected" : ""}>Claude subscription (Pro / Max / Team)</option>
                  <option value="codex" ${currentCli === "codex" ? "selected" : ""}>ChatGPT Codex subscription (Plus / Pro / Team)</option>
                  <option value="gemini" ${currentCli === "gemini" ? "selected" : ""}>Google Gemini subscription (Workspace / AI Pro)</option>
                  <option value="grok" ${currentCli === "grok" ? "selected" : ""}>xAI Grok Build subscription (SuperGrok / X Premium+)</option>
                  <option value="muse" ${currentCli === "muse" ? "selected" : ""}>Meta Muse Code subscription (Muse Spark)</option>
                  <option value="ollama" ${currentCli === "ollama" ? "selected" : ""}>Ollama open-weight VM model (qwen3, gemma3, llama3)</option>
                  <option value="openai-compat" ${currentCli === "openai-compat" ? "selected" : ""}>OpenAI-compatible server (vLLM, LM Studio, llama.cpp)</option>
                  <option value="opencode" ${currentCli === "opencode" ? "selected" : ""}>OpenCode CLI</option>
                  <option value="mock" ${currentCli === "mock" ? "selected" : ""}>Offline practice mock</option>
                </select>
              </div>
            </div>

            <div class="grid-2">
              <div class="field">
                <label for="schedule-preset-select">Schedule preset</label>
                <select id="schedule-preset-select">
                  <option value="">Select preset (optional)</option>
                  ${SCHEDULE_PRESETS.map(
                    (p) => `<option value="${escapeHtml(p.expression)}">${escapeHtml(p.label)}</option>`,
                  ).join("")}
                </select>
              </div>

              <div class="field">
                <label for="schedule-input">AI run schedule</label>
                <input id="schedule-input" type="text" name="schedule" aria-describedby="schedule-preview" value="${escapeHtml(currentSchedule)}" placeholder="Weekdays at 8:30am, Every hour" required />
              </div>
            </div>

            <div class="grid-2">
              <div class="field">
                <label for="mode-select">Execution mode</label>
                <select id="mode-select" name="mode">
                  <option value="hybrid" ${currentMode === "hybrid" ? "selected" : ""}>Hybrid: item scoring + executive briefing</option>
                  <option value="team" ${currentMode === "team" ? "selected" : ""}>Multi-agent team: orchestrator, specialists, QA</option>
                  <option value="workspace" ${currentMode === "workspace" ? "selected" : ""}>Workspace folder: run agent/workspace/ directly</option>
                  <option value="pipeline" ${currentMode === "pipeline" ? "selected" : ""}>Pipeline: structured JSON evaluation only</option>
                </select>
              </div>

              <div class="field">
                <label for="timezone-select">Timezone</label>
                <select id="timezone-select" name="timezone">
                  ${[...new Set([...COMMON_TIMEZONES, currentTimezone])].map(
                    (tz) => `<option value="${escapeHtml(tz)}" ${tz === currentTimezone ? "selected" : ""}>${escapeHtml(tz)}</option>`,
                  ).join("")}
                </select>
              </div>
            </div>

            <p id="schedule-preview" role="status" data-error="${scheduleError}">${escapeHtml(schedulePreview)}</p>
            ${timerWarning ? `<div class="status-banner timer-warning">
              <strong>Current timer</strong><br />
              ${escapeHtml(previewTimer(cfg.AGENT_SCHEDULE_ONCALENDAR ?? "").description)}
              <label class="checkbox-row">
                <input type="checkbox" required name="replace_timer" value="${escapeHtml(cfg.AGENT_SCHEDULE_ONCALENDAR ?? "")}" />
                <span>Replace the saved timer with the schedule above.</span>
              </label>
            </div>` : ""}
            <div class="grid-2">
              <div class="field">
                <label for="quota-policy-select">Quota exhaustion policy</label>
                <select id="quota-policy-select" name="quota_policy">
                  <option value="automatic" ${currentQuotaPolicy === "automatic" ? "selected" : ""}>Automatic cascade through backup chain + alert</option>
                  <option value="pause" ${currentQuotaPolicy === "pause" ? "selected" : ""}>Pause &amp; advise (save checkpoint and alert first)</option>
                </select>
              </div>

              <div class="field">
                <label for="fallback-chain-input">Backup chain (optional)</label>
                <input id="fallback-chain-input" type="text" name="fallback_chain" value="${escapeHtml(currentFallbackChain)}" placeholder="codex:seat2, codex:seat3, claude, ollama" />
              </div>
            </div>

            <div class="grid-2">
              <div class="field">
                <label for="gcp-project-field">Google Cloud project ID (optional)</label>
                ${
                  preflight.gcpProjects.length > 0
                    ? `<select id="gcp-project-field" name="gcp_project_id">${projectOptions}</select>`
                    : `<input id="gcp-project-field" type="text" name="gcp_project_id" value="${escapeHtml(currentProject)}" />`
                }
              </div>

              <div class="field">
                <label for="admin-emails-input">Dashboard admin emails</label>
                <input id="admin-emails-input" type="text" name="admin_emails" value="${escapeHtml(currentEmails)}" placeholder="name@company.com" />
              </div>
            </div>

            <div class="field">
              <label for="self-improve-select">Override learning</label>
              <select id="self-improve-select" name="self_improve_mode">
                <option value="propose" ${currentSelfImprove === "propose" ? "selected" : ""}>Propose rules for 1-click approval</option>
                <option value="autonomous" ${currentSelfImprove === "autonomous" ? "selected" : ""}>Activate validated learned rules automatically</option>
                <option value="off" ${currentSelfImprove === "off" ? "selected" : ""}>Compact run history without proposing rules</option>
              </select>
            </div>

            <label class="checkbox-row" for="ui-enabled-checkbox">
              <input id="ui-enabled-checkbox" type="checkbox" name="ui_enabled" value="true" ${currentUiEnabled ? "checked" : ""} />
              <span>Enable authenticated team web dashboard (uncheck for headless runner)</span>
            </label>

            <div class="field">
              <label for="rubric-textarea">Playbook &amp; prioritization rules (<code>agent/RUBRIC.md</code>)</label>
              <textarea id="rubric-textarea" name="rubric_content" rows="6">${escapeHtml(rubricText)}</textarea>
            </div>

            <div class="run-review">
              <h3>Before you run this agent</h3>
              <p>AI runs from this folder can send input data to your model. Local checks run separately without AI.</p>
              <dl class="check-grid">
                <div><dt>Input</dt><dd>${escapeHtml(access.inputs)}</dd></div>
                <div><dt>Workspace</dt><dd>${escapeHtml(access.workspace)}</dd></div>
                <div><dt>Actions</dt><dd>${escapeHtml(access.actions)}</dd></div>
                <div><dt>Digest destinations</dt><dd>${escapeHtml(access.digests)}</dd></div>
                <div><dt>CLI billing</dt><dd>${escapeHtml(access.billing)}</dd></div>
              </dl>
              <p>For a silent evaluation, <a href="#trial">choose Shadow mode</a> or run <code>liftoff trust set shadow</code> in the agent folder. Shadow holds both actions and internal digests.</p>
              <p>Saving changes the settings in this folder. Start or restart the runner to use them. Check hosted settings on the server. Provider fees may apply.</p>
            </div>
            <button type="submit" class="btn btn-accent">Save settings</button>
          </form>
        </section>

        <div class="dual-panel-grid">
          <section class="studio-panel" id="step-import" data-filter-text="import folder artifact url gist react html replicate" aria-labelledby="heading-import">
            <h2 id="heading-import">Import folder or replicate Artifact URL${
              customArtifact ? ` (${escapeHtml(path.basename(customArtifact.filePath))})` : ""
            }</h2>

            <form method="POST" action="/setup/import" class="inline-form" style="margin-bottom:18px;" data-busy-label="Importing local folder...">
              <div class="field">
                <label for="source-dir-input">Local agent folder path</label>
                <input id="source-dir-input" type="text" name="source_dir" placeholder="~/Desktop/my-local-agent" required />
              </div>
              <button type="submit" class="btn btn-outline">Import folder</button>
            </form>

            <form method="POST" action="/setup/save-artifact" data-busy-label="Replicating Artifact...">
              <div class="inline-form">
                <div class="field">
                  <label for="artifact-url-input">Artifact, GitHub Gist, or prototype URL</label>
                  <input id="artifact-url-input" type="url" name="artifact_url" placeholder="https://gist.github.com/..." />
                </div>
                <button type="submit" class="btn btn-primary">Replicate URL</button>
              </div>
              <label class="checkbox-row" for="artifact-autosync-checkbox" style="margin-top:8px;">
                <input id="artifact-autosync-checkbox" type="checkbox" name="auto_sync" value="true" checked />
                <span>Auto-sync upstream URL on scheduled runs (SHA-256 check, zero GitHub repo needed)</span>
              </label>

              <details class="fallback-box">
                <summary>URL behind sign-in? Paste Artifact source code</summary>
                <div class="field" style="margin-top:10px;">
                  <label for="artifact-kind-select">Artifact format</label>
                  <select id="artifact-kind-select" name="artifact_kind">
                    <option value="react" ${customArtifact?.kind === "react" ? "selected" : ""}>React component (.jsx / .tsx)</option>
                    <option value="html" ${customArtifact?.kind === "html" ? "selected" : ""}>HTML document (.html)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="artifact-code-textarea">Source code</label>
                  <textarea id="artifact-code-textarea" name="artifact_code" rows="4" placeholder="Paste HTML or React source code...">${escapeHtml(
                    customArtifact?.sourceCode ?? "",
                  )}</textarea>
                </div>
                <button type="submit" class="btn btn-outline">Save pasted Artifact</button>
              </details>
            </form>
          </section>

          <section class="studio-panel" id="step-connectors" data-filter-text="connectors oauth slack teams gmail outlook hubspot jira linear github postgres mysql sqlite webhook rest graphql mcp" aria-labelledby="heading-connectors">
            <h2 id="heading-connectors">Browser OAuth, APIs, webhooks &amp; MCP sync</h2>

            ${
              activeConnectorBadges.length > 0
                ? `<div class="active-list"><strong>Active (${activeConnectorBadges.length}):</strong> ${escapeHtml(activeConnectorBadges.join(", "))}</div>`
                : `<div class="empty-note">No external connectors configured yet. Sign in with Browser OAuth, sync local MCPs, or add any API/webhook below.</div>`
            }

            <div class="field" id="oauth-connect-box" style="margin-bottom:18px;">
              <span class="field-meta" style="margin-bottom:6px;">Recommended: 1-click Browser OAuth sign-in (tokens refresh automatically in 0600 .secrets.env)</span>
              <ul class="check-list">
                ${oauthStatuses
                  .map(
                    (st) => `<li class="check-row">
                  <span><strong>${escapeHtml(st.provider === "teams" ? "Microsoft Teams" : st.provider === "outlook" ? "Outlook (M365)" : st.provider === "gmail" ? "Google Gmail" : "Slack")}</strong></span>
                  ${
                    st.connected
                      ? `<span class="badge badge-ok">Connected</span>`
                      : st.hasClientId
                        ? `<form method="POST" action="/setup/oauth/start" style="margin:0;"><input type="hidden" name="provider" value="${escapeHtml(st.provider)}" /><button type="submit" class="btn btn-accent" style="min-height:44px;padding:4px 12px;font-size:0.75rem;">Sign in with OAuth</button></form>`
                        : `<a class="btn btn-outline" href="#oauth-dev-fallback" style="min-height:44px;padding:4px 12px;font-size:0.75rem;">Connect OAuth / token</a>`
                  }
                </li>`,
                  )
                  .join("")}
              </ul>

              <details class="fallback-box" id="oauth-dev-fallback">
                <summary>Set workspace OAuth Client ID or use developer token / webhook fallback</summary>
                <form method="POST" action="/setup/oauth/start" class="inline-form" style="margin-top:10px;margin-bottom:12px;">
                  <div class="field">
                    <label for="oauth-provider-select">Browser OAuth app Client ID (one-time per workspace)</label>
                    <div class="grid-2">
                      <select id="oauth-provider-select" name="provider" aria-label="OAuth provider">
                        <option value="slack">Slack OAuth v2</option>
                        <option value="teams">Microsoft Teams OAuth</option>
                        <option value="gmail">Google Gmail OAuth</option>
                        <option value="outlook">Microsoft 365 Outlook OAuth</option>
                        <option value="hubspot">HubSpot OAuth</option>
                        <option value="linear">Linear OAuth</option>
                      </select>
                      <input id="oauth-client-id-input" type="text" name="client_id" placeholder="Paste OAuth Client ID" aria-label="OAuth Client ID" required />
                    </div>
                  </div>
                  <button type="submit" class="btn btn-primary">Open browser OAuth</button>
                </form>

                <form method="POST" action="/setup/oauth/token-fallback" class="inline-form" data-busy-label="Saving developer fallback credential...">
                  <div class="field">
                    <label for="fallback-token-input">Developer fallback: API token or Incoming Webhook URL</label>
                    <div class="grid-2">
                      <select id="fallback-provider-select" name="provider" aria-label="Developer fallback provider">
                        <option value="slack">Slack (token or webhook URL)</option>
                        <option value="teams">Microsoft Teams (token or webhook URL)</option>
                        <option value="gmail">Gmail access token</option>
                        <option value="outlook">Outlook Graph token</option>
                        <option value="hubspot">HubSpot private app token</option>
                        <option value="linear">Linear API key</option>
                        <option value="github">GitHub token</option>
                      </select>
                      <input id="fallback-token-input" type="text" name="token_or_webhook" placeholder="https://hooks.slack.com/... or xoxb-..." required />
                    </div>
                  </div>
                  <button type="submit" class="btn btn-outline">Save fallback</button>
                </form>
              </details>
            </div>

            <form method="POST" action="/setup/add-connector" data-busy-label="Adding connector...">
              <div class="field">
                <label for="connector-kind-select">Any API, webhook, SQL database, or MCP preset</label>
                <select id="connector-kind-select" name="connector_kind">
                  <optgroup label="Universal Web, API, Webhook &amp; SQL Sources">
                    <option value="web-diff">Web page change watcher (zero API keys)</option>
                    <option value="http-json">Any REST or GraphQL JSON API URL</option>
                    <option value="inbound-webhook">Any signed inbound webhook (HMAC-SHA256 / Stripe / Zapier / n8n)</option>
                    <option value="sql-bigquery">Read-only BigQuery warehouse poller (1 GB maximumBytesBilled cost guard)</option>
                    <option value="sql-snowflake">Read-only Snowflake SQL v2 poller (SNOWFLAKE_ACCESS_TOKEN)</option>
                    <option value="sql-databricks">Read-only Databricks Unity Catalog SQL poller (1 GB byte_limit guard)</option>
                    <option value="sql-clickhouse">Read-only ClickHouse HTTP poller (readonly=1 + 1 GB max_bytes_to_read)</option>
                    <option value="dbt">dbt Semantic Layer &amp; upstream freshness circuit-breaker (DBT_SERVICE_TOKEN / manifest.json)</option>
                    <option value="sql-posthog">Read-only PostHog HogQL product analytics poller (POSTHOG_PERSONAL_API_KEY)</option>
                    <option value="sql-postgres">Read-only PostgreSQL poller (POSTGRES_READONLY_URL)</option>
                    <option value="sql-mysql">Read-only MySQL poller (MYSQL_READONLY_URL)</option>
                    <option value="sql-sqlite">Read-only SQLite poller (SQLITE_READONLY_PATH)</option>
                  </optgroup>
                  <optgroup label="Team Chat, Email, Support &amp; Issue Trackers">
                    <option value="slack">Slack channels (OAuth or token fallback)</option>
                    <option value="gmail">Google Gmail unread threads (OAuth or token fallback)</option>
                    <option value="outlook">Microsoft 365 Outlook mail (OAuth or token fallback)</option>
                    <option value="github">GitHub issues &amp; PRs (OAuth or GITHUB_TOKEN)</option>
                    <option value="linear">Linear issues (OAuth or LINEAR_API_KEY)</option>
                    <option value="jira">Jira issues via JQL (JIRA_API_TOKEN)</option>
                    <option value="hubspot">HubSpot CRM deals/tickets (OAuth or token)</option>
                    <option value="zendesk">Zendesk support tickets (ZENDESK_API_TOKEN)</option>
                    <option value="servicenow">ServiceNow incidents (SERVICENOW_TOKEN)</option>
                    <option value="clickup">ClickUp tasks (CLICKUP_API_TOKEN)</option>
                    <option value="clay">Enrichment webhook (Clay / Clearbit / custom)</option>
                  </optgroup>
                  <optgroup label="Outbound Digests &amp; Webhooks">
                    <option value="slack-digest">Slack digest (OAuth incoming webhook or URL)</option>
                    <option value="teams-digest">Microsoft Teams digest (OAuth or webhook URL)</option>
                    <option value="webhook-out">Any outbound HTTP webhook URL</option>
                  </optgroup>
                  <optgroup label="Workspace MCP Server Presets">
                    <option value="mcp:bigquery">Google BigQuery read-only MCP</option>
                    <option value="mcp:snowflake">Snowflake read-only warehouse MCP</option>
                    <option value="mcp:databricks">Databricks Unity Catalog read-only MCP</option>
                    <option value="mcp:clickhouse">ClickHouse real-time analytics MCP</option>
                    <option value="mcp:dbt">dbt Semantic Layer &amp; freshness MCP</option>
                    <option value="mcp:posthog">PostHog official MCP + HogQL bridge</option>
                    <option value="mcp:postgres">PostgreSQL read-only MCP</option>
                    <option value="mcp:github">GitHub MCP</option>
                    <option value="mcp:slack">Slack MCP</option>
                    <option value="mcp:linear">Linear MCP</option>
                    <option value="mcp:notion">Notion MCP</option>
                    <option value="mcp:gdrive">Google Drive MCP</option>
                    <option value="mcp:hubspot">HubSpot MCP</option>
                    <option value="mcp:stripe">Stripe MCP</option>
                    <option value="mcp:clickup">ClickUp MCP</option>
                    <option value="mcp:clay">Enrichment / Clay MCP</option>
                  </optgroup>
                </select>
              </div>
              <div class="inline-form">
                <div class="field">
                  <label for="connector-target-input">Channel ID, JQL, repo, or URL</label>
                  <input id="connector-target-input" type="text" name="connector_target" placeholder="owner/repo, C012345, SELECT ..." />
                </div>
                <button type="submit" class="btn btn-outline">Add connector</button>
              </div>
            </form>
          </section>
        </div>

        <section class="studio-panel" id="step-launch" data-filter-text="deploy cloudflare gcp aws azure digitalocean linode hetzner fly docker ollama security audit failsafe" aria-labelledby="heading-launch">
          <h2 id="heading-launch">Estimate cloud hosting</h2>
          <p>Review a deployment plan before starting a server. Check storage, network and account fees with your provider. A blocked estimate means you need to review the cost first.</p>

          <div class="cloud-tabs" role="tablist" aria-label="Target cloud provider">
            ${Object.entries({
              gcp: "Google Cloud", cloudflare: "Cloudflare Containers", aws: "AWS Lightsail", azure: "Azure",
              digitalocean: "DigitalOcean", linode: "Linode", hetzner: "Hetzner", fly: "Fly.io", docker: "Docker",
            }).map(([id, name]) => `<button type="button" class="cloud-tab" role="tab" aria-selected="${id === "gcp"}"
              data-prompt="Estimate hosting on ${name} with a dry run. Show potential charges and stop before deployment."
              data-cmd="liftoff deploy -c ${id} --dry-run">${name}</button>`).join("")}
          </div>

          <div class="deploy-split">
            <div class="deploy-box">
              <div class="deploy-box-head">
                <span>Ask in Claude, Codex, or Gemini</span>
                <button type="button" class="btn btn-outline" id="copy-studio-prompt" style="min-height:44px;padding:6px 12px;">Copy prompt</button>
              </div>
              <pre class="code-block" id="studio-prompt-code">Estimate hosting on Google Cloud with a dry run. Show potential charges and stop before deployment.</pre>
            </div>
            <div class="deploy-box">
              <div class="deploy-box-head">
                <span>Terminal preview</span>
                <button type="button" class="btn btn-outline" id="copy-studio-cmd" style="min-height:44px;padding:6px 12px;">Copy command</button>
              </div>
              <pre class="code-block" id="studio-cmd-code">liftoff deploy -c gcp --dry-run</pre>
            </div>
          </div>
        </section>
        </details>
        ${opts.canOffboard ? renderOffboard(repoDir, opts.offboard) : ""}
      </main>
    </div>
  </div>

  <script>
    (function () {
      const btn = document.getElementById("theme-toggle");
      function syncThemeButton() {
        const isDark = document.documentElement.getAttribute("data-theme") === "dark";
        if (btn) {
          btn.setAttribute("aria-pressed", isDark ? "true" : "false");
          btn.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
        }
      }
      syncThemeButton();
      if (btn) {
        btn.addEventListener("click", function () {
          const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", next);
          try {
            sessionStorage.setItem("liftoff-session-theme", next);
            localStorage.setItem("liftoff-theme", next);
            localStorage.setItem("starlight-theme", next);
          } catch (e) {}
          syncThemeButton();
        });
      }

      const sideBtn = document.getElementById("sidebar-toggle");
      const sideEl = document.getElementById("console-sidebar");
      if (sideBtn && sideEl) {
        sideBtn.addEventListener("click", function () {
          const open = sideEl.classList.toggle("is-open");
          sideBtn.setAttribute("aria-expanded", open ? "true" : "false");
        });
        document.addEventListener("keydown", function (ev) {
          if (ev.key === "Escape" && sideEl.classList.contains("is-open")) {
            sideEl.classList.remove("is-open");
            sideBtn.setAttribute("aria-expanded", "false");
            sideBtn.focus();
          }
        });
      }

      const navLinks = document.querySelectorAll(".studio-nav-link");
      const advanced = document.getElementById("advanced-setup");
      const schedule = document.getElementById("schedule-input");
      const zone = document.getElementById("timezone-select");
      const preset = document.getElementById("schedule-preset-select");
      const preview = document.getElementById("schedule-preview");
      const replaceTimer = schedule.form.elements.namedItem("replace_timer");
      let previewTimer;
      let revision = 0;
      function refreshTimes() {
        clearTimeout(previewTimer);
        const request = ++revision;
        if (replaceTimer) replaceTimer.checked = false;
        preview.textContent = "Checking schedule…";
        preview.dataset.error = "false";
        schedule.setCustomValidity("Wait for the schedule preview.");
        previewTimer = setTimeout(async function () {
          try {
            const response = await fetch("/setup/schedule-preview", {
              method: "POST",
              body: new URLSearchParams({schedule: schedule.value, timezone: zone.value})
            });
            const result = await response.json();
            if (request !== revision) return;
            if (!response.ok || !result.description) {
              preview.textContent = result.error || "Check the schedule and time zone.";
              preview.dataset.error = "true";
              schedule.setCustomValidity(preview.textContent);
              return;
            }
            preview.textContent = result.description;
            schedule.setCustomValidity("");
          } catch {
            if (request !== revision) return;
            preview.textContent = "Preview unavailable. Setup Studio will check the schedule when you save.";
            preview.dataset.error = "true";
            schedule.setCustomValidity("");
          }
        }, 250);
      }
      if (preview.dataset.error === "true") schedule.setCustomValidity(preview.textContent);
      schedule.addEventListener("input", function () {
        preset.value = "";
        refreshTimes();
      });
      zone.addEventListener("change", refreshTimes);
      preset.addEventListener("change", function () {
        if (!preset.value) return;
        schedule.value = preset.value;
        refreshTimes();
      });
      let checks = document.getElementById("local-checks");
      if (checks && checks.dataset.active === "true") {
        const normalTitle = document.title;
        let polling = false;
        const poll = setInterval(async function () {
          if (polling) return;
          polling = true;
          const status = document.getElementById("check-update");
          try {
            const response = await fetch("/setup/checks?since=" + encodeURIComponent(checks.dataset.last));
            if (!response.ok) throw new Error();
            const result = await response.json();
            if (result.panel && !checks.contains(document.activeElement) && !checks.querySelector("details[open]")) {
              const panel = new DOMParser().parseFromString(result.panel, "text/html").getElementById("local-checks");
              checks.replaceWith(panel);
              checks = panel;
              document.title = (result.failed ? "Check failed | " : result.attention ? result.attention + " to review | " : "") + normalTitle;
              document.getElementById("check-update").textContent = result.failed
                ? "Last check failed. Review the source and retry." : "New check finished.";
            } else if (!result.active || result.last !== checks.dataset.last) {
              clearInterval(poll);
              const link = document.createElement("a");
              link.href = "/setup?updated=" + Date.now() + "#local-checks";
              link.textContent = "View updated check status and results";
              status.replaceChildren(link);
            } else status.textContent = "";
          } catch {
            status.textContent = "Cannot reach Setup Studio. Check that it is still running.";
          } finally {
            polling = false;
          }
        }, 10000);
      }
      function revealSection() {
        const target = document.getElementById(location.hash.slice(1));
        if (target && target.tagName === "DETAILS") target.open = true;
        if (target && advanced && advanced.contains(target)) {
          advanced.open = true;
          target.scrollIntoView();
        }
      }
      window.addEventListener("hashchange", revealSection);
      revealSection();
      for (let n = 0; n < navLinks.length; n++) {
        navLinks[n].addEventListener("click", function (ev) {
          for (let k = 0; k < navLinks.length; k++) navLinks[k].removeAttribute("aria-current");
          ev.currentTarget.setAttribute("aria-current", "true");
          if (sideEl && sideEl.classList.contains("is-open")) {
            sideEl.classList.remove("is-open");
            if (sideBtn) sideBtn.setAttribute("aria-expanded", "false");
          }
        });
      }

      // Live Studio Filter
      const filterInput = document.getElementById("studio-filter-input");
      const clearFilterBtn = document.getElementById("clear-studio-filter");
      const emptyNote = document.getElementById("studio-filter-empty");
      const filterable = document.querySelectorAll("[data-filter-text]");
      function applyStudioFilter() {
        if (filterInput.value.trim() && advanced) advanced.open = true;
        const q = filterInput ? filterInput.value.trim().toLowerCase() : "";
        let shown = 0;
        for (let i = 0; i < filterable.length; i++) {
          const hay = (filterable[i].getAttribute("data-filter-text") || "") + " " + (filterable[i].textContent || "").toLowerCase();
          const match = !q || hay.indexOf(q) !== -1;
          filterable[i].hidden = !match;
          if (match) shown++;
        }
        if (emptyNote) emptyNote.hidden = shown > 0;
      }
      if (filterInput) filterInput.addEventListener("input", applyStudioFilter);
      if (clearFilterBtn && filterInput) {
        clearFilterBtn.addEventListener("click", function () {
          filterInput.value = "";
          applyStudioFilter();
          filterInput.focus();
        });
      }

      // Cloud Deploy Tab Switcher
      const cloudTabs = document.querySelectorAll(".cloud-tab");
      const promptEl = document.getElementById("studio-prompt-code");
      const cmdEl = document.getElementById("studio-cmd-code");
      for (let c = 0; c < cloudTabs.length; c++) {
        cloudTabs[c].addEventListener("click", function (ev) {
          const t = ev.currentTarget;
          for (let j = 0; j < cloudTabs.length; j++) {
            cloudTabs[j].setAttribute("aria-selected", cloudTabs[j] === t ? "true" : "false");
          }
          if (promptEl) promptEl.textContent = t.getAttribute("data-prompt") || "";
          if (cmdEl) cmdEl.textContent = t.getAttribute("data-cmd") || "";
        });
      }

      function bindCopyBtn(btnId, srcId) {
        const b = document.getElementById(btnId);
        const s = document.getElementById(srcId);
        if (!b || !s) return;
        const orig = b.textContent;
        b.addEventListener("click", function () {
          if (navigator.clipboard) {
            navigator.clipboard.writeText(s.textContent || "").then(function () {
              b.textContent = "Copied";
              setTimeout(function () { b.textContent = orig; }, 1300);
            });
          }
        });
      }
      bindCopyBtn("copy-studio-prompt", "studio-prompt-code");
      bindCopyBtn("copy-studio-cmd", "studio-cmd-code");

      const live = document.getElementById("form-live-status");
      document.addEventListener("submit", function (ev) {
          const form = ev.target;
          if (!form.matches("form[data-busy-label]")) return;
          const label = form.getAttribute("data-busy-label") || "Working...";
          if (live) live.textContent = label;
          const submitBtn = ev.submitter;
          if (submitBtn && !submitBtn.name) {
            submitBtn.disabled = true;
            submitBtn.textContent = label;
          }
      });
    })();
  </script>
</body>
</html>`;
}
