export type StellarSourceNetwork = "stellarTestnet" | "stellarFuturenet";

export const STELLAR_TESTNET_CHAIN_ID = 1001;
export const STELLAR_FUTURENET_CHAIN_ID = 1002;
export const STELLAR_DECIMALS = 7;

export interface StellarNetworkMeta {
  key: StellarSourceNetwork;
  chainId: number;
  displayName: string;
  shortName: string;
  rpcUrl: string;
  networkPassphrase: string;
  explorerTxUrl: (hash: string) => string;
  sourceVaultContractId: string;
  usdcContractId: string;
}

export const STELLAR_NETWORKS: Record<StellarSourceNetwork, StellarNetworkMeta> = {
  stellarTestnet: {
    key: "stellarTestnet",
    chainId: STELLAR_TESTNET_CHAIN_ID,
    displayName: "Stellar Testnet",
    shortName: "Testnet",
    rpcUrl:
      process.env.NEXT_PUBLIC_STELLAR_TESTNET_RPC_URL ?? "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    explorerTxUrl: (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
    sourceVaultContractId: process.env.NEXT_PUBLIC_SOURCE_VAULT_CONTRACT_ID ?? "",
    usdcContractId: process.env.NEXT_PUBLIC_STELLAR_USDC_CONTRACT_ID ?? "",
  },
  stellarFuturenet: {
    key: "stellarFuturenet",
    chainId: STELLAR_FUTURENET_CHAIN_ID,
    displayName: "Stellar Futurenet",
    shortName: "Futurenet",
    rpcUrl:
      process.env.NEXT_PUBLIC_STELLAR_FUTURENET_RPC_URL ?? "https://rpc-futurenet.stellar.org",
    networkPassphrase: "Test SDF Future Network ; October 2022",
    explorerTxUrl: (hash: string) => `https://stellar.expert/explorer/futurenet/tx/${hash}`,
    sourceVaultContractId: process.env.NEXT_PUBLIC_FUTURENET_SOURCE_VAULT_CONTRACT_ID ?? "",
    usdcContractId: process.env.NEXT_PUBLIC_STELLAR_USDC_CONTRACT_ID ?? "",
  },
};

export function getStellarNetworkByChainId(chainId: number): StellarNetworkMeta {
  if (chainId === STELLAR_FUTURENET_CHAIN_ID) {
    return STELLAR_NETWORKS.stellarFuturenet;
  }
  return STELLAR_NETWORKS.stellarTestnet;
}

const STELLAR_ACCOUNT_RE = /^G[A-Z2-7]{55}$/;
const STELLAR_CONTRACT_RE = /^C[A-Z2-7]{55}$/;

export function isStellarAccount(value: string): boolean {
  return STELLAR_ACCOUNT_RE.test(value.trim());
}

export function isStellarAddress(value: string): boolean {
  const trimmed = value.trim();
  return STELLAR_ACCOUNT_RE.test(trimmed) || STELLAR_CONTRACT_RE.test(trimmed);
}

export function truncateStellarAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function parseStroops(input: string, decimals = STELLAR_DECIMALS): bigint | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [wholePart, fracPart = ""] = trimmed.split(".");
  if (fracPart.length > decimals) return null;
  const paddedFrac = fracPart.padEnd(decimals, "0");
  const value = BigInt(`${wholePart}${paddedFrac}`);
  return value > BigInt(0) ? value : null;
}

export function formatStroops(amount: bigint, decimals = STELLAR_DECIMALS): string {
  const negative = amount < BigInt(0);
  const abs = negative ? -amount : amount;
  const scale = BigInt(10 ** decimals);
  const whole = abs / scale;
  const frac = abs % scale;
  if (frac === BigInt(0)) return `${negative ? "-" : ""}${whole.toString()}`;
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracStr}`;
}
