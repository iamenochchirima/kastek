#!/usr/bin/env node
/**
 * Migrates Keycloak identities into Ory Kratos.
 *
 * Reads the Keycloak database directly because Keycloak's admin API never returns
 * password secrets. Converts Argon2, PBKDF2 and BCrypt credentials into the format
 * Kratos imports, then creates identities through the Kratos admin API.
 *
 * Usage:
 *   KEYCLOAK_DATABASE_URL=postgres://... KEYCLOAK_REALM=kasitek \
 *   KRATOS_ADMIN_URL=http://127.0.0.1:4434 \
 *   node infra/identity-ory/migrate-keycloak.mjs [--dry-run] [--limit=10] [--report=path]
 *
 * The script is idempotent for existing identities: Kratos returns 409 and the user
 * is counted as existing. It never deletes or updates an identity.
 */
import { writeFile } from "node:fs/promises";
import pg from "pg";

const { Pool } = pg;
const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run") || process.env.DRY_RUN === "1";
const limitArg = [...args].find(value => value.startsWith("--limit="));
const reportArg = [...args].find(value => value.startsWith("--report="));
const limit = limitArg ? Math.max(1, Number(limitArg.split("=")[1])) : null;

const databaseUrl = process.env.KEYCLOAK_DATABASE_URL;
const kratosAdmin = (process.env.KRATOS_ADMIN_URL ?? "http://127.0.0.1:4434").replace(/\/$/, "");
const realmName = process.env.KEYCLOAK_REALM ?? "kasitek";

const base64 = value => Buffer.from(String(value ?? ""), "base64").toString("base64").replace(/=+$/, "");
const json = value => (typeof value === "string" ? JSON.parse(value) : value);

/** Keycloak stores credential material in credential_data and secret_data; Kratos wants PHC. */
export function toKratosHash(credential) {
  const data = json(credential.credential_data) ?? {};
  const secret = json(credential.secret_data) ?? {};
  const algorithm = String(data.algorithm ?? "");
  const params = data.additionalParameters ?? {};

  if (algorithm === "argon2") {
    const type = String((params.type ?? ["id"])[0]);
    const version = String((params.version ?? ["1.3"])[0]);
    const versionNumber = version === "1.0" ? 16 : version === "1.1" ? 17 : version === "1.2" ? 18 : 19;
    const memory = String((params.memory ?? [data.memory ?? 7168])[0]);
    const parallelism = String((params.parallelism ?? [1])[0]);
    const iterations = String(data.hashIterations ?? 5);
    if (!secret.salt || !secret.value) return null;
    return `$argon2${type}$v=${versionNumber}$m=${memory},t=${iterations},p=${parallelism}$${base64(secret.salt)}$${base64(secret.value)}`;
  }

  if (algorithm === "pbkdf2-sha256" || algorithm === "pbkdf2-sha512" || algorithm === "pbkdf2") {
    const digest = algorithm.includes("512") ? "pbkdf2-sha512" : "pbkdf2-sha256";
    const iterations = String(data.hashIterations ?? 0);
    const length = String((params.hashLength ?? [Buffer.from(String(secret.value ?? ""), "base64").length])[0]);
    if (!secret.salt || !secret.value) return null;
    return `$${digest}$i=${iterations},l=${length}$${base64(secret.salt)}$${base64(secret.value)}`;
  }

  if (algorithm === "bcrypt") {
    return typeof secret.value === "string" && secret.value.startsWith("$2") ? secret.value : null;
  }

  return null;
}

export function identityPayload(user, credentials) {
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.username;
  const verified = Boolean(user.email_verified);
  const payload = {
    schema_id: "default",
    state: user.enabled ? "active" : "inactive",
    traits: { email: user.email, name },
    // Preserve the email's verified state and create a recovery address. Kratos only
    // accepts these on create; the update endpoint ignores them.
    verifiable_addresses: [{
      value: user.email,
      verified,
      via: "email",
      status: verified ? "completed" : "pending",
    }],
    recovery_addresses: [{ value: user.email, via: "email" }],
  };
  const password = credentials.find(credential => credential.type === "password");
  if (password) {
    const hashed = toKratosHash(password);
    if (hashed) payload.credentials = { password: { config: { hashed_password: hashed } } };
  }
  return payload;
}

async function main() {
  if (!databaseUrl) {
    console.error("KEYCLOAK_DATABASE_URL is required");
    process.exit(2);
  }
  const pool = new Pool({ connectionString: databaseUrl });
  const report = { realm: realmName, dryRun, users: 0, imported: 0, existing: 0, failed: 0, manual: [], errors: [] };
  try {
    const realm = (await pool.query("SELECT id FROM realm WHERE name=$1", [realmName])).rows[0];
    if (!realm) throw new Error(`Realm not found: ${realmName}`);
    const users = (await pool.query(
      `SELECT id, username, email, email_verified, first_name, last_name, enabled
       FROM user_entity WHERE realm_id=$1 AND email IS NOT NULL ORDER BY username${limit ? " LIMIT $2" : ""}`,
      limit ? [realm.id, limit] : [realm.id])).rows;
    report.users = users.length;

    for (const user of users) {
      const credentials = (await pool.query(
        "SELECT type, credential_data, secret_data FROM credential WHERE user_id=$1", [user.id])).rows;
      const federated = (await pool.query(
        "SELECT identity_provider FROM federated_identity WHERE user_id=$1", [user.id])).rows;
      const payload = identityPayload(user, credentials);
      const password = credentials.find(credential => credential.type === "password");
      if (password && !payload.credentials) {
        report.manual.push({ username: user.username, reason: `unsupported password algorithm ${json(password.credential_data)?.algorithm}` });
      }
      if (credentials.some(credential => credential.type === "otp")) {
        report.manual.push({ username: user.username, reason: "TOTP secret must be re-enrolled" });
      }
      for (const link of federated) {
        report.manual.push({ username: user.username, reason: `federated identity ${link.identity_provider} must be linked again` });
      }
      if (!payload.traits.email) {
        report.manual.push({ username: user.username, reason: "missing email" });
        continue;
      }
      if (dryRun) {
        report.imported += 1;
        continue;
      }
      const response = await fetch(`${kratosAdmin}/admin/identities`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (response.status === 201) report.imported += 1;
      else if (response.status === 409) report.existing += 1;
      else {
        report.failed += 1;
        report.errors.push({ username: user.username, status: response.status, body: (await response.text()).slice(0, 500) });
      }
    }
  } finally {
    await pool.end();
  }

  const output = JSON.stringify(report, null, 2);
  console.log(output);
  if (reportArg) await writeFile(reportArg.split("=")[1], output, { mode: 0o600 });
  if (report.failed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
