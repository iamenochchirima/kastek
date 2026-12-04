#!/usr/bin/env sh
# Local TLS certificate for Kratos, the bridge and the auth UI.
# WebAuthn rejects IP relying-party IDs, so the stack uses localhost.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mkdir -p "$here/certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
  -keyout "$here/certs/key.pem" \
  -out "$here/certs/cert.pem" \
  -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
chmod 644 "$here/certs/cert.pem" "$here/certs/key.pem"
echo "wrote $here/certs/cert.pem and key.pem"
