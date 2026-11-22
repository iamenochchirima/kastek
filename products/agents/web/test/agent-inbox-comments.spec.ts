import { test, expect, type Page } from "@playwright/test";

const org = "11111111-1111-4111-8111-111111111111";
const agentId = "22222222-2222-4222-8222-222222222222";
const versionId = "44444444-4444-4444-8444-444444444444";
const conversationId = "55555555-5555-4555-8555-555555555555";
const commentId = "66666666-6666-4666-8666-666666666666";

const configuration = {
  executionKind: "business", instructions: "Answer customer questions.", sourceRevisionIds: [], connectedToolBindingIds: [], skillIds: [],
  model: { selection: { kind: "organization_default" }, maxInputBytes: 16384, maxOutputTokens: 1024, maxDurationSeconds: 120 },
  identity: { purpose: "Help customers", voice: "Warm and direct", values: "Accuracy", boundaries: "No private details", refusal: "Say what you can help with", escalation: "Offer a direct message", examples: [] },
  capabilities: { delegation: { enabled: false }, sandbox: { enabled: false }, businessActions: { enabled: false }, workflows: { enabled: false }, schedules: { enabled: false } },
};
const comments = [{
  id: commentId, connectionId: "connection-1", connectionName: "Sandwich Baron Page", agentId, provider: "facebook",
  providerCommentId: "provider-comment-1", providerPostId: "post-1", parentProviderCommentId: null,
  authorProviderId: "customer-1", authorName: "Nomsa", body: "Do you deliver to Soweto?", permalink: "https://facebook.com/post-1",
  occurredAt: "2026-11-21T10:00:00Z", updatedAt: "2026-11-21T10:00:00Z", state: "received", lastErrorCode: null,
  draft: null, lastReply: null,
}];
const draft = { id: "reply-draft", body: "Thanks for asking — yes, we deliver to Soweto.", state: "draft", providerReplyId: null, createdBy: "owner", reviewedBy: null, createdAt: "2026-11-21T10:02:00Z", sentAt: null, errorCode: null };
const sent = { ...draft, id: "reply-sent", state: "sent", providerReplyId: "provider-reply-1", sentAt: "2026-11-21T10:03:00Z" };

async function fixture(page: Page, { canReply = true }: { canReply?: boolean } = {}) {
  const replies: typeof draft[] = [];
  const sentBodies: unknown[] = [];
  const policyBodies: unknown[] = [];
  let commentState = "received";
  await page.route("**/api/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    const body = request.postData() ? request.postDataJSON() : {};
    const base = `/api/organizations/${org}`;
    const agent = () => ({ id: agentId, name: "Support", avatar: "scout", offering: "faq", setup: { responsibilities: ["answer-questions"] }, draft: configuration, draftRevision: 1, updatedAt: "2026-11-21T10:00:00Z" });
    let data: unknown;
    if (path === "/api/session") data = { account: { id: canReply ? "owner" : "member", email: "person@example.test", displayName: canReply ? "Owner" : "Member" }, organizations: [{ id: org, name: "Workspace", role: canReply ? "owner" : "member", permissions: canReply ? undefined : ["agents.read", "conversations.read"] }] };
    else if (path === `${base}/billing`) data = { snapshot: { features: {}, plan: { key: "starter" } } };
    else if (path === `${base}/inbox-alerts`) data = { unread: 0, alerts: [] };
    else if (path === `${base}/assistant`) data = { agent: null };
    else if (path === `${base}/inbox-presence`) data = { state: "unknown", expiresAt: null };
    else if (path === `${base}/agents/summaries`) data = { agents: [{ id: agentId, name: "Support", avatar: "scout", offering: "faq", responsibilities: ["answer-questions"], activeChannels: ["facebook"], draftRevision: 1, updatedAt: "2026-11-21T10:00:00Z", latestVersion: { id: versionId, number: 1, draftRevision: 1, executionKind: "business" }, hasUnpublishedChanges: false }], nextCursor: null };
    else if (path === `${base}/agents/${agentId}`) data = { agent: agent(), versions: [{ id: versionId, number: 1, configuration, createdAt: "2026-11-20T10:00:00Z" }] };
    else if (path === `${base}/agents/${agentId}/setup-readiness`) data = { readiness: { readyToTest: true, setupStep: "complete", requirements: { model: { state: "ready", code: null }, knowledge: { state: "ready", code: null }, customerKnowledge: { state: "ready", code: null }, bookings: { state: "ready", code: null }, enquiries: { state: "ready", code: null }, handoff: { state: "ready", code: null } }, channels: [{ kind: "facebook", state: "connected" }] } };
    else if (path === `${base}/knowledge/sources`) data = { sources: [], imports: [] };
    else if (path === `${base}/channels`) data = { connections: [{ id: "connection-1", kind: "facebook", name: "Sandwich Baron Page", assetId: "page-1", mode: "meta", state: "active", revision: 1, credentialRevision: 1, metadata: {} }], deployments: [{ id: "deployment-1", connectionId: "connection-1", agentId, versionId, state: "active", revision: 1 }], websites: [] };
    else if (path === `${base}/inbox/members`) data = { members: [{ id: "owner", displayName: "Owner" }] };
    else if (path === `${base}/inbox`) data = { conversations: [{ id: conversationId, agentId, agentName: "Support", agentAvatar: "scout", versionId, deploymentId: null, channel: "facebook", state: "automation_active", assigneeAccountId: null, revision: "1", ownershipGeneration: "1", createdAt: "2026-11-21T09:00:00Z", updatedAt: "2026-11-21T10:00:00Z", customerName: "Nomsa", lastMessage: { body: "Can I change my order?", authorKind: "visitor", createdAt: "2026-11-21T10:00:00Z" } }], nextCursor: null };
    else if (path === `${base}/agents/${agentId}/comments/policy` && method === "GET") data = { policy: { mode: "draft", allowedIntents: ["hours", "location", "delivery"], blockedTopics: [], maxAutoRepliesPerHour: 5, revision: 1, updatedAt: "2026-11-21T10:00:00Z" } };
    else if (path === `${base}/agents/${agentId}/comments/policy` && method === "PUT") { policyBodies.push(body); data = { policy: { ...body, revision: 2, updatedAt: "2026-11-21T10:05:00Z" } }; }
    else if (path === `${base}/agents/${agentId}/comments` && method === "GET") data = { comments: comments.map(comment => ({ ...comment, state: commentState })), nextCursor: null };
    else if (path === `${base}/agents/${agentId}/comments/${commentId}`) data = { comment: { ...comments[0], state: commentState, replies } };
    else if (path === `${base}/agents/${agentId}/comments/${commentId}/draft` && method === "POST") { commentState = "awaiting_review"; replies.splice(0, replies.length, draft); data = { reply: draft }; }
    else if (path === `${base}/agents/${agentId}/comments/${commentId}/replies` && method === "POST") {
      sentBodies.push(body);
      const reply = { ...sent, body: typeof body.body === "string" ? body.body : sent.body };
      commentState = "replied"; replies.splice(0, replies.length, reply); data = { reply };
    }
    else { await route.fulfill({ status: 404, json: { error: { code: "UNEXPECTED", message: `Unexpected ${method} ${path}` } } }); return; }
    await route.fulfill({ json: data });
  });
  return { sentBodies, policyBodies };
}

