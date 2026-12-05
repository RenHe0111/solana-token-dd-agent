import { describe, expect, it } from "vitest";
import { collectAll } from "../src/collect.js";
import { usd } from "../src/facts.js";
import type { Fetcher } from "../src/http.js";
import { templateMemo } from "../src/memo.js";
import { BONK_MINT, JUP_MINT, ctxFrom, recorded, replayCtx } from "./helpers.js";

describe("offline replay of a live JUP run (ticker input)", () => {
  it("resolves the ticker to the Solana mint and cites every fact", async () => {
    const ctx = replayCtx("fixtures/jup");
    const t = await collectAll(ctx, "JUP");
    expect(t.mint).toBe(JUP_MINT);
    expect(t.coinId).toBe("jupiter-exchange-solana");
    expect(ctx.sheet.facts.length).toBeGreaterThan(30);
    for (const f of ctx.sheet.facts) {
      expect(f.sources.length).toBeGreaterThan(0);
      for (const s of f.sources) expect(ctx.sheet.sources.some((x) => x.id === s)).toBe(true);
    }
  });

  it("restates numbers exactly as the API returned them", async () => {
    const ctx = replayCtx("fixtures/jup");
    await collectAll(ctx, "JUP");
    const ot = recorded("fixtures/jup", `/tokens/${JUP_MINT}`).data.attributes;
    expect(ctx.sheet.get("Price (USD)")!.raw).toBe(Number(ot.price_usd));
    expect(ctx.sheet.get("Price (USD)")!.value).toBe(usd(Number(ot.price_usd)));
    const info = recorded("fixtures/jup", `/tokens/${JUP_MINT}/info`).data.attributes;
    expect(ctx.sheet.get("Top 10 holders' share")!.raw).toBe(Number(info.holders.distribution_percentage.top_10));
    const mint = recorded("fixtures/jup", "getAccountInfo").result.value.data.parsed.info;
    expect(ctx.sheet.get("On-chain supply")!.raw).toBe(Number(mint.supply) / 10 ** mint.decimals);
  });

  it("reads authorities from the chain, flags concentration, and records what it could not fetch", async () => {
    const ctx = replayCtx("fixtures/jup");
    await collectAll(ctx, "JUP");
    expect(ctx.sheet.get("Mint authority (on-chain)")!.value).toBe("none (supply is fixed)");
    expect(ctx.sheet.get("Freeze authority (on-chain)")!.value).toBe("none");
    expect(ctx.sheet.flags.filter((f) => f.level === "red")).toEqual([]);
    expect(ctx.sheet.flags.some((f) => f.text.startsWith("Concentrated"))).toBe(true);
    expect(ctx.sheet.get("Comparison category")!.value).toBe("Decentralized Exchange (DEX)");
    expect(ctx.sheet.facts.filter((f) => f.label.startsWith("Peer:")).length).toBe(5);
    // The public RPC refused getTokenLargestAccounts during recording: a gap, not a number.
    expect(ctx.sheet.gaps.some((g) => g.includes("getTokenLargestAccounts"))).toBe(true);
    expect(ctx.sheet.get("Top 10 token accounts' share (on-chain)")).toBeUndefined();
  });

  it("renders a memo with a sources list and CoinGecko attribution", async () => {
    const ctx = replayCtx("fixtures/jup");
    const t = await collectAll(ctx, "JUP");
    const memo = templateMemo(t, ctx.sheet);
    expect(memo).toContain("DUE-DILIGENCE MEMO: Jupiter (JUP)");
    expect(memo).toContain("Data provided by CoinGecko");
    for (const s of ctx.sheet.sources) expect(memo).toContain(`[${s.id}] ${s.provider}`);
  });
});

