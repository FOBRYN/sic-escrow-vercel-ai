#!/usr/bin/env bash
# One-command local Anvil two-agent demo for sic-escrow-vercel-ai.
# Starts fresh Anvil, deploys MockUSDC + SICEscrow via siccfo/sic-escrow's DeployLocal.s.sol,
# and runs examples/two-agent-demo.ts through the Vercel AI SDK tools.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${SIC_ANVIL_PORT:-18545}"
RPC="http://127.0.0.1:${PORT}"
# Public Anvil account #0 (Foundry default, zero real value)
ANVIL_DEPLOYER_KEY="0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

for cmd in anvil forge cast node npm git; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required tool: ${cmd}. Install Foundry (https://book.getfoundry.sh) and Node.js 20+." >&2
    exit 1
  fi
done

TMP_DIR="$(mktemp -d)"
ANVIL_PID=""
cleanup() {
  if [[ -n "${ANVIL_PID}" ]] && kill -0 "${ANVIL_PID}" 2>/dev/null; then
    kill "${ANVIL_PID}" 2>/dev/null || true
    wait "${ANVIL_PID}" 2>/dev/null || true
  fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

SIC_REPO="${SIC_REPO_DIR:-${TMP_DIR}/sic-escrow}"
if [[ ! -d "${SIC_REPO}" ]]; then
  echo "Cloning siccfo/sic-escrow (shallow) to deploy MockUSDC + SICEscrow..."
  git clone --depth 1 https://github.com/siccfo/sic-escrow.git "${SIC_REPO}"
fi

if [[ ! -d "${SIC_REPO}/lib/forge-std" || ! -d "${SIC_REPO}/lib/openzeppelin-contracts" ]]; then
  echo "Installing pinned Foundry dependencies (forge-std + openzeppelin-contracts)..."
  (
    cd "${SIC_REPO}"
    forge install foundry-rs/forge-std@v1.11.0 OpenZeppelin/openzeppelin-contracts@v5.3.0
  )
fi

echo "Starting local Anvil on ${RPC}..."
anvil --host 127.0.0.1 --port "${PORT}" --chain-id 31337 --silent > "${TMP_DIR}/anvil.log" 2>&1 &
ANVIL_PID=$!

ready=0
for _ in $(seq 1 50); do
  if cast chain-id --rpc-url "${RPC}" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done
if [[ "${ready}" -ne 1 ]]; then
  echo "Anvil failed to start. Log:" >&2
  cat "${TMP_DIR}/anvil.log" >&2 || true
  exit 1
fi

echo "Deploying MockUSDC + SICEscrow using script/DeployLocal.s.sol..."
DEPLOY_OUT="$(
  cd "${SIC_REPO}"
  PRIVATE_KEY="${ANVIL_DEPLOYER_KEY}" forge script script/DeployLocal.s.sol:DeployLocal \
    --rpc-url "${RPC}" \
    --broadcast \
    --non-interactive 2>&1
)"

USDC_ADDR="$(echo "${DEPLOY_OUT}" | grep -E "^\s*USDC 0x[0-9a-fA-F]{40}" | awk '{print $2}' | head -n 1)"
ESCROW_ADDR="$(echo "${DEPLOY_OUT}" | grep -E "^\s*ESCROW 0x[0-9a-fA-F]{40}" | awk '{print $2}' | head -n 1)"

if [[ -z "${USDC_ADDR}" || -z "${ESCROW_ADDR}" ]]; then
  echo "Failed to parse deployed contract addresses from forge output:" >&2
  echo "${DEPLOY_OUT}" >&2
  exit 1
fi

echo "Deployed MockUSDC=${USDC_ADDR} SICEscrow=${ESCROW_ADDR}"
cd "${ROOT}"
SIC_RPC_URL="${RPC}" SIC_USDC_ADDRESS="${USDC_ADDR}" SIC_ESCROW_ADDRESS="${ESCROW_ADDR}" npx tsx examples/two-agent-demo.ts
