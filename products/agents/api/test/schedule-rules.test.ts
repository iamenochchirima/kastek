import { describe, expect, it } from "vitest";
import {
  catchUpDecision,
  isTimeZone,
  latestDue,
  localDayKey,
  localDayWindow,
  nextOccurrence,
  nextOccurrences,
  parseLocalTime,
  resolveWallClock,
} from "../src/product/schedules/rules";

const at = (value: string) => Date.parse(value);
const iso = (value: number | null) => (value === null ? null : new Date(value).toISOString());

describe("schedule rules", () => {
  it("resolves a once rule only while it is in the future", () => {
    const rule = { kind: "once" as const, at: "2026-12-01T06:00:00Z" };
    expect(iso(nextOccurrence(rule, at("2026-11-22T12:00:00Z")))).toBe("2026-12-01T06:00:00.000Z");
    expect(nextOccurrence(rule, at("2026-12-01T06:00:00Z"))).toBeNull();
    expect(nextOccurrence(rule, at("2026-12-01T06:00:01Z"))).toBeNull();
    expect(nextOccurrence(rule, at("2026-11-22T12:00:00Z"), at("2026-12-02T00:00:00Z"))).toBeNull();
  });

  it("advances an interval from its anchor and never returns the current slot", () => {
    const rule = { kind: "interval" as const, anchor: "2026-01-01T00:00:00Z", everySeconds: 3600 };
    expect(iso(nextOccurrence(rule, at("2026-01-01T00:30:00Z")))).toBe("2026-01-01T01:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2026-01-01T01:00:00Z")))).toBe("2026-01-01T02:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2026-01-01T01:00:01Z")))).toBe("2026-01-01T02:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2025-12-31T23:00:00Z")))).toBe("2026-01-01T00:00:00.000Z");
  });

  it("honours the activation instant when a schedule resumes", () => {
    const rule = { kind: "interval" as const, anchor: "2026-01-01T00:00:00Z", everySeconds: 3600 };
    expect(iso(nextOccurrence(rule, at("2026-01-01T00:10:00Z"), at("2026-01-01T03:20:00Z")))).toBe("2026-01-01T04:00:00.000Z");
  });

  it("resolves a daily wall-clock time in Johannesburg", () => {
    const rule = { kind: "daily" as const, timeZone: "Africa/Johannesburg", localTime: "08:00" };
    expect(iso(nextOccurrence(rule, at("2026-11-22T05:59:00Z")))).toBe("2026-11-22T06:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2026-11-22T06:00:00Z")))).toBe("2026-11-23T06:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2026-11-22T06:00:01Z")))).toBe("2026-11-23T06:00:00.000Z");
  });

  it("keeps 08:00 local across the New York spring transition", () => {
    const rule = { kind: "daily" as const, timeZone: "America/New_York", localTime: "08:00" };
    expect(iso(nextOccurrence(rule, at("2026-03-07T13:00:00Z")))).toBe("2026-03-08T12:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2026-03-07T12:59:00Z")))).toBe("2026-03-07T13:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2026-03-08T11:59:00Z")))).toBe("2026-03-08T12:00:00.000Z");
  });

  it("resolves a spring-forward gap to the first valid instant", () => {
    expect(iso(resolveWallClock("America/New_York", 2026, 2, 8, 2, 30))).toBe("2026-03-08T07:00:00.000Z");
    expect(iso(resolveWallClock("America/New_York", 2026, 2, 8, 3, 0))).toBe("2026-03-08T07:00:00.000Z");
  });

  it("resolves a repeated fall-back time to its first occurrence", () => {
    expect(iso(resolveWallClock("America/New_York", 2026, 10, 1, 1, 30))).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(resolveWallClock("America/New_York", 2026, 10, 1, 2, 30))).toBe("2026-11-01T07:30:00.000Z");
  });

  it("resolves weekly weekdays in local time", () => {
    const rule = { kind: "weekly" as const, timeZone: "Africa/Johannesburg", localTime: "09:00", weekdays: [1] };
    expect(iso(nextOccurrence(rule, at("2026-11-22T12:00:00Z")))).toBe("2026-11-23T07:00:00.000Z");
    expect(iso(nextOccurrence(rule, at("2026-11-23T07:00:00Z")))).toBe("2026-11-30T07:00:00.000Z");
  });

  it("previews multiple occurrences", () => {
    const rule = { kind: "daily" as const, timeZone: "Africa/Johannesburg", localTime: "08:00" };
    expect(nextOccurrences(rule, at("2026-11-22T05:00:00Z"), 3)).toEqual([
      at("2026-11-22T06:00:00Z"),
      at("2026-11-23T06:00:00Z"),
      at("2026-11-24T06:00:00Z"),
    ]);
  });

  it("computes the local day and its window", () => {
    expect(localDayKey("Africa/Johannesburg", at("2026-11-22T21:30:00Z"))).toBe("2026-11-22");
    expect(localDayKey("Africa/Johannesburg", at("2026-11-22T22:30:00Z"))).toBe("2026-11-23");
    expect(localDayWindow("Africa/Johannesburg", at("2026-11-22T12:00:00Z"))).toEqual({
      startMs: at("2026-11-21T22:00:00Z"),
      endMs: at("2026-11-22T22:00:00Z"),
    });
  });

  it("classifies missed occurrences", () => {
    const daily = { kind: "daily" as const, timeZone: "Africa/Johannesburg", localTime: "08:00" };
    const interval = { kind: "interval" as const, anchor: "2026-01-01T00:00:00Z", everySeconds: 3600 };
    expect(catchUpDecision(interval, 0, 60_000)).toBe("coalesce");
    expect(catchUpDecision(daily, at("2026-11-22T06:00:00Z"), at("2026-11-22T09:00:00Z"))).toBe("run");
    expect(catchUpDecision(daily, at("2026-11-22T06:00:00Z"), at("2026-11-22T13:00:00Z"))).toBe("skip");
    const coalesced = latestDue(interval, at("2026-11-22T06:00:00Z"), at("2026-11-22T09:00:00Z"));
    expect(coalesced).toEqual({ at: at("2026-11-22T09:00:00Z"), coalesced: 3 });
  });

  it("validates local times and zones", () => {
    expect(parseLocalTime("08:05")).toEqual({ hour: 8, minute: 5 });
    expect(() => parseLocalTime("8:05")).toThrow("INVALID_LOCAL_TIME");
    expect(() => parseLocalTime("24:00")).toThrow("INVALID_LOCAL_TIME");
    expect(isTimeZone("Africa/Johannesburg")).toBe(true);
    expect(isTimeZone("Not/AZone")).toBe(false);
  });
});
