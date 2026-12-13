export const STELLAR_TESTNET_CHAIN_ID = 1001;
export const STELLAR_FUTURENET_CHAIN_ID = 1002;
export const STELLAR_MAINNET_CHAIN_ID = 1000;
export const STELLAR_DECIMALS = 7;

export interface StellarNetworkConfig {
  chainId: number;
  name: string;
  rpcUrl: string;
  networkPassphrase: string;
  explorerTxBaseUrl: string;
}

export function getStellarNetwork(chainId: number): StellarNetworkConfig {
  if (chainId === STELLAR_TESTNET_CHAIN_ID) {
    return {
      chainId: STELLAR_TESTNET_CHAIN_ID,
      name: "Stellar Testnet",
      rpcUrl: process.env.STELLAR_TESTNET_RPC_URL ?? "https://soroban-testnet.stellar.org",
      networkPassphrase:
        process.env.STELLAR_TESTNET_PASSPHRASE ?? "Test SDF Network ; September 2015",
      explorerTxBaseUrl: "https://stellar.expert/explorer/testnet/tx/",
    };
  }
  if (chainId === STELLAR_FUTURENET_CHAIN_ID) {
    return {
      chainId: STELLAR_FUTURENET_CHAIN_ID,
      name: "Stellar Futurenet",
      rpcUrl: process.env.STELLAR_FUTURENET_RPC_URL ?? "https://rpc-futurenet.stellar.org",
      networkPassphrase:
        process.env.STELLAR_FUTURENET_PASSPHRASE ?? "Test SDF Future Network ; October 2022",
      explorerTxBaseUrl: "https://stellar.expert/explorer/futurenet/tx/",
    };
  }
  throw new Error(`Unsupported Stellar chainId: ${chainId}`);
}

const STELLAR_ACCOUNT_RE = /^G[A-Z2-7]{55}$/;
const STELLAR_CONTRACT_RE = /^C[A-Z2-7]{55}$/;

export function isStellarAccount(value: string): boolean {
  return STELLAR_ACCOUNT_RE.test(value);
}

export function isStellarContractId(value: string): boolean {
  return STELLAR_CONTRACT_RE.test(value);
}

export function isStellarAddress(value: string): boolean {
  return isStellarAccount(value) || isStellarContractId(value);
}

export function formatStroops(amount: bigint, decimals = STELLAR_DECIMALS): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = abs % scale;
  if (frac === 0n) return `${negative ? "-" : ""}${whole.toString()}`;
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracStr}`;
}

export interface SorobanRpcResponse<T> {
  jsonrpc: "2.0";
  id: number | string;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

const DEFAULT_RPC_TIMEOUT_MS = 10_000;
const DEFAULT_RPC_MAX_RETRIES = 2;
const DEFAULT_RPC_BASE_DELAY_MS = 200;

export interface SorobanRpcOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export async function sorobanRpcCall<T>(
  rpcUrl: string,
  method: string,
  params?: Record<string, unknown>,
  options: SorobanRpcOptions | number = {},
): Promise<T> {
  const opts: SorobanRpcOptions = typeof options === "number" ? { timeoutMs: options } : options;
  const rawTimeout = opts.timeoutMs ?? Number(process.env.SOROBAN_RPC_TIMEOUT_MS ?? DEFAULT_RPC_TIMEOUT_MS);
  const effectiveTimeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_RPC_TIMEOUT_MS;
  const rawRetries = opts.maxRetries ?? Number(process.env.SOROBAN_RPC_MAX_RETRIES ?? DEFAULT_RPC_MAX_RETRIES);
  const maxRetries = Number.isFinite(rawRetries) && rawRetries >= 0 ? Math.floor(rawRetries) : DEFAULT_RPC_MAX_RETRIES;
  const baseDelayMs = opts.baseDelayMs ?? DEFAULT_RPC_BASE_DELAY_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetchImpl(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(effectiveTimeout),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method,
          ...(params ? { params } : {}),
        }),
      });

      if (!response.ok) {
        const err = new Error(`Soroban RPC ${method} failed with HTTP ${response.status}`);
        if (attempt < maxRetries && isRetryableHttpStatus(response.status)) {
          lastError = err;
          await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** attempt));
          continue;
        }
        throw err;
      }

      const payload = (await response.json()) as SorobanRpcResponse<T>;
      if (payload.error) {
        throw new Error(`Soroban RPC ${method} error (${payload.error.code}): ${payload.error.message}`);
      }
      if (payload.result === undefined) {
        throw new Error(`Soroban RPC ${method} returned empty result`);
      }
      return payload.result;
    } catch (error) {
      lastError = error;
      const isAppError =
        error instanceof Error &&
        (error.message.includes("Soroban RPC") && !error.message.includes("HTTP 429") && !error.message.includes("HTTP 5"));
      if (isAppError || attempt >= maxRetries) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** attempt));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`Soroban RPC ${method} failed`);
}

export interface LatestLedgerResult {
  id: string;
  protocolVersion: number;
  sequence: number;
}

export async function getLatestLedger(chainId: number): Promise<LatestLedgerResult> {
  const network = getStellarNetwork(chainId);
  return sorobanRpcCall<LatestLedgerResult>(network.rpcUrl, "getLatestLedger");
}

export interface SorobanContractEvent {
  type: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  id: string;
  txHash: string;
  topic: string[];
  value: string;
}

export interface GetEventsResult {
  events: SorobanContractEvent[];
  latestLedger: number;
}

export async function getSorobanContractEvents(
  chainId: number,
  contractId: string,
  startLedger: number,
  limit = 50,
): Promise<GetEventsResult> {
  const network = getStellarNetwork(chainId);
  return sorobanRpcCall<GetEventsResult>(network.rpcUrl, "getEvents", {
    startLedger,
    filters: [{ type: "contract", contractIds: [contractId] }],
    pagination: { limit },
  });
}

export function getSourceVaultContractId(chainId: number): string {
  if (chainId === STELLAR_TESTNET_CHAIN_ID) {
    return process.env.SOURCE_VAULT_CONTRACT_ID ?? "";
  }
  if (chainId === STELLAR_FUTURENET_CHAIN_ID) {
    return process.env.FUTURENET_SOURCE_VAULT_CONTRACT_ID ?? "";
  }
  throw new Error(`Unsupported source chainId: ${chainId}`);
}

export function getDestPoolContractId(): string {
  return process.env.DEST_POOL_CONTRACT_ID ?? "";
}
