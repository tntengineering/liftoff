import { publishBlocked, reviewDigest } from "../agent/action-queue.ts";
import { escapeHtml as html } from "../agent/report.ts";
import type { Attempt } from "../agent/run-ledger.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import type { StagedActionRecord } from "../storage/db.ts";
import type { ViewerContext } from "./auth.ts";
import type { Operations } from "./operations.ts";
import { pageShell } from "./views.ts";

const style = `<style>
.ops { overflow-wrap:anywhere }
.ops h1 { margin:0; font-size:clamp(1.9rem,4vw,2.5rem) }
.ops h2 { margin:28px 0 6px; font-size:1.35rem }
.ops p,.ops small { color:var(--text-secondary); line-height:1.55; max-width:72ch }
.ops small { display:block; font-size:.84rem; margin-top:4px }
.ops nav,.ops form,.ops .heading { display:flex; flex-wrap:wrap; align-items:center; gap:10px }
.ops .heading { justify-content:space-between }
.ops nav { gap:0; border-bottom:1px solid var(--outline); margin:20px 0 }
.ops nav a { color:var(--text-secondary); text-decoration:none; padding:13px 16px; border-bottom:2px solid transparent; font-weight:500 }
.ops nav a:hover,.ops summary:hover { background:var(--bg-subtle) }
.ops nav [aria-current] { color:var(--text-primary); border-color:var(--accent) }
.ops .line { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.35fr); gap:18px; padding:18px 4px; border-bottom:1px solid var(--outline); align-items:baseline }
.ops .line > * { min-width:0 }
.ops .attention { color:var(--accent-text) }
.ops details { border-bottom:1px solid var(--outline); padding:0 4px }
.ops summary { cursor:pointer; padding:17px 0; line-height:1.55 }
.ops details[open] { padding-bottom:18px }
.ops code,.ops pre { font: .86rem/1.6 var(--font-mono); white-space:pre-wrap; overflow-wrap:anywhere }
.ops pre { padding:14px; background:var(--bg-subtle); max-height:55vh; overflow:auto }
.ops form { margin-top:16px }
.ops input { margin-left:6px; min-height:44px; color:inherit; background:var(--bg-surface); border:1px solid var(--outline-strong); padding:8px; font:inherit }
.ops .btn { min-height:44px; cursor:pointer }
.ops .btn:not(.btn-secondary) { background:#bf2400; color:white; border-color:#bf2400 }
.ops .btn:not(.btn-secondary):hover { background:#981d00 }
@media(max-width:700px) {
 .ops .line { grid-template-columns:1fr; gap:8px }
 .ops nav a { font-size:.9rem; padding:12px 6px; flex:auto; text-align:center }
 .ops .btn { flex:auto }
}
</style>`;

