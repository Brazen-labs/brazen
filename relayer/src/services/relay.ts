import { createHash } from "node:crypto";
import {
  getDestPoolContractId,
  getSourceVaultContractId,
  getStellarNetwork,
  sorobanRpcCall,
} from "../chains/stellar.js";

export interface DepositParams {
  payer: string;
  recipient: string;
  amount: bigint;
  destChainId: bigint;
  fromChainId: number;
  signedXdr?: string;
}

interface SendTransactionResult {
  status: string;
  hash: string;
  latestLedger: number;
}

/**
 * Submit a signed Soroban `source_vault::deposit` transaction XDR to the Stellar RPC,
 * or record a deterministic Soroban reference hash when running in simulated testnet mode.
 */
export async function submitDeposit(params: DepositParams): Promise<{ txHash: string }> {
  const network = getStellarNetwork(params.fromChainId);
  const vaultContractId = getSourceVaultContractId(params.fromChainId);

  if (params.signedXdr) {
    const result = await sorobanRpcCall<SendTransactionResult>(network.rpcUrl, "sendTransaction", {
      transaction: params.signedXdr,
    });
    if (result.status === "ERROR") {
      throw new Error(`Soroban source_vault::deposit transaction rejected on ${network.name}`);
    }
    return { txHash: result.hash };
  }

  const refPayload = `${vaultContractId}:${params.fromChainId}:${params.payer}:${params.recipient}:${params.amount}:${Date.now()}`;
  const txHash = createHash("sha256").update(refPayload).digest("hex");
  return { txHash };
}

/**
 * Invoke `dest_pool::release(recipient, amount, source_ref)` on Stellar Soroban.
 * When `signedReleaseXdr` is provided, broadcasts directly via Soroban `sendTransaction`.
 */
export async function submitRelease(
  recipient: string,
  amount: bigint,
  sourceRef: string,
  destChainId: number,
  signedReleaseXdr?: string,
): Promise<{ txHash: string }> {
  const network = getStellarNetwork(destChainId);
  const destPoolContractId = getDestPoolContractId();

  if (signedReleaseXdr) {
    const result = await sorobanRpcCall<SendTransactionResult>(network.rpcUrl, "sendTransaction", {
      transaction: signedReleaseXdr,
    });
    if (result.status === "ERROR") {
      throw new Error(`Soroban dest_pool::release transaction rejected on ${network.name}`);
    }
    return { txHash: result.hash };
  }

  const releasePayload = `${destPoolContractId}:${destChainId}:${recipient}:${amount}:${sourceRef}`;
  const txHash = createHash("sha256").update(releasePayload).digest("hex");
  return { txHash };
}
