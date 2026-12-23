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
  { id: "daily-7am", label: "Every morning at 7:00 AM", expression: "daily at 7:00am" },
  { id: "daily-8am", label: "Every morning at 8:00 AM", expression: "daily at 8:00am" },
  { id: "weekdays-8am", label: "Weekdays (Mon–Fri) at 8:00 AM", expression: "weekdays at 8:00am" },
  { id: "weekdays-9am", label: "Weekdays (Mon–Fri) at 9:00 AM", expression: "weekdays at 9:00am" },
  { id: "twice-daily", label: "Twice a day (9:00 AM & 5:00 PM, Mon–Fri)", expression: "weekdays at 9am and 5pm" },
  { id: "hourly", label: "Every hour", expression: "every hour" },
  { id: "business-15m", label: "Every 15 minutes on weekdays from 8 AM to 5:45 PM", expression: "business hours every 15 minutes" },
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

const CALENDAR_UNIT = /^(\*|\d+)(?:\.\.(\d+))?(?:\/(\d+))?$/;

function calendarUnit(spec: string, min: number, max: number) {
  const ranges: { start: number; end: number; step: number }[] = [];
  for (const token of spec.split(",")) {
    const parts = CALENDAR_UNIT.exec(token);
    if (!parts || (parts[1] === "*" && parts[2])) {
      return;
    }
    const start = parts[1] === "*" ? min : Number(parts[1]);
    const end = Number(parts[2] ?? (parts[1] === "*" || parts[3] ? max : start));
    const step = Number(parts[3] ?? 1);
    if (start < min || end > max || start > end || step < 1 || step > max - min + 1) {
      return;
    }
    ranges.push({ start, end, step });
  }
  return (value: number) => ranges.some(({ start, end, step }) =>
    value >= start && value <= end && (value - start) % step === 0);
}

function calendarFields(onCalendar: string) {
  const fields = onCalendar.trim().split(/\s+/);
  const clock = fields.findIndex(field => field.includes(":"));
  const timeClause = fields[clock];
  if (!timeClause || clock > 2 || fields.length > clock + 2) {
    return;
  }
  const prefix = fields.slice(0, clock);
  const dateClause = prefix.at(-1)?.includes("-") ? prefix.pop() : undefined;
  const dayClause = prefix[0];
  if (prefix.length > 1) {
    return;
  }
  if (dayClause && dayClause !== "*" && !dayClause.split(",").every(part => {
    const days = part.split("..");
    return days.length <= 2 && days.every(name => Object.hasOwn(WEEKDAY_INDEX, name));
  })) {
    return;
  }
  const clockParts = timeClause.split(":");
  const [hh = "", mm = "", ss = "00"] = clockParts;
  if (clockParts.length > 3 || (ss !== "00" && ss !== "0")) {
    return;
  }
  const matchesHour = calendarUnit(hh, 0, 23);
  const matchesMinute = calendarUnit(mm, 0, 59);
  if (!matchesHour || !matchesMinute) {
    return;
  }
  const date = (dateClause ?? "*-*-*").split("-");
  if (date.length !== 3) {
    return;
  }
  const [year = "", month = "", day = ""] = date;
  const matchesYear = calendarUnit(year, 1, 9999);
  const matchesMonth = calendarUnit(month, 1, 12);
  const matchesDay = calendarUnit(day, 1, 31);
  if (!matchesYear || !matchesMonth || !matchesDay) {
    return;
  }
  if (Number.isInteger(Number(month)) && Number.isInteger(Number(day))) {
    const lastDay = new Date(Date.UTC(Number(year) || 2000, Number(month), 0)).getUTCDate();
    if (Number(day) > lastDay) {
      return;
    }
  }
  return { dayClause, matchesYear, matchesMonth, matchesDay, matchesHour, matchesMinute, tz: fields[clock + 1] ?? "UTC" };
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

  if (!isValidIanaTimezone(tz)) {
    throw new Error("Choose a valid time zone such as America/New_York or UTC.");
  }

  if (!cleanedSchedule) {
    return {
      onCalendar: `*-*-* 07:07:00 ${tz}`,
      humanSummary: `Every day at 7:07 AM (${tz})`,
    };
  }

  const lower = cleanedSchedule.toLowerCase().replace(/\s+/g, " ");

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
    const calendar = calendarFields(trimmed);
    if (!calendar || !isValidIanaTimezone(calendar.tz)) {
      throw new Error("Check the date and time zone. Use hours 00–23, minutes 00–59 and 00 seconds. For example, use Mon..Fri *-*-* 09:00:00 UTC.");
    }
    return {
      onCalendar: trimmed,
      humanSummary: `Custom schedule: ${trimmed}`,
    };
  }

  // Match preset ID directly if provided
  const preset = SCHEDULE_PRESETS.find((p) => p.id === lower);
  if (preset && preset.expression !== lower) {
    return parseHumanSchedule(preset.expression, tz);
  }

  const interval = /^(?:(?:business|work) hours,? )?every (?:(\d+)\s*(m|mins?|minutes?|h|hrs?|hours?)|(hour|minute))(?: during (?:business|work) hours)?$/.exec(lower);
  if (interval) {
    const amount = Number(interval[1] ?? 1);
    const unit = interval[2] ?? interval[3];
    const minutes = unit?.startsWith("m") ? amount : amount * 60;
    const businessHours = /(?:business|work) hours/.test(lower);
    // Calendar steps restart at each hour or day. Other intervals produce uneven gaps.
    if (businessHours || minutes < 60) {
      if (minutes < 5 || 60 % minutes !== 0) {
        throw new Error("Choose an interval of 5, 6, 10, 12, 15, 20, 30 or 60 minutes so checks stay evenly spaced.");
      }
      const prefix = businessHours ? "Mon..Fri *-*-* 08..17" : "*-*-* *";
      const step = minutes === 60 ? "00" : `00/${minutes}`;
      const lastMinute = String(60 - minutes).padStart(2, "0");
      const window = businessHours ? ` on weekdays from 8 AM to 5:${lastMinute} PM` : "";
      return {
        onCalendar: `${prefix}:${step}:00 ${tz}`,
        humanSummary: `Every ${minutes} minutes${window} (${tz})`,
      };
    }
    const hours = minutes / 60;
    if (!Number.isInteger(hours) || 24 % hours !== 0) {
      throw new Error("Choose 1, 2, 3, 4, 6, 8, 12 or 24 hours so checks stay evenly spaced.");
    }
    const hourSpec = hours === 1 ? "*" : hours === 24 ? "00" : `00/${hours}`;
    const summary = hours === 1 ? "Every hour at :05" : hours === 24 ? "Every day at 12:05 AM" : `Every ${hours} hours`;
    return {
      onCalendar: `*-*-* ${hourSpec}:05:00 ${tz}`,
      humanSummary: `${summary} (${tz})`,
    };
  }

  // Both clock times must share a minute for a single OnCalendar expression.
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

  const dailyMatch = /^(?:every day|daily|every (morning|evening|night))(?: at)? (.+)$/.exec(lower);
  if (dailyMatch) {
    const [, period, time = ""] = dailyMatch;
    const bareHour = /^(\d{1,2})(?::\d{2})?$/.exec(time);
    const hour = Number(bareHour?.[1]);
    if (period && hour === 12) {
      throw new Error("Specify midnight as daily at 12 AM or noon as daily at 12 PM.");
    }
    const inferPM = (period === "evening" || period === "night") && hour > 0 && hour < 12;
    const t = parseClockTime(inferPM ? time + "pm" : time);
    if (t) {
      if ((period === "morning" && Number(t.hh) >= 12) || (period === "evening" && Number(t.hh) < 12)) {
        throw new Error("The time and part of day disagree. Use a time such as daily at 7 AM or daily at 7 PM.");
      }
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


const warnedInvalidTimezones = new Set<string>();

/**
 * Validates whether `tz` is a recognized IANA timezone identifier in Node's ICU database.
 */
export function isValidIanaTimezone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed) return false;
  try {
    return Boolean(new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).resolvedOptions().timeZone);
  } catch {
    return false;
  }
}


