import { getDestPoolContractId, getLatestLedger, STELLAR_TESTNET_CHAIN_ID } from "../chains/stellar.js";

const DEFAULT_FALLBACK_LIQUIDITY = 1_000_000_000_000n; // 100,000 USDC (7 decimals)

export async function getDestPoolLiquidity(): Promise<bigint> {
  const configured = process.env.DEST_POOL_LIQUIDITY_STROOPS;
  if (configured) {
    return BigInt(configured);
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
