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

function priceChange(diff: string) {
  const pair = /^Added \(1\): \+ ([^\n]+)\nRemoved \(1\): - ([^\n]+)(?:\n|$)/.exec(diff);
  if (!pair?.[1] || !pair[2]) return;
  const price = /^([^$€£|]*)([$€£][\d,.]+)\/(seat|user|month|year)(?: [^$€£|]*)?$/i;
  const added = price.exec(pair[1]);
  const removed = price.exec(pair[2]);
  if (!added?.[2] || !removed?.[2] || !added[3] || added[1] !== removed[1] || added[3] !== removed[3]) return;
  const before = parseAmount(removed[2]);
  const after = parseAmount(added[2]);
  if (!before || !after || before.symbol !== after.symbol || before.cents === after.cents) return;
  return "The listed price changed from " + formatAmount(before.cents, before.symbol) + " to " +
    formatAmount(after.cents, after.symbol) + " per " + added[3].toLowerCase() + ".";
}

type RecipeInput = Pick<RawSignalItem, "id" | "title" | "status" | "ownerHint" | "landingPage"> & {
  evidence: { text: string }[];
};

const UNQUALIFIED_SPEND = /([$€£][\d,.]+) spend and (?:0|no) qualified leads\b/i;
const CTR_DROP = /\bCTR dropped (\d+(?:\.\d+)?%)/i;
const STEADY_CONVERSION_RATE = /\bsteady conversion rate (?:across|for) (\d+ days?)\b/i;
const TEST_SIGNUP = /\bdisposable test email\b/i;
const ROLLOUT_REQUEST = /\brollout request\b|\brequested (?:a )?(?:multi-team )?rollout\b/i;
const ENABLED_SEATS = /\benabled (\d+ seats?)\b/i;
const ACTIVE_SEAT_DROP = /\bactive seats (?:dropped|fell) from (\d+) to (\d+)\b/i;
const SEAT_UTILIZATION = /\bseat utilization (?:at|is) (\d+(?:\.\d+)?%)/i;
const REVIEW_WAIT = /\bwaiting (\d+)(?:h| hours?) (?:on|for) review\b/i;
const REVIEWER_COUNT = /\bneeds (\d+) reviewers?\b/i;
const CHECKS_PASSING = /\ball checks passing\b/i;
const ROUTINE_UPDATE = /\broutine\b/i;
const INVOICE_INCREASE = /\binvoice\b.*?\bspike \+(\d+(?:\.\d+)?%)/i;
const BASELINE_RATE = /\bstatement matches (?:the )?baseline contract rate\b/i;
const ACQUISITION_COST_GAP = /\bCAC ([$€£][\d,.]+) \(\+(\d+(?:\.\d+)?%) vs target\)/i;
const ZERO_DOUBLE_COUNT_DRIFT = /(?:^|\s)0% double-count drift\b/i;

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

  if (recipeId === "web-competitor") {
    if (item.status === "baseline") return result("low", "First reading",
      "This is the first snapshot of the page.", "Compare it with the next reading to see changes.");
    if (item.status === "unchanged") return result("low", "No change",
      "The page text matches the previous reading.", "Keep watching for updates.");
    if (item.status === "changed") {
      const change = item.evidence.length === 1 && priceChange(details);
      if (change) return result("high", "Price changed", change,
        "Check the plan and billing period on the pricing page.");
      return result("high", "Page changed", "The page text differs from the previous reading.",
        "Review the added and removed lines before acting.");
    }
  }

  if (recipeId === "inbox-vip") {
    if (/\bno (?:reply|response) (?:needed|required)\b/i.test(text)) {
      return result("low", "No reply requested", "The sender says no reply is needed.",
        "Leave this message for later.");
    }
    if (/\b(?:renewal|redlines?)\b/i.test(text)) {
      return result("high", "Review contract", "The thread mentions a renewal or proposed edits.",
        "Check the deadline and confirm who will reply.");
    }
    if (/\b(?:blocker|blocking|timeouts?|502|403|billing failure)\b/i.test(text)) {
      return result("high", "Check impact", "The message reports a possible service issue.",
        "Check whether it still affects the sender and coordinate a reply with support.");
    }
  }

  if (recipeId === "creative-search-audit") {
    const spend = UNQUALIFIED_SPEND.exec(details);
    if (spend) {
      return result("high", "Spend without leads",
        "The search terms cost " + spend[1] + " and brought in no qualified leads.",
        "Review the queries before adding any negative keywords.");
    }
    const drop = CTR_DROP.exec(text);
    if (drop) {
      return result("high", "Click rate fell",
        "The ad’s click-through rate fell by " + drop[1] + ".",
        "Compare the opening seconds with a fresh version of the ad.");
    }
    const steady = STEADY_CONVERSION_RATE.exec(details);
    if (steady) {
      return result("low", "Steady conversions",
        "The conversion rate held steady for " + steady[1] + ".", "Use this ad as a comparison for new tests.");
    }
  }

  if (recipeId === "lead-router") {
    if (TEST_SIGNUP.test(details)) {
      return result("low", "Test signup",
        "The record identifies a disposable test address.", "Verify the signup before assigning a salesperson.");
    }
    if (ROLLOUT_REQUEST.test(text)) {
      return result("high", "Rollout requested", "The lead asked about rolling out the product.",
        "Assign an owner to confirm the teams involved and the target date.");
    }
    const enabled = ENABLED_SEATS.exec(details);
    if (enabled) {
      return result("medium", "Seats enabled",
        "The lead enabled " + enabled[1] + ".", "Check whether the team needs help getting started.");
    }
  }

  if (recipeId === "revenue-health") {
    const usage = ACTIVE_SEAT_DROP.exec(details);
    if (usage && Number(usage[1]) > Number(usage[2])) {
      return result("high", "Usage fell",
        "Active seats fell from " + usage[1] + " to " + usage[2] + ".",
        "Ask the account owner what changed before the next renewal.");
    }
    const utilization = SEAT_UTILIZATION.exec(text);
    if (item.status === "healthy" && utilization) {
      return result("low", "Seat usage",
        "The account uses " + utilization[1] + " of its seats.", "Check capacity at the next account review.");
    }
  }

  if (recipeId === "pr-incident-triage" && item.status === "open") {
    const wait = REVIEW_WAIT.exec(text);
    const reviewers = REVIEWER_COUNT.exec(details);
    if (wait && reviewers && Number(reviewers[1]) > 0) {
      return result("high", "Review pending",
        "The pull request has waited " + wait[1] + (wait[1] === "1" ? " hour" : " hours") + " for review.",
        "Request " + reviewers[1] + (reviewers[1] === "1" ? " reviewer" : " reviewers") + " before deployment.");
    }
    if (CHECKS_PASSING.test(details) && ROUTINE_UPDATE.test(details)) {
      return result("low", "Checks passing",
        "The update is marked routine and all checks are passing.", "Keep it in the regular review queue.");
    }
  }

  if (recipeId === "portal-browser-ops") {
    const increase = INVOICE_INCREASE.exec(item.title);
    if (increase) {
      return result("high", "Invoice increased",
        "The portal reports a " + increase[1] + " increase on this invoice.",
        "Compare the charges with the contract before approving payment.");
    }
    if (BASELINE_RATE.test(details)) {
      return result("low", "Rate unchanged",
        "The statement matches the contract rate on file.", "Keep the statement for the next billing comparison.");
    }
  }

  if (recipeId === "synter-cross-channel-ads") {
    const gap = ACQUISITION_COST_GAP.exec(text);
    if (gap) {
      return result("high", "Acquisition cost above target",
        "The cost per customer is " + gap[1] + ", " + gap[2] + " above target.",
        "Compare acquisition costs across channels before moving any budget.");
    }
    if (ZERO_DOUBLE_COUNT_DRIFT.test(details) && item.status === "healthy") {
      return result("low", "Tracking aligned",
        "The tracking check reported no difference from double counting.", "Compare event counts again after tracking changes.");
    }
  }

  if (recipeId === "sla-watchdog") {
    if (/^(?:resolved|solved|closed)$/i.test(item.status)) return result("low", "Closed or resolved",
      "The ticket has a closing status.", "Check for a newer customer reply before reopening it.");
    if (/\bwaiting (?:on|for) (?:the )?customer\b/i.test(text)) return result("low", "Waiting on customer",
      "The notes indicate that support is waiting for a customer response.", "Check for a new reply before following up.");
    const remaining = /\bSLA breaches in (\d{1,4}) minutes?\b/i.exec(details);
    if (remaining) return result("high", "Check deadline",
      "The ticket reported " + remaining[1] + (remaining[1] === "1" ? " minute" : " minutes") + " left to reply.",
      "Verify the current deadline and assign someone to respond.");
  }

  const urgent = /\b(urgent|blocker|blocking|spike|breach|timeout|502|403|redline|closes\s+friday|at-risk|dropped|hotfix|pricing\s+update|changed|over (?:budget|target)|overspend(?:ing)?|missed|voicemail|call back)\b/i.test(text) &&
    !/\b(newsletter|disposable|test-user|routine|dependabot|baseline)\b/i.test(text);
  return urgent
    ? result("high", "Keyword match", "The record includes a keyword that can indicate urgency.", "Review the source evidence.")
    : result("low", "No match", "No urgency keyword matched.", "Check the source for other concerns.");
}
