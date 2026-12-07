import { describe, expect, it } from "vitest";
import { collectAll, stepHolderTrend, stepTopHolders } from "../src/collect.js";
import { usd } from "../src/facts.js";
import { replayFetcher, type Fetcher } from "../src/http.js";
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

/* --------------------------------- live Analyst shapes (JUP, 2026-12-06) */

describe("Analyst endpoints against their real response shapes", () => {
  it("parses live top_holders and holders_chart (ISO timestamps, string numbers)", async () => {
    const fetcher: Fetcher = async (req) => {
      if (req.method === "POST") {
        // Live check 2026-12-08: both JUP top holders are plain system wallets.
        const body = JSON.parse(req.body!);
        if (body.method === "getMultipleAccounts") {
          const addrs: string[] = body.params[0];
          return {
            status: 200,
            body: {
              result: {
                context: { slot: 1 },
                value: addrs.map(() => ({ owner: "11111111111111111111111111111111", executable: false, lamports: 1000000, data: ["", "base64"], space: 0 })),
              },
            },
          };
        }
        throw new Error(`unexpected RPC ${body.method}`);
      }
      if (req.url.includes("/top_holders"))
        return {
          status: 200,
          body: {
            data: {
              id: "solana_JUP",
              type: "top_holder",
              attributes: {
                last_updated_at: "2026-12-06T01:51:42.107Z",
                holders: [
                  { rank: 1, address: "EXJHiMkj6NRFDfhWBMKccHNwdSpCT7tdvQeRf87yHm6T", label: null, amount: "1700000000.10888", percentage: "24.776", value: "326949835.46" },
                  { rank: 2, address: "61aq585V8cR2sZBeawJFt2NPqmN7zDi1sws4KLs5xHXV", label: null, amount: "1682700001.58308", percentage: "24.5238", value: "323622640.36" },
                ],
              },
            },
          },
        };
      if (req.url.includes("/holders_chart"))
        return {
          status: 200,
          body: {
            data: {
              id: "6f9c3eaf",
              type: "token_holders_snapshot",
              attributes: { token_holders_list: [["2026-11-06T00:00:00.000Z", 829622], ["2026-12-06T00:00:00.000Z", 825107]] },
            },
          },
        };
      throw new Error(`unexpected URL ${req.url}`);
    };
    const ctx = ctxFrom(fetcher);
    const t = { input: "JUP", mint: JUP_MINT, coinId: "jupiter-exchange-solana", name: "Jupiter", symbol: "JUP" };
    await stepTopHolders(ctx, t);
    await stepHolderTrend(ctx, t);
    expect(ctx.sheet.get("Top holder #1")!.value).toContain("24.78%");
    expect(ctx.sheet.get("Top holder #1")!.value).toContain("1,700,000,000 tokens");
    expect(ctx.sheet.get("Top holder #1")!.value).toContain("(wallet)");
    expect(ctx.sheet.get("Top 5 named holders' combined share")!.raw).toBeCloseTo(49.3, 1);
    // Both live top holders are wallets, so the wallet-only sum equals the raw sum.
    expect(ctx.sheet.get("Top 5 wallets (excluding pool vaults) combined share")!.raw).toBeCloseTo(49.3, 1);
    expect(ctx.sheet.flags.some((f) => f.text.startsWith("Largest single wallet holds over 20%"))).toBe(true);
    // Live timestamps are ISO strings, not epoch seconds: the chart note must be a real date, not "Invalid Date".
    expect(ctx.sheet.get("Holder count, 30d ago (chart)")!.raw).toBe(829622);
    expect(ctx.sheet.get("Holder count, latest (chart)")!.raw).toBe(825107);
    expect(ctx.sheet.get("Holder count, 30d ago (chart)")!.note).toContain("2026-11-06");
    expect(ctx.sheet.get("30d holder change")!.raw).toBeCloseTo(-0.54, 2);
    expect(ctx.sheet.gaps).toEqual([]);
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
      if (m === "getMultipleAccounts") {
        // The whale is a token account owned by a plain wallet; the wallet is a system account.
        const addrs: string[] = JSON.parse(req.body!).params[0];
        return {
          status: 200,
          body: {
            result: {
              context: { slot: 44 },
              value: addrs.map((a) =>
                a.startsWith("Whale")
                  ? {
                      owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                      executable: false,
                      lamports: 2039280,
                      data: { program: "spl-token", parsed: { type: "account", info: { owner: "Wallet1111111111111111111111111111111111", mint: RISKY, tokenAmount: { amount: "850000", decimals: 6, uiAmount: 0.85 } } }, space: 165 },
                    }
                  : { owner: "11111111111111111111111111111111", executable: false, lamports: 1000000, data: ["", "base64"], space: 0 },
              ),
            },
          },
        };
      }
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
      return { status: 200, body: { data: [{ attributes: { address: "PoolAddr11111111111111111111111111111111", name: "RSK / SOL", reserve_in_usd: "5000", pool_created_at: "2026-12-01T00:00:00Z" }, relationships: { dex: { data: { id: "pumpswap" } } } }] } };
    if (u.includes(`/tokens/${RISKY}/top_holders`))
      return {
        status: 200,
        body: { data: { attributes: { holders: [{ address: "Whale11111111111111111111111111111111111", amount: "850000", percentage: "85", value: "8500" }] } } },
      };
    if (u.includes(`/tokens/${RISKY}/holders_chart`))
      return { status: 200, body: { data: { attributes: { token_holders_list: [[1764288000, 200], [1766879999, 120]] } } } };
    if (u.includes("/ohlcv/day"))
      return {
        status: 200,
        // Newest-first, as GeckoTerminal returns it: 0.009 is the latest close, 0.010 the oldest.
        body: { data: { attributes: { ohlcv_list: [[1766872800, 0.012, 0.012, 0.008, 0.009, 150], [1766786400, 0.01, 0.013, 0.01, 0.012, 200], [1766700000, 0.01, 0.011, 0.009, 0.01, 100]] } } },
      };
    if (u.includes("/pools/PoolAddr11111111111111111111111111111111/trades"))
      return {
        status: 200,
        body: {
          data: [
            { attributes: { block_timestamp: "2026-12-05T10:00:00Z", kind: "buy", volume_in_usd: "100", tx_hash: "txbuy1111111111111111111111111111111111" } },
            { attributes: { block_timestamp: "2026-12-05T10:01:00Z", kind: "sell", volume_in_usd: "500", tx_hash: "txsell11111111111111111111111111111111" } },
            { attributes: { block_timestamp: "2026-12-05T10:02:00Z", kind: "sell", volume_in_usd: "300", tx_hash: "txsell22222222222222222222222222222222" } },
            { attributes: { block_timestamp: "2026-12-05T10:03:00Z", kind: "sell", volume_in_usd: "100", tx_hash: "txsell33333333333333333333333333333333" } },
          ],
        },
      };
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
    // Dec 6 Analyst-plan steps: named top holder, holder trend, pool OHLCV and trades.
    expect(ctx.sheet.get("Top holder #1")!.value).toContain("85.00%");
    expect(ctx.sheet.get("Top holder #1")!.value).toContain("(wallet)");
    expect(ctx.sheet.get("Top 5 named holders' combined share")!.value).toBe("85.00%");
    // Dec 8: the whale is a wallet, so the wallet-only sum matches and the flag is a wallet flag.
    expect(ctx.sheet.get("Top 5 wallets (excluding pool vaults) combined share")!.value).toBe("85.00%");
    expect(texts.some((t) => t.startsWith("amber:Largest single wallet holds over 20%"))).toBe(true);
    expect(ctx.sheet.get("Holder count, 30d ago (chart)")!.raw).toBe(200);
    expect(ctx.sheet.get("Holder count, latest (chart)")!.raw).toBe(120);
    expect(ctx.sheet.get("30d holder change")!.raw).toBe(-40);
    expect(texts.some((t) => t.startsWith("amber:Holder count fell over 10%"))).toBe(true);
    expect(ctx.sheet.get("Top pool 14d price change")!.raw).toBeCloseTo(-10, 10);
    expect(ctx.sheet.get("Top pool trades (last 24h)")!.value).toBe("4 trades: 1 buys, 3 sells");
    expect(ctx.sheet.get("Largest single trade (24h)")!.value).toContain("$500.00 sell");
    expect(texts.some((t) => t.startsWith("amber:Selling dominates recent flow"))).toBe(true);
    // Not a CoinGecko coin: history and comparables are gaps, not guesses.
    expect(ctx.sheet.gaps.some((g) => g.startsWith("Price history"))).toBe(true);
    expect(ctx.sheet.gaps.some((g) => g.startsWith("Comparables"))).toBe(true);
  });
});

