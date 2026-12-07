import { coinGeckoConfig, solanaRpcUrl, SOLANA_NETWORK_ID, SOLSCAN_TOKEN, type CoinGeckoConfig } from "./config.js";
import { HttpError, type Fetcher } from "./http.js";
import type { Source } from "./facts.js";

export type SourceInfo = Omit<Source, "id" | "fetchedAt">;
export interface Got<T = any> {
  body: T;
  source: SourceInfo;
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isSolanaAddress = (s: string) => BASE58.test(s);

/* -------------------------------------------------------------- CoinGecko */

export class CoinGecko {
  readonly cfg: CoinGeckoConfig;
  constructor(private readonly fetcher: Fetcher, cfg?: CoinGeckoConfig) {
    this.cfg = cfg ?? coinGeckoConfig();
  }

  private get onchainProvider(): Source["provider"] {
    return this.cfg.plan === "public" ? "CoinGecko on-chain API (GeckoTerminal)" : "CoinGecko API";
  }

  private async get(base: "coins" | "onchain", path: string, call: string, viewUrl?: string): Promise<Got> {
    const url = (base === "coins" ? this.cfg.coinsBase : this.cfg.onchainBase) + path;
    const headers = this.cfg.header ? { [this.cfg.header.name]: this.cfg.header.value } : undefined;
    const res = await this.fetcher({ method: "GET", url, headers });
    if (res.status !== 200) {
      const msg = typeof res.body === "object" ? JSON.stringify(res.body).slice(0, 200) : String(res.body).slice(0, 200);
      throw new HttpError(`CoinGecko ${call} -> HTTP ${res.status}: ${msg}`, res.status, url);
    }
    return {
      body: res.body,
      source: { provider: base === "coins" ? "CoinGecko API" : this.onchainProvider, call, url, viewUrl },
    };
  }

  search(query: string) {
    return this.get("coins", `/search?query=${encodeURIComponent(query)}`, "GET /search");
  }
  coin(id: string) {
    return this.get(
      "coins",
      `/coins/${encodeURIComponent(id)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`,
      "GET /coins/{id}",
      `https://www.coingecko.com/en/coins/${encodeURIComponent(id)}`,
    );
  }
  marketChart(id: string, days: number) {
    return this.get(
      "coins",
      `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}&interval=daily`,
      "GET /coins/{id}/market_chart",
      `https://www.coingecko.com/en/coins/${encodeURIComponent(id)}`,
    );
  }
  categoriesList() {
    return this.get("coins", `/coins/categories/list`, "GET /coins/categories/list");
  }
  categoryMarkets(categoryId: string, perPage: number) {
    return this.get(
      "coins",
      `/coins/markets?vs_currency=usd&category=${encodeURIComponent(categoryId)}&order=market_cap_desc&per_page=${perPage}&page=1`,
      "GET /coins/markets?category=",
      `https://www.coingecko.com/en/categories/${encodeURIComponent(categoryId)}`,
    );
  }
  onchainToken(mint: string) {
    return this.get(
      "onchain",
      `/networks/${SOLANA_NETWORK_ID}/tokens/${mint}`,
      "GET /onchain/networks/solana/tokens/{address}",
      `https://www.geckoterminal.com/solana/tokens/${mint}`,
    );
  }
  onchainTokenInfo(mint: string) {
    return this.get(
      "onchain",
      `/networks/${SOLANA_NETWORK_ID}/tokens/${mint}/info`,
      "GET /onchain/networks/solana/tokens/{address}/info",
      `https://www.geckoterminal.com/solana/tokens/${mint}`,
    );
  }
  onchainPools(mint: string) {
    return this.get(
      "onchain",
      `/networks/${SOLANA_NETWORK_ID}/tokens/${mint}/pools?page=1`,
      "GET /onchain/networks/solana/tokens/{address}/pools",
      `https://www.geckoterminal.com/solana/tokens/${mint}`,
    );
  }
  /** Named top holders. Analyst plan or above: the keyless public API answers 401. */
  onchainTopHolders(mint: string, holders = 10) {
    return this.get(
      "onchain",
      `/networks/${SOLANA_NETWORK_ID}/tokens/${mint}/top_holders?holders=${holders}`,
      "GET /onchain/networks/solana/tokens/{address}/top_holders",
      `https://www.geckoterminal.com/solana/tokens/${mint}`,
    );
  }
  /** Historical holder count. Analyst plan or above: the keyless public API answers 401. */
  onchainHoldersChart(mint: string, days: 7 | 30 | "max" = 30) {
    return this.get(
      "onchain",
      `/networks/${SOLANA_NETWORK_ID}/tokens/${mint}/holders_chart?days=${days}`,
      "GET /onchain/networks/solana/tokens/{address}/holders_chart",
      `https://www.geckoterminal.com/solana/tokens/${mint}`,
    );
  }
  /** Daily OHLCV candles for one pool (keyless public API also serves this). */
  onchainPoolOhlcv(poolAddress: string, limit = 14) {
    return this.get(
      "onchain",
      `/networks/${SOLANA_NETWORK_ID}/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${limit}`,
      "GET /onchain/networks/solana/pools/{pool_address}/ohlcv/day",
      `https://www.geckoterminal.com/solana/pools/${poolAddress}`,
    );
  }
  /** Last 300 trades in 24h for one pool (keyless public API also serves this). */
  onchainPoolTrades(poolAddress: string) {
    return this.get(
      "onchain",
      `/networks/${SOLANA_NETWORK_ID}/pools/${poolAddress}/trades`,
      "GET /onchain/networks/solana/pools/{pool_address}/trades",
      `https://www.geckoterminal.com/solana/pools/${poolAddress}`,
    );
  }
}

/* ------------------------------------------------------------------ Solana */

export class SolanaRpc {
  readonly url: string;
  private id = 0;
  constructor(private readonly fetcher: Fetcher, url?: string) {
    this.url = url ?? solanaRpcUrl();
  }

