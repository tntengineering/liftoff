import fs from "node:fs";
import path from "node:path";
import { loadConnectorsConfig } from "../agent/connectors.ts";
import { escapeHtml } from "../agent/report.ts";
import { parseEnvFileContent } from "../config.ts";
import type { PreflightReport } from "../onboarding/cloud-ops.ts";
import { estimateAgentInfraCost } from "../onboarding/cost.ts";
import { parseHumanSchedule, SCHEDULE_PRESETS } from "../onboarding/schedule.ts";
import { detectCustomArtifact } from "./artifact-host.ts";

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

function statusPill(ok: boolean, yesLabel: string, noLabel: string): string {
  const style = ok
    ? "background:#dcfce7;color:#166534;border:1px solid #86efac;"
    : "background:#fef3c7;color:#92400e;border:1px solid #fcd34d;";
  return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;${style}">${escapeHtml(
    ok ? yesLabel : noLabel,
  )}</span>`;
}

export function renderSetupWizardPage(opts: {
  repoDir: string;
  preflight: PreflightReport;
  flashMessage?: string;
  errorMessage?: string;
}): string {
  const { repoDir, preflight, flashMessage, errorMessage } = opts;

  const configPath = path.join(repoDir, "agent.config.env");
  const templatePath = path.join(repoDir, "agent.config.env.example");
  const rawConfig = fs.existsSync(configPath)
    ? fs.readFileSync(configPath, "utf8")
    : fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, "utf8")
      : "";
  const cfg = parseEnvFileContent(rawConfig);

  const rubricPath = path.join(repoDir, "agent", "RUBRIC.md");
  const rubricText = fs.existsSync(rubricPath) ? fs.readFileSync(rubricPath, "utf8") : "";
  const connCfg = loadConnectorsConfig(repoDir);
  const customArtifact = detectCustomArtifact(repoDir);
  const costPreview = estimateAgentInfraCost(repoDir);
  const activeConnectorBadges = [
    ...connCfg.sources.map((s) => `${s.type} (${s.id})`),
    ...connCfg.notifications.map((n) => `notify:${n.type}`),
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
  const currentSchedule = cfg.AGENT_SCHEDULE || "weekdays at 8:00am";
  const currentUiEnabled = (cfg.UI_ENABLED ?? "true").toLowerCase() !== "false";
  const currentEmails =
    cfg.UI_ADMIN_EMAILS && cfg.UI_ADMIN_EMAILS !== "you@example.com"
      ? cfg.UI_ADMIN_EMAILS
      : preflight.gcloudAccount ?? "";
  const currentProject =
    cfg.GCP_PROJECT_ID && cfg.GCP_PROJECT_ID !== "your-gcp-project-id"
      ? cfg.GCP_PROJECT_ID
      : preflight.gcpProjects[0]?.projectId ?? "";

  let schedulePreview = "";
  try {
    schedulePreview = parseHumanSchedule(currentSchedule, currentTimezone).humanSummary;
  } catch {
    schedulePreview = currentSchedule;
  }

  const projectOptions = preflight.gcpProjects
    .map(
      (p) =>
        `<option value="${escapeHtml(p.projectId)}" ${p.projectId === currentProject ? "selected" : ""}>${escapeHtml(
          `${p.name} (${p.projectId})`,
        )}</option>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LiftOff — Agent Cloud Setup Wizard</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; line-height: 1.5; }
    .topbar { background: #0f172a; color: #fff; padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; }
    .topbar a { color: #93c5fd; text-decoration: none; font-size: 14px; font-weight: 500; }
    .wrap { max-width: 880px; margin: 0 auto; padding: 28px 20px 60px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 22px 24px; margin-bottom: 20px; box-shadow: 0 1px 2px rgba(15,23,42,0.03); }
    h1 { margin: 0 0 6px; font-size: 26px; }
    h2 { margin: 0 0 14px; font-size: 18px; }
    .sub { color: #475569; font-size: 15px; margin: 0 0 22px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
    label.field { display: grid; gap: 5px; font-size: 13px; font-weight: 600; color: #334155; margin-bottom: 14px; }
    label.field span.hint { font-weight: 400; color: #64748b; font-size: 12px; }
    input[type="text"], input[type="email"], select, textarea {
      font: inherit; font-size: 14px; padding: 9px 11px; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; color: #0f172a; width: 100%;
    }
    .btn { display: inline-block; background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 10px 18px; font-size: 14px; font-weight: 600; cursor: pointer; text-decoration: none; }
    .btn:hover { background: #1d4ed8; }
    .btn-dark { background: #0f172a; }
    .btn-dark:hover { background: #1e293b; }
    .btn-outline { background: #fff; color: #0f172a; border: 1px solid #cbd5e1; }
    .flash-ok { background: #ecfdf5; border: 1px solid #6ee7b7; color: #065f46; padding: 12px 16px; border-radius: 10px; margin-bottom: 18px; font-size: 14px; }
    .flash-err { background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b; padding: 12px 16px; border-radius: 10px; margin-bottom: 18px; font-size: 14px; }
    .check-row { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
    .check-row:last-child { border-bottom: none; }
    pre.prompt-box { background: #0f172a; color: #f8fafc; padding: 14px 16px; border-radius: 8px; font-size: 13px; white-space: pre-wrap; margin: 8px 0 0; }
  </style>
</head>
<body>
  <div class="topbar">
    <strong>LiftOff — Point-and-Click Cloud Setup Wizard</strong>
    <a href="/">Open Live Dashboard Preview &rarr;</a>
  </div>
  <div class="wrap">
    <h1>Move Your Agent to the Cloud</h1>
    <p class="sub">No code edits or server commands needed. Configure how your agent runs below, test it on your computer in one click, or ask Claude/Codex to finish cloud launch for you.</p>

    ${flashMessage ? `<div class="flash-ok">${escapeHtml(flashMessage)} <a href="/" style="color:#047857;font-weight:600;margin-left:8px;">View Dashboard &rarr;</a></div>` : ""}
    ${errorMessage ? `<div class="flash-err">${escapeHtml(errorMessage)}</div>` : ""}

    <section class="card">
      <h2>1. Your Computer's Readiness Check</h2>
      <div class="check-row">
        <span><strong>Claude Subscription</strong> (<code>claude</code>)</span>
        ${statusPill(preflight.claudeAuthenticated, "Signed In & Ready", "Not signed in on this computer")}
      </div>
      <div class="check-row">
        <span><strong>ChatGPT Codex Subscription</strong> (<code>codex</code>)</span>
        ${statusPill(preflight.codexAuthenticated, "Signed In & Ready", "Not signed in on this computer")}
      </div>
      <div class="check-row">
        <span><strong>Google Gemini Subscription</strong> (<code>gemini</code>)</span>
        ${statusPill(preflight.geminiAuthenticated, "Signed In & Ready", "Not signed in on this computer")}
      </div>
      <div class="check-row">
        <span><strong>GitHub Connection</strong> (<code>gh</code>)</span>
        ${statusPill(
          preflight.ghAuthenticated,
          `Connected (${preflight.ghAccount ?? "ready"})`,
          preflight.ghInstalled ? "Installed — run gh auth login" : "Optional for local test",
        )}
      </div>
      <div class="check-row">
        <span><strong>Google Cloud</strong> (<code>gcloud</code>)</span>
        ${statusPill(
          preflight.gcloudAuthenticated,
          `Connected (${preflight.gcloudAccount ?? "ready"})`,
          preflight.gcloudInstalled ? "Installed — run gcloud auth login" : "Needed only when deploying to GCP",
        )}
      </div>
    </section>

    <section class="card">
      <h2>2. Bring an Existing Folder or Daily Claude Artifact (Optional)</h2>
      <p style="margin:0 0 10px;font-size:14px;color:#475569;"><strong>Option A — Local Agent Folder:</strong> Paste a folder path (e.g. <code>~/Desktop/my-agent</code>) to import its prompts, skills, and scripts.</p>
      <form method="POST" action="/setup/import" style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
        <input type="text" name="source_dir" placeholder="~/Desktop/my-local-agent" required style="flex:1;min-width:240px;" />
        <button type="submit" class="btn btn-outline">Import Folder</button>
      </form>

      <p style="margin:0 0 8px;font-size:14px;color:#475569;"><strong>Option B — Replicate an Existing Artifact or Prototype by URL:</strong> Paste a link to your Artifact, GitHub Gist, or preview app. LiftOff checks access, converts the UI into your live team app, generates matching <code>agent/RUBRIC.md</code> rules, and pre-wires any detected connectors.${
        customArtifact
          ? ` <strong style="color:#15803d;">(Active: ${escapeHtml(path.basename(customArtifact.filePath))})</strong>`
          : ""
      }</p>
      <form method="POST" action="/setup/save-artifact" style="display:grid;gap:10px;">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <input type="url" name="artifact_url" placeholder="https://gist.github.com/... or https://your-preview-app.com/..." style="flex:1;min-width:260px;" />
          <button type="submit" class="btn btn-dark">Replicate From URL &rarr;</button>
        </div>
        <details style="font-size:13px;color:#475569;">
          <summary style="cursor:pointer;font-weight:600;">Link behind private login? Paste copied Artifact code directly instead</summary>
          <div style="display:grid;gap:8px;margin-top:8px;">
            <select name="artifact_kind" style="max-width:260px;">
              <option value="react" ${customArtifact?.kind === "react" ? "selected" : ""}>React Artifact (.jsx / .tsx)</option>
              <option value="html" ${customArtifact?.kind === "html" ? "selected" : ""}>HTML / JS Artifact (.html)</option>
            </select>
            <textarea name="artifact_code" rows="4" placeholder="If your link requires browser sign-in, click Copy inside the Artifact and paste here...">${escapeHtml(
              customArtifact?.sourceCode ?? "",
            )}</textarea>
            <div><button type="submit" class="btn btn-outline">Replicate Pasted Artifact</button></div>
          </div>
        </details>
      </form>
    </section>

    <section class="card">
      <h2>3. Zero-Code Connectors &amp; Local MCP Sync (Connect Anything)</h2>
      <p style="margin:0 0 10px;font-size:14px;color:#475569;">Already have MCP tools or connectors set up in your local Claude, Codex, Gemini, or Cursor? Share them with your cloud agent in 1 click (API keys are automatically scrubbed out of Git into <code>.secrets.env</code>), or pick any built-in connector below.</p>
      <form method="POST" action="/setup/sync-local-mcps" style="margin:0 0 14px;">
        <button type="submit" class="btn btn-dark">Import My Local Claude / Codex Connectors &rarr;</button>
      </form>
      ${
        activeConnectorBadges.length > 0
          ? `<div style="margin-bottom:12px;font-size:13px;color:#1e3a8a;"><strong>Configured:</strong> ${escapeHtml(activeConnectorBadges.join(" • "))}</div>`
          : ""
      }
      <form method="POST" action="/setup/add-connector" style="display:flex;gap:10px;flex-wrap:wrap;">
        <select name="connector_kind" style="flex:1;min-width:220px;">
          <optgroup label="Inbound Data Sources (Zero-Code)">
            <option value="clay">Clay Enriched Leads/Tables Webhook (INBOUND_WEBHOOK_SECRET)</option>
            <option value="gmail">Google Workspace / Gmail Unread Threads (GMAIL_ACCESS_TOKEN)</option>
            <option value="outlook">Microsoft 365 / Outlook Unread Mail (MS_GRAPH_ACCESS_TOKEN)</option>
            <option value="zendesk">Zendesk Support Tickets (ZENDESK_API_TOKEN)</option>
            <option value="servicenow">ServiceNow Incidents (SERVICENOW_TOKEN)</option>
            <option value="github">GitHub Issues &amp; PRs (GITHUB_TOKEN)</option>
            <option value="jira">Jira Issues via JQL (JIRA_API_TOKEN)</option>
            <option value="linear">Linear Active Issues (LINEAR_API_KEY)</option>
            <option value="slack">Slack Channel Reader (SLACK_READ_TOKEN)</option>
            <option value="clickup">ClickUp List Tasks (CLICKUP_API_TOKEN)</option>
            <option value="hubspot">HubSpot CRM Tickets/Deals (HUBSPOT_ACCESS_TOKEN)</option>
            <option value="sql-postgres">Read-Only PostgreSQL Poller (POSTGRES_READONLY_URL)</option>
            <option value="sql-mysql">Read-Only MySQL Poller (MYSQL_READONLY_URL)</option>
            <option value="sql-sqlite">Read-Only SQLite Poller (SQLITE_READONLY_PATH)</option>
            <option value="inbound-webhook">Signed Inbound Webhook (HMAC-SHA256 / Slack / Stripe)</option>
            <option value="http-json">Any REST JSON API / Feed URL</option>
          </optgroup>
          <optgroup label="Outbound Alerts &amp; Digests">
            <option value="slack-digest">Post Run Summary to Slack (SLACK_WEBHOOK_URL)</option>
            <option value="teams-digest">Post Run Summary to Microsoft Teams (TEAMS_WEBHOOK_URL)</option>
            <option value="webhook-out">Outbound Webhook (Zapier / Make / n8n / PagerDuty)</option>
          </optgroup>
          <optgroup label="1-Click Official MCP Servers (Workspace Tools)">
            <option value="mcp:clay">Clay Enrichment &amp; GTM MCP</option>
            <option value="mcp:postgres">PostgreSQL / Warehouse Read-Only MCP</option>
            <option value="mcp:gdrive">Google Drive &amp; Docs MCP</option>
            <option value="mcp:stripe">Stripe Billing MCP</option>
            <option value="mcp:slack">Slack Workspace MCP</option>
            <option value="mcp:clickup">ClickUp MCP</option>
            <option value="mcp:hubspot">HubSpot CRM MCP</option>
            <option value="mcp:linear">Linear MCP</option>
            <option value="mcp:github">GitHub MCP</option>
            <option value="mcp:notion">Notion MCP</option>
          </optgroup>
        </select>
        <input type="text" name="connector_target" placeholder="Query / JQL / Channel ID / owner/repo / SELECT ... / URL" style="flex:1;min-width:220px;" />
        <button type="submit" class="btn btn-outline">Add Connector</button>
      </form>
    </section>

    <section class="card">
      <h2>4. Plain-English Agent Settings</h2>
      <form method="POST" action="/setup/save">
        <div class="grid-2">
          <label class="field">
            Agent Name
            <span class="hint">Shown at the top of your dashboard and reports</span>
            <input type="text" name="agent_name" value="${escapeHtml(currentName)}" required />
          </label>

          <label class="field">
            Which Model or Subscription Should Power It?
            <span class="hint">Use flat-rate subscriptions OR open-source models (Llama, Qwen, DeepSeek, Mistral)</span>
            <select name="cli">
              <option value="claude" ${currentCli === "claude" ? "selected" : ""}>Claude Subscription (Pro / Max / Team)</option>
              <option value="codex" ${currentCli === "codex" ? "selected" : ""}>ChatGPT Subscription (Plus / Pro / Team Codex)</option>
              <option value="gemini" ${currentCli === "gemini" ? "selected" : ""}>Google Gemini Subscription (Google One AI / Workspace)</option>
              <option value="ollama" ${currentCli === "ollama" ? "selected" : ""}>Open-Source via Ollama (Llama, Qwen, DeepSeek, Gemma, Mistral)</option>
              <option value="openai-compat" ${currentCli === "openai-compat" ? "selected" : ""}>OpenAI-Compatible Server (vLLM, LM Studio, llama.cpp, OpenRouter)</option>
              <option value="opencode" ${currentCli === "opencode" ? "selected" : ""}>OpenCode CLI (75+ Open-Source &amp; Cloud Models)</option>
              <option value="mock" ${currentCli === "mock" ? "selected" : ""}>Instant Offline Demo (No login needed)</option>
            </select>
          </label>
        </div>

        <div class="grid-2">
          <label class="field">
            How Does Your Agent Work?
            <span class="hint">Choose "Folder / Skills" if you imported a local project above</span>
            <select name="mode">
              <option value="hybrid" ${currentMode === "hybrid" ? "selected" : ""}>Hybrid — Evaluate items + write executive summary (Recommended)</option>
              <option value="team" ${currentMode === "team" ? "selected" : ""}>Multi-Agent Team — Orchestrator &rarr; Implementers &rarr; QA Reviewer (agent/team.json)</option>
              <option value="workspace" ${currentMode === "workspace" ? "selected" : ""}>Folder / Skills Agent — Run my agent/workspace/ project</option>
              <option value="pipeline" ${currentMode === "pipeline" ? "selected" : ""}>Structured Triage — Score items against the rules below</option>
            </select>
          </label>

          <label class="field">
            Timezone
            <span class="hint">Used for your schedule</span>
            <select name="timezone">
              ${COMMON_TIMEZONES.map(
                (tz) => `<option value="${tz}" ${tz === currentTimezone ? "selected" : ""}>${tz}</option>`,
              ).join("")}
            </select>
          </label>
        </div>

        <div class="grid-2">
          <label class="field">
            Quick Schedule Preset
            <span class="hint">Pick a common schedule or type any plain-English schedule on the right</span>
            <select onchange="if(this.value) document.getElementById('schedule-input').value = this.value;">
              <option value="">-- Choose a preset to fill in --</option>
              ${SCHEDULE_PRESETS.map(
                (p) => `<option value="${escapeHtml(p.expression)}">${escapeHtml(p.label)}</option>`,
              ).join("")}
            </select>
          </label>

          <label class="field">
            When Should It Run? (Plain English)
            <span class="hint">Currently: ${escapeHtml(schedulePreview)}</span>
            <input id="schedule-input" type="text" name="schedule" value="${escapeHtml(currentSchedule)}" placeholder="e.g. Weekdays at 8:30am, Every hour, Mondays at 9am" required />
          </label>
        </div>

        <div class="grid-2">
          <label class="field">
            Google Cloud Project (For Cloud Launch)
            <span class="hint">Select from your Google account or type your Project ID</span>
            ${
              preflight.gcpProjects.length > 0
                ? `<select name="gcp_project_id">${projectOptions}</select>`
                : `<input type="text" name="gcp_project_id" value="${escapeHtml(currentProject)}" placeholder="my-gcp-project-id (optional for local test)" />`
            }
          </label>

          <label class="field">
            Who Can View &amp; Manage the Web Dashboard?
            <span class="hint">Comma-separated Google / work email addresses</span>
            <input type="text" name="admin_emails" value="${escapeHtml(currentEmails)}" placeholder="you@company.com, colleague@company.com" />
          </label>
        </div>

        <div class="grid-2">
          <label class="field">
            If This Account Runs Out of Usage / Credits
            <span class="hint">Mid-task progress is always saved so nothing is lost</span>
            <select name="quota_policy">
              <option value="automatic" ${currentQuotaPolicy === "automatic" ? "selected" : ""}>Switch automatically through my backup accounts &amp; send alert</option>
              <option value="pause" ${currentQuotaPolicy === "pause" ? "selected" : ""}>Pause, save progress &amp; message me before switching</option>
            </select>
          </label>

          <label class="field">
            Backup Accounts or Models in Order (Optional)
            <span class="hint">Comma-separated, e.g. <code>codex:seat2, codex:seat3, claude</code></span>
            <input type="text" name="fallback_chain" value="${escapeHtml(currentFallbackChain)}" placeholder="e.g. codex:seat2, codex:seat3, claude, ollama" />
          </label>
        </div>

        <label class="field">
          Memory &amp; Self-Improvement Mode
          <span class="hint">Remembers context across runs (even if the cloud VM restarts!) and learns from your dashboard overrides</span>
          <select name="self_improve_mode">
            <option value="propose" ${currentSelfImprove === "propose" ? "selected" : ""}>Guided Learning (Recommended) — Proposes new rules for 1-click approval</option>
            <option value="autonomous" ${currentSelfImprove === "autonomous" ? "selected" : ""}>Autonomous Self-Editing — Automatically activates learned rules</option>
            <option value="off" ${currentSelfImprove === "off" ? "selected" : ""}>Memory Only — Keep cross-run memory, disable automatic rule proposals</option>
          </select>
        </label>

        <label style="display:flex;align-items:center;gap:8px;font-size:14px;font-weight:500;margin:4px 0 16px;">
          <input type="checkbox" name="ui_enabled" value="true" ${currentUiEnabled ? "checked" : ""} />
          Include the private Web Dashboard (uncheck to run quietly in the background with no web UI)
        </label>

        <label class="field">
          Agent Instructions &amp; Rules (Plain English)
          <span class="hint">Saved to <code>agent/RUBRIC.md</code> — tell your agent how to prioritize and summarize items</span>
          <textarea name="rubric_content" rows="7">${escapeHtml(rubricText)}</textarea>
        </label>

        <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:14px 16px;margin-bottom:18px;font-size:13px;color:#1e3a8a;">
          <strong>Current Cost Preview (${escapeHtml(costPreview.platformLabel)}): $${costPreview.standaloneMonthlyUsd.toFixed(2)}/mo server &bull; $0.00/mo AI token bills</strong>
          <ul style="margin:6px 0 0;padding-left:18px;">
            <li><strong>Zero Per-Token API Bills:</strong> Pay-per-token keys (<code>ANTHROPIC_API_KEY</code>, <code>OPENAI_API_KEY</code>, <code>GEMINI_API_KEY</code>, and Vertex AI billing) are automatically stripped at runtime. Your cloud server signs into your flat-rate subscription via your web browser instead.</li>
            <li><strong>Add, Pause, or Check Cost Anytime:</strong> Open the <a href="/agents" style="color:#1d4ed8;font-weight:600;">Agents &amp; Cost</a> tab in your dashboard (or just ask <em>"What is this costing me?"</em> / <em>"Pause my agent"</em> in chat).</li>
          </ul>
        </div>

        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;">
          <button type="submit" class="btn">Save My Settings</button>
        </div>
      </form>
    </section>

    <section class="card">
      <h2>5. Test Locally, Connect Your Local AI Apps &amp; Launch to the Cloud</h2>
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:14px;">
        <form method="POST" action="/setup/test-run" style="margin:0;">
          <button type="submit" class="btn btn-dark">Run a Practice Test Now</button>
        </form>
        <form method="POST" action="/setup/install-mcp" style="margin:0;">
          <button type="submit" class="btn btn-outline">Connect My Local Claude / Codex / Gemini</button>
        </form>
        <a href="/" class="btn btn-outline">Open Dashboard Preview</a>
      </div>
      <p style="margin:0 0 16px;font-size:13px;color:#475569;"><strong>Tip:</strong> Clicking <em>Connect My Local Claude / Codex / Gemini</em> lets your everyday desktop &amp; terminal chats read your cloud agent's already-analyzed SQLite findings in milliseconds—instead of re-querying every tool from scratch!</p>
      <p style="margin:0;font-size:14px;color:#334155;"><strong>Ready to put it in the cloud (Google Cloud, DigitalOcean, Cloudflare, Fly.io, or AWS Lightsail)?</strong> Open <code>claude</code> or <code>codex</code> in this folder and type:</p>
      <pre class="prompt-box">/launch</pre>
      <p style="margin:8px 0 0;font-size:13px;color:#64748b;">(Or paste: <em>"Deploy my saved agent to DigitalOcean / Google Cloud / Fly.io step by step."</em>)</p>
    </section>
  </div>
</body>
</html>`;
}
