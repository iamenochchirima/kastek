# Ory identity stack

Local and deployable configuration for the Keycloak → Ory migration.

## Components

| Service | Port | Purpose |
|---|---|---|
| Kratos | 4433 public, 4434 admin | identities, login, registration, recovery, MFA, sessions |
| Hydra | 4444 public, 4445 admin | OAuth2 / OIDC provider for product clients |
| Postgres | 55434 | `kratos` and `hydra` databases |

```sh
docker compose up -d
```

Kratos health: `curl http://127.0.0.1:4434/health/ready`.
Hydra health: `curl http://127.0.0.1:4445/health/ready`.

The local configuration uses development secrets and HTTP. Production sets
`DSN`, `SECRETS_COOKIE`, `SECRETS_CIPHER`, `SERVE_PUBLIC_BASE_URL`,
`SERVE_ADMIN_BASE_URL` and TLS through environment variables.

## Verified migration finding

Keycloak 26 hashes passwords with **Argon2id** by default. Kratos imports it as a
PHC string, and the base64 must be **unpadded**:

```
$argon2id$v=19$m=7168,t=5,p=1$<salt-base64-no-padding>$<hash-base64-no-padding>
```

A padded variant imports but every login fails with invalid credentials. The
migration script strips padding from both values. PBKDF2 and BCrypt are handled
the same way.

Verified on 2026-12-04 with Keycloak 26.6.0 and Kratos 26.2.0: a migrated
Argon2id user signed in with the original password, and a wrong password was
rejected.

## Migrating identities

Keycloak's admin API never returns password secrets, so the script reads the
Keycloak database directly.

```sh
KEYCLOAK_DATABASE_URL=postgres://user:pass@host:5432/keycloak \
KEYCLOAK_REALM=kasitek \
KRATOS_ADMIN_URL=https://auth.kasitek.co.za-admin \
node migrate-keycloak.mjs --dry-run

node migrate-keycloak.mjs --report=./migration-report.json
```

The script is additive and idempotent: existing identities return `409` and are
counted as `existing`. It never updates or deletes. TOTP secrets and federated
identities are reported as manual work; passwords are imported.

## Railway mapping

Create three services from pinned Ory images plus one database:

- `kratos` — `serve`, public and admin ports, health check `/health/ready`
- `hydra` — `serve all`, public and admin ports, health check `/health/ready`
- `ory-courier` — `kratos courier watch` singleton when running more than one Kratos replica
- `identity-db` — Postgres with separate `kratos` and `hydra` databases

Run `kratos migrate sql` and `hydra migrate sql` as one-shot jobs, not on every replica.
Set the issuer to `https://auth.kasitek.co.za` and keep the Hydra admin port private.

## No live fallback

There is no dual-issuer period. Keep an encrypted cold backup of the Keycloak
export and database dump, then remove Keycloak the same day. Recovery means
restoring that backup into a temporary instance, never pointing production back.

## Not implemented here

- Hydra login/consent bridge
- Shared auth UI
- HTTP email delivery
- Railway service definitions

## Hydra login/consent bridge

`bridge/server.mjs` implements the three redirects Hydra requires:

- `GET /login?login_challenge=...` — reads the Kratos session cookie, accepts the Hydra login with the Kratos identity id, or redirects to the login UI when there is no session.
- `GET /consent?consent_challenge=...` — auto-accepts first-party scopes and forwards `email`, `email_verified` and `name` as ID-token claims.
- `GET /logout?logout_challenge=...` — accepts the logout request.

Verified on 2026-12-04: authorization code flow through Hydra, bridge login, consent, callback, token exchange. The ID token contained `sub`, `email`, `email_verified: true`, `name`, `aud` and `iss`.

Local Hydra in this image ignores `serve.tls`, so `dev/tls-proxy.mjs` terminates TLS for verification only. Production relies on Railway TLS.

## OAuth2 clients

`hydra/clients.json` mirrors the five Keycloak clients:

| Client | Grant | Type |
|---|---|---|
| `growth` | authorization code + refresh | browser |
| `agents` | authorization code + refresh | browser |
| `labs-admin` | authorization code + refresh | browser |
| `growth-session-admin` | client credentials | service |
| `agents-execution` | client credentials | service |

```sh
HYDRA_ADMIN_URL=https://auth-admin.kasitek.co.za node register-clients.mjs
```

Secrets are never committed. Set `HYDRA_CLIENT_SECRET_<CLIENT_ID>` per client, or let the
script generate one on creation and print it once. The script updates existing clients
idempotently.

## Email delivery

Kratos uses HTTP courier delivery; Railway blocks SMTP.

- `kratos/email.jsonnet` maps `ctx` to the Core payload.
- Core exposes `POST /internal/identity/email`, guarded by `x-identity-email-secret`.
- The route renders a clean text and HTML shell and sends through Resend
  (`AUTH_RESEND_KEY`, `RESEND_FROM_EMAIL`, optional `RESEND_API_URL`).

Verified on 2026-12-04: a verification flow produced a courier request, the Core route
rendered it, and the mock Resend endpoint received the recipient, subject, text and HTML.

Production sets `COURIER_HTTP_REQUEST_CONFIG_URL` to the public Core endpoint and
`COURIER_HTTP_REQUEST_CONFIG_AUTH_CONFIG_VALUE` to `IDENTITY_EMAIL_SECRET`.

## Shared auth UI

`ui/` is a dependency-free static app against the Kratos flow API.

- `/login` — email and password, inline errors, loading state.
- `/registration` — unified password registration; success shows "Check your email".
- `/signed-in` — verifies the Kratos session and shows the account.

```sh
TLS_CERT_PATH=/path/cert.pem TLS_KEY_PATH=/path/key.pem \
KRATOS_PUBLIC_URL=https://auth.kasitek.co.za \
DEFAULT_RETURN_URL=/signed-in PORT=3000 node ui/server.mjs
```

Design: paper surfaces, 1px rules, one accent, no gradients or decoration; light and
dark from the same tokens; 16px inputs; 380px content width.

Verified with Playwright: correct login, wrong password, registration, mobile
390×844, desktop 1280×800, and dark mode.

Not yet implemented: recovery screens, account settings, MFA, passkeys, consent.

## Recovery

- `/recovery` requests a code, shows the code step, and supports resend and a different email.
- `/settings?flow=...` sets the new password after the code is accepted.
- Expired or invalid links show a clear expired state.
- The email trait must declare `recovery.via: email`, as `kratos/identity.schema.json` does.
  Verify imported identities have `recovery_addresses`; Kratos creates them on identity update
  when the schema declares recovery.
