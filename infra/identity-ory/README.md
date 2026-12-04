# Ory identity stack

Local and deployable configuration for the Keycloak → Ory migration.

## Components

| Service | Port | Purpose |
|---|---|---|
| Kratos | 4433 public, 4434 admin | identities, login, registration, recovery, MFA, sessions |
| Hydra | 4444 public, 4445 admin | OAuth2 / OIDC provider for product clients |
| bridge | 4455 | Hydra login/consent bridge |
| auth-ui | 3000 | shared auth UI |
| Postgres | 55434 | `kratos` and `hydra` databases |

```sh
./dev/generate-certs.sh
docker compose up -d
```

Open `https://localhost:3000`. Kratos health:
`curl -k https://localhost:4433/health/alive`; Hydra admin health:
`curl http://127.0.0.1:4445/health/ready`; bridge health:
`curl -k https://localhost:4455/health`.

The compose file pins Ory `v26.2.0`. The Kratos courier posts to
`http://host.docker.internal:4500/internal/identity/email`, so the Growth Core
email route must run on the host (or override
`COURIER_HTTP_REQUEST_CONFIG_URL`). The bridge sets
`NODE_TLS_REJECT_UNAUTHORIZED=0` only to accept the local self-signed
certificate; production must not set it.

Local Hydra serves HTTP because this image does not apply `serve.tls`. The
bridge and UI are HTTPS, and the Kratos cookies are host-scoped to `localhost`,
so the browser sends them across ports. Production puts TLS at Railway and sets
the issuer to `https://auth.kasitek.co.za`.

The local configuration uses development secrets and self-signed HTTPS on
`localhost`. Production sets `DSN`, `SECRETS_COOKIE`, `SECRETS_CIPHER`,
`SERVE_PUBLIC_BASE_URL`, `SERVE_ADMIN_BASE_URL` and TLS through environment
variables. The public origin must be `https://auth.kasitek.co.za`.

Sessions last seven days idle (`session.lifespan: 168h`) and can be extended
only in the last 24 hours. Passwords require 12 characters, are checked for
identifier similarity, and are rejected if HaveIBeenPwned reports a breach.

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
counted as `existing`. It never updates or deletes. Passwords, verified email
state, attributes and recovery addresses are imported. TOTP secrets and
federated identities are reported as manual work: Kratos v26.2.0 rejects `totp`
on create and ignores it on update, so TOTP must be re-enrolled. Passkeys are
re-enrolled as well. The single-user cutover makes both acceptable.

It also carries over `email_verified` as a verified Kratos address and creates a
recovery address, so imported users can reset a password without re-verifying.
Both are accepted only on identity creation. Verified on 2026-12-04: a fresh
Keycloak user imported with `verified: true`, `status: completed`, a recovery
address, and signed in with the original password.

## Railway mapping

Create three services from pinned Ory images plus one database:

- `kratos` — `serve`, public and admin ports, health check `/health/ready`
- `hydra` — `serve all`, public and admin ports, health check `/health/ready`
- `ory-courier` — `kratos courier watch` singleton when running more than one Kratos replica
- `identity-db` — Postgres with separate `kratos` and `hydra` databases

Run `kratos migrate sql` and `hydra migrate sql` as one-shot jobs, not on every replica.
Set the issuer to `https://auth.kasitek.co.za` and keep the Hydra admin port private.

## Cutover and cold backup

1. Freeze registrations and password changes on Keycloak.
2. Run the final delta import with `migrate-keycloak.mjs --report=...`.
3. Switch every product issuer and client configuration to
   `https://auth.kasitek.co.za`; Hydra clients come from `hydra/clients.json`.
4. Smoke-test login, refresh, logout, recovery and MFA on each product.
5. Keep Ory as the only live issuer for 24 hours, then decommission Keycloak
   the same day.

The cold backup is data preservation, not a fallback. Take it before deleting
anything and store it outside the repository:

```sh
# Full Keycloak database, including credentials and realm configuration.
pg_dump "$KEYCLOAK_DATABASE_URL" --format=custom \
  --file="keycloak-$(date +%F).dump"

# Belt and braces: a realm export for readable configuration.
kcadm.sh get realms/kasitek > "kasitek-realm-$(date +%F).json"

# Encrypt both and record the recipient, location, owner and deletion date.
age -r "$AGE_RECIPIENT" -o "keycloak-$(date +%F).dump.age" "keycloak-$(date +%F).dump"
```