describe("offline replay of a live BONK run (mint input)", () => {
  it("uses the mint as given and keeps going when the RPC rate-limits", async () => {
    const ctx = replayCtx("fixtures/bonk");
    const t = await collectAll(ctx, BONK_MINT);
    expect(t.mint).toBe(BONK_MINT);
    expect(t.coinId).toBe("bonk");
    expect(ctx.sheet.get("Holder count")!.raw).toBeGreaterThan(0);
    expect(ctx.sheet.gaps.some((g) => g.includes("429"))).toBe(true);
  });
});

/* ------------------------------------------------- synthetic risky token */

const RISKY = "RiskyMint1111111111111111111111111111111111";
const AUTH = "Auth111111111111111111111111111111111111111";
function riskyFetcher(): Fetcher {
  return async (req) => {
    const u = req.url;
    if (req.method === "POST") {
      const m = JSON.parse(req.body!).method;
      if (m === "getAccountInfo")
        return {
          status: 200,
          body: {
            result: {
              context: { slot: 42 },
              value: {
                owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                data: {
                  parsed: {
                    type: "mint",
                    info: { decimals: 6, supply: "1000000000000", mintAuthority: AUTH, freezeAuthority: AUTH, extensions: [{ extension: "transferFeeConfig" }] },
                  },
                },
              },
            },
          },
        };
      return {
        status: 200,
        body: { result: { context: { slot: 43 }, value: [{ uiAmountString: "600000" }, { uiAmountString: "200000" }, { uiAmountString: "50000" }] } },
      };
    }
    if (u.endsWith(`/tokens/${RISKY}`))
      return { status: 200, body: { data: { attributes: { name: "Risky", symbol: "RSK", coingecko_coin_id: null, price_usd: "0.01", fdv_usd: "10000", total_reserve_in_usd: "5000", volume_usd: { h24: "90000" } } } } };
    if (u.endsWith(`/tokens/${RISKY}/info`))
      return { status: 200, body: { data: { attributes: { holders: { count: 120, distribution_percentage: { top_10: "91.5" } }, mint_authority: "no", freeze_authority: "yes", is_honeypot: "yes" } } } };
    if (u.includes(`/tokens/${RISKY}/pools`))
      return { status: 200, body: { data: [{ attributes: { name: "RSK / SOL", reserve_in_usd: "5000", pool_created_at: "2026-12-01T00:00:00Z" }, relationships: { dex: { data: { id: "pumpswap" } } } }] } };
    return { status: 404, body: { error: "not found" } };
  };
}

describe("synthetic risky token", () => {
  it("raises red flags from the chain and catches CoinGecko/chain disagreement", async () => {
    const ctx = ctxFrom(riskyFetcher());
    await collectAll(ctx, RISKY);
    const texts = ctx.sheet.flags.map((f) => `${f.level}:${f.text}`);
    expect(texts.some((t) => t.startsWith("red:Mint authority is live"))).toBe(true);
    expect(texts.some((t) => t.startsWith("red:Freeze authority is live"))).toBe(true);
    expect(texts.some((t) => t.includes("transferFeeConfig"))).toBe(true);
    expect(texts.some((t) => t.startsWith("red:CoinGecko flags this token as a honeypot"))).toBe(true);
    expect(texts.some((t) => t.startsWith("amber:Mint authority (CoinGecko) disagrees"))).toBe(true);
    expect(texts.some((t) => t.startsWith("amber:Thin liquidity"))).toBe(true);
    expect(texts.some((t) => t.startsWith("amber:Volume is over"))).toBe(true);
    expect(texts.some((t) => t.startsWith("amber:Top pool #1 is under"))).toBe(true);
    expect(ctx.sheet.get("Token program")!.value).toBe("Token-2022");
    // 850,000 of 1,000,000 supply in the top accounts.
    expect(ctx.sheet.get("Top 10 token accounts' share (on-chain)")!.value).toBe("85.00%");
    // Not a CoinGecko coin: history and comparables are gaps, not guesses.
    expect(ctx.sheet.gaps.some((g) => g.startsWith("Price history"))).toBe(true);
    expect(ctx.sheet.gaps.some((g) => g.startsWith("Comparables"))).toBe(true);
  });
});
