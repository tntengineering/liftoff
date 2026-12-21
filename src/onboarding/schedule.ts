/**
 * Plain-English schedule parser & humanizer.
 *
 * Lets non-technical users write schedules like:
 *   - "Every morning at 8am"
 *   - "Weekdays at 9:30am"
 *   - "Every hour"
 *   - "Every 15 minutes"
 *   - "Mondays at 8am"
 *   - "Business hours every 15 minutes"
 * and deterministically compiles them into valid systemd `OnCalendar` expressions.
 */

export interface ResolvedSchedule {
  onCalendar: string;
  humanSummary: string;
}

export const SCHEDULE_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  expression: string;
}> = [
  { id: "daily-7am", label: "Every morning at 7:00 AM", expression: "daily at 7:07am" },
  { id: "daily-8am", label: "Every morning at 8:00 AM", expression: "daily at 8:00am" },
  { id: "weekdays-8am", label: "Weekdays (Mon–Fri) at 8:00 AM", expression: "weekdays at 8:00am" },
  { id: "weekdays-9am", label: "Weekdays (Mon–Fri) at 9:00 AM", expression: "weekdays at 9:00am" },
  { id: "twice-daily", label: "Twice a day (9:00 AM & 5:00 PM, Mon–Fri)", expression: "weekdays at 9am and 5pm" },
  { id: "hourly", label: "Every hour", expression: "every hour" },
  { id: "business-15m", label: "Every 15 minutes during business hours (Mon–Fri, 8 AM–6 PM)", expression: "business hours every 15 minutes" },
  { id: "weekly-mon-9am", label: "Weekly on Monday at 9:00 AM", expression: "mondays at 9:00am" },
  { id: "always-on", label: "Always-on (no recurring schedule; on-demand & webhooks)", expression: "always-on" },
];

const DAY_ALIASES: Record<string, { systemd: string; label: string }> = {
  monday: { systemd: "Mon", label: "Mondays" },
  mondays: { systemd: "Mon", label: "Mondays" },
  mon: { systemd: "Mon", label: "Mondays" },
  tuesday: { systemd: "Tue", label: "Tuesdays" },
  tuesdays: { systemd: "Tue", label: "Tuesdays" },
  tue: { systemd: "Tue", label: "Tuesdays" },
  wednesday: { systemd: "Wed", label: "Wednesdays" },
  wednesdays: { systemd: "Wed", label: "Wednesdays" },
  wed: { systemd: "Wed", label: "Wednesdays" },
  thursday: { systemd: "Thu", label: "Thursdays" },
  thursdays: { systemd: "Thu", label: "Thursdays" },
  thu: { systemd: "Thu", label: "Thursdays" },
  friday: { systemd: "Fri", label: "Fridays" },
  fridays: { systemd: "Fri", label: "Fridays" },
  fri: { systemd: "Fri", label: "Fridays" },
  saturday: { systemd: "Sat", label: "Saturdays" },
  saturdays: { systemd: "Sat", label: "Saturdays" },
  sat: { systemd: "Sat", label: "Saturdays" },
  sunday: { systemd: "Sun", label: "Sundays" },
  sundays: { systemd: "Sun", label: "Sundays" },
  sun: { systemd: "Sun", label: "Sundays" },
};

function parseClockTime(raw: string): { hh: string; mm: string; display: string } | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw.trim());
  if (!m) return null;
  let hour = Number.parseInt(m[1]!, 10);
  const minute = m[2] ? Number.parseInt(m[2], 10) : 0;
  const meridiem = m[3]?.toLowerCase();

  if (minute < 0 || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "pm" && hour !== 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  } else if (hour < 0 || hour > 23) {
    return null;
  }

  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  const period = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  return { hh, mm, display: `${displayHour}:${mm} ${period}` };
}

function looksLikeRawOnCalendar(input: string): boolean {
  return /\*-\*-(?:\*|\d{1,2})|\b\d{4}-\d{2}-\d{2}\b|\.\.\w{3}\s|\d{2}:\d{2}:\d{2}/.test(input);
}