/* --------------------------------------- Dec 8: vault vs wallet holders */

const CLASSIFY_MINT = "ClassifyMint1111111111111111111111111111111";
const VAULT_ACCT = "VaultAcct111111111111111111111111111111111";
const VAULT_PDA = "VaultPda11111111111111111111111111111111111";
const WALLET_B = "WalletB11111111111111111111111111111111111";
const LOCK_ACCT = "LockAcct1111111111111111111111111111111111";
const RAYDIUM_AMM_V4 = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
const JUPITER_LOCK = "LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn";
const SYS_PROG = "11111111111111111111111111111111";

/** Three holders: a Raydium pool vault (40%), a plain wallet (25%), a Jupiter Lock escrow (15%). */
function classifyFetcher(): Fetcher {
  return async (req) => {
    if (req.method === "POST") {
      const body = JSON.parse(req.body!);
      if (body.method !== "getMultipleAccounts") throw new Error(`unexpected RPC ${body.method}`);
      const addrs: string[] = body.params[0];
      return {
        status: 200,
        body: {
          result: {
            context: { slot: 99 },
            value: addrs.map((a) => {
              if (a === VAULT_ACCT)
                return {
                  owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                  executable: false,
                  data: { program: "spl-token", parsed: { type: "account", info: { owner: VAULT_PDA, mint: CLASSIFY_MINT, tokenAmount: { amount: "400000", decimals: 6, uiAmount: 0.4 } } }, space: 165 },
                };
              if (a === VAULT_PDA) return { owner: RAYDIUM_AMM_V4, executable: false, lamports: 1000000, data: ["", "base64"], space: 0 };
              if (a === WALLET_B) return { owner: SYS_PROG, executable: false, lamports: 1000000, data: ["", "base64"], space: 0 };
              if (a === LOCK_ACCT) return { owner: JUPITER_LOCK, executable: false, lamports: 1000000, data: ["", "base64"], space: 0 };
              throw new Error(`unexpected account ${a}`);
            }),
          },
        },
      };
    }
    if (req.url.includes("/top_holders"))
      return {
        status: 200,
        body: {
          data: {
            attributes: {
              holders: [
                { address: VAULT_ACCT, label: null, amount: "400000", percentage: "40", value: "4000" },
                { address: WALLET_B, label: null, amount: "250000", percentage: "25", value: "2500" },
                { address: LOCK_ACCT, label: null, amount: "150000", percentage: "15", value: "1500" },
              ],
            },
          },
        },
      };
    throw new Error(`unexpected URL ${req.url}`);
  };
}

