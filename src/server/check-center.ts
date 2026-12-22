import { escapeHtml as h } from "../agent/report.ts";
import { LOCAL_INTERVALS, type LocalCheckStatus } from "../onboarding/local-checks.ts";
import type { PracticePreviewFinding } from "../onboarding/recipes.ts";
import type { NotificationDeliveryReport } from "../storage/db.ts";

function when(at?: string) {
  return at ? h(new Date(at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "medium" })) : "None yet";
}

export function renderFindings(findings: (PracticePreviewFinding & { change?: string })[]) {
  const list = (rows: typeof findings) => `<ul class="preview-findings">${rows.map(f => `
    <li class="preview-finding-row">
      <span>${f.change ? `<strong>${h(f.change)}</strong> · ` : ""}${h(f.title)}</span>
      <span class="badge ${f.priority === "low" ? "badge-ok" : "badge-warn"}">${h(f.label)}</span>
      <div class="finding-detail">${h(f.explanation)} ${h(f.nextStep)}</div>
    </li>`).join("")}</ul>`;
  if (!findings.length) return "";
  return list(findings.slice(0, 3)) + (findings.length > 3
    ? `<details><summary>See ${findings.length - 3} more</summary>${list(findings.slice(3))}</details>` : "");
}

function frequency(minutes: number) {
  if (minutes === 1440) return "Every 24 hours";
  if (minutes === 60) return "Every hour";
  if (minutes > 60) return "Every " + minutes / 60 + " hours";
  return minutes === 1 ? "Every minute" : "Every " + minutes + " minutes";
}

export function renderCheckCenter(state: LocalCheckStatus) {
  if (!state) return "";
  const [last, ...prior] = state.results;
  const current = last && last.at === state.lastSuccess && (!state.importedAt || state.importedAt <= last.at);
  const savedRows = current && state.snapshot && !state.active && !state.blocked && !state.busy && !last?.error && Boolean(last?.count);
  const retrying = state.active && !state.busy && Boolean(last?.error);
  const mode = state.blocked ? "Agent paused or locked" : state.busy ? "Checking now" :
    retrying ? "Last check failed" : state.active ? "Running" :
    state.paused ? "Paused" : state.interval ? "Stopped" : savedRows ? "Saved" : "Saved · schedule off";
  const result = (row: NonNullable<typeof last>) => row.error
    ? `<p class="badge badge-warn">Check failed</p><p>${h(row.error)}</p>`
    : row.count ? `<p>${row.count} checked · ${row.attention} flagged for attention${row.count > row.findings.length ? " · showing the first 100" : ""}</p>${row.comparedTo && state.results.some(previous => previous.at === row.comparedTo) ? `<p><a href="#previous-${Date.parse(row.comparedTo)}">Since ${when(row.comparedTo)}</a> · ${["New", "Recurring", "Resolved"].map(label => row.findings.filter(f => f.change === label).length + " " + label.toLowerCase()).join(" · ")}</p>` : ""}${renderFindings(row.findings)}`
      : `<p>${state.label === "Meta Ads" ? "No campaign data returned for today. This does not establish zero spend." :
          state.snapshot ? "No saved rows. Paste new rows to continue." : "No new records or page changes returned."}</p>`;
  const input = `<input type="hidden" name="source" value="${h(state.key)}" />`;
  const anchor = state.snapshot ? "use-data" : state.type === "google-sheets" ? "google-sheets-" + state.recipe :
    state.type === "meta-spend" || state.type === "hubspot-calls" ? "business-account" : "practice-preview-card";
  const sourceLink = `/setup?demo=${encodeURIComponent(state.recipe)}#${anchor}`;
  const guidance = state.blocked ? "Checks are on hold. Review the pause or lock in your agent settings."
    : state.busy ? "Reading your source. Results will appear here."
    : last?.error ? "Your settings are saved. Fix the problem below and retry the check."
    : !current ? "Check your saved data once to finish setup."
    : !last.count ? "Your source is saved. Review the empty result below before relying on this check."
    : state.snapshot ? "Setup complete. You can reopen these results on this computer."
    : state.active && state.nextAt && state.timer?.next === state.nextAt ? "Setup complete. Keep this computer awake and Setup Studio open for repeat checks."
    : "Your result is saved. Choose how often to check again, or leave checks off and come back when you need them.";
  return `<section id="local-checks" class="studio-panel guide" aria-labelledby="check-title" data-active="${state.active}" data-last="${h(last?.at ?? "")}">
    <div class="preview-card-head"><h2 id="check-title">${!prior.length ? "Step 3 of 3 · " : ""}Local checks</h2>
      <strong class="badge ${(state.active && !last?.error) || savedRows ? "badge-ok" : "badge-warn"}">${mode}</strong></div>
    <p role="status">${guidance}</p>
    ${last ? `<h3>Latest check${last.error ? " · " + when(last.at) : ""}</h3>${result(last)}` : ""}
    <dl class="check-grid">
      <div><dt>Source</dt><dd>${h(state.label)}</dd></div>
      <div><dt>Last successful read</dt><dd>${when(state.lastSuccess)}</dd></div>
      <div><dt>${retrying ? "Next retry" : "Next check"}</dt><dd>${state.nextAt ? when(state.nextAt) : state.busy && state.active ? "After this check" : "Not scheduled"}</dd></div>
      <div><dt>Results go to</dt><dd>This screen only</dd></div>
    </dl>
    ${state.snapshot ? "" : "<p>Times are local. No AI or hosting fees for these checks. Connected services may charge for reads.</p>"}
    ${state.snapshot ? `<p>${state.importedAt ? "Paste fresh rows when the data changes. Keep each row’s name unique and consistent to compare results." : "Saved rows missing. Paste them again to continue."}</p>`
      : `<p><a href="${sourceLink}">Review or reconnect ${h(state.label)}</a>${state.active ? " · Pause checks before changing accounts." : ""}</p>`}
    ${state.importedAt && last && state.importedAt > last.at ? "<p role='status'>Rows changed since the latest check. Check once to update these results.</p>" : ""}
    ${state.problem ? `<p role="alert">${h(state.problem)}</p>` : ""}
    ${state.blocked ? `<p><a href="${sourceLink}">Review your source</a></p>` : `
      ${!state.snapshot && !state.active ? "<p>Repeat checks stop when you quit Setup Studio or this computer sleeps.</p>" : ""}
      <div class="quick-actions-row">
        ${state.snapshot && !state.active ? `<a class="btn btn-primary" href="${sourceLink}">Update rows or connect an account</a>` : `
        <form method="POST" action="/setup/checks" data-busy-label="Updating...">
          ${input}
          ${state.active ? `<input name="action" type="hidden" value="pause" />
            <button class="btn btn-primary" type="submit">Pause checks</button>`
          : `<input name="action" type="hidden" value="start" />
            <label for="frequency">Check now and repeat</label>
            <div class="check-controls">
              <select id="frequency" name="interval">${LOCAL_INTERVALS.map(n => `<option value="${n}"${n === (state.interval ?? 60) ? " selected" : ""}>${frequency(n)}</option>`).join("")}</select>
              <button type="submit" class="btn btn-primary"${state.busy ? " disabled" : ""}>${state.interval ? "Resume checks" : "Start local checks"}</button>
            </div>`}
        </form>`}
        <form method="POST" action="/setup/checks" data-busy-label="Checking...">${input}
          <input name="action" type="hidden" value="check" />
          <button type="submit" class="btn btn-outline"${state.busy ? " disabled" : ""}>${last?.error ? "Retry check" : "Check once"}</button>
        </form>
      </div>
      ${state.active && state.interval ? `<p>${frequency(state.interval)} after each completed check. Pausing stops future checks. An ongoing read can finish.</p>` : ""}
    `}
    <p id="check-update" role="status"></p>

    ${prior.length ? `<details><summary>Past checks (${prior.length})</summary>${prior.map(row => `<details id="previous-${Date.parse(row.at)}"><summary>${when(row.at)} · ${row.trigger} · ${row.error ? "failed" : row.attention + " flagged"}</summary>${result(row)}</details>`).join("")}</details>` : ""}
    ${!state.snapshot ? `<details><summary>Disconnect this source</summary>
      <form method="POST" action="/setup/checks" data-busy-label="Disconnecting...">${input}
        <input type="hidden" name="action" value="disconnect" />
        <p>This pauses local checks, removes the source from the agent and keeps previous results. For Meta, HubSpot and Google Sheets, it removes the account token stored by Setup Studio. Environment credentials and provider permissions remain.</p>
        <label class="consent"><input type="checkbox" name="confirmed" value="yes" required /> Disconnect ${h(state.label)} from this agent.</label>
        <button type="submit" class="btn btn-outline">Disconnect</button>
      </form></details>` : ""}
    <p>Advanced AI schedules and notifications run separately. <a href="#trial">Choose a silent AI trial</a> or <a href="#step-settings">Review advanced settings</a></p>
  </section>`;
}

