import { tool } from "ai";
import { z } from "zod";
import {
  resolveToken,
  stepComparables,
  stepHistory,
  stepHolders,
  stepIdentity,
  stepLiquidity,
  stepMarket,
  stepSecurity,
  stepTopHolders,
  stepHolderTrend,
  stepPoolFlow,
  type Ctx,
  type Token,
} from "./collect.js";

/** What every data tool returns to the model: only the facts it added (with ids and sources), or an error. */
export type ToolOutput =
  | { ok: true; facts: { id: string; label: string; value: string; sources: string[]; note?: string }[]; flags: string[]; gaps: string[] }
  | { ok: false; error: string };

async function run(ctx: Ctx, fn: () => Promise<unknown>): Promise<ToolOutput> {
  const f0 = ctx.sheet.facts.length;
  const fl0 = ctx.sheet.flags.length;
  const g0 = ctx.sheet.gaps.length;
  try {
    await fn();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return {
    ok: true,
    facts: ctx.sheet.facts.slice(f0).map(({ id, label, value, sources, note }) => ({ id, label, value, sources, note })),
    flags: ctx.sheet.flags.slice(fl0).map((f) => `${f.level}: ${f.text}`),
    gaps: ctx.sheet.gaps.slice(g0),
  };
}

/**
 * CoinGecko + Solana reads as Vercel AI SDK tools. The token is resolved once; each
 * step tool runs at most once (repeat calls return the facts already gathered).
 */
export function createDdTools(ctx: Ctx) {
  let token: Token | null = null;
  const done = new Set<string>();
  const need = () => {
    if (!token) throw new Error("call resolveToken first");
    return token;
  };
  const step = (name: string, description: string, fn: (c: Ctx, t: Token) => Promise<unknown>) =>
    tool({
      description,
      inputSchema: z.object({}),
      execute: async () => {
        if (done.has(name)) return { ok: false as const, error: `${name} already ran; use the facts it returned` };
        done.add(name);
        return run(ctx, async () => fn(ctx, need()));
      },
    });

  return {
    resolveToken: tool({
      description: "Resolve a ticker (e.g. JUP) or a Solana mint address to the token to research. Call this first, once.",
      inputSchema: z.object({ query: z.string().min(1).max(64) }),
      execute: async ({ query }) => {
        if (token) return { ok: false as const, error: `already resolved to ${token.symbol} ${token.mint}` };
        return run(ctx, async () => {
          token = await resolveToken(ctx, query);
          await stepIdentity(ctx, token);
        });
      },
    }),
    marketData: step("market", "CoinGecko on-chain token data: price, market cap, FDV, 24h DEX volume, liquidity in tracked pools.", stepMarket),
    priceHistory: step("history", "CoinGecko coin data: rank, 7d/30d/1y change, all-time high, and 30 days of daily prices.", stepHistory),
    pools: step("liquidity", "CoinGecko on-chain pools for the token: top pools by reserve, DEX, creation date.", stepLiquidity),
    holders: step("holders", "CoinGecko on-chain token info: holder count, top-10 share, authorities as CoinGecko reports them, trust score.", stepHolders),
    topHolders: step("topHolders", "CoinGecko on-chain top holders (Analyst plan): the 5 largest named holder addresses and their shares.", stepTopHolders),
    holderTrend: step("holderTrend", "CoinGecko on-chain holder-count chart (Analyst plan): holder count change over 30 days.", stepHolderTrend),
    poolFlow: step("poolFlow", "Top pool 14-day daily OHLCV and the last 24h trades (up to 300): buy vs sell counts and volume, largest trade.", stepPoolFlow),
    onchainSecurity: step(
      "security",
      "Solana RPC reads of the mint account (supply, mint and freeze authority, Token-2022 extensions) and the largest token accounts. Call after holders so the two can be cross-checked.",
      stepSecurity,
    ),
    comparables: step("comparables", "CoinGecko peers: top coins in the token's most specific CoinGecko category.", stepComparables),
  };
}
