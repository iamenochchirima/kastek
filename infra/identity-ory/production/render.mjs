#!/usr/bin/env node
/**
 * Renders the production build contexts for the Ory services.
 *
 * Usage:
 *   PUBLIC_ORIGIN=https://auth.kasitek.co.za \
 *   KRATOS_COOKIE_SECRET=... KRATOS_CIPHER_SECRET=... \
 *   HYDRA_SYSTEM_SECRET=... IDENTITY_EMAIL_SECRET=... \
 *   node production/render.mjs
 *
 * Secrets are written only into the generated build contexts, never into the
 * repository. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to include Google.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const origin = process.env.PUBLIC_ORIGIN?.replace(/\/$/, "");
if (!origin || !origin.startsWith("https://")) {
  console.error("PUBLIC_ORIGIN must be an https origin");
  process.exit(2);
}
const host = new URL(origin).hostname;
const output = process.env.OUT ?? "/tmp/ory-production";

const secret = (name, min = 32) => {
  const value = process.env[name];
  if (!value || value.length < min) {
    console.error(`${name} must be at least ${min} characters`);
    process.exit(2);
  }
  return value;
};
const cookie = secret("KRATOS_COOKIE_SECRET", 32);
const cipher = secret("KRATOS_CIPHER_SECRET", 32);
const hydra = secret("HYDRA_SYSTEM_SECRET", 32);
const email = secret("IDENTITY_EMAIL_SECRET", 16);
if (cookie.length > 32 || cipher.length > 32) {
  console.error("Kratos cookie and cipher secrets must be at most 32 characters");
  process.exit(2);
}

const googleId = process.env.GOOGLE_CLIENT_ID;
const googleSecret = process.env.GOOGLE_CLIENT_SECRET;
const google = googleId && googleSecret
  ? `    oidc:
      enabled: true
      config:
        providers:
          - id: google
            provider: google
            client_id: ${googleId}
            client_secret: ${googleSecret}
            mapper_url: file:///etc/config/kratos/oidc.google.jsonnet
            scope:
              - openid
              - email
              - profile
`
  : "";

const render = (source, values) => {
  let value = readFileSync(source, "utf8");
  for (const [key, replacement] of Object.entries(values)) {
    value = value.replaceAll(key, replacement);
  }
  return value;
};
const values = {
  __PUBLIC_ORIGIN__: origin,
  __PUBLIC_HOST__: host,
  __COOKIE_SECRET__: cookie,
  __CIPHER_SECRET__: cipher,
  __HYDRA_SYSTEM_SECRET__: hydra,
  __IDENTITY_EMAIL_SECRET__: email,
};

rmSync(output, { recursive: true, force: true });
const build = name => {
  const dir = join(output, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const kratos = build("kratos");
writeFileSync(join(kratos, "kratos.yml"), render(join(here, "kratos.yml.template"), { ...values, __OIDC_PROVIDER__: google }));
for (const file of ["identity.schema.json", "email.jsonnet", "oidc.google.jsonnet"]) {
  cpSync(join(root, "kratos", file), join(kratos, file));
}
cpSync(join(here, "Dockerfile.kratos"), join(kratos, "Dockerfile"));

const hydraDir = build("hydra");
writeFileSync(join(hydraDir, "hydra.yml"), render(join(here, "hydra.yml.template"), values));
cpSync(join(here, "Dockerfile.hydra"), join(hydraDir, "Dockerfile"));

const bridge = build("bridge");
cpSync(join(root, "bridge", "server.mjs"), join(bridge, "server.mjs"));
cpSync(join(here, "Dockerfile.bridge"), join(bridge, "Dockerfile"));

const ui = build("ui");
for (const file of ["index.html", "app.js", "styles.css", "server.mjs"]) {
  cpSync(join(root, "ui", file), join(ui, file));
}
cpSync(join(here, "Dockerfile.ui"), join(ui, "Dockerfile"));

const proxy = build("proxy");
cpSync(join(here, "Caddyfile"), join(proxy, "Caddyfile"));
cpSync(join(here, "Dockerfile.proxy"), join(proxy, "Dockerfile"));

const migrate = build("migrate");
cpSync(join(root, "package.json"), join(migrate, "package.json"));
cpSync(join(root, "migrate-keycloak.mjs"), join(migrate, "migrate-keycloak.mjs"));
cpSync(join(here, "Dockerfile.migrate"), join(migrate, "Dockerfile"));

console.log(JSON.stringify({
  event: "production.rendered",
  origin,
  output,
  services: ["kratos", "hydra", "bridge", "ui", "proxy", "migrate"],
  google: Boolean(google),
}, null, 2));