test("the workspace inbox moves under the agent and keeps conversations and comments apart", async ({ page }) => {
  const { sentBodies } = await fixture(page);
  await page.goto(`/app/agents/${agentId}`);
  const main = page.getByRole("navigation", { name: "Main navigation" });
  await expect(main.getByRole("link", { name: "Agents", exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "Inbox", exact: true })).toHaveCount(0);
  const agentMenu = page.getByRole("navigation", { name: "Agent sections" });
  await agentMenu.getByRole("link", { name: "Inbox", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Agent inbox sections" });
  await expect(tabs.getByRole("button", { name: "Conversations", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: /Nomsa/ })).toBeVisible();
  await tabs.getByRole("button", { name: "Comments", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Comments", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Nomsa/ }).click();
  await expect(page.getByRole("heading", { name: "Nomsa", exact: true })).toBeVisible();
  await expect(page.locator(".agent-comment-body")).toContainText("Do you deliver to Soweto?");
  await expect(page.getByRole("link", { name: "Open post" })).toHaveAttribute("href", "https://facebook.com/post-1");
  await page.getByRole("button", { name: "Draft with agent", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Reply to comment" })).toHaveValue("Thanks for asking — yes, we deliver to Soweto.");
  await page.getByRole("textbox", { name: "Reply to comment" }).fill("Yes, we deliver to Soweto.");
  await page.getByRole("button", { name: "Send reply", exact: true }).click();
  await expect(page.getByText("Reply sent", { exact: true })).toBeVisible();
  expect(sentBodies).toEqual([{ body: "Yes, we deliver to Soweto.", requestKey: expect.any(String) }]);
  await expect(page.locator(".agent-comment-history")).toContainText("Yes, we deliver to Soweto.");
});

test("comment replies require comments.reply", async ({ page }) => {
  await fixture(page, { canReply: false });
  await page.goto(`/app/agents/${agentId}?section=inbox&tab=comments`);
  await page.getByRole("button", { name: /Nomsa/ }).click();
  await expect(page.getByText("You need permission to reply to public comments.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send reply", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Draft with agent", exact: true })).toHaveCount(0);
});

test("agent inbox and comments work at desktop, tablet and mobile widths", async ({ page }) => {
  await fixture(page);
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/app/agents/${agentId}?section=inbox&tab=comments`);
    await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    await page.getByRole("button", { name: /Nomsa/ }).click();
    await expect(page.getByRole("heading", { name: "Nomsa", exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`agent-comments-${width}.png`), fullPage: true });
    if (width <= 640) await page.locator(".agent-comments-back").click();
  }
});

test("comment reply policy can move from draft-only to automatic", async ({ page }) => {
  const { policyBodies } = await fixture(page);
  await page.goto(`/app/agents/${agentId}?section=inbox&tab=comments`);
  await expect(page.locator(".agent-comment-policy-state")).toHaveText("Draft only");
  await page.getByRole("button", { name: "Policy", exact: true }).click();
  await page.getByRole("combobox", { name: "Mode", exact: true }).selectOption("auto");
  await page.getByRole("button", { name: "Save policy", exact: true }).click();
  await expect(page.locator(".agent-comment-policy-state")).toHaveText("Automatic");
  expect(policyBodies).toEqual([expect.objectContaining({ mode: "auto", expectedRevision: 1 })]);
});
