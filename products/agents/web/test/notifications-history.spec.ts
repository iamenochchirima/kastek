import { test, expect } from "@playwright/test";

const org = "11111111-1111-4111-8111-111111111111";
const session = { account: { id: "owner", email: "owner@example.test", displayName: "Owner" }, organizations: [{ id: org, name: "Research", role: "owner" }] };
const base = { organizationId: org, audienceKind: "member", recipientAccountId: "owner", kind: "schedule_digest", sourceKind: "schedule_occurrence", sourceId: "44444444-4444-4444-8444-444444444444", body: "Open the inbox to review.", data: {}, channelsRequested: ["in_app"], acknowledgedAt: null, createdAt: "2026-11-22T06:00:00Z", acknowledgedByMe: false };
const notifications = [
  { ...base, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "Open notice", state: "delivered", expiresAt: "2026-11-25T06:00:00Z" },
  { ...base, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", title: "Expired notice", state: "expired", expiresAt: "2026-11-21T06:00:00Z" },
  { ...base, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", title: "Acknowledged notice", state: "acknowledged", expiresAt: "2026-11-25T06:00:00Z", acknowledgedAt: "2026-11-22T07:00:00Z" },
];

test("expired and acknowledged notifications stay in history", async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/session") return route.fulfill({ json: session });
    if (path.endsWith("/notifications")) return route.fulfill({ json: { notifications } });
    if (path.endsWith("/schedules/settings")) return route.fulfill({ json: { enabled: true } });
    if (path.endsWith("/schedules")) return route.fulfill({ json: { schedules: [] } });
    if (path.endsWith("/agents")) return route.fulfill({ json: { agents: [] } });
    return route.fulfill({ status: 404, json: { error: { message: "Unconfigured fixture route" } } });
  });
  await page.goto("/app/schedules");
  await page.getByRole("button", { name: /notifications/i }).click();
  await expect(page.getByText("Open notice", { exact: true })).toBeVisible();
  await expect(page.getByText("Expired notice", { exact: true })).toBeHidden();
  await page.getByText("History", { exact: true }).click();
  await expect(page.getByText("Expired notice", { exact: true })).toBeVisible();
  await expect(page.getByText("Acknowledged notice", { exact: true })).toBeVisible();
});
