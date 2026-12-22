import { loadConnectorsConfig } from "../agent/connectors.ts";
import type { TrustDialStage } from "../agent/trust-dial.ts";
import { allowsApiKeyBilling } from "../cli-runner/executor.ts";
import type { AgentConfig } from "../config.ts";
import { nextScheduledRuns, parseHumanSchedule } from "./schedule.ts";

export function previewTimer(onCalendar: string, after = new Date()) {
  const { timeZone, runs } = nextScheduledRuns(onCalendar, after);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  const times = runs.map(date => formatter.format(date));
  const description = onCalendar === "disabled"
    ? "On demand only. No recurring runs."
    : times.length
      ? "Upcoming times in " + timeZone + " · " + times.join(" · ")
      : "No times found in the next 100 days. Check the schedule before saving.";
  return { timeZone, runs, description };
}

export function previewSchedule(schedule: string, timezone: string, after = new Date()) {
  if (!schedule.trim()) throw new Error("Enter a schedule or choose a preset.");
  const parsed = parseHumanSchedule(schedule, timezone);
  return { ...parsed, ...previewTimer(parsed.onCalendar, after) };
}

export function savedScheduleWarning(settings: Record<string, string | undefined>): string | undefined {
  const schedule = settings.AGENT_SCHEDULE?.trim();
  const calendar = settings.AGENT_SCHEDULE_ONCALENDAR?.trim();
  if (!schedule || !calendar) return;
  try {
    if (parseHumanSchedule(schedule, settings.AGENT_TIMEZONE).onCalendar === calendar) return;
  } catch {
    // A previously accepted interval may no longer be supported.
  }
  return "The saved timer differs from the schedule text. The runner uses the saved timer. Review the times in Setup Studio before replacing it.";
}

export function reviewRunAccess(config: AgentConfig, stage: TrustDialStage | undefined) {
  const connectors = loadConnectorsConfig(config.repoDir);
  const sources = connectors.sources.filter(s => s.enabled !== false).length;
  const destinations = connectors.notifications.filter(s => s.enabled !== false).map(s => {
    switch (s.type) {
      case "slack-channel":
      case "slack-webhook": return "Slack";
      case "teams-webhook": return "Microsoft Teams";
      case "webhook": return "Webhook";
      default: return "Unknown destination";
    }
  });
  const actions = {
    shadow: "Shadow mode holds actions and internal digests for a silent evaluation.",
    approval: "Approval mode holds actions for review. Internal digests can still go out automatically.",
    autopilot: "Autopilot can run routine actions within limits",
  };
  return {
    inputs: config.signalsFile ? "Saved file" : sources === 1 ? "1 enabled source" : sources + " enabled sources",
    workspace: config.sandbox === "workspace-write" ? "Workspace edits allowed" : "Read only",
    actions: stage ? actions[stage] : "Approval settings unavailable. Check before running.",
    digests: destinations.length ? destinations.join(", ") : "No enabled destinations",
    billing: allowsApiKeyBilling() ? "API key billing allowed" : "API key billing off",
  };
}

export type RunAccess = ReturnType<typeof reviewRunAccess>;
