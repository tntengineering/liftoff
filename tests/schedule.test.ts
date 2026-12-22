import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { recommendAgentArchitecture } from "../src/onboarding/recommender.ts";
import { nextScheduledRuns, parseHumanSchedule, SCHEDULE_PRESETS, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";

const SCHEDULE_ERROR = /schedule/i;
const CUSTOM_FIELD_ERROR = /time zone|schedule/;

function slotsInUtcDay(phrase: string) {
  const { onCalendar } = parseHumanSchedule(phrase, "UTC");
  const slots: number[] = [];
  for (let minute = 0; minute < 1_440; minute++) {
    const time = new Date(Date.UTC(2026, 11, 22, 0, minute));
    if (shouldRunScheduledTick(onCalendar, time).due) slots.push(minute);
  }
  return slots;
}

describe("Schedule resolution", () => {
  it("keeps exact spacing over a full UTC day and across midnight", () => {
    assert.deepEqual(slotsInUtcDay("every 24 hours"), [5]);
    assert.deepEqual(slotsInUtcDay("every 60 minutes"), Array.from({ length: 24 }, (_, i) => 5 + i * 60));
    assert.deepEqual(slotsInUtcDay("every 4 hours"), [5, 245, 485, 725, 965, 1_205]);
    assert.deepEqual(slotsInUtcDay("every 15 minutes"), Array.from({ length: 96 }, (_, i) => i * 15));
    assert.deepEqual(parseHumanSchedule("every 60 minutes"), parseHumanSchedule("every hour"));
    assert.deepEqual(parseHumanSchedule("every 120 minutes"), parseHumanSchedule("every 2 hours"));
    const { onCalendar } = parseHumanSchedule("every 60 minutes", "UTC");
    const { runs } = nextScheduledRuns(onCalendar, new Date("2026-12-22T22:05:00Z"));
    assert.deepEqual(runs.map(d => d.toISOString()), [
      "2026-12-22T23:05:00.000Z", "2026-12-23T00:05:00.000Z", "2026-12-23T01:05:00.000Z",
    ]);
  });

  it("refuses intervals that would change length at an hour or day boundary", () => {
    for (const phrase of [
      "every 45 minutes", "every 90m", "every 1 min", "every 0 hours",
      "every 5 hours", "every 25 hours", "business hours every 45 minutes",
    ]) {
      assert.throws(() => parseHumanSchedule(phrase), /Choose/);
    }
    assert.throws(() => parseHumanSchedule("daily at 8am", "Not/AZone"), /time zone/);
  });

  it("uses the selected day part and the times printed on the presets", () => {
    assert.equal(parseHumanSchedule("daily-7am", "UTC").onCalendar, "*-*-* 07:00:00 UTC");
    assert.equal(parseHumanSchedule("every evening at 7", "UTC").onCalendar, "*-*-* 19:00:00 UTC");
    assert.equal(parseHumanSchedule("every night at 8:15 PT").onCalendar, "*-*-* 20:15:00 America/Los_Angeles");
    assert.equal(parseHumanSchedule("every evening at 19:30", "UTC").onCalendar, "*-*-* 19:30:00 UTC");
    assert.throws(() => parseHumanSchedule("every evening at 7 AM"), /AM or/);
    assert.throws(() => parseHumanSchedule("every night at 12"), /midnight/);
    assert.deepEqual(slotsInUtcDay("business-15m"), Array.from({ length: 40 }, (_, i) => 480 + i * 15));
  });

  it("keeps the full schedule in recommendations and generated commands", () => {
    for (const phrase of [
      ...SCHEDULE_PRESETS.map(preset => preset.expression), "on demand", "manual", "Monday through Friday at 5pm",
      "every 24 hours", "every 60 minutes", "every evening at 7 PT", "business hours every 15m",
      "every 15 minutes during business hours", "Tue and Thu at 7am UTC", "daily at 8am and 2pm PT",
    ]) {
      const plan = recommendAgentArchitecture(`Check the inbox ${phrase} and prepare a summary.`);
      const expected = parseHumanSchedule(phrase).onCalendar;
      assert.equal(plan.recommendedSchedule.onCalendar, expected, phrase);
      const manual = expected === "disabled";
      const flag = manual ? "--always-on" : `--schedule "${phrase.toLowerCase()}"`;
      assert.ok(plan.cliStitchScript.includes(flag), phrase);
      assert.equal(plan.cliStitchScript.includes("--schedule"), !manual, phrase);
    }
    assert.throws(() => recommendAgentArchitecture("Check sales every 45 minutes."), /Choose/);
    assert.throws(() => recommendAgentArchitecture("Check sales every minute."), /Choose/);
    assert.equal(recommendAgentArchitecture("Send alerts weekdays at 8am on Slack for manual review").recommendedSchedule.onCalendar,
      parseHumanSchedule("weekdays at 8am").onCalendar);
    for (const phrase of ["weekends at 10am", "daily at noon", "every 15 minutes on weekdays",
      "Monday to Friday at 8am", "daily at 8am and every 2 hours", "every Monday", "weekdays at 7am GMT+3",
      "weekdays at 9am and 5:30pm", "daily at 9am and 5pm and 7pm", "manual only, every hour"]) {
      assert.throws(() => recommendAgentArchitecture("Check sales " + phrase), SCHEDULE_ERROR, phrase);
    }
  });

  it("rejects invalid custom fields and sub-minute schedules before dispatch", () => {
    const after = new Date("2026-12-22T09:15:00Z");
    for (const spec of [
      "*-*-* 25:00:00 UTC", "*-*-* 09:15:30 UTC", "*-*-* 09:60:00 UTC",
      "*-*-* 09:15:00:00 UTC", "*-*-* 09,24:15:00 UTC", "*-*-* 09:00/0:00 UTC",
      "*-*-* 09:00..60:00 UTC", "Tue,Bad *-*-* 09:15:00 UTC", "2026-02-29 09:15:00 UTC",
      "*-13-01 09:15:00 UTC", "*-*-00 09:15:00 UTC",
    ]) {
      assert.throws(() => parseHumanSchedule(spec), CUSTOM_FIELD_ERROR, spec);
      assert.equal(shouldRunScheduledTick(spec, after).due, false, spec);
    }
    const leap = parseHumanSchedule("2028-02-29 09:15:00 UTC");
    assert.deepEqual(nextScheduledRuns(leap.onCalendar, after).runs, []);
    assert.equal(shouldRunScheduledTick(leap.onCalendar, new Date("2028-02-29T09:15:00Z")).due, true);
  });
});

describe("Upcoming scheduled runs", () => {
  it("skips the current slot, crosses weekends and respects the effective time zone", () => {
    const { onCalendar } = parseHumanSchedule("business-15m ET", "UTC");
    const { timeZone, runs } = nextScheduledRuns(onCalendar, new Date("2026-12-18T22:30:30Z"));
    assert.equal(timeZone, "America/New_York");
    assert.deepEqual(runs.map(run => run.toISOString()), [
      "2026-12-18T22:45:00.000Z",
      "2026-12-21T13:00:00.000Z",
      "2026-12-21T13:15:00.000Z",
    ]);
    for (const run of runs) assert.equal(shouldRunScheduledTick(onCalendar, run).due, true);
  });

  it("matches the runner when a local time disappears or occurs twice", () => {
    const spring = parseHumanSchedule("daily at 2:30am ET").onCalendar;
    const fall = parseHumanSchedule("daily at 1:30am ET").onCalendar;
    const march = nextScheduledRuns(spring, new Date("2026-03-07T07:30:00Z"));
    assert.equal(march.runs[0]?.toISOString(), "2026-03-09T06:30:00.000Z");
    const november = nextScheduledRuns(fall, new Date("2026-11-01T05:00:00Z"));
    assert.deepEqual(november.runs.map(d => d.toISOString()), [
      "2026-11-01T05:30:00.000Z", "2026-11-01T06:30:00.000Z", "2026-11-02T06:30:00.000Z",
    ]);
    const first = shouldRunScheduledTick(fall, november.runs[0]);
    assert.equal(shouldRunScheduledTick(fall, november.runs[0], first.slotKey).due, false);
    assert.equal(shouldRunScheduledTick(fall, november.runs[1], first.slotKey).due, true);
  });

  it("handles manual mode, expired timers and sparse calendars without an unbounded search", () => {
    const after = new Date("2026-12-22T10:00:00Z");
    assert.deepEqual(nextScheduledRuns("disabled", after).runs, []);
    assert.deepEqual(nextScheduledRuns("2026-12-21 09:00:00 UTC", after).runs, []);
    assert.deepEqual(nextScheduledRuns("*-*-01 09:00:00 UTC", after).runs.map(d => d.toISOString()), [
      "2027-01-01T09:00:00.000Z", "2027-02-01T09:00:00.000Z", "2027-03-01T09:00:00.000Z",
    ]);
  });

  it("resolves custom clock-only schedules without falling back to a different time", () => {
    const after = new Date("2026-12-22T01:00:00Z");
    const { onCalendar } = parseHumanSchedule("09:00:00 UTC");
    const { runs } = nextScheduledRuns(onCalendar, after);
    assert.equal(runs[0]?.toISOString(), "2026-12-22T09:00:00.000Z");
    assert.equal(shouldRunScheduledTick(onCalendar, runs[0]).due, true);
    assert.throws(() => parseHumanSchedule("*-*-* 09:00:00 Invalid/Zone"), /time zone/);
  });
});
