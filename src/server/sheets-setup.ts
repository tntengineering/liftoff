import type { RawSignalItem } from "../agent/collector.ts";
import { collectGoogleSheetsSignals, googleSheetsSource, isSheetsRecipe, sheetsCredentials } from "../agent/google-sheets.ts";
import { buildOAuthAuthorizationUrl, inspectOAuthProviderStatus } from "../onboarding/oauth-connect.ts";
import { applyStarterRecipe, recipeNeedsReplacement } from "../onboarding/recipes.ts";

export function renderSheetsSetup(repoDir: string, recipeId: string, needsReplacement: boolean): string {
  if (!isSheetsRecipe(recipeId)) return "";
  const { connected, hasClientId } = inspectOAuthProviderStatus(repoDir, "google-sheets");
  const anchor = `google-sheets-${recipeId}`;
  const recipeInput = `<input type="hidden" name="recipe_id" value="${recipeId}" />`;
  const columns = recipeId === "ad-spend-guard"
    ? "Put campaign names in A, spend in B and budget in C. Use the same currency for both amounts."
    : "Put lead references in A and short call notes in B. Leave out names, phone numbers and other personal details.";
  return `<details id="${anchor}"${connected ? " open" : ""}>
    <summary>Read updates from Google Sheets</summary>
    <p>LiftOff checks the tab you choose each time you run it. Google grants read access to all spreadsheets this account can open. LiftOff cannot edit them.</p>
    ${connected ? `<form method="POST" action="/setup/sheets" data-busy-label="Checking Google Sheets...">
      ${recipeInput}
      <input type="hidden" name="action" value="save" />
      <div class="field">
        <label for="${anchor}-url">Google Sheets tab address</label>
        <p id="${anchor}-guide">${columns} Copy the address from the browser with the tab open. Keep the part that starts with <code>gid=</code>.</p>
        <input id="${anchor}-url" name="sheet_url" type="url" autocomplete="off" required aria-describedby="${anchor}-guide" maxlength="2048" />
        <label class="consent"><input type="checkbox" name="header" value="yes" checked /> Skip the first row of headings</label>
        <p>LiftOff reads the first 100 data rows, up to 20,000 characters. Later AI runs can send these rows to your chosen model.</p>
      </div>
      ${needsReplacement ? `<label class="consent"><input type="checkbox" name="replace" value="yes" required />
        Replace this agent's schedule, rules and connections. Save a copy of your work first.</label>` : ""}
      <button class="btn btn-primary" type="submit">Save and check this tab</button>
    </form>` : ""}
    <form method="POST" action="/setup/sheets" data-busy-label="Opening Google sign-in...">
      ${recipeInput}
      <input type="hidden" name="action" value="connect" />
      ${hasClientId ? "" : `<div class="field">
        <p>Ask your team to enable the <a href="https://console.cloud.google.com/apis/library/sheets.googleapis.com" target="_blank" rel="noopener noreferrer">Google Sheets API</a> and register a <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer">web application OAuth client</a> once. If you prefer, paste your rows above.</p>
        <p>Use this redirect address for Google<br /><code id="${anchor}-callback">This setup site's address followed by /setup/oauth/callback</code></p>
        <script>document.getElementById("${anchor}-callback").textContent = location.origin + "/setup/oauth/callback";</script>
        <label for="${anchor}-client">Google client ID</label>
        <input id="${anchor}-client" name="client_id" autocomplete="off" required maxlength="256" />
        <label for="${anchor}-secret">Google client secret</label>
        <input id="${anchor}-secret" type="password" name="client_secret" autocomplete="new-password" required maxlength="512" />
      </div>`}
      <p>LiftOff stores sign-in details in the encrypted vault on this computer.</p>
      <button class="btn btn-outline" type="submit">${connected ? "Sign in to Google again" : "Sign in with Google"}</button>
    </form>
  </details>`;
}

export async function handleSheetsSetup(repoDir: string, params: URLSearchParams, hostHeader: string, saveRead?: (records: RawSignalItem[]) => Promise<string>): Promise<string> {
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(hostHeader)) {
    throw new Error("Open setup on this computer before connecting Google Sheets.");
  }
  const recipeId = params.get("recipe_id") ?? "";
  if (!isSheetsRecipe(recipeId)) throw new Error("Choose campaign spend or lead follow-up first.");
  if (params.get("action") === "connect") {
    const current = sheetsCredentials(repoDir);
    let sheetsClient: { clientId: string; clientSecret: string } | undefined;
    if (!current.clientId || !current.clientSecret) {
      const clientId = params.get("client_id")?.trim() ?? "";
      const clientSecret = params.get("client_secret")?.trim() ?? "";
      if (!/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(clientId) || !/^[\w-]{1,512}$/.test(clientSecret)) {
        throw new Error("Check the client ID and secret from your Google OAuth web application.");
      }
      sheetsClient = { clientId, clientSecret };
    }
    return buildOAuthAuthorizationUrl({
      repoDir,
      provider: "google-sheets",
      sheetsClient,
      sheetsRecipeId: recipeId,
      redirectUri: `http://${hostHeader}/setup/oauth/callback`,
    }).authorizeUrl;
  }
  if (params.get("action") !== "save") throw new Error("Choose a Google Sheets setup option.");
  const replace = params.get("replace") === "yes";
  if (!replace && recipeNeedsReplacement(repoDir)) {
    throw new Error("Confirm replacement of the saved settings first.");
  }
  const source = googleSheetsSource(recipeId, params.get("sheet_url")?.trim() ?? "", params.get("header") === "yes");
  const records = await collectGoogleSheetsSignals(repoDir, source);
  if (!records.length) throw new Error("No data rows found. Check the tab and the headings option.");
  applyStarterRecipe(repoDir, recipeId, { replace, googleSheets: source });
  if (saveRead) return saveRead(records);
  return "/setup?preview=1&flash=" + encodeURIComponent("Saved the Google Sheets connection. Setup did not start a schedule.") +
    "#practice-preview-card";
}