const CLASSIFY_TOKEN = { input: "CLASSIFY", mint: CLASSIFY_MINT, coinId: null, name: "Classify", symbol: "CLSF" };

describe("vault classification (Dec 8)", () => {
  it("excludes vaults from the wallet-only sum and flags only wallets", async () => {
    const ctx = ctxFrom(classifyFetcher());
    await stepTopHolders(ctx, CLASSIFY_TOKEN);
    // Raw list is kept, with the kind labelled on each holder.
    expect(ctx.sheet.get("Top holder #1")!.value).toContain("(vault — Raydium AMM v4)");
    expect(ctx.sheet.get("Top holder #2")!.value).toContain("(wallet)");
    expect(ctx.sheet.get("Top holder #3")!.value).toContain("(vault — Jupiter Lock)");
    expect(ctx.sheet.get("Top 5 named holders' combined share")!.raw).toBeCloseTo(80, 6);
    // Wallet-only: the 40% vault and the 15% lock escrow are out; only the 25% wallet counts.
    expect(ctx.sheet.get("Top 5 wallets (excluding pool vaults) combined share")!.raw).toBeCloseTo(25, 6);
    // The 40% vault does not earn a whale flag; the 25% wallet does.
    const flags = ctx.sheet.flags.map((f) => f.text);
    expect(flags.some((t) => t.startsWith("Largest single wallet holds over 20%"))).toBe(true);
    expect(flags.some((t) => t.includes("Largest single holder owns"))).toBe(false);
    expect(ctx.sheet.gaps).toEqual([]);
  });

  it("records the classification as a gap, not a guess, when the RPC fails", async () => {
    const failing: Fetcher = async (req) => {
      if (req.method === "POST") return { status: 429, body: { error: { code: 429, message: "Too many requests" } } };
      if (req.url.includes("/top_holders"))
        return { status: 200, body: { data: { attributes: { holders: [{ address: WALLET_B, label: null, amount: "250000", percentage: "25", value: "2500" }] } } } };
      throw new Error(`unexpected URL ${req.url}`);
    };
    const ctx = ctxFrom(failing);
    await stepTopHolders(ctx, CLASSIFY_TOKEN);
    expect(ctx.sheet.get("Top 5 named holders' combined share")!.raw).toBeCloseTo(25, 6);
    expect(ctx.sheet.get("Top 5 wallets (excluding pool vaults) combined share")).toBeUndefined();
    expect(ctx.sheet.gaps.some((g) => g.includes("Holder classification"))).toBe(true);
    // Fallback keeps the old raw-holder flag so the concentration is still surfaced.
    expect(ctx.sheet.flags.some((f) => f.text.startsWith("Largest single holder owns over 20%"))).toBe(true);
  });
});

describe("vault fixture replay (fixtures/classify)", () => {
  it("classifies vaults and wallets from recorded keyless responses", async () => {
    const ctx = ctxFrom(replayFetcher("fixtures/classify"));
    await stepTopHolders(ctx, CLASSIFY_TOKEN);
    expect(ctx.sheet.get("Top holder #1")!.value).toContain("(vault — Raydium AMM v4)");
    expect(ctx.sheet.get("Top 5 wallets (excluding pool vaults) combined share")!.raw).toBeCloseTo(25, 6);
    expect(ctx.sheet.gaps).toEqual([]);
  });
});
