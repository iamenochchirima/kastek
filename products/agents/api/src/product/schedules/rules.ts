import { TZDate } from "@date-fns/tz";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MIN_INTERVAL_SECONDS = 900;
export const DEFAULT_EXPIRY_DAYS = 90;
export const MAX_EXPIRY_DAYS = 365;

export type ScheduleRule =
  | { kind: "once"; at: string }
  | { kind: "daily"; timeZone: string; localTime: string }
  | { kind: "weekly"; timeZone: string; localTime: string; weekdays: number[] }
  | { kind: "interval"; anchor: string; everySeconds: number }
  | { kind: "event" };

export type CatchUpDecision = "run" | "coalesce" | "skip";

const pad = (value: number) => String(value).padStart(2, "0");

export function parseLocalTime(value: string): { hour: number; minute: number } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new Error("INVALID_LOCAL_TIME");
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function localTuple(instant: number, timeZone: string): [number, number, number, number, number] {
  const local = new TZDate(instant, timeZone);
  return [local.getFullYear(), local.getMonth(), local.getDate(), local.getHours(), local.getMinutes()];
}

function compareTuple(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < left.length; index++) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Resolve a wall-clock time in an IANA zone to the first real instant at or after it.
 * A time inside a spring-forward gap resolves to the first valid instant after the gap.
 * A time repeated by a fall-back transition resolves to its first occurrence.
 */
export function resolveWallClock(timeZone: string, year: number, month: number, day: number, hour: number, minute: number): number {
  const target = [year, month, day, hour, minute] as const;
  const naive = Date.UTC(year, month, day, hour, minute);
  const offset = -new TZDate(naive, timeZone).getTimezoneOffset() * MINUTE;
  const estimate = naive - offset;
  const start = Math.ceil((estimate - 3 * HOUR) / MINUTE) * MINUTE;
  const end = estimate + 3 * HOUR;
  for (let instant = start; instant <= end; instant += MINUTE) {
    if (compareTuple(localTuple(instant, timeZone), target) >= 0) return instant;
  }
  for (let instant = naive - 15 * HOUR; instant <= naive + 15 * HOUR; instant += MINUTE) {
    if (compareTuple(localTuple(instant, timeZone), target) >= 0) return instant;
  }
  throw new Error("SCHEDULE_TIME_UNRESOLVED");
}

function nextDaily(rule: Extract<ScheduleRule, { kind: "daily" }>, from: number): number | null {
  const { hour, minute } = parseLocalTime(rule.localTime);
  const local = new TZDate(from, rule.timeZone);
  for (let offset = 0; offset <= 2; offset++) {
    const candidate = resolveWallClock(rule.timeZone, local.getFullYear(), local.getMonth(), local.getDate() + offset, hour, minute);
    if (candidate > from) return candidate;
  }
  return null;
}

function nextWeekly(rule: Extract<ScheduleRule, { kind: "weekly" }>, from: number): number | null {
  if (!rule.weekdays.length) return null;
  const weekdays = new Set(rule.weekdays);
  const { hour, minute } = parseLocalTime(rule.localTime);
  const local = new TZDate(from, rule.timeZone);
  for (let offset = 0; offset <= 8; offset++) {
    const candidate = resolveWallClock(rule.timeZone, local.getFullYear(), local.getMonth(), local.getDate() + offset, hour, minute);
    if (weekdays.has(new TZDate(candidate, rule.timeZone).getDay()) && candidate > from) return candidate;
  }
  return null;
}

function nextInterval(rule: Extract<ScheduleRule, { kind: "interval" }>, from: number): number | null {
  const anchor = Date.parse(rule.anchor);
  if (!Number.isFinite(anchor)) return null;
  const interval = rule.everySeconds * 1000;
  if (from < anchor) return anchor;
  return anchor + (Math.floor((from - anchor) / interval) + 1) * interval;
}

/** The next occurrence strictly after `from`, or null when the rule has no future occurrence. */
export function nextOccurrence(rule: ScheduleRule, from: number, activatedAt?: number): number | null {
  const start = activatedAt === undefined ? from : Math.max(from, activatedAt);
  if (rule.kind === "event") return null;
  if (rule.kind === "once") {
    const at = Date.parse(rule.at);
    if (!Number.isFinite(at) || at <= start) return null;
    if (activatedAt !== undefined && at < activatedAt) return null;
    return at;
  }
  if (rule.kind === "interval") return nextInterval(rule, start);
  if (rule.kind === "daily") return nextDaily(rule, start);
  return nextWeekly(rule, start);
}

/** Coalesce missed runs to the latest due instant, bounded to 1000 skipped slots. */
export function latestDue(rule: ScheduleRule, first: number, now: number, activatedAt?: number): { at: number; coalesced: number } {
  let at = first, coalesced = 0;
  for (let index = 0; index < 1000; index++) {
    const next = nextOccurrence(rule, at, activatedAt);
    if (next === null || next > now) break;
    at = next;
    coalesced++;
  }
  return { at, coalesced };
}

export function nextOccurrences(rule: ScheduleRule, from: number, count: number, activatedAt?: number): number[] {
  const values: number[] = [];
  let cursor = from;
  for (let index = 0; index < count; index++) {
    const next = nextOccurrence(rule, cursor, activatedAt);
    if (next === null) break;
    values.push(next);
    cursor = next;
    if (rule.kind === "once") break;
  }
  return values;
}

export function localDayKey(timeZone: string, instant: number): string {
  const local = new TZDate(instant, timeZone);
  return `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`;
}

export function localDayWindow(timeZone: string, instant: number): { startMs: number; endMs: number } {
  const local = new TZDate(instant, timeZone);
  const startMs = new TZDate(local.getFullYear(), local.getMonth(), local.getDate(), 0, 0, 0, timeZone).getTime();
  const endMs = new TZDate(local.getFullYear(), local.getMonth(), local.getDate() + 1, 0, 0, 0, timeZone).getTime();
  return { startMs, endMs };
}

export function catchUpDecision(rule: ScheduleRule, scheduledAt: number, now: number, graceMs = 6 * HOUR): CatchUpDecision {
  if (rule.kind === "event") return "skip";
  if (rule.kind === "interval") return "coalesce";
  return now - scheduledAt <= graceMs ? "run" : "skip";
}

export function occurrenceKey(revision: number, scheduledAt: number): string {
  return `schedule:${revision}:${scheduledAt}`;
}

export function expiryBounds(now = Date.now()): { defaultAt: string; maxAt: string } {
  return {
    defaultAt: new Date(now + DEFAULT_EXPIRY_DAYS * DAY).toISOString(),
    maxAt: new Date(now + MAX_EXPIRY_DAYS * DAY).toISOString(),
  };
}
