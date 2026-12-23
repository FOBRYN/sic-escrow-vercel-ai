export const BASE_MAINNET_CHAIN_ID = 8453;
export const USDC_DECIMALS = 6;
export const DEFAULT_MAX_TASK_USDC = "5";

const HEX_PRIVATE_KEY_RE = /\b0x[0-9a-fA-F]{64}\b/g;
const ENV_KEY_ASSIGN_RE = /(SIC_PRIVATE_KEY|PRIVATE_KEY)\s*=\s*\S+/gi;

/**
 * Redacts 32-byte hex strings that look like private keys and explicit key assignments.
 * Note: transaction hashes and bytes32 hashes are kept intact when passed explicitly in
 * structured result fields; this helper is intended for error messages and free-form logs.
 */
export function redactSecrets(input: string, knownSecrets: string[] = []): string {
  let out = input.replace(ENV_KEY_ASSIGN_RE, "$1=[REDACTED]");
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 8) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

/**
 * Redacts any 0x-prefixed 64-hex string (e.g. from raw exception stacks that might echo a key).
 */
export function redactHexKeys(input: string): string {
  return input.replace(HEX_PRIVATE_KEY_RE, "0x[REDACTED]");
}

/**
 * Refuses Base mainnet (chainId 8453) unless SIC_MAINNET=true is explicitly set.
 */
export function assertMainnetGate(
  chainId: number,
  env: Record<string, string | undefined> = process.env
): void {
  if (chainId === BASE_MAINNET_CHAIN_ID && env.SIC_MAINNET !== "true") {
    throw new Error(
      "Refusing Base mainnet (chainId 8453): set SIC_MAINNET=true explicitly to allow mainnet access."
    );
  }
}

/**
 * Parses a decimal USDC string (up to 6 decimal places) into exact integer base units
 * without floating-point rounding.
 */
export function parseUsdcToBaseUnits(amountUsdc: string): bigint {
  const trimmed = amountUsdc.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(trimmed)) {
    throw new Error(
      `Invalid USDC amount "${amountUsdc}": expected a positive decimal with at most ${USDC_DECIMALS} fractional digits.`
    );
  }
  const [whole, frac = ""] = trimmed.split(".");
  const paddedFrac = frac.padEnd(USDC_DECIMALS, "0");
  const units = BigInt(whole) * 1_000_000n + BigInt(paddedFrac);
  if (units <= 0n) {
    throw new Error(`Invalid USDC amount "${amountUsdc}": must be greater than zero.`);
  }
  return units;
}

/**
 * Enforces the client-side per-task USDC spend cap.
 */
export function assertSpendCap(amountBaseUnits: bigint, maxTaskUsdc: string): void {
  const maxUnits = parseUsdcToBaseUnits(maxTaskUsdc);
  if (amountBaseUnits > maxUnits) {
    throw new Error(
      `Task amount (${amountBaseUnits} base units) exceeds configured maxTaskUsdc cap (${maxTaskUsdc} USDC = ${maxUnits} base units).`
    );
  }
}

/**
 * Formats integer USDC base units (6 decimals) to a clean decimal string.
 */
export function formatUsdcUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return frac.length > 0 ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}
