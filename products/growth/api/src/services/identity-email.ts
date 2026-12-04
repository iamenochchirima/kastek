import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { CoreContext } from "../context.js";
import { ApiError } from "../error.js";

export const identityEmailSchema = z.object({
  recipient: z.string().email().max(320),
  template_type: z.string().min(1).max(64),
  subject: z.string().max(200).optional(),
  body: z.string().max(10000).optional(),
  html_body: z.string().max(20000).optional(),
  template_data: z.record(z.string(), z.unknown()).optional(),
});
export type IdentityEmail = z.infer<typeof identityEmailSchema>;

const TITLES: Record<string, string> = {
  verification: "Verify your email",
  recovery: "Reset your password",
  login_code: "Your sign-in code",
  registration_code: "Verify your email",
  settings: "Confirm your email",
};

const escape = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

export function renderIdentityEmail(payload: IdentityEmail): { subject: string; text: string; html: string } {
  const data = payload.template_data ?? {};
  const code = text(data.recovery_code) ?? text(data.verification_code) ?? text(data.code);
  const url = text(data.recovery_url) ?? text(data.verification_url);
  const title = TITLES[payload.template_type] ?? "Confirm your email";
  const body = payload.body?.trim() || title;
  const subject = payload.subject?.trim() || title;

  const action = code
    ? `<div style="border:1px solid #e4e2dc;border-radius:8px;padding:16px;text-align:center;font-size:24px;letter-spacing:.22em;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#1c1c1a">${escape(code)}</div>`
    : url
      ? `<a href="${escape(url)}" style="display:inline-block;background:#1c1c1a;color:#f7f6f3;text-decoration:none;padding:12px 18px;border-radius:8px;font-size:14px">${escape(title)}</a>`
      : "";

  const html = `<!doctype html>
<html><body style="margin:0;background:#f7f6f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1c1c1a">
<div style="max-width:520px;margin:0 auto;padding:40px 24px">
  <div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#6b6b66">KasiTek</div>
  <h1 style="font-size:22px;font-weight:600;line-height:1.3;margin:18px 0 10px">${escape(title)}</h1>
  <p style="font-size:15px;line-height:1.6;color:#3a3a36;margin:0 0 20px">${escape(body)}</p>
  ${action}
  <p style="font-size:13px;line-height:1.6;color:#6b6b66;margin:22px 0 0">This link or code expires. If you did not request it, ignore this email.</p>
</div>
</body></html>`;

  return { subject, text: body, html };
}

export async function sendIdentityEmail(context: CoreContext, payload: IdentityEmail): Promise<void> {
  const key = context.config.env.AUTH_RESEND_KEY;
  if (!key) throw new ApiError(503, "service_unavailable", "Identity email delivery is not configured");
  const endpoint = context.config.env.RESEND_API_URL ?? "https://api.resend.com/emails";
  const rendered = renderIdentityEmail(payload);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: context.config.env.RESEND_FROM_EMAIL ?? "KasiTek <noreply@kasitek.co.za>",
      to: [payload.recipient],
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    }),
  });
  if (![200, 201].includes(response.status)) {
    throw new ApiError(502, "service_unavailable", "Identity email delivery failed");
  }
}

export function identityEmailSecretMatches(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
