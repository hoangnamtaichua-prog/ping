#!/usr/bin/env bash
set -euo pipefail

# Reproducible Soroban Testnet deployment script for Ping contracts.
# Usage:
#   ./scripts/deploy-testnet.sh --dry-run
#   STELLAR_ACCOUNT=alice ./scripts/deploy-testnet.sh

DRY_RUN=false
NETWORK="${NETWORK:-testnet}"
SOURCE_ACCOUNT="${STELLAR_ACCOUNT:-}"
ENV_OUT="${ENV_OUT:-}"

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTRACTS=("split-escrow" "envelope-drop")

echo "==> Ping Soroban Deployment ($NETWORK)"
echo "    Dry run: $DRY_RUN"

if ! command -v stellar >/dev/null 2>&1; then
  if [ "$DRY_RUN" = true ]; then
    echo "    [dry-run] stellar CLI not installed; skipping binary checks."
  else
    echo "Error: stellar CLI is required. Install from https://developers.stellar.org/docs/tools/cli" >&2
    exit 1
  fi
fi

if [ "$DRY_RUN" = false ] && [ -z "$SOURCE_ACCOUNT" ]; then
  echo "Error: set STELLAR_ACCOUNT to your funded Stellar CLI identity." >&2
  exit 1
fi

for name in "${CONTRACTS[@]}"; do
  wasm="$ROOT_DIR/contracts/$name/target/wasm32-unknown-unknown/release/${name//-/_}.wasm"
  if [ "$DRY_RUN" = true ]; then
    echo "[dry-run] stellar contract build --manifest-path contracts/$name/Cargo.toml"
    echo "[dry-run] stellar contract deploy --wasm $wasm --source ${SOURCE_ACCOUNT:-<account>} --network $NETWORK"
  else
    echo "==> Building $name..."
    stellar contract build --manifest-path "$ROOT_DIR/contracts/$name/Cargo.toml"
    echo "==> Deploying $name to $NETWORK..."
    contract_id="$(stellar contract deploy --wasm "$wasm" --source "$SOURCE_ACCOUNT" --network "$NETWORK")"
    upper="$(echo "${name//-/_}" | tr '[:lower:]' '[:upper:]')"
    echo "${upper}_CONTRACT_ID=$contract_id"
    if [ -n "$ENV_OUT" ]; then
      echo "${upper}_CONTRACT_ID=$contract_id" >> "$ENV_OUT"
    fi
  fi
done

echo "==> Done."
