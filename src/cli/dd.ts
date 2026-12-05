#!/usr/bin/env node
/**
 * Due-diligence memo for a Solana token.
 *
 *   npx tsx src/cli/dd.ts <mint|ticker>            live data; LLM memo if OPENAI_API_KEY is set, else template memo
 *   npx tsx src/cli/dd.ts JUP --offline            replay recorded responses from fixtures/jup (no network)
 *   npx tsx src/cli/dd.ts JUP --record fixtures/x  live run that also saves every response (no keys saved)
 *   flags: --template (never call the LLM), --json (print the fact sheet), --fixtures <dir>
 *
 * Env: COINGECKO_API_KEY + COINGECKO_PLAN=pro|demo (keyless public API otherwise),
 *      SOLANA_RPC_URL (default public mainnet RPC), OPENAI_API_KEY (+ OPENAI_MODEL, default gpt-5-mini).
 */
import { openai } from "@ai-sdk/openai";
import { runDdAgent } from "../agent.js";
import { collectAll, newCtx, ResolveError } from "../collect.js";
import { coinGeckoConfig } from "../config.js";
import { liveFetcher, recordingFetcher, replayFetcher, type Fetcher } from "../http.js";
import { templateMemo } from "../memo.js";
import { CoinGecko, SolanaRpc } from "../sources.js";
import { loadDotEnv } from "./env.js";

loadDotEnv();

const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const opt = (f: string) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};
const valueFlags = new Set(["--record", "--fixtures"]);
const query = args.find((a, i) => !a.startsWith("--") && !valueFlags.has(args[i - 1] ?? ""));
if (!query) {
  console.error("usage: dd <mint|ticker> [--offline] [--record <dir>] [--fixtures <dir>] [--template] [--json]");
  process.exit(2);
}

const offline = flag("--offline");
const recordDir = opt("--record");
// Offline and record runs always use the keyless public endpoints, so fixtures never depend on a key.
const env = offline || recordDir ? { ...process.env, COINGECKO_API_KEY: "", COINGECKO_PLAN: "public", SOLANA_RPC_URL: "" } : process.env;
let fetcher: Fetcher = offline ? replayFetcher(opt("--fixtures") ?? `fixtures/${query.toLowerCase()}`) : liveFetcher();
if (recordDir) fetcher = recordingFetcher(fetcher, recordDir);

const cfg = coinGeckoConfig(env);
const ctx = newCtx(new CoinGecko(fetcher, cfg), new SolanaRpc(fetcher, env.SOLANA_RPC_URL || undefined));
console.error(`data: CoinGecko ${cfg.plan} plan${offline ? " (offline replay)" : ""}, Solana RPC ${ctx.rpc.url.startsWith("https://api.mainnet-beta") ? "public mainnet" : "custom"}`);

try {
  if (process.env.OPENAI_API_KEY && !flag("--template") && !offline) {
    const out = await runDdAgent({ model: openai(process.env.OPENAI_MODEL ?? "gpt-5-mini"), ctx, query });
    console.log(out.text);
    if (out.usedFallback) process.exitCode = 3;
  } else {
    const token = await collectAll(ctx, query);
    console.log(templateMemo(token, ctx.sheet));
  }
  if (flag("--json")) console.log(JSON.stringify(ctx.sheet.toJSON(), null, 2));
} catch (e) {
  console.error(e instanceof ResolveError ? e.message : `failed: ${(e as Error).message}`);
  process.exit(1);
}
