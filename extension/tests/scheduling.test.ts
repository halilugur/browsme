import { describe, expect, it } from "vitest";
import { computeNextScheduledTime, formatScheduleSummary } from "@browsme/shared";

describe("Calendar scheduling engine", () => {
  it("computes interval and once schedules", () => {
    const now = new Date(2026, 4, 15, 10, 0, 0, 0).getTime();
    expect(
      computeNextScheduledTime({ enabled: true, frequency: "interval", intervalMinutes: 15 }, now)
    ).toBe(now + 15 * 60_000);

    const futureIso = new Date(2026, 4, 16, 12, 30, 0, 0).toISOString();
    expect(
      computeNextScheduledTime({ enabled: true, frequency: "once", runAt: futureIso }, now)
    ).toBe(Date.parse(futureIso));

    const pastIso = new Date(2026, 4, 14, 12, 30, 0, 0).toISOString();
    expect(
      computeNextScheduledTime({ enabled: true, frequency: "once", runAt: pastIso }, now)
    ).toBeNull();
  });

  it("computes daily and weekly next occurrence", () => {
    // 2026-05-15 is a Friday (day 5)
    const now = new Date(2026, 4, 15, 10, 0, 0, 0).getTime();

    const dailyLater = computeNextScheduledTime(
      { enabled: true, frequency: "daily", timeOfDay: "14:30" },
      now
    )!;
    expect(new Date(dailyLater).getDate()).toBe(15);
    expect(new Date(dailyLater).getHours()).toBe(14);

    const dailyTomorrow = computeNextScheduledTime(
      { enabled: true, frequency: "daily", timeOfDay: "08:00" },
      now
    )!;
    expect(new Date(dailyTomorrow).getDate()).toBe(16);

    const nextMon = computeNextScheduledTime(
      { enabled: true, frequency: "weekly", dayOfWeek: 1, timeOfDay: "09:00" },
      now
    )!;
    expect(new Date(nextMon).getDay()).toBe(1);
    expect(new Date(nextMon).getDate()).toBe(18);
  });

  it("clamps monthly 31st to February end and handles annually rollover", () => {
    // Jan 31, 2026 at 10:00 -> next monthly 31st at 09:00 is Feb 28, 2026
    const jan31 = new Date(2026, 0, 31, 10, 0, 0, 0).getTime();
    const febRun = computeNextScheduledTime(
      { enabled: true, frequency: "monthly", dayOfMonth: 31, timeOfDay: "09:00" },
      jan31
    )!;
    const febDate = new Date(febRun);
    expect(febDate.getMonth()).toBe(1);
    expect(febDate.getDate()).toBe(28);

    // Annual on Jan 15 when current is May 15 -> rolls over to Jan 15, 2027
    const may15 = new Date(2026, 4, 15, 10, 0, 0, 0).getTime();
    const nextAnnual = computeNextScheduledTime(
      { enabled: true, frequency: "annually", month: 1, dayOfMonth: 15, timeOfDay: "09:00" },
      may15
    )!;
    expect(new Date(nextAnnual).getFullYear()).toBe(2027);
    expect(new Date(nextAnnual).getMonth()).toBe(0);
    expect(new Date(nextAnnual).getDate()).toBe(15);
  });

  it("formats schedule summaries cleanly", () => {
    expect(formatScheduleSummary(undefined)).toBe("Not scheduled");
    expect(formatScheduleSummary({ enabled: true, frequency: "daily", timeOfDay: "08:15" })).toBe(
      "Daily at 08:15"
    );
    expect(
      formatScheduleSummary({ enabled: true, frequency: "weekly", dayOfWeek: 3, timeOfDay: "12:00" })
    ).toBe("Weekly on Wed at 12:00");
  });
});
