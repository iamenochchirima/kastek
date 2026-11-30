import { describe, expect, it } from "vitest";
import type { ScheduleSnapshot } from "../src/product/schedules/schedule-runtime";
import { runScheduleLoop } from "../src/product/schedules/schedule-runtime";

const at = (value: string) => Date.parse(value);

function journalContext(start: number, existing?: Map<string, unknown>) {
  let now = start;
  const journal = existing ?? new Map<string, unknown>();
  const calls = new Map<string, number>();
  return {
    journal,
    calls,
    get now() { return now; },
    ctx: {
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      run: async <T>(key: string, operation: () => Promise<T>): Promise<T> => {
        calls.set(key, (calls.get(key) ?? 0) + 1);
        if (journal.has(key)) return journal.get(key) as T;
        const value = await operation();
        journal.set(key, value);
        return value;
      },
    },
  };
}

function runtime(snapshot: Partial<ScheduleSnapshot>, occurrences: Array<{ at: number; coalesced: number }>, skipped: number[]) {
  return {
    snapshot: async () => snapshot as ScheduleSnapshot,
    occur: async (_id: string, _revision: number, scheduledAt: Date, coalesced = 0) => {
      occurrences.push({ at: scheduledAt.getTime(), coalesced });
      return { status: "completed" };
    },
    skipStale: async (_id: string, _revision: number, scheduledAt: Date) => {
      skipped.push(scheduledAt.getTime());
      return { status: "skipped_stale" };
    },
  };
}

describe("schedule workflow loop", () => {
  const base = at("2026-11-22T06:00:00Z"); // 08:00 Africa/Johannesburg

  it("sleeps to the next run and does not repeat it on journal replay", async () => {
    const occurrences: Array<{ at: number; coalesced: number }> = [], skipped: number[] = [];
    const fake = runtime({ rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" }, activatedAt: base - 86_400_000,
      lastOccurrenceAt: null, expiresAt: new Date(base + 90 * 86_400_000).toISOString(), enabled: true }, occurrences, skipped);
    const first = journalContext(base - 10_000);
    await runScheduleLoop(fake, first.ctx, { id: "schedule", revision: 1 }, { maxTicks: 1 });
    expect(occurrences).toEqual([{ at: base, coalesced: 0 }]);
    expect(first.now).toBe(base);

    const restarted = journalContext(base + 5_000, first.journal);
    await runScheduleLoop(fake, restarted.ctx, { id: "schedule", revision: 1 }, { maxTicks: 1 });
    expect(occurrences).toEqual([{ at: base, coalesced: 0 }]);
    expect(restarted.calls.get("occurrence:0")).toBe(1); // journal replay still reads the key
  });

  it("coalesces an interval run to the latest due instant after downtime", async () => {
    const occurrences: Array<{ at: number; coalesced: number }> = [], skipped: number[] = [];
    const fake = runtime({ rule: { kind: "interval", anchor: new Date(base - 86_400_000).toISOString(), everySeconds: 3600 },
      activatedAt: base - 86_400_000, lastOccurrenceAt: base - 86_400_000, expiresAt: new Date(base + 90 * 86_400_000).toISOString(), enabled: true }, occurrences, skipped);
    const context = journalContext(base + 5 * 3_600_000 + 30 * 60_000);
    await runScheduleLoop(fake, context.ctx, { id: "schedule", revision: 1 }, { maxTicks: 1 });
    expect(skipped).toEqual([]);
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]!.at).toBe(base + 5 * 3_600_000);
    expect(occurrences[0]!.coalesced).toBeGreaterThan(0);
  });

  it("records a stale daily skip instead of running it", async () => {
    const occurrences: Array<{ at: number; coalesced: number }> = [], skipped: number[] = [];
    const fake = runtime({ rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" },
      activatedAt: base - 3 * 86_400_000, lastOccurrenceAt: base - 3 * 86_400_000, expiresAt: new Date(base + 90 * 86_400_000).toISOString(), enabled: true }, occurrences, skipped);
    const context = journalContext(base + 5 * 3_600_000);
    await runScheduleLoop(fake, context.ctx, { id: "schedule", revision: 1 }, { maxTicks: 1 });
    expect(occurrences).toEqual([]);
    expect(skipped).toEqual([base - 2 * 86_400_000]);
  });

  it("stays asleep while the organization flag is disabled", async () => {
    const occurrences: Array<{ at: number; coalesced: number }> = [], skipped: number[] = [];
    const fake = runtime({ rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" }, activatedAt: base - 86_400_000,
      lastOccurrenceAt: null, expiresAt: new Date(base + 90 * 86_400_000).toISOString(), enabled: false }, occurrences, skipped);
    const context = journalContext(base);
    await runScheduleLoop(fake, context.ctx, { id: "schedule", revision: 1 }, { maxTicks: 1 });
    expect(occurrences).toEqual([]);
    expect(context.now).toBe(base + 60_000);
  });
});
