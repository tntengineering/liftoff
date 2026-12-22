import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { recommendAgentArchitecture } from "../src/onboarding/recommender.ts";
import { nextScheduledRuns, parseHumanSchedule, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";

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

  it("preserves requested intervals and evening hours in recommended plans", () => {
    for (const phrase of [
      "every 24 hours", "every 60 minutes", "every evening at 7 PT", "business hours every 15m",
      "every 15 minutes during business hours", "Tue and Thu at 7am UTC",
    ]) {
      const plan = recommendAgentArchitecture(`Check the inbox ${phrase} and prepare a summary.`);
      assert.equal(plan.recommendedSchedule.onCalendar, parseHumanSchedule(phrase).onCalendar);
    }
    assert.throws(() => recommendAgentArchitecture("Check sales every 45 minutes."), /Choose/);
    assert.throws(() => recommendAgentArchitecture("Check sales every minute."), /Choose/);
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
