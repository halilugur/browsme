import type { ScheduleConfig } from "./types.js";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec"
];

function parseTimeOfDay(raw?: string): { hour: number; minute: number } {
  if (!raw || !/^\d{1,2}:\d{2}$/.test(raw.trim())) {
    return { hour: 9, minute: 0 };
  }
  const [hStr, mStr] = raw.trim().split(":");
  const hour = Math.max(0, Math.min(23, Number(hStr)));
  const minute = Math.max(0, Math.min(59, Number(mStr)));
  return { hour, minute };
}

function daysInMonth(year: number, monthIndexZeroBased: number): number {
  return new Date(year, monthIndexZeroBased + 1, 0).getDate();
}

export function computeNextScheduledTime(
  schedule: ScheduleConfig | undefined,
  nowMs = Date.now()
): number | null {
  if (!schedule || !schedule.enabled) return null;

  const freq = schedule.frequency ?? "interval";

  if (freq === "interval") {
    const mins = Math.max(1, schedule.intervalMinutes ?? 60);
    return nowMs + mins * 60_000;
  }

  if (freq === "once") {
    if (!schedule.runAt) return null;
    const ts = Date.parse(schedule.runAt);
    if (!Number.isFinite(ts) || ts <= nowMs) return null;
    return ts;
  }

  const now = new Date(nowMs);
  const { hour, minute } = parseTimeOfDay(schedule.timeOfDay);

  if (freq === "daily") {
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hour,
      minute,
      0,
      0
    );
    if (candidate.getTime() <= nowMs) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate.getTime();
  }

  if (freq === "weekly") {
    const targetDow = Math.max(0, Math.min(6, schedule.dayOfWeek ?? 1));
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hour,
      minute,
      0,
      0
    );
    const delta = (targetDow - candidate.getDay() + 7) % 7;
    candidate.setDate(candidate.getDate() + delta);
    if (candidate.getTime() <= nowMs) {
      candidate.setDate(candidate.getDate() + 7);
    }
    return candidate.getTime();
  }

  if (freq === "monthly") {
    const desiredDay = Math.max(1, Math.min(31, schedule.dayOfMonth ?? 1));
    let year = now.getFullYear();
    let month = now.getMonth();
    let day = Math.min(desiredDay, daysInMonth(year, month));
    let candidate = new Date(year, month, day, hour, minute, 0, 0);
    if (candidate.getTime() <= nowMs) {
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
      day = Math.min(desiredDay, daysInMonth(year, month));
      candidate = new Date(year, month, day, hour, minute, 0, 0);
    }
    return candidate.getTime();
  }

  if (freq === "annually") {
    const desiredMonth = Math.max(1, Math.min(12, schedule.month ?? 1)) - 1;
    const desiredDay = Math.max(1, Math.min(31, schedule.dayOfMonth ?? 1));
    let year = now.getFullYear();
    let day = Math.min(desiredDay, daysInMonth(year, desiredMonth));
    let candidate = new Date(year, desiredMonth, day, hour, minute, 0, 0);
    if (candidate.getTime() <= nowMs) {
      year += 1;
      day = Math.min(desiredDay, daysInMonth(year, desiredMonth));
      candidate = new Date(year, desiredMonth, day, hour, minute, 0, 0);
    }
    return candidate.getTime();
  }

  return null;
}

export function formatScheduleSummary(schedule?: ScheduleConfig): string {
  if (!schedule || !schedule.enabled) return "Not scheduled";
  const freq = schedule.frequency ?? "interval";
  const time = schedule.timeOfDay || "09:00";

  switch (freq) {
    case "interval":
      return `Every ${Math.max(1, schedule.intervalMinutes ?? 60)} min`;
    case "once":
      return schedule.runAt
        ? `Once at ${new Date(schedule.runAt).toLocaleString()}`
        : "Once";
    case "daily":
      return `Daily at ${time}`;
    case "weekly": {
      const dow = DAY_NAMES[Math.max(0, Math.min(6, schedule.dayOfWeek ?? 1))] ?? "Mon";
      return `Weekly on ${dow} at ${time}`;
    }
    case "monthly":
      return `Monthly on day ${schedule.dayOfMonth ?? 1} at ${time}`;
    case "annually": {
      const m = MONTH_NAMES[Math.max(0, Math.min(11, (schedule.month ?? 1) - 1))] ?? "Jan";
      return `Annually on ${m} ${schedule.dayOfMonth ?? 1} at ${time}`;
    }
    default:
      return "Scheduled";
  }
}
