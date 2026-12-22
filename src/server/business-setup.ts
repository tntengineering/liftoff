import type { RawSignalItem } from "../agent/collector.ts";
import { randomUUID } from "node:crypto";
import { accountKey, campaignSource, readBusinessAccount, type BusinessSource } from "../agent/business-accounts.ts";
import { applyStarterRecipe, recipeNeedsReplacement } from "../onboarding/recipes.ts";
import { getVaultSecret, removeVaultSecret, setVaultSecrets } from "../security/vault.ts";

export function renderAccountChoice(recipeId: string, replace: boolean): string {
  const meta = recipeId === "ad-spend-guard";
  if (!meta && recipeId !== "call-lead-scorer") return "";
  const name = meta ? "Meta Ads" : "HubSpot calls";
  return `<details id="business-account">
    <summary>Connect ${name}</summary>
    <form method="POST" action="/setup/business-account" data-busy-label="Checking access...">
      <input type="hidden" name="recipe_id" value="${recipeId}" />
      ${meta ? `<p>Compare today's reported spend in the account time zone with your own daily limit. This leaves the campaign budget unchanged.</p>
        <div class="field"><label for="campaign-id">Campaign ID from Ads Manager</label>
        <input id="campaign-id" name="campaign" type="text" inputmode="numeric" pattern="[0-9]{1,30}" required /></div>
        <div class="field"><label for="campaign-limit">Daily limit in the ad account currency</label>
        <input id="campaign-limit" name="limit" type="number" step="0.01" min="0" required /></div>`
        : `<p>Check up to 100 recent inbound calls for missed calls and voicemail. LiftOff uses the call ID, time and outcome. It skips phone numbers, recordings and transcripts.</p>`}
      <div class="field"><label for="business-token">Read-only access token</label>
        <p>Ask an administrator for ${meta ? "a Meta token with ads_read access" : "a HubSpot app token with permission to read calls"}. Leave blank to use the saved connection. Entering a token replaces this connection in the local encrypted vault after a successful check.</p>
        <input id="business-token" name="token" type="password" autocomplete="off" maxlength="4096" />
      </div>
      ${replace ? `<label class="consent"><input type="checkbox" name="replace" value="yes" required />
        Replace this agent's rules, schedule and connections. Back up your work first.</label>` : ""}
      <button class="btn btn-primary" type="submit">Check and save ${name}</button>
    </form>
  </details>`;
}

export async function connectAccount(repoDir: string, params: URLSearchParams, saveRead?: (records: RawSignalItem[]) => Promise<string>) {
  const recipe = params.get("recipe_id");
  if (recipe !== "ad-spend-guard" && recipe !== "call-lead-scorer") throw new Error("Choose a campaign or call task.");
  const replace = params.get("replace") === "yes";
  if (!replace && recipeNeedsReplacement(repoDir)) throw new Error("Review the replacement confirmation first.");
  const source: BusinessSource = recipe === "ad-spend-guard"
    ? campaignSource(params.get("campaign")?.trim() ?? "", params.get("limit")?.trim() ?? "")
    : { id: "hubspot-inbound", type: "hubspot-calls" };
  const token = params.get("token")?.trim();
  const key = accountKey(source);
  if (token && process.env[key]) throw new Error("This connection is managed in your environment. Leave the token blank to use it.");
  const previous = getVaultSecret(repoDir, key);
  const records = await readBusinessAccount(repoDir, source, token);
  if (previous !== getVaultSecret(repoDir, key) || (!replace && recipeNeedsReplacement(repoDir))) {
    throw new Error("This connection changed while checking access. Review the saved settings and try again.");
  }
  source.id += "-" + randomUUID();
  if (token) setVaultSecrets(repoDir, { [key]: token });
  try {
    applyStarterRecipe(repoDir, recipe, { accountSource: source, replace });
  } catch (error) {
    if (token) {
      if (previous) setVaultSecrets(repoDir, { [key]: previous });
      else removeVaultSecret(repoDir, key);
    }
    throw error;
  }
  if (saveRead) return saveRead(records);
  return "/setup?preview=1&flash=Connection+saved.+Start+local+checks+when+ready.#practice-preview-card";
}
