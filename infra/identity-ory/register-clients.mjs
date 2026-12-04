#!/usr/bin/env node
/**
 * Creates or updates the Hydra OAuth2 clients from hydra/clients.json.
 *
 * Secrets are never committed. Provide one per client with
 * HYDRA_CLIENT_SECRET_<UPPER_SNAKE_CLIENT_ID> (for example
 * HYDRA_CLIENT_SECRET_GROWTH_SESSION_ADMIN). When a client is created without a
 * provided secret, one is generated and printed once.
 *
 * Usage:
 *   HYDRA_ADMIN_URL=https://auth-admin.kasitek.co.za node register-clients.mjs [--dry-run]
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const admin = (process.env.HYDRA_ADMIN_URL ?? "http://127.0.0.1:14445").replace(/\/$/, "");
const dryRun = process.argv.includes("--dry-run");
const clientsFile = process.env.HYDRA_CLIENTS_FILE ?? join(here, "hydra", "clients.json");
const clients = JSON.parse(await readFile(clientsFile, "utf8"));

const envKey = clientId => `HYDRA_CLIENT_SECRET_${clientId.toUpperCase().replaceAll("-", "_")}`;

async function request(path, method = "GET", body) {
  const response = await fetch(`${admin}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return response;
}

const report = { created: [], updated: [], unchanged: [], secrets: {}, errors: [] };
for (const client of clients) {
  const secret = process.env[envKey(client.client_id)];
  const payload = { ...client };
  if (secret) payload.client_secret = secret;
  if (dryRun) {
    report.unchanged.push(client.client_id);
    continue;
  }
  try {
    const existing = await request(`/admin/clients/${encodeURIComponent(client.client_id)}`);
    if (existing.status === 404) {
      const generated = secret ?? randomBytes(32).toString("base64url");
      const created = await request("/admin/clients", "POST", { ...payload, client_secret: generated });
      if (!created.ok) throw new Error(`${created.status} ${await created.text()}`);
      report.created.push(client.client_id);
      if (!secret) report.secrets[client.client_id] = generated;
    } else if (existing.ok) {
      const updated = await request(`/admin/clients/${encodeURIComponent(client.client_id)}`, "PUT", payload);
      if (!updated.ok) throw new Error(`${updated.status} ${await updated.text()}`);
      report.updated.push(client.client_id);
    } else {
      throw new Error(`${existing.status} ${await existing.text()}`);
    }
  } catch (error) {
    report.errors.push({ client: client.client_id, message: error instanceof Error ? error.message : "unknown" });
  }
}
console.log(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 1;
