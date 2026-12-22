import type { RawSignalItem } from "../agent/collector.ts";
import { scrubSecrets } from "../security/redact.ts";
import type { PracticePreviewFinding } from "./recipes.ts";

interface Amount {
  cents: number;
  symbol: string;
}

function parseAmount(raw: string): Amount | undefined {
  const match = /^([$€£]?)\s*(\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return undefined;
  const cents = Number(match[2]!.replaceAll(",", "")) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return { cents, symbol: match[1]! };
}

export function parseBudgetPair(spend: string, budget: string) {
  const used = parseAmount(spend);
  const limit = parseAmount(budget);
  if (!used || !limit || (used.symbol && limit.symbol && used.symbol !== limit.symbol)) return undefined;
  return { used: used.cents, limit: limit.cents, symbol: used.symbol || limit.symbol };
}

function budgetFromText(text: string) {
  const normalized = text.trim().replace(/\s+/g, " ")
    .replace(/^(?:spend|spent)\b ?[:=]? ?/i, "")
    .replace(/ budget$/i, "");
  const parts = normalized.split(/\/| (?:of|vs\.?) (?:budget ?[:=]? ?)?|(?:[,;] ?| )budget\b ?[:=]? ?/i);
  if (parts.length === 2) return parseBudgetPair(parts[0]!, parts[1]!);
  return undefined;
}

function formatAmount(cents: number, symbol: string): string {
  return symbol + (cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

type RecipeInput = Pick<RawSignalItem, "id" | "title" | "status" | "ownerHint" | "landingPage"> & {
  evidence: { text: string }[];
};

export function evaluateRecipeItem(recipeId: string | undefined, item: RecipeInput): PracticePreviewFinding {
  const details = item.evidence.map((ev) => ev.text).join(" ");
  const text = [item.title, String(item.status ?? "").replace(/[_-]/g, " "), details].join(" ");
  function result(
    priority: PracticePreviewFinding["priority"],
    label: string,
    explanation: string,
    nextStep: string,
  ): PracticePreviewFinding {
    return {
      itemId: item.id,
      title: scrubSecrets(item.title),
      owner: scrubSecrets(item.ownerHint || "unassigned"),
      priority,
      actionRequired: priority === "high",
      label,
      explanation: scrubSecrets(explanation),
      nextStep,
    };
  }

  if (recipeId === "ad-spend-guard") {
    const pair = budgetFromText(details);
    if (pair) {
      const { used, limit, symbol } = pair;
      const difference = used - limit;
      const amount = formatAmount(Math.abs(difference), symbol);
      const ratio = limit ? Math.abs(difference) / limit * 100 : undefined;
      const percent = ratio === undefined || !difference ? "" : " (" +
        (ratio < 0.1 ? "under 0.1" : ratio.toLocaleString("en-US", { maximumFractionDigits: 1 })) + "%)";
      const amounts = formatAmount(used, symbol) + " spent against a budget of " + formatAmount(limit, symbol) + ".";
      if (difference > 0) {
        return result("high", "Over budget", amounts + " Over by " + amount + percent + ".",
          "Confirm the reporting period and review campaign limits before spending more.");
      }
      if (difference === 0) {
        return result("high", "At budget", amounts + " Nothing remains.",
          "Check for scheduled spend before the budget resets.");
      }
      return result("low", "Within budget", amounts + " " + amount + " remaining.",
        "Compare the remaining budget with the time left in this period.");
    }
    if (/\b(?:disapproved|spike|overspending|over budget|dropped to 0 impressions|delivery stopped)\b/i.test(text)) {
      return result("high", "Review campaign", "The campaign notes report a cost or delivery issue.",
        "Check campaign status, spend and the approved budget in the ad platform.");
    }
    return result("medium", "Need amounts", "The record does not provide a comparable spend and budget.",
      "Supply campaign, spend and budget in three columns for the same period and currency.");
  }

  if (recipeId === "call-lead-scorer") {
    if (/\b(?:spam|wrong number|robo[ -]?(?:call|dialer)|do not call|don['’]t call|opted out|no (?:call ?back|follow[- ]?up) (?:needed|required|requested))\b/i.test(text)) {
      return result("low", "Skip outreach", "The record indicates unwanted contact or no need for follow-up.",
        "Respect contact preferences and verify the disposition in your records.");
    }
    if (/\b(?:called back successfully|callback completed|spoke (?:to|with) (?:the )?(?:lead|caller)|appointment (?:confirmed|booked)|issue resolved)\b/i.test(text)) {
      return result("low", "Handled", "The notes indicate a completed conversation, booking or resolution.",
        "Check for any remaining commitments in the call notes.");
    }
    const missed = /\b(?:missed|unanswered|unreturned|no[- ]answer|voice ?mail|not returned|call ?back|return (?:my|the) call)\b/i.test(text);
    const intent = /\b(?:quote|estimate|pricing|price|book(?:ing)?|schedule|appointment)\b/i.test(text);
    if (missed || intent) {
      return result("high", missed ? "Check callback" : "Review request",
        missed && intent ? "The record mentions a missed call or callback and a price or booking request."
          : missed ? "The record mentions a missed call, voicemail or callback."
          : "The record mentions pricing or scheduling.",
        "Check whether someone already replied and whether contact is permitted before following up.");
    }
    if (item.status === "completed" && details === "completed") {
      return result("low", "Call completed", "The source marked this call complete. It supplied no further details.",
        "Check the call notes for any commitments.");
    }
    return result("medium", "Check notes", "The record has no clear callback or booking signal.",
      "Review the call outcome before closing the lead.");
  }

  if (recipeId === "landing-page-qa") {
    if (item.landingPage) {
      const { current, previous } = item.landingPage;
      const dropped = previous?.tags.filter((tag) => !current.tags.includes(tag)) ?? [];
      const changes: string[] = [];
      if (previous && current.forms < previous.forms) {
        changes.push("The HTML form count fell from " + previous.forms + " to " + current.forms + ".");
      }
      if (dropped.length) changes.push("Markers no longer present in the HTML include " + dropped.join(", ") + ".");
      if (changes.length) return result("high", "Check page", changes.join(" "),
        "Review the latest page changes and test forms and tracking in a browser.");
      const count = current.forms + (current.forms === 1 ? " form" : " forms");
      const found = current.tags.length ? current.tags.join(", ") + " markers" : "no recognized tracking markers";
      return result(previous ? "low" : "medium", previous ? "Page checked" : "First reading",
        "The HTML contains " + count + " and " + found + ".",
        "Verify actual form submissions and conversion events separately in a browser.");
    }
    if (item.status === "changed") {
      return result("high", "Page changed", "The page monitor recorded a change.",
        "Review the change and verify form submissions and tracking in a browser.");
    }
    return result("low", "Page checked", "There is no reported change to review.",
      "Confirm the initial page is working before relying on future comparisons.");
  }

  const urgent = /\b(urgent|blocker|blocking|spike|breach|timeout|502|403|redline|closes\s+friday|at-risk|dropped|hotfix|pricing\s+update|changed|over (?:budget|target)|overspend(?:ing)?|missed|voicemail|call back)\b/i.test(text) &&
    !/\b(newsletter|disposable|test-user|routine|dependabot|baseline)\b/i.test(text);
  return urgent
    ? result("high", "Keyword match", "The record includes a keyword that can indicate urgency.", "Review the source evidence.")
    : result("low", "No match", "No urgency keyword matched.", "Check the source for other concerns.");
}