function date(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Unrecorded";
  return new Date(value).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function health(data: Operations, admin: boolean) {
  const { agents, recovery } = data;
  return `<h2>Agent health</h2>
    <p>${admin ? "Agents that need attention appear first. Open each agent’s dashboard for its runs and approvals." :
      "Check the last successful run and the next confirmed start."}</p>
    ${agents.map(agent => `<div class="line">
      <div><strong>${html(agent.name)}</strong><small>${html(agent.location)}</small></div>
      <div><strong class="${agent.rank < 2 ? "attention" : ""}">${html(agent.state)}</strong>
        ${agent.quota ? "<small>Usage limit reported</small>" : ""}
        ${agent.deliveryIssue ? "<small>Check notification delivery</small>" : ""}
        <small>Last success · ${date(agent.lastSuccess || agent.localCheck?.last)}</small>
        ${agent.next || agent.localCheck?.next ? `<small>Next · ${date(agent.next || agent.localCheck?.next)}</small>` : ""}
      </div><div>${html(agent.nextAction)}
        ${agent.pending ? `<small><a class="link" href="?view=approvals">Review pending decisions (${agent.pending})</a></small>` : ""}
      </div></div>`).join("")}
    ${recovery ? `<details><summary>Missed runs · ${recovery.minutes ? "Recover within " + recovery.minutes + " minutes" : "Recovery off"}</summary>
      <p>After downtime, the local daemon can catch up on one run, the most recent one inside your window. Paused schedules stay paused.</p>
      ${recovery.last ? `<p>Last attempt · ${html(recovery.last.slot)} · ${html(recovery.last.status)}${recovery.last.recovered ? " · recovered" : ""}</p>` : ""}
      ${data.daemon ? `<form method="post" action="/operations/recovery">
        <label>Recovery window in minutes <input type="number" name="minutes" min="1" max="1440" required value="${recovery.minutes || 60}"></label>
        <button class="btn" type="submit">${recovery.minutes ? "Save window" : "Enable recovery"}</button></form>
        ${recovery.minutes ? '<form method="post" action="/operations/recovery"><button class="btn btn-secondary" type="submit" name="minutes" value="0">Turn off recovery</button></form>' : ""}` :
        "<p>In this agent’s folder, use <code>liftoff recovery enable 60</code> for a one-hour window or <code>liftoff recovery disable</code> to turn it off. System timers keep their own settings.</p>"}
    </details>` : ""}
    ${admin ? `<details><summary>Update or roll back the engine</summary>
      <p>In the agent folder, run <code>liftoff upgrade plan</code> to check versions and see the command to switch. For a compatible managed server, add <code>--vm</code> to each upgrade command.</p>
      <p>Use <code>liftoff upgrade rollback</code> to switch back. Restart long-running processes after a switch. Your workspace and run history stay in place.</p></details>` : ""}`;
}

function runHistory(data: Operations) {
  const checks = data.checks.map(check => `<div class="line">
    <div>${date(check.at)}<small>${html(check.trigger)}${check.durationMs === undefined ? "" : " · " + check.durationMs + " ms"}</small></div>
    <strong>${check.failed ? "Check failed" : check.attention + " of " + check.count + " need attention"}</strong>
    <div>${check.failed ? "Check the source in Setup Studio." : check.changes !== undefined ? check.changes + " newly flagged" : ""}</div>
  </div>`).join("");
  return `<h2>Execution history</h2>${data.attempts.length ?
    "<p>Up to 50 recent attempts. Open a run for details.</p>" + data.attempts.map(runRow).join("") :
    "<p>No run history yet. Previews stay separate from scheduled work.</p>"}
    ${checks ? "<h2>Setup Studio checks</h2>" + checks : ""}`;
}

function runRow(run: Attempt) {
  const seconds = (Date.parse(run.end) - Date.parse(run.start)) / 1000;
  const elapsed = Number.isFinite(seconds) && seconds >= 0 ? (seconds < 60 ? seconds.toFixed(1) + " s" :
    Math.floor(seconds / 60) + " min " + Math.floor(seconds % 60) + " s") : "Duration unknown";
  const delta = run.change === undefined ? "" : run.change === 0 ? " · no change" :
    " · " + (run.change > 0 ? "+" : "") + run.change + " since the previous completed run";
  return `<details><summary>${date(run.start)} · <strong class="${run.outcome === "completed" ? "" : "attention"}">${html(run.outcome)}</strong> · ${elapsed}
    <small>${run.reason ? html(run.reason) : run.attention === undefined ? "No item counts" :
      run.attention + " of " + run.items + " need attention" + delta}${run.delivery ? " · Delivery " + html(run.delivery) : ""}</small>
    </summary>
    <code>${html(run.id)}</code><p>${html(run.cli || "CLI unknown")}${run.model ? " / " + html(run.model) : ""}${run.resumed ? " · Resumed from a checkpoint" : ""}</p>
    ${run.changes ? `<p>New items · ${run.changes.added}<br>No longer listed · ${run.changes.removed}<br>Changed status, priority, owner, next step or attention · ${run.changes.changed}</p>` : ""}
    ${run.items === undefined ? "<p>Check the runner logs for this run ID.</p>" :
      `<p>${run.evaluated ?? "Unknown"} evaluations · ${run.cached ?? "Unknown"} cache hits · ${run.retries ?? "Unknown"} retries · ${run.proposed ?? "Unknown"} actions proposed</p>
      <a class="link" href="/?native=1&amp;run=${encodeURIComponent(run.id)}">Open run report</a>`}
    </details>`;
}

function decisions(id: string, digest: string, label: string, patch: boolean, blocked: boolean) {
  return `<form method="post" action="${patch ? "/operations/review" : "/actions/decide"}">
    <input type="hidden" name="action_id" value="${html(id)}">
    <input type="hidden" name="review_digest" value="${digest}">
    ${blocked ? "<p>Resolve the draft checks before publishing.</p>" :
      `<button class="btn" type="submit" name="decision" value="approve">${label}</button>`}
    <button class="btn btn-secondary" type="submit" name="decision" value="dismiss">Dismiss</button></form>`;
}

function connectedDraft(action: StagedActionRecord) {
  return action.payload.mcpLogicalTarget === true && !/^https?:\/\//i.test(action.target);
}

function destination(action: StagedActionRecord) {
  if (connectedDraft(action)) return "Connected publishing tool";
  if (action.kind === "computer_use_action") return "Browser task";
  try {
    return new URL(action.target).hostname || "Check this action’s destination";
  } catch {
    return action.kind === "slack_message" ? "Configured Slack channel" :
      action.kind === "teams_message" ? "Configured Teams channel" : "Default outbound webhook";
  }
}

function approvals(data: Operations, viewer: ViewerContext) {
  return `<h2>Pending decisions</h2>
    <p>${viewer.canEdit ? "Open an action to check what will happen before you decide." : "Ask an editor or admin to decide on these actions."}
    ${viewer.isAdmin ? "Coding reviews cover patches saved on this server." : "Only admins can review code."}</p>
    ${data.actions.map(action => {
      const draft = Boolean(action.payload.stagingTwinId);
      const label = draft ? "Publishing draft" : "Action";
      const title = draft ? action.title.replace(/^\[[^\]]+ Draft\] /, "") : action.title;
      return `<details><summary>${label} · ${html(scrubSecrets(title))}<small>${date(action.createdAt)} · ${html(destination(action))}</small></summary>
        <p>${html(scrubSecrets(action.rationale))}</p>
        ${draft ? `<p><a class="link" href="/actions/${encodeURIComponent(action.id)}/preview">See the draft and its checks</a></p>` : ""}
        ${viewer.canEdit ? `<p>${connectedDraft(action) ? "Approval marks this draft ready for publishing." : "Approval runs this action immediately."}</p>
          <details><summary>Inspect the action data</summary><pre>${html(scrubSecrets(JSON.stringify(scrubJsonValue(action.payload), null, 2)))}</pre></details>
          ${decisions(action.id, reviewDigest(action), draft ? "Approve publishing" : "Approve and run", false, publishBlocked(action))}` : ""}
        </details>`;
    }).join("")}
    ${data.patches.map(row => `<details><summary>Coding change · ${html(row.id)}<small>Base commit · ${html(row.base)}</small></summary>
      <p>Approval checks this patch on copies and records your decision. Your project, branches and pull requests stay as they are.</p>
      ${row.hasOutput ? "<p>Check the coding report for any branch or draft created earlier.</p>" : ""}
      <pre>${html(row.diff)}</pre>${decisions(row.id, row.digest, "Check and approve patch", true, false)}</details>`).join("")}
    ${data.pending || data.warnings.length ? "" : "<p>No pending decisions for this agent.</p>"}
    <p><a class="link" href="/actions">See past actions</a></p>`;
}

function usage(data: Operations) {
  const { fleet, checkpoint } = data;
  return `<h2>Model usage</h2>
    ${data.quota && !checkpoint ? '<p class="attention">The latest run hit a usage limit. Check the provider before retrying.</p>' : ""}
    ${checkpoint ? `<p class="attention">${data.quota ? "Usage limit reported by" : "Run interrupted on"} ${html(checkpoint.cli)} · ${date(checkpoint.at)}. Progress is saved. Check account availability before resuming.</p>` : ""}
    <p>${data.attempts.length ? "Based on the latest " + data.attempts.length + " recorded attempts for this agent. Counts include only runs with usage records." : "Usage appears after the agent runs."}
    Models reflect configuration. Check your provider for remaining credits and charges.</p>
    ${data.usage.map(row => `<div class="line"><strong>${html(row.label)}</strong><div>${row.runs} attempts<small>${row.measured} with usage records</small></div>
       <div>${row.measured ? `${row.evaluated} evaluations · ${row.cached} cache hits<small>${row.switches} account or model switches${row.limits ? " · " + row.limits + " triggered by usage limits" : ""}</small>` : "Usage unavailable"}</div></div>`).join("")}
    ${fleet ? `<h2>Estimated hosting costs</h2>
      ${fleet.agents.length ? `<p><strong>$${fleet.costReport.totalMonthlyUsd.toFixed(2)} per month</strong> · $${fleet.costReport.totalMonthToDateUsd.toFixed(2)} prorated this month</p>
        <p>Estimates use saved settings and split shared servers across agents. Check your cloud bill for actual charges.</p>
        ${fleet.agents.map(agent => `<div class="line"><strong>${html(agent.name)}</strong><div>${html(agent.platform)}${agent.coHostedAgentsCount > 1 ? " · shared" : ""}</div><div>$${agent.effectiveMonthlyUsd.toFixed(2)} / month</div></div>`).join("")}` : "<p>No registered hosting settings found.</p>"}` : ""}`;
}

export function renderOperations(agentName: string, viewer: ViewerContext, data: Operations, view: string | null, flashMessage?: string) {
  const tabs = new Map([["health", "Health"], ["runs", "Runs"], ["approvals", "Approvals" + (data.pending ? " (" + data.pending + ")" : "")], ["usage", "Usage"]]);
  const tab = view && tabs.has(view) ? view : "health";
  const content = tab === "approvals" ? approvals(data, viewer) : tab === "usage" ? usage(data) :
    tab === "runs" ? runHistory(data) : health(data, viewer.isAdmin);
  return pageShell({ title: "Operations", activeNav: "operations", agentName, viewer, flashMessage,
    bodyHtml: `${style}<section class="ops"><div class="heading"><h1>Operations</h1><a class="link" href="?view=${tab}&amp;refresh=1">Refresh</a></div>
      <nav aria-label="Operations">${[...tabs].map(([key, name]) =>
        `<a href="?view=${key}"${key === tab ? ' aria-current="page"' : ""}>${name}</a>`).join("")}</nav>
      ${data.warnings.map(warning => `<p role="status">${html(warning)}</p>`).join("")}
      ${content}</section>` });
}
