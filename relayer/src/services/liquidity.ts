import { getDestPoolContractId, getLatestLedger, STELLAR_TESTNET_CHAIN_ID } from "../chains/stellar.js";

const DEFAULT_FALLBACK_LIQUIDITY = 1_000_000_000_000n; // 100,000 USDC (7 decimals)

export function parseConfiguredLiquidity(raw: string | undefined): bigint | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return BigInt(trimmed);
}

export async function getDestPoolLiquidity(): Promise<bigint> {
  const configured = parseConfiguredLiquidity(process.env.DEST_POOL_LIQUIDITY_STROOPS);
  if (configured !== null) {
    return configured;
  }

  // Verify Soroban RPC reachability for the configured destination pool
  const destPoolContractId = getDestPoolContractId();
  if (destPoolContractId) {
    const destChainId = Number(process.env.DEST_CHAIN_ID ?? STELLAR_TESTNET_CHAIN_ID);
    await getLatestLedger(destChainId);
  }

  return DEFAULT_FALLBACK_LIQUIDITY;
}

export async function hasSufficientLiquidity(payoutAmount: bigint): Promise<boolean> {
  const liquidity = await getDestPoolLiquidity();
  return liquidity >= payoutAmount;
}
