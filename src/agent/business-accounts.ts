import { getVaultSecret } from "../security/vault.ts";
import type { RawSignalItem } from "./collector.ts";

export type BusinessSource =
  | { id: string; type: "meta-spend"; campaignId: string; dailyLimit: string; enabled?: boolean }
  | { id: string; type: "hubspot-calls"; enabled?: boolean };

export function accountKey(source: BusinessSource) {
  return source.type === "meta-spend" ? "LIFTOFF_META_READ_TOKEN" : "LIFTOFF_HUBSPOT_READ_TOKEN";
}

const amount = /^\d{1,12}(?:\.\d{1,2})?$/;

export function campaignSource(id: string, limit: string): BusinessSource {
  if (!/^\d{1,30}$/.test(id)) throw new Error("Enter the numeric campaign ID from Meta Ads Manager.");
  if (!amount.test(limit)) throw new Error("Use the account currency and up to two decimal places for your daily limit.");
  return { type: "meta-spend", id: "meta-campaign", campaignId: id, dailyLimit: limit };
}

export async function readBusinessAccount(repoDir: string, source: BusinessSource, suppliedToken?: string): Promise<RawSignalItem[]> {
  const token = suppliedToken || getVaultSecret(repoDir, accountKey(source));
  if (!token || /\s/.test(token)) throw new Error("Provide a read-only account token or unlock the saved connection.");
  const common = {
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    redirect: "error" as const,
    signal: AbortSignal.timeout(20_000),
  };
  if (source.type === "meta-spend") {
    campaignSource(source.campaignId, source.dailyLimit);
    const url = new URL("https://graph.facebook.com/v27.0/" + source.campaignId + "/insights");
    url.searchParams.set("fields", "campaign_id,account_currency,spend,date_start,date_stop");
    url.searchParams.set("date_preset", "today");
    const response = await fetch(url, common);
    if (!response.ok) throw new Error("Meta could not read this campaign. Check the campaign ID and ads_read access.");
    const payload = await response.json() as { data?: Record<string, string>[] };
    if (!Array.isArray(payload.data)) throw new Error("Meta returned no insights report.");
    const row = payload.data[0];
    if (!row) return [];
    if (payload.data.length !== 1 || row.campaign_id !== source.campaignId ||
        !amount.test(row.spend ?? "") || !/^[A-Z]{3}$/.test(row.account_currency ?? "") ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.date_start ?? "") || row.date_start !== row.date_stop) {
      throw new Error("Meta returned an unexpected reporting period, currency or amount.");
    }
    const updatedAt = new Date().toISOString();
    const id = "meta-" + source.campaignId + "-" + row.date_start;
    return [{
      id, updatedAt, source: "meta-spend", status: "reported",
      title: "Campaign " + source.campaignId + " · " + row.date_start + " · " + row.account_currency,
      evidence: [{ id: "ev-" + id, author: "Meta Ads", timestamp: updatedAt, text: "spent " + row.spend + " budget " + source.dailyLimit }],
    }];
  }
  if (source.type !== "hubspot-calls") throw new Error("Unsupported business account.");
  const response = await fetch("https://api.hubapi.com/crm/objects/2026-09/calls/search", {
    ...common, method: "POST",
    body: JSON.stringify({
      filterGroups: [{ filters: [{ propertyName: "hs_call_direction", operator: "EQ", value: "INBOUND" }] }],
      properties: ["hs_timestamp", "hs_call_status", "hs_call_has_voicemail", "hs_call_direction"],
      sorts: [{ propertyName: "hs_timestamp", direction: "DESCENDING" }],
      limit: 100,
    }),
  });
  if (!response.ok) throw new Error("HubSpot could not read calls. Check the app's call access and try again.");
  const payload = await response.json() as { results?: { id: string; properties: Record<string, string | null> }[] };
  if (!Array.isArray(payload.results)) throw new Error("HubSpot returned no call report.");
  return payload.results.map(({ id, properties: p }) => {
    if (!/^\d+$/.test(id) || p.hs_call_direction !== "INBOUND" || !p.hs_timestamp ||
        !Number.isFinite(Date.parse(p.hs_timestamp))) throw new Error("HubSpot returned an incomplete inbound call.");
    const updatedAt = new Date(p.hs_timestamp).toISOString();
    const status = p.hs_call_status === "NO_ANSWER" ? "no answer" :
      p.hs_call_status === "COMPLETED" && p.hs_call_has_voicemail === "false" ? "completed" : "review";
    return {
      id: "hs-call-" + id, updatedAt, title: "Inbound call " + id + " · " + updatedAt.slice(0, 16).replace("T", " ") + " UTC",
      source: "hubspot-calls", status,
      evidence: [{ id: "ev-hs-call-" + id, author: "HubSpot", timestamp: updatedAt, text: p.hs_call_has_voicemail === "true" ? "voicemail" : status }],
    };
  });
}
