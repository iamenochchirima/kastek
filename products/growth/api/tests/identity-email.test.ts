import test from "node:test";
import assert from "node:assert/strict";
import { identityEmailSchema, identityEmailSecretMatches, renderIdentityEmail } from "../src/services/identity-email.js";

test("renders a recovery code with the branded shell", () => {
  const rendered = renderIdentityEmail(identityEmailSchema.parse({
    recipient: "owner@example.com",
    template_type: "recovery",
    subject: "Reset your password",
    body: "Use the code below to reset your password.",
    template_data: { recovery_code: "482913" },
  }));
  assert.equal(rendered.subject, "Reset your password");
  assert.match(rendered.html, /482913/);
  assert.match(rendered.html, /Reset your password/);
  assert.doesNotMatch(rendered.html, /gradient/);
  assert.match(rendered.text, /reset your password/);
});

test("renders a verification link when a URL is present", () => {
  const rendered = renderIdentityEmail(identityEmailSchema.parse({
    recipient: "owner@example.com",
    template_type: "verification",
    template_data: { verification_url: "https://auth.kasitek.co.za/verification?code=abc" },
  }));
  assert.equal(rendered.subject, "Verify your email");
  assert.match(rendered.html, /href="https:\/\/auth\.kasitek\.co\.za\/verification\?code=abc"/);
});

test("escapes template content", () => {
  const rendered = renderIdentityEmail(identityEmailSchema.parse({
    recipient: "owner@example.com",
    template_type: "recovery",
    body: "<script>alert(1)</script>",
    template_data: { recovery_code: "<b>1</b>" },
  }));
  assert.doesNotMatch(rendered.html, /<script>/);
  assert.match(rendered.html, /&lt;script&gt;/);
});

test("compares the shared secret safely", () => {
  assert.equal(identityEmailSecretMatches("secret", "secret"), true);
  assert.equal(identityEmailSecretMatches("secret", "other"), false);
  assert.equal(identityEmailSecretMatches(undefined, "secret"), false);
});

test("rejects an invalid recipient", () => {
  assert.equal(identityEmailSchema.safeParse({ recipient: "not-an-email", template_type: "recovery" }).success, false);
});
