import { escapeHtml as h } from "../agent/report.ts";
import { offboardInventory, type previewOffboard, scopeLabels } from "../onboarding/offboard.ts";

export type Review = Awaited<ReturnType<typeof previewOffboard>> & { nonce: string; expires: number };

export function renderOffboard(repoDir: string, review?: Review) {
  const start = '<section class="studio-panel guide" id="offboard"><h2>Remove an agent or server</h2>';
  if (review) {
    return start + `<h3>${h(scopeLabels[review.scope])}</h3><p>${h(review.agent.name)} · ${h(review.agent.host)}</p>
      <p>${h(review.agent.dir)}</p>
      ${review.resources.length ? `<ul>${review.resources.map(r => `<li>${h(r)}</li>`).join("")}</ul>` : ""}
      <p>${h(review.warning)}</p>
      <form method="POST" action="/setup/offboard" data-busy-label="Confirming...">
        <input type="hidden" name="nonce" value="${h(review.nonce)}" />
        <label for="offboard-confirm">Type <strong>${h(review.phrase)}</strong> to confirm within five minutes.</label>
        <input id="offboard-confirm" name="phrase" type="text" required autocomplete="off" />
        <div class="quick-actions-row"><a class="btn btn-outline" href="/setup#offboard">Cancel</a>
        <button class="btn btn-primary" type="submit">${h(scopeLabels[review.scope])}</button></div>
      </form></section>`;
  }
  try {
    const agents = offboardInventory({ cwd: repoDir });
    return start + (agents.length ? `<p>Select one agent to review what will change. No files or services change until you confirm.</p>
      ${agents.map(a => `<details><summary>${h(a.name)} · ${h(a.provider)}${a.host === a.provider ? "" : " · " + h(a.host)}</summary>
        <p>${h(a.dir)}</p><p>${h(a.note)}</p>
        <form action="/setup/offboard" method="POST" data-busy-label="Reviewing...">
          <input type="hidden" name="key" value="${a.key}"/>
          <label for="scope-${a.key}">What should LiftOff remove?</label>
          <select id="scope-${a.key}" name="scope">${a.scopes.map(scope => `<option value="${scope}">${h(scopeLabels[scope])}</option>`).join("")}</select>
          <button class="btn btn-outline" type="submit">Review selection</button>
        </form></details>`).join("")}` : "<p>No agents listed on this computer.</p>") + "</section>";
  } catch {
    return start + "<p>Cannot read the fleet list. Check permissions on the agent folders and registry before making changes.</p></section>";
  }
}