  private async callRaw(method: string, params: unknown[], callLabel: string, viewUrl?: string): Promise<Got> {
    const body = JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params });
    const res = await this.fetcher({ method: "POST", url: this.url, body });
    const b = res.body as { result?: { context?: { slot?: number } }; error?: { code: number; message: string } };
    if (res.status !== 200 || b?.error || !b?.result) {
      const why = b?.error ? `${b.error.code} ${b.error.message}` : `HTTP ${res.status}`;
      throw new HttpError(`Solana RPC ${method} -> ${why}`, b?.error?.code ?? res.status, this.url);
    }
    // The public URL is cited only when it is the default public endpoint; a private RPC URL may embed a key.
    const citeUrl = this.url.startsWith("https://api.mainnet-beta.solana.com") ? this.url : "custom SOLANA_RPC_URL";
    return {
      body: b.result,
      source: {
        provider: "Solana RPC",
        call: callLabel,
        url: citeUrl,
        viewUrl,
        slot: b.result.context?.slot,
      },
    };
  }

  private async call(method: string, params: unknown[], mint: string): Promise<Got> {
    return this.callRaw(method, params, `${method}(${mint})`, SOLSCAN_TOKEN + mint);
  }

  /** Mint account, parsed: supply, decimals, mint authority, freeze authority, owner program. */
  getMint(mint: string) {
    return this.call("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], mint);
  }
  /** 20 largest token accounts (accounts, not wallets: pools and exchanges included). */
  getLargestAccounts(mint: string) {
    return this.call("getTokenLargestAccounts", [mint, { commitment: "confirmed" }], mint);
  }
  /**
   * Account info for up to 100 addresses, jsonParsed. A token account reveals its
   * authority (parsed.info.owner); any account reveals whether it is a program
   * (executable) and which program owns it. Missing accounts come back null.
   */
  getMultipleAccounts(addresses: string[], note: string) {
    return this.callRaw("getMultipleAccounts", [addresses, { encoding: "jsonParsed", commitment: "confirmed" }], `getMultipleAccounts(${note})`);
  }
}