export interface PendingDelivery { runId: string; delivery: NotificationDeliveryReport }

export function renderPendingDeliveries(pending: PendingDelivery[] | null) {
  if (!pending) return '<p role="alert">Unable to load notification history. Review the runner logs before sending again.</p>';
  if (!pending.length) return "";
  return `<section id="delivery-review" class="studio-panel guide"><h2>Review agent notifications</h2>
    <p>For unconfirmed attempts, check the receiving service first. A timeout can happen after a message arrives.</p>
    ${pending.map(({ runId, delivery }) => delivery.destinations.filter(d => d.status === "failed" || d.status === "unknown").map(d => `
      <form method="POST" action="/setup/delivery" data-busy-label="Updating...">
        <h3>${h(d.id)} · ${d.status === "unknown" ? "Unconfirmed" : "Failed"}</h3>
        <p>Run ${h(runId)} · ${h(d.reason)}</p>
        <input type="hidden" name="run" value="${h(runId)}" />
        <input type="hidden" name="destination" value="${h(d.id)}" />
        <input type="hidden" name="attempt" value="${d.attempt ?? 0}" />
        <label class="consent"><input type="checkbox" required name="confirmed" value="yes" /> I checked this destination and run.</label>
        <div class="quick-actions-row">${d.status === "unknown" ?
          '<button class="btn btn-outline" name="outcome" value="received">Mark received</button><button class="btn btn-outline" name="outcome" value="missing">Mark missing</button>' :
          (d.type === "configuration" ? "" : '<button class="btn btn-primary" name="outcome" value="retry">Send to this destination</button>') +
          '<button class="btn btn-outline" name="outcome" value="dismiss">Close without sending</button>'}
        </div>
      </form>`).join("")).join("")}</section>`;
}