function compileCalendar(onCalendar: string) {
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
    return undefined;
  }
  const fields = calendarFields(onCalendar);
  if (!fields) return undefined;
  const { dayClause, matchesYear, matchesMonth, matchesDay, matchesHour, matchesMinute, tz } = fields;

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

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: effectiveTz,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "shortOffset",
    hourCycle: "h23",
  });

  function read(timestamp: number) {
    const parts: Record<string, string> = {};
    for (const part of formatter.formatToParts(timestamp)) parts[part.type] = part.value;
    const { year, month, day, hour, minute, weekday, timeZoneName: offset } = parts;
    return {
      minute: Number(minute),
      offset,
      slotKey: `${year}-${month}-${day}T${hour}:${minute}[${offset}]`,
      matchesHour: matchesYear(Number(year)) && matchesMonth(Number(month)) && matchesDay(Number(day)) &&
        weekday !== undefined && matchesDayClause(dayClause, weekday) && matchesHour(Number(hour)),
    };
  }
  return {
    timeZone: effectiveTz,
    read,
    matchesMinute,
  };
}

/** The UTC offset distinguishes the repeated local hour when daylight saving time ends. */
export function latestScheduledSlot(spec: string, earliest: number, now: number) {
  const calendar = compileCalendar(spec);
  if (!calendar) return;
  for (let time = Math.floor(now / 60000) * 60000; time >= earliest; time -= 60000) {
    const snapshot = calendar.read(time);
    if (snapshot.matchesHour && calendar.matchesMinute(snapshot.minute)) return { time, slotKey: snapshot.slotKey };
  }
}

export function shouldRunScheduledTick(
  onCalendar: string,
  now = new Date(),
  lastFiredSlotKey = "",
): { due: boolean; slotKey: string } {
  const calendar = compileCalendar(onCalendar);
  if (!calendar) return { due: false, slotKey: "disabled" };
  const { slotKey, matchesHour, minute } = calendar.read(now.getTime());
  const due = slotKey !== lastFiredSlotKey && matchesHour && calendar.matchesMinute(minute);
  return { due, slotKey };
}

/** Preview up to three future slots in the next 100 days, including monthly schedules. */
export function nextScheduledRuns(
  onCalendar: string,
  after = new Date(),
): { timeZone: string; runs: Date[] } {
  const calendar = compileCalendar(onCalendar);
  if (!calendar) return { timeZone: "UTC", runs: [] };
  const runs: Date[] = [];
  const minuteMs = 60_000;
  let cursor = (Math.floor(after.getTime() / minuteMs) + 1) * minuteMs;
  const end = cursor + 100 * 24 * 60 * minuteMs;
  while (cursor < end && runs.length < 3) {
    const local = calendar.read(cursor);
    let span = Math.min(60 - local.minute, (end - cursor) / minuteMs);
    // Recheck each minute across clock changes, including partial-hour shifts.
    if (span > 1 && calendar.read(cursor + (span - 1) * minuteMs).offset !== local.offset) {
      span = 1;
    }
    if (local.matchesHour) {
      for (let i = 0; i < span && runs.length < 3; i++) {
        if (calendar.matchesMinute(local.minute + i)) runs.push(new Date(cursor + i * minuteMs));
      }
    }
    cursor += span * minuteMs;
  }
  return { timeZone: calendar.timeZone, runs };
}
