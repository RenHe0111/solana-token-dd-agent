import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { newCtx } from "../src/collect.js";
import { coinGeckoConfig } from "../src/config.js";
import { replayFetcher, type Fetcher } from "../src/http.js";
import { CoinGecko, SolanaRpc } from "../src/sources.js";

export const PUBLIC = coinGeckoConfig({});
export const NOW = new Date("2026-12-03T14:05:00Z");
export const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

export function ctxFrom(fetcher: Fetcher) {
  return newCtx(new CoinGecko(fetcher, PUBLIC), new SolanaRpc(fetcher, "https://api.mainnet-beta.solana.com"), NOW);
}
export const replayCtx = (dir: string) => ctxFrom(replayFetcher(dir));

/** Read a recorded response body by URL substring, to compare facts against raw data. */
export function recorded(dir: string, urlPart: string): any {
  for (const f of readdirSync(dir)) {
    const j = JSON.parse(readFileSync(join(dir, f), "utf8"));
    if (String(j.request.url).endsWith(urlPart) || String(j.request.body ?? "").includes(urlPart)) return j.response.body;
  }
  throw new Error(`no fixture matching ${urlPart}`);
}
