#!/usr/bin/env node
/**
 * Hydra login and consent bridge.
 *
 * Hydra redirects browsers here after the authorize endpoint. The bridge reads the
 * Kratos session, accepts the Hydra login request with the Kratos identity id, and
 * auto-accepts consent for first-party clients.
 *
 * Environment:
 *   HYDRA_ADMIN_URL   default http://127.0.0.1:14445
 *   KRATOS_PUBLIC_URL default https://127.0.0.1:4433
 *   LOGIN_UI_URL      where to send users without a Kratos session
 *   PORT              default 4455
 *   TLS_CERT_PATH, TLS_KEY_PATH  optional; HTTPS when both are set, HTTP otherwise
 */
import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";

const hydra = (process.env.HYDRA_ADMIN_URL ?? "http://127.0.0.1:14445").replace(/\/$/, "");
const kratos = (process.env.KRATOS_PUBLIC_URL ?? "https://127.0.0.1:4433").replace(/\/$/, "");
const loginUi = process.env.LOGIN_UI_URL ?? "https://auth.kasitek.co.za/login";
const port = Number(process.env.PORT ?? 4455);
const certPath = process.env.TLS_CERT_PATH;
const keyPath = process.env.TLS_KEY_PATH;
const tls = certPath && keyPath
  ? { cert: readFileSync(certPath), key: readFileSync(keyPath) }
  : null;

const send = (response, status, body, headers = {}) => {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
  response.end(body);
};
const redirect = (response, location) => send(response, 302, "", { location });

async function hydraRequest(path, method = "GET", body) {
  const response = await fetch(`${hydra}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`Hydra ${method} ${path} failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function whoami(cookie) {
  if (!cookie) return null;
  const response = await fetch(`${kratos}/sessions/whoami`, { headers: { cookie, accept: "application/json" } });
  if (!response.ok) return null;
  return response.json();
}

async function login(response, url, cookie) {
  const challenge = url.searchParams.get("login_challenge");
  if (!challenge) return send(response, 400, "missing login_challenge");
  const request = await hydraRequest(`/admin/oauth2/auth/requests/login?login_challenge=${encodeURIComponent(challenge)}`);
  if (request.skip) {
    const accepted = await hydraRequest(`/admin/oauth2/auth/requests/login/accept?login_challenge=${encodeURIComponent(challenge)}`, "PUT", {
      subject: request.subject, remember: true, remember_for: 3600,
    });
    return redirect(response, accepted.redirect_to);
  }
  const session = await whoami(cookie);
  if (!session) {
    const returnTo = `https://${process.env.PUBLIC_HOST ?? "127.0.0.1:4455"}${url.pathname}${url.search}`;
    return redirect(response, `${loginUi}?return_to=${encodeURIComponent(returnTo)}`);
  }
  const accepted = await hydraRequest(`/admin/oauth2/auth/requests/login/accept?login_challenge=${encodeURIComponent(challenge)}`, "PUT", {
    subject: session.identity.id, remember: true, remember_for: 3600,
  });
  return redirect(response, accepted.redirect_to);
}

async function consent(response, url, cookie) {
  const challenge = url.searchParams.get("consent_challenge");
  if (!challenge) return send(response, 400, "missing consent_challenge");
  const request = await hydraRequest(`/admin/oauth2/auth/requests/consent?consent_challenge=${encodeURIComponent(challenge)}`);
  const session = await whoami(cookie);
  const identity = session?.identity;
  const accepted = await hydraRequest(`/admin/oauth2/auth/requests/consent/accept?consent_challenge=${encodeURIComponent(challenge)}`, "PUT", {
    grant_scope: request.requested_scope,
    grant_access_token_audience: request.requested_access_token_audience,
    session: identity ? {
      id_token: {
        email: identity.traits?.email,
        email_verified: true,
        name: identity.traits?.name,
        preferred_username: identity.traits?.email,
      },
    } : undefined,
  });
  return redirect(response, accepted.redirect_to);
}

async function logout(response, url) {
  const challenge = url.searchParams.get("logout_challenge");
  if (!challenge) return send(response, 400, "missing logout_challenge");
  const accepted = await hydraRequest(`/admin/oauth2/auth/requests/logout/accept?logout_challenge=${encodeURIComponent(challenge)}`, "PUT");
  return redirect(response, accepted.redirect_to);
}

const handler = async (request, response) => {
  const url = new URL(request.url ?? "/", `https://${request.headers.host ?? "127.0.0.1"}`);
  try {
    if (url.pathname === "/login") return await login(response, url, request.headers.cookie);
    if (url.pathname === "/consent") return await consent(response, url, request.headers.cookie);
    if (url.pathname === "/logout") return await logout(response, url);
    if (url.pathname === "/health") return send(response, 200, "ok");
    return send(response, 404, "not found");
  } catch (error) {
    console.error(JSON.stringify({ event: "bridge.error", path: url.pathname, message: error instanceof Error ? error.message : "unknown" }));
    return send(response, 502, "identity bridge unavailable");
  }
};

const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
server.listen(port, process.env.HOST ?? "0.0.0.0", () => console.log(JSON.stringify({ event: "bridge.ready", port, tls: Boolean(tls) })));
