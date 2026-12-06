/**
 * Where data comes from. The API key is only ever read from the environment and only
 * ever sent as a header, so no URL (and no citation, log line or fixture) contains it.
 */

export type CoinGeckoPlan = "pro" | "demo" | "public";

export interface CoinGeckoConfig {
  plan: CoinGeckoPlan;
  /** Base for /coins, /search, /simple ... endpoints. */
  coinsBase: string;
  /** Base for on-chain (DEX) endpoints: /networks/solana/... */
  onchainBase: string;
  /** Header name + value carrying the key; null on the keyless public plan. */
  header: { name: string; value: string } | null;
}

export const SOLANA_NETWORK_ID = "solana";
export const DEFAULT_SOLANA_RPC = "https://api.mainnet-beta.solana.com";
export const SOLSCAN_TOKEN = "https://solscan.io/token/";
export const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/**
 * Pick the CoinGecko base URLs and key header.
 * - COINGECKO_PLAN=pro  (Analyst/Lite/Pro keys, incl. the hackathon key) -> pro-api.coingecko.com, x-cg-pro-api-key
 * - COINGECKO_PLAN=demo (free Demo key)                                  -> api.coingecko.com, x-cg-demo-api-key
 * - no key -> keyless public CoinGecko API for coin data, and CoinGecko's public
 *   GeckoTerminal API (same on-chain dataset, same JSON shape) for on-chain data.
 */
export function coinGeckoConfig(env: NodeJS.ProcessEnv = process.env): CoinGeckoConfig {
  const key = env.COINGECKO_API_KEY?.trim();
  const plan = (env.COINGECKO_PLAN?.trim().toLowerCase() || (key ? "pro" : "public")) as string;
  if (!key || plan === "public") {
    return {
      plan: "public",
      coinsBase: "https://api.coingecko.com/api/v3",
      onchainBase: "https://api.geckoterminal.com/api/v2",
      header: null,
    };
  }
  if (plan === "demo") {
    return {
      plan,
      coinsBase: "https://api.coingecko.com/api/v3",
      onchainBase: "https://api.coingecko.com/api/v3/onchain",
      header: { name: "x-cg-demo-api-key", value: key },
    };
  }
  if (plan === "pro") {
    return {
      plan,
      coinsBase: "https://pro-api.coingecko.com/api/v3",
      onchainBase: "https://pro-api.coingecko.com/api/v3/onchain",
      header: { name: "x-cg-pro-api-key", value: key },
    };
  }
  throw new Error(`COINGECKO_PLAN must be pro, demo or public (got "${plan}")`);
}

export function solanaRpcUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLANA_RPC_URL?.trim() || DEFAULT_SOLANA_RPC;
}

/** Thresholds behind the risk flags. Kept in one place so the memo can quote them. */
export const THRESHOLDS = {
  top10HolderPct: 50,
  /** A single named holder above this share is a concentration caution. */
  topHolderPct: 20,
  /** Holder-count fall over 30 days that earns a caution. */
  holderDropPct: 10,
  /** Sell volume over buy volume in the top pool's recent trades that earns a caution. */
  sellBuyRatio: 2,
  minLiquidityUsd: 100_000,
  youngPoolDays: 30,
  volumeToLiquidity: 5,
} as const;
