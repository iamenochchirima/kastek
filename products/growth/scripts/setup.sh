#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKSPACE_ROOT="$(cd "$ROOT_DIR/../.." && pwd)"
# shellcheck source=node24.sh
source "$ROOT_DIR/scripts/node24.sh"
kasitek_use_node24

echo ""
echo "==> KasiTek local setup"
echo ""

# --- check required tools ---

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "ERROR: required command not found: $1" >&2
    echo "       Install it and re-run this script." >&2
    exit 1
  fi
}

require_command node
require_command npx
require_command pnpm

if ! command -v ngrok >/dev/null 2>&1; then
  echo "WARNING: ngrok not found — WhatsApp webhooks won't reach your machine."
  echo "         Install from https://ngrok.com/download"
  echo ""
fi

# --- initialize local env templates if missing ---

copy_example_if_missing() {
  local example="$1"
  local target="$2"
  if [[ -f "$example" && ! -f "$target" ]]; then
    cp "$example" "$target"
    echo "==> Created $(realpath --relative-to="$WORKSPACE_ROOT" "$target") from .env.example"
  fi
}

copy_example_if_missing "$ROOT_DIR/api/.env.example" "$ROOT_DIR/api/.env"
copy_example_if_missing "$ROOT_DIR/web/.env.example" "$ROOT_DIR/web/.env.local"

echo ""
echo "==> Populate your local-only credentials in products/growth/api/.env and products/growth/web/.env.local before running."

# --- install js dependencies ---

echo ""
echo "==> Installing JS dependencies..."
pnpm --dir "$WORKSPACE_ROOT" install --frozen-lockfile
pnpm --dir "$WORKSPACE_ROOT" build:shared

echo ""
echo "==> Done. Run ./scripts/run_local_stack.sh to start Growth Core, client, and internal docs."
echo ""