const TZ_SHORTHAND_MAP: Readonly<Record<string, string>> = {
  et: "America/New_York",
  est: "America/New_York",
  edt: "America/New_York",
  eastern: "America/New_York",
  ct: "America/Chicago",
  cst: "America/Chicago",
  cdt: "America/Chicago",
  central: "America/Chicago",
  mt: "America/Denver",
  mst: "America/Denver",
  mdt: "America/Denver",
  mountain: "America/Denver",
  pt: "America/Los_Angeles",
  pst: "America/Los_Angeles",
  pdt: "America/Los_Angeles",
  pacific: "America/Los_Angeles",
  utc: "UTC",
  gmt: "UTC",
};

export function parseHumanSchedule(
  rawSchedule: string,
  timezone = "America/New_York",
): ResolvedSchedule {
  const trimmed = rawSchedule.trim();
  let tz = timezone.trim() || "America/New_York";

  // Extract trailing timezone shorthand (e.g. "Tue and Thu at 12:15 AM ET") when present
  const tzSuffixMatch = /^(.+?)\s+(et|est|edt|eastern|ct|cst|cdt|central|mt|mst|mdt|mountain|pt|pst|pdt|pacific|utc|gmt)$/i.exec(
    trimmed,
  );
  const cleanedSchedule = tzSuffixMatch ? tzSuffixMatch[1]!.trim() : trimmed;
  if (tzSuffixMatch) {
    const mappedTz = TZ_SHORTHAND_MAP[tzSuffixMatch[2]!.toLowerCase()];
    if (mappedTz) tz = mappedTz;
  }

  if (!cleanedSchedule) {
    return {
      onCalendar: `*-*-* 07:07:00 ${tz}`,
      humanSummary: `Every day at 7:07 AM (${tz})`,
    };
  }

  const lower = cleanedSchedule.toLowerCase().replace(/\s+/g, " ");

  // 0. Always-on / manual / on-demand (no recurring cron poll)
  if (
    lower === "always-on" ||
    lower === "always on" ||
    lower === "on-demand" ||
    lower === "on demand" ||
    lower === "manual" ||
    lower === "none" ||
    lower === "off" ||
    lower === "disabled" ||
    lower === "no-schedule" ||
    lower === "no schedule"
  ) {
    return {
      onCalendar: "disabled",
      humanSummary: "Always-on (no recurring schedule; runs on-demand, webhooks, and PR triggers)",
    };
  }

  // Already a systemd OnCalendar expression
  if (looksLikeRawOnCalendar(trimmed)) {
    return {
      onCalendar: trimmed,
      humanSummary: `Custom schedule: ${trimmed}`,
    };
  }

  // Match preset ID directly if provided
  const preset = SCHEDULE_PRESETS.find((p) => p.id === trimmed.toLowerCase());
  if (preset && preset.expression !== trimmed.toLowerCase()) {
    return parseHumanSchedule(preset.expression, tz);
  }

  // 1. Hourly
  if (lower === "hourly" || lower === "every hour") {
    return {
      onCalendar: `*-*-* *:05:00 ${tz}`,
      humanSummary: `Every hour at :05 (${tz})`,
    };
  }

  // 2. Business hours interval: "business hours every 15 minutes" / "weekdays every 30m"
  const bizMinMatch =
    /(?:business hours|work hours).*?every\s+(\d{1,2})\s*(?:m|min|mins|minutes)/.exec(lower);
  if (bizMinMatch) {
    const mins = Math.max(5, Math.min(59, Number.parseInt(bizMinMatch[1]!, 10)));
    return {
      onCalendar: `Mon..Fri *-*-* 08..18:00/${mins}:00 ${tz}`,
      humanSummary: `Every ${mins} minutes during business hours (Mon–Fri, 8 AM–6 PM ${tz})`,
    };
  }

  // 3. Every N minutes / hours
  const everyMinMatch = /^every\s+(\d{1,2})\s*(?:m|min|mins|minutes)$/.exec(lower);
  if (everyMinMatch) {
    const mins = Math.max(5, Math.min(59, Number.parseInt(everyMinMatch[1]!, 10)));
    return {
      onCalendar: `*-*-* *:00/${mins}:00 ${tz}`,
      humanSummary: `Every ${mins} minutes (${tz})`,
    };
  }

  const everyHourMatch = /^every\s+(\d{1,2})\s*(?:h|hr|hrs|hours)$/.exec(lower);
  if (everyHourMatch) {
    const hrs = Math.max(1, Math.min(12, Number.parseInt(everyHourMatch[1]!, 10)));
    return {
      onCalendar: `*-*-* 00/${hrs}:05:00 ${tz}`,
      humanSummary: `Every ${hrs} hours (${tz})`,
    };
  }

  // 4. Twice daily on weekdays: "weekdays at 9am and 5pm" / "daily at 8am and 6pm"
  const twoTimesMatch =
    /^(weekdays|every weekday|business days|daily|every day)\s+(?:at\s+)?([0-9:apm\s]+?)\s+(?:and|&|,)\s*([0-9:apm\s]+)$/i.exec(
      lower,
    );
  if (twoTimesMatch) {
    const scope = twoTimesMatch[1]!;
    const t1 = parseClockTime(twoTimesMatch[2]!);
    const t2 = parseClockTime(twoTimesMatch[3]!);
    if (t1 && t2 && t1.mm === t2.mm) {
      const isWeekdays = scope.includes("weekday") || scope.includes("business");
      const dayPrefix = isWeekdays ? "Mon..Fri " : "";
      const dayLabel = isWeekdays ? "Weekdays (Mon–Fri)" : "Every day";
      return {
        onCalendar: `${dayPrefix}*-*-* ${t1.hh},${t2.hh}:${t1.mm}:00 ${tz}`,
        humanSummary: `${dayLabel} at ${t1.display} and ${t2.display} (${tz})`,
      };
    }
  }

  // 5. Weekdays / Daily / Specific Day at <time>
  const weekdayMatch =
    /^(?:every\s+)?(?:weekdays?|business days?|mon-fri|monday through friday)(?:\s+at)?\s+(.+)$/i.exec(
      lower,
    );
  if (weekdayMatch) {
    const t = parseClockTime(weekdayMatch[1]!);
    if (t) {
      return {
        onCalendar: `Mon..Fri *-*-* ${t.hh}:${t.mm}:00 ${tz}`,
        humanSummary: `Weekdays (Mon–Fri) at ${t.display} (${tz})`,
      };
    }
  }

  const dailyMatch =
    /^(?:every\s+day|daily|every\s+morning|every\s+evening|every\s+night)(?:\s+at)?\s+(.+)$/i.exec(
      lower,
    );
  if (dailyMatch) {
    const t = parseClockTime(dailyMatch[1]!);
    if (t) {
      return {
        onCalendar: `*-*-* ${t.hh}:${t.mm}:00 ${tz}`,
        humanSummary: `Every day at ${t.display} (${tz})`,
      };
    }
  }

  // Multi-day or single day of week: "Tue and Thu at 12:15 AM" / "Mon, Wed, and Fri at 9am" / "mondays at 9am"
  const dayListMatch =
    /^(?:weekly\s+on\s+|every\s+)?((?:(?:mondays?|mon|tuesdays?|tue|wednesdays?|wed|thursdays?|thu|fridays?|fri|saturdays?|sat|sundays?|sun)(?:\s*(?:,|&|\band\b)\s*)?)+?)\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/i.exec(
      lower,
    );
  if (dayListMatch) {
    const rawDays = dayListMatch[1]!
      .split(/\s*(?:,|&|\band\b)\s*/i)
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
    const resolvedDays = rawDays
      .map((d) => DAY_ALIASES[d])
      .filter((d): d is { systemd: string; label: string } => Boolean(d));
    const t = parseClockTime(dayListMatch[2]!);
    if (resolvedDays.length > 0 && resolvedDays.length === rawDays.length && t) {
      const uniqueSystemd: string[] = [];
      const uniqueLabels: string[] = [];
      for (const d of resolvedDays) {
        if (!uniqueSystemd.includes(d.systemd)) {
          uniqueSystemd.push(d.systemd);
          uniqueLabels.push(d.label);
        }
      }
      const labelJoined =
        uniqueLabels.length === 1
          ? uniqueLabels[0]!
          : uniqueLabels.length === 2
            ? `${uniqueLabels[0]} and ${uniqueLabels[1]}`
            : `${uniqueLabels.slice(0, -1).join(", ")}, and ${uniqueLabels[uniqueLabels.length - 1]}`;
      return {
        onCalendar: `${uniqueSystemd.join(",")} *-*-* ${t.hh}:${t.mm}:00 ${tz}`,
        humanSummary: `${labelJoined} at ${t.display} (${tz})`,
      };
    }
  }

  // Bare time like "8am" or "08:30" -> assume daily
  const bareTime = parseClockTime(lower);
  if (bareTime) {
    return {
      onCalendar: `*-*-* ${bareTime.hh}:${bareTime.mm}:00 ${tz}`,
      humanSummary: `Every day at ${bareTime.display} (${tz})`,
    };
  }

  throw new Error(
    `Could not understand schedule "${rawSchedule}". Try phrases like "Weekdays at 9am", "Daily at 8:00am", "Every hour", or "Mondays at 9am".`,
  );
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function matchesDayClause(dayClause: string | undefined, weekdayShort: string): boolean {
  if (!dayClause || dayClause === "*") return true;
  const targetIdx = WEEKDAY_INDEX[weekdayShort];
  if (targetIdx === undefined) return true;

  for (const part of dayClause.split(",")) {
    const trimmed = part.trim();
    if (trimmed.includes("..")) {
      const [startDay, endDay] = trimmed.split("..");
      const s = startDay ? WEEKDAY_INDEX[startDay] : undefined;
      const e = endDay ? WEEKDAY_INDEX[endDay] : undefined;
      if (s !== undefined && e !== undefined) {
        if (s <= e && targetIdx >= s && targetIdx <= e) return true;
        if (s > e && (targetIdx >= s || targetIdx <= e)) return true;
      }
    } else if (WEEKDAY_INDEX[trimmed] === targetIdx) {
      return true;
    }
  }
  return false;
}

function matchesClockUnit(spec: string, value: number): boolean {
  if (spec === "*" || spec === "00/1" || spec === "*/1") return true;
  if (spec.includes("/")) {
    const [rangePart, stepPart] = spec.split("/");
    const step = Number.parseInt(stepPart ?? "1", 10);
    if (!Number.isFinite(step) || step <= 0) return false;
    if (rangePart && rangePart.includes("..")) {
      const [loRaw, hiRaw] = rangePart.split("..");
      const lo = Number.parseInt(loRaw ?? "0", 10);
      const hi = Number.parseInt(hiRaw ?? "59", 10);
      if (value < lo || value > hi) return false;
      return (value - lo) % step === 0;
    }
    const base = !rangePart || rangePart === "*" ? 0 : Number.parseInt(rangePart, 10) || 0;
    return value >= base && (value - base) % step === 0;
  }
  for (const token of spec.split(",")) {
    const clean = token.trim();
    if (clean.includes("..")) {
      const [loRaw, hiRaw] = clean.split("..");
      const lo = Number.parseInt(loRaw ?? "0", 10);
      const hi = Number.parseInt(hiRaw ?? "59", 10);
      if (value >= lo && value <= hi) return true;
    } else if (Number.parseInt(clean, 10) === value) {
      return true;
    }
  }
  return false;
}

const warnedInvalidTimezones = new Set<string>();

/**
 * Validates whether `tz` is a recognized IANA timezone identifier in Node's ICU database.
 */
export function isValidIanaTimezone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function matchesDateClause(
  dateClause: string | undefined,
  year: number,
  month: number,
  day: number,
): boolean {
  if (!dateClause || dateClause === "*-*-*") return true;
  const parts = dateClause.split("-");
  if (parts.length !== 3) return false;
  const [yearSpec, monthSpec, domSpec] = parts;
  if (!yearSpec || !monthSpec || !domSpec) return false;
  return (
    matchesClockUnit(yearSpec, year) &&
    matchesClockUnit(monthSpec, month) &&
    matchesClockUnit(domSpec, day)
  );
}

/**
 * Evaluates whether a systemd `OnCalendar` expression (as produced by `parseHumanSchedule`)
 * is due at `now`, returning a DST-safe minute-granular `slotKey` so `liftoff daemon` runs
 * at most once per slot even across repeated fall-back hours.
 */
export function shouldRunScheduledTick(
  onCalendar: string,
  now = new Date(),
  lastFiredSlotKey = "",
): { due: boolean; slotKey: string } {
  const cleanCal = onCalendar.trim().toLowerCase();
  if (
    !cleanCal ||
    cleanCal === "disabled" ||
    cleanCal === "none" ||
    cleanCal === "manual" ||
    cleanCal === "always-on" ||
    cleanCal === "always on" ||
    cleanCal === "off"
  ) {
    return { due: false, slotKey: "disabled" };
  }
  const tokens = onCalendar.trim().split(/\s+/).filter(Boolean);
  // Possible forms:
  // 1) "*-*-* 07:07:00 America/New_York"
  // 2) "Mon..Fri *-*-* 08:00:00 America/New_York"
  // 3) "*-*-01 09:00:00 UTC" or "2026-12-25 09:00:00 America/New_York"
  let dayClause: string | undefined;
  let dateClause = "*-*-*";
  let timeClause = "07:07:00";
  let tz = "UTC";

  let dateIdx = tokens.findIndex((t) => /^[\d*,./]+-[\d*,./]+-[\d*,./]+$/.test(t));
  if (dateIdx < 0) {
    dateIdx = tokens.findIndex((t) => t.includes("-") && !t.includes("/"));
  }
  if (dateIdx >= 0) {
    if (dateIdx > 0) dayClause = tokens[0];
    dateClause = tokens[dateIdx] ?? "*-*-*";
    timeClause = tokens[dateIdx + 1] ?? "07:07:00";
    tz = tokens[dateIdx + 2] || "UTC";
  }

  let effectiveTz = tz;
  if (!isValidIanaTimezone(tz)) {
    if (!warnedInvalidTimezones.has(tz)) {
      warnedInvalidTimezones.add(tz);
      console.warn(
        `[schedule] Invalid IANA timezone "${tz}" in OnCalendar "${onCalendar}"; falling back to UTC.`,
      );
    }
    effectiveTz = "UTC";
  }

  const partsMap: Record<string, string> = {};
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: effectiveTz,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "shortOffset",
      hour12: false,
    });
    for (const p of dtf.formatToParts(now)) {
      partsMap[p.type] = p.value;
    }
  } catch {
    const dtfUtc = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "shortOffset",
      hour12: false,
    });
    for (const p of dtfUtc.formatToParts(now)) {
      partsMap[p.type] = p.value;
    }
  }

  const rawYear = Number.parseInt(partsMap.year ?? "1970", 10);
  const rawMonth = Number.parseInt(partsMap.month ?? "1", 10);
  const rawDay = Number.parseInt(partsMap.day ?? "1", 10);
  const rawHour = Number.parseInt(partsMap.hour ?? "0", 10) % 24;
  const rawMinute = Number.parseInt(partsMap.minute ?? "0", 10);
  const weekday = partsMap.weekday ?? "Mon";
  const shortOffset = partsMap.timeZoneName ?? "GMT";
  const slotKey = `${partsMap.year}-${partsMap.month}-${partsMap.day}T${String(rawHour).padStart(2, "0")}:${String(rawMinute).padStart(2, "0")}[${shortOffset}]`;

  if (slotKey === lastFiredSlotKey) {
    return { due: false, slotKey };
  }

  if (!matchesDateClause(dateClause, rawYear, rawMonth, rawDay)) {
    return { due: false, slotKey };
  }

  if (!matchesDayClause(dayClause, weekday)) {
    return { due: false, slotKey };
  }

  const timeParts = timeClause.split(":");
  const hourSpec = timeParts[0] ?? "07";
  const minSpec = timeParts[1] ?? "00";

  if (!matchesClockUnit(hourSpec, rawHour) || !matchesClockUnit(minSpec, rawMinute)) {
    return { due: false, slotKey };
  }

  return { due: true, slotKey };
}
