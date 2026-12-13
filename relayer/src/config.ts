import { isStellarContractId } from "./chains/stellar.js";

export interface ConfigValidationResult {
  errors: string[];
  warnings: string[];
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Validate relayer environment variables at startup so deployment
 * misconfigurations surface immediately with actionable messages.
 */
export function validateRelayerConfig(
  env: Record<string, string | undefined> = process.env,
): ConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (env.PORT !== undefined && env.PORT.trim() !== "") {
    const port = Number(env.PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push("PORT must be an integer between 1 and 65535");
    }
  }

  if (env.DEST_FEE_BPS !== undefined && env.DEST_FEE_BPS.trim() !== "") {
    const feeBps = Number(env.DEST_FEE_BPS);
    if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000) {
      errors.push("DEST_FEE_BPS must be an integer between 0 and 10000");
    }
  }

  const contractVars = [
    "SOURCE_VAULT_CONTRACT_ID",
    "FUTURENET_SOURCE_VAULT_CONTRACT_ID",
    "DEST_POOL_CONTRACT_ID",
    "STELLAR_USDC_CONTRACT_ID",
  ] as const;

  for (const name of contractVars) {
    const val = env[name]?.trim();
    if (val && !isStellarContractId(val)) {
      errors.push(`${name} must be a valid 56-character Soroban contract ID (C...)`);
    }
  }

  const webhookUrl = env.SETTLEMENT_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    if (!isHttpUrl(webhookUrl)) {
      errors.push("SETTLEMENT_WEBHOOK_URL must be a valid http:// or https:// URL");
    } else if (!env.SETTLEMENT_WEBHOOK_SECRET?.trim()) {
      warnings.push("SETTLEMENT_WEBHOOK_URL is set without SETTLEMENT_WEBHOOK_SECRET (webhooks will be unsigned)");
    }
  }

  if (!env.DATABASE_URL?.trim() && !env.PAYMENT_STORE_PATH?.trim()) {
    warnings.push("Neither DATABASE_URL nor PAYMENT_STORE_PATH is set; using ephemeral in-memory store");
  }

  return { errors, warnings };
}
