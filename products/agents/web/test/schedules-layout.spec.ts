import { test, expect } from "@playwright/test";

const org = "11111111-1111-4111-8111-111111111111";
const session = { account: { id: "owner", email: "owner@example.test", displayName: "Owner" }, organizations: [{ id: org, name: "Research", role: "owner" }] };
const schedule = {
  id: "44444444-4444-4444-8444-444444444444", organizationId: org, ownerKind: "member", ownerAccountId: "owner", createdByAccountId: "owner",
  name: "Morning digest", state: "active", revision: 1, nextOccurrenceAt: "2026-11-23T06:00:00Z", lastOccurrenceAt: null,
  failureStreak: 0, autoPausedReason: null, scope: "member", agentId: "55555555-5555-4555-8555-555555555555",
  versionId: "66666666-6666-4666-8666-666666666666", task: { kind: "unread_digest", maxItems: 20 },
  rule: { kind: "daily", timeZone: "Africa/Johannesburg", localTime: "08:00" }, delivery: { channels: ["in_app"], acknowledgementWindowHours: 72 },
  reviewerAccountId: null, maxOccurrencesPerDay: 1, overlapPolicy: "skip", catchUpPolicy: "coalesce",
  expiresAt: "2027-02-20T06:00:00Z", createdAt: "2026-11-22T06:00:00Z", updatedAt: "2026-11-22T06:00:00Z",
};
const occurrence = {
  id: "77777777-7777-4777-8777-777777777777", scheduleId: schedule.id, revision: 1, status: "completed",
  scheduledAt: "2026-11-22T06:00:00Z", startedAt: "2026-11-22T06:00:00Z", completedAt: "2026-11-22T06:00:02Z",
  taskId: null, notificationId: null, result: { totalUnread: 2, truncated: false }, errorCode: null, coalescedCount: 0,
  createdAt: "2026-11-22T06:00:00Z",
};

for (const width of [1440, 768, 390]) test(`schedules fit at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  const errors: string[] = [];
  page.on("pageerror", (cause) => errors.push(cause.message));
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session") return route.fulfill({ json: session });
    if (path.endsWith("/schedules/settings")) return route.fulfill({ json: { enabled: true } });
    if (path.endsWith("/schedules")) return route.fulfill({ json: { schedules: [schedule] } });
    if (path.endsWith("/occurrences")) return route.fulfill({ json: { occurrences: [occurrence] } });
    if (path.endsWith("/agents")) return route.fulfill({ json: { agents: [] } });
    return route.fulfill({ status: 404, json: { error: { message: "Unconfigured fixture route" } } });
  });
  await page.goto("/app/schedules");
  await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
  await expect(page.getByText("Morning digest", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create schedule", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Runs", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText(/completed · 2s · 2 conversations/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