Recovery is a restore into a temporary Keycloak, never a production switch
back. Restore the dump into a throwaway Postgres, start Keycloak against it,
and verify the owner account and TOTP metadata are present. Delete the restored
instance after the check.

## No live fallback

There is no dual-issuer period. Keep an encrypted cold backup of the Keycloak
export and database dump, then remove Keycloak the same day. Recovery means
restoring that backup into a temporary instance, never pointing production back.

## Known gaps

- **Absolute session cap.** Kratos v26.2.0 has a sliding lifespan, not a 30-day
  total cap. Seven days idle is enforced. A 30-day cap needs a scheduled admin
  session revoker, which is not implemented.
- **TOTP re-enrolment.** Kratos v26.2.0 has no supported TOTP import endpoint.
  The migration reports TOTP users for re-enrolment; passkeys are re-enrolled too.
- **Session list and sign-out-all.** Kratos has no self-service session list;
  adding one needs a backend that calls the admin API. The static auth UI does
  not expose the admin API. Current sign-out revokes the active session.
- **Google end to end.** The button, link flow and redirect are wired; a real
  Google client ID and secret are still needed.
- **Production.** Railway provisioning, staging issuer switches, cutover and
  Keycloak decommission need credentials, the auth domain and production secrets.

## Still pending

- Railway service definitions and production secrets
- Real Google OAuth client credentials (the button and redirect are wired)
- Staging redirect URIs and switching each product to the Ory issuer
- Keycloak decommission after the cold backup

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

| Route | Purpose |
|---|---|
| `/login` | password sign-in, Google button, AAL2 challenge, inline errors |
| `/registration` | unified password registration, "Check your email" |
| `/recovery` | request a code, resend, enter code, then set a new password |
| `/settings` | account, profile, password, TOTP, recovery codes, passkeys, Google |
| `/verification` | request a code, resend, verify an email |
| `/signed-in` | session check and account link |

Account settings supports profile and email changes, password changes, TOTP
enrolment and removal, recovery-code generation/reveal/disable, passkey
registration and removal, and Google linking. After a second factor is
enabled, the settings flow and sign-in may require AAL2; the UI follows
Kratos's AAL2 redirect and accepts a recovery code when no authenticator is
available.

```sh
# The local stack uses localhost, not 127.0.0.1, because WebAuthn rejects IP RP IDs.
TLS_CERT_PATH=/path/cert.pem TLS_KEY_PATH=/path/key.pem \
KRATOS_PUBLIC_URL=https://localhost:4433 \
DEFAULT_RETURN_URL=/signed-in PORT=3000 node ui/server.mjs
```

The certificate must cover `localhost`. The Kratos WebAuthn relying party is
`localhost` locally and `auth.kasitek.co.za` in production, with the matching
origin. Override with `SELFSERVICE_METHODS_WEBAUTHN_CONFIG_RP_ID` and
`SELFSERVICE_METHODS_WEBAUTHN_CONFIG_RP_ORIGINS`.

Design: paper surfaces, 1px rules, one accent, no gradients or decoration; light and
dark from the same tokens; 16px inputs.

Verified with Playwright on 2026-12-04: login, wrong password, registration,
recovery request/resend/reset, verification request/resend/code, profile save,
password change, TOTP enrol/disable, recovery-code generate/reveal/disable,
passkey add/remove with a virtual authenticator, Google redirect, AAL2 login
with a recovery code, mobile 390×844, desktop 1280×800, and dark mode.

```sh
TLS_CERT_PATH=/path/cert.pem TLS_KEY_PATH=/path/key.pem \
KRATOS_PUBLIC_URL=https://auth.kasitek.co.za \
DEFAULT_RETURN_URL=/signed-in PORT=3000 node ui/server.mjs
```

Design: paper surfaces, 1px rules, one accent, no gradients or decoration; light and
dark from the same tokens; 16px inputs; 380px content width.

## Recovery and verification

- `/recovery` requests a code, shows the code step, and supports resend and a different email.
- `/settings?flow=...&reset=1` sets the new password after the code is accepted.
- `/verification` requests a code, supports resend, and marks the address verified.
- Expired or invalid links show a clear expired state.
- The email trait must declare `verification.via: email` and `recovery.via: email`, as
  `kratos/identity.schema.json` does. Do not declare `code` as a credential identifier:
  Kratos then treats registration as profile-only and hides the password field.
