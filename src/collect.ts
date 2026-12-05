import { THRESHOLDS, SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./config.js";
import { FactSheet, count, num, pct, signedPct, usd, type Fact } from "./facts.js";
import { CoinGecko, SolanaRpc, isSolanaAddress, type Got } from "./sources.js";

export interface Token {
  input: string;
  mint: string;
  coinId: string | null;
  name: string;
  symbol: string;
}

export interface Ctx {
  cg: CoinGecko;
  rpc: SolanaRpc;
  sheet: FactSheet;
  now: Date;
  cache: Map<string, Promise<Got>>;
}

export function newCtx(cg: CoinGecko, rpc: SolanaRpc, now = new Date()): Ctx {
  return { cg, rpc, sheet: new FactSheet(), now, cache: new Map() };
}

/** Each endpoint is called at most once per memo, whichever step asks first. */
function once(ctx: Ctx, key: string, fn: () => Promise<Got>): Promise<Got> {
  let p = ctx.cache.get(key);
  if (!p) {
    p = fn();
    ctx.cache.set(key, p);
  }
  return p;
}
const src = (ctx: Ctx, g: Got) => ctx.sheet.addSource(g.source).id;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ----------------------------------------------------------------- resolve */

export class ResolveError extends Error {
  override name = "ResolveError";
}

/** A Solana mint address is used as is; a ticker is looked up on CoinGecko and must have a Solana contract. */
export async function resolveToken(ctx: Ctx, input: string): Promise<Token> {
  const q = input.trim();
  if (isSolanaAddress(q)) {
    const g = await once(ctx, `ot:${q}`, () => ctx.cg.onchainToken(q));
    const a = g.body?.data?.attributes ?? {};
    return { input: q, mint: q, coinId: a.coingecko_coin_id ?? null, name: a.name ?? "unknown", symbol: a.symbol ?? "?" };
  }
  const s = await ctx.cg.search(q);
  const coins: any[] = (s.body?.coins ?? []).filter((c: any) => String(c.symbol).toUpperCase() === q.toUpperCase());
  coins.sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));
  for (const c of coins.slice(0, 3)) {
    const g = await once(ctx, `coin:${c.id}`, () => ctx.cg.coin(c.id));
    const mint = g.body?.platforms?.solana;
    if (mint && isSolanaAddress(mint)) {
      return { input: q, mint, coinId: c.id, name: g.body.name ?? c.name, symbol: String(g.body.symbol ?? c.symbol).toUpperCase() };
    }
  }
  if (coins.length === 0) throw new ResolveError(`CoinGecko search found no coin with ticker "${q}"`);
  throw new ResolveError(`"${q}" matches ${coins.map((c) => c.id).join(", ")} on CoinGecko, but none has a Solana contract. Pass the mint address instead.`);
}

/* ------------------------------------------------------------------- steps */

export async function stepIdentity(ctx: Ctx, t: Token) {
  const g = await once(ctx, `ot:${t.mint}`, () => ctx.cg.onchainToken(t.mint));
  const s = src(ctx, g);
  const sh = ctx.sheet;
  sh.add({ topic: "identity", label: "Name", value: t.name, sources: [s] });
  sh.add({ topic: "identity", label: "Symbol", value: t.symbol, sources: [s] });
  sh.add({ topic: "identity", label: "Mint address", value: t.mint, sources: [s] });
  if (t.coinId) sh.add({ topic: "identity", label: "CoinGecko coin id", value: t.coinId, sources: [s] });
}

export async function stepMarket(ctx: Ctx, t: Token) {
  const g = await once(ctx, `ot:${t.mint}`, () => ctx.cg.onchainToken(t.mint));
  const a = g.body?.data?.attributes ?? {};
  const s = src(ctx, g);
  const sh = ctx.sheet;
  const add = (label: string, v: number | null, fmt: (n: number) => string, note?: string) =>
    v === null ? sh.gap(`${label}: not reported by CoinGecko`) : sh.add({ topic: "market", label, value: fmt(v), raw: v, sources: [s], note });
  add("Price (USD)", num(a.price_usd), usd);
  add("Market cap", num(a.market_cap_usd), usd);
  add("Fully diluted valuation", num(a.fdv_usd), usd);
  add("24h DEX volume", num(a.volume_usd?.h24), usd, "on-chain DEX volume across pools CoinGecko tracks");
  const liq = num(a.total_reserve_in_usd);
  add("Liquidity in tracked pools", liq, usd, "sum of pool reserves CoinGecko tracks for this token");
  const vol = num(a.volume_usd?.h24);
  const liqF = sh.get("Liquidity in tracked pools");
  if (liq !== null && liqF && liq < THRESHOLDS.minLiquidityUsd) sh.flag("amber", `Thin liquidity: under ${usd(THRESHOLDS.minLiquidityUsd)} in tracked pools`, [liqF]);
  if (liq && vol !== null && liqF) {
    const ratio = vol / liq;
    const volF = sh.get("24h DEX volume")!;
    const r = sh.add({ topic: "market", label: "24h volume / liquidity", value: `${ratio.toFixed(2)}x`, raw: ratio, sources: [s], note: "computed" });
    if (ratio > THRESHOLDS.volumeToLiquidity) sh.flag("amber", `Volume is over ${THRESHOLDS.volumeToLiquidity}x liquidity: heavy turnover or wash trading`, [volF, liqF, r]);
  }
}

export async function stepHistory(ctx: Ctx, t: Token) {
  const sh = ctx.sheet;
  if (!t.coinId) return sh.gap("Price history: token is not listed as a CoinGecko coin, only on-chain");
  const g = await once(ctx, `coin:${t.coinId}`, () => ctx.cg.coin(t.coinId!));
  const m = g.body?.market_data ?? {};
  const s = src(ctx, g);
  const rank = num(g.body?.market_cap_rank ?? m.market_cap_rank);
  if (rank !== null) sh.add({ topic: "history", label: "Market cap rank", value: `#${rank}`, raw: rank, sources: [s] });
  for (const [k, label] of [
    ["price_change_percentage_7d", "7d price change"],
    ["price_change_percentage_30d", "30d price change"],
    ["price_change_percentage_1y", "1y price change"],
  ] as const) {
    const v = num(m[k]);
    if (v !== null) sh.add({ topic: "history", label, value: signedPct(v), raw: v, sources: [s] });
  }
  const ath = num(m.ath?.usd);
  if (ath !== null) {
    const date = String(m.ath_date?.usd ?? "").slice(0, 10);
    sh.add({ topic: "history", label: "All-time high", value: `${usd(ath)}${date ? ` (${date})` : ""}`, raw: ath, sources: [s] });
    const off = num(m.ath_change_percentage?.usd);
    if (off !== null) sh.add({ topic: "history", label: "Distance from all-time high", value: signedPct(off), raw: off, sources: [s] });
  }
  try {
    const c = await once(ctx, `chart:${t.coinId}`, () => ctx.cg.marketChart(t.coinId!, 30));
    const cs = src(ctx, c);
    const prices: number[] = (c.body?.prices ?? []).map((p: [number, number]) => p[1]).filter((x: number) => Number.isFinite(x));
    if (prices.length >= 2) {
      sh.add({ topic: "history", label: "30d high (daily)", value: usd(Math.max(...prices)), raw: Math.max(...prices), sources: [cs] });
      sh.add({ topic: "history", label: "30d low (daily)", value: usd(Math.min(...prices)), raw: Math.min(...prices), sources: [cs] });
      const mean = prices.reduce((a, b) => a + b, 0) / prices.length;
      const sd = Math.sqrt(prices.reduce((a, b) => a + (b - mean) ** 2, 0) / prices.length);
      sh.add({ topic: "history", label: "30d price range / mean", value: pct(((Math.max(...prices) - Math.min(...prices)) / mean) * 100), raw: (Math.max(...prices) - Math.min(...prices)) / mean, sources: [cs], note: `computed from ${prices.length} daily prices; std dev ${pct((sd / mean) * 100)} of mean` });
    }
  } catch (e) {
    sh.gap(`30-day price chart: ${errMsg(e)}`);
  }
}

export async function stepLiquidity(ctx: Ctx, t: Token) {
  const sh = ctx.sheet;
  const g = await once(ctx, `pools:${t.mint}`, () => ctx.cg.onchainPools(t.mint));
  const s = src(ctx, g);
  const pools: any[] = g.body?.data ?? [];
  sh.add({ topic: "liquidity", label: "Pools listed (first page)", value: count(pools.length), raw: pools.length, sources: [s] });
  const ranked = pools
    .map((p) => ({ a: p.attributes ?? {}, dex: p.relationships?.dex?.data?.id ?? "?" }))
    .map((p) => ({ ...p, reserve: num(p.a.reserve_in_usd) ?? 0, created: p.a.pool_created_at ? new Date(p.a.pool_created_at) : null }))
    .sort((x, y) => y.reserve - x.reserve)
    .slice(0, 3);
  ranked.forEach((p, i) => {
    const age = p.created ? Math.floor((ctx.now.getTime() - p.created.getTime()) / 86_400_000) : null;
    const f = sh.add({
      topic: "liquidity",
      label: `Top pool #${i + 1}`,
      value: `${p.a.name ?? "?"} on ${p.dex}: ${usd(p.reserve)} reserve${p.created ? `, created ${p.created.toISOString().slice(0, 10)}` : ""}`,
      raw: p.reserve,
      sources: [s],
      note: p.a.address ? `pool ${p.a.address}` : undefined,
    });
    if (age !== null && age < THRESHOLDS.youngPoolDays) sh.flag("amber", `Top pool #${i + 1} is under ${THRESHOLDS.youngPoolDays} days old`, [f]);
  });
  if (ranked.length && pools.length) {
    const total = pools.reduce((a, p) => a + (num(p.attributes?.reserve_in_usd) ?? 0), 0);
    if (total > 0) {
      const share = (ranked[0]!.reserve / total) * 100;
      sh.add({ topic: "liquidity", label: "Largest pool share of listed liquidity", value: pct(share), raw: share, sources: [s], note: "computed" });
    }
  }
}

export async function stepHolders(ctx: Ctx, t: Token) {
  const sh = ctx.sheet;
  try {
    const g = await once(ctx, `info:${t.mint}`, () => ctx.cg.onchainTokenInfo(t.mint));
    const a = g.body?.data?.attributes ?? {};
    const s = src(ctx, g);
    const h = a.holders ?? {};
    const n = num(h.count);
    if (n !== null) sh.add({ topic: "holders", label: "Holder count", value: count(n), raw: n, sources: [s] });
    const d = h.distribution_percentage ?? {};
    const top10 = num(d.top_10);
    if (top10 !== null) {
      const f = sh.add({ topic: "holders", label: "Top 10 holders' share", value: pct(top10), raw: top10, sources: [s] });
      if (top10 > THRESHOLDS.top10HolderPct) sh.flag("amber", `Concentrated: top 10 holders own over ${THRESHOLDS.top10HolderPct}%`, [f]);
    }
    for (const [k, label] of [["11_20", "Holders 11-20 share"], ["21_40", "Holders 21-40 share"], ["rest", "All other holders' share"]] as const) {
      const v = num(d[k]);
      if (v !== null) sh.add({ topic: "holders", label, value: pct(v), raw: v, sources: [s] });
    }
    if (a.mint_authority) sh.add({ topic: "security", label: "Mint authority (CoinGecko)", value: String(a.mint_authority), sources: [s] });
    if (a.freeze_authority) sh.add({ topic: "security", label: "Freeze authority (CoinGecko)", value: String(a.freeze_authority), sources: [s] });
    if (a.is_honeypot) {
      const f = sh.add({ topic: "security", label: "Honeypot check (CoinGecko)", value: String(a.is_honeypot), sources: [s] });
      if (a.is_honeypot === "yes") sh.flag("red", "CoinGecko flags this token as a honeypot", [f]);
    }
    const gt = num(a.gt_score);
    if (gt !== null) sh.add({ topic: "security", label: "GeckoTerminal trust score", value: `${gt.toFixed(1)}/100`, raw: gt, sources: [s] });
    const dev = num(a.developer_holding_percentage);
    if (dev !== null) sh.add({ topic: "holders", label: "Developer wallet holding", value: pct(dev), raw: dev, sources: [s] });
    if (Array.isArray(a.categories) && a.categories.length) sh.add({ topic: "comparables", label: "On-chain categories", value: a.categories.join(", "), sources: [s] });
  } catch (e) {
    sh.gap(`Holder distribution (CoinGecko token info): ${errMsg(e)}`);
  }
}

export async function stepSecurity(ctx: Ctx, t: Token) {
  const sh = ctx.sheet;
  let supplyUi: number | null = null;
  try {
    const g = await ctx.rpc.getMint(t.mint);
    const s = src(ctx, g);
    const v = g.body?.value;
    const info = v?.data?.parsed?.info;
    if (!v || v.data?.parsed?.type !== "mint" || !info) {
      sh.gap("Mint account: the address is not an SPL token mint");
      return;
    }
    const dec = Number(info.decimals);
    supplyUi = Number(info.supply) / 10 ** dec;
    sh.add({ topic: "security", label: "On-chain supply", value: count(supplyUi), raw: supplyUi, sources: [s], note: `raw ${info.supply}, ${dec} decimals` });
    const program = v.owner === TOKEN_2022_PROGRAM ? "Token-2022" : v.owner === SPL_TOKEN_PROGRAM ? "SPL Token" : String(v.owner);
    sh.add({ topic: "security", label: "Token program", value: program, sources: [s] });
    const ma = sh.add({ topic: "security", label: "Mint authority (on-chain)", value: info.mintAuthority ? `active: ${info.mintAuthority}` : "none (supply is fixed)", sources: [s] });
    const fa = sh.add({ topic: "security", label: "Freeze authority (on-chain)", value: info.freezeAuthority ? `active: ${info.freezeAuthority}` : "none", sources: [s] });
    if (info.mintAuthority) sh.flag("red", "Mint authority is live: more tokens can be minted at any time", [ma]);
    if (info.freezeAuthority) sh.flag("red", "Freeze authority is live: holders' token accounts can be frozen", [fa]);
    const ext: any[] = info.extensions ?? [];
    for (const e of ext) {
      const kind = String(e.extension ?? "");
      if (kind === "transferFeeConfig" || kind === "permanentDelegate" || kind === "transferHook") {
        const f = sh.add({ topic: "security", label: `Token-2022 extension: ${kind}`, value: "present", sources: [s] });
        sh.flag("red", `Token-2022 ${kind} extension can take or block tokens on transfer`, [f]);
      }
    }
    // Cross-check CoinGecko's view against the chain.
    for (const [cgLabel, chainF, live] of [
      ["Mint authority (CoinGecko)", ma, !!info.mintAuthority],
      ["Freeze authority (CoinGecko)", fa, !!info.freezeAuthority],
    ] as const) {
      const cgF = sh.get(cgLabel);
      if (cgF && (cgF.value === "yes") !== live && (cgF.value === "yes" || cgF.value === "no")) {
        sh.flag("amber", `${cgLabel} disagrees with the chain; trust the on-chain read`, [cgF, chainF]);
      }
    }
  } catch (e) {
    sh.gap(`Mint account (Solana RPC getAccountInfo): ${errMsg(e)}`);
  }
  try {
    const g = await ctx.rpc.getLargestAccounts(t.mint);
    const s = src(ctx, g);
    const accts: any[] = g.body?.value ?? [];
    if (supplyUi && accts.length) {
      const top = accts.slice(0, 10).reduce((a, x) => a + (Number(x.uiAmountString ?? x.uiAmount) || 0), 0);
      const supplySrc = sh.get("On-chain supply")!;
      sh.add({
        topic: "holders",
        label: "Top 10 token accounts' share (on-chain)",
        value: pct((top / supplyUi) * 100),
        raw: (top / supplyUi) * 100,
        sources: [s, ...supplySrc.sources],
        note: "token accounts, not wallets: pools, vaults and exchanges count as accounts",
      });
    }
  } catch (e) {
    sh.gap(`Largest token accounts (Solana RPC getTokenLargestAccounts): ${errMsg(e)}`);
  }
}

const GENERIC_CATEGORIES = /ecosystem|index|portfolio|made in|holdings|alleged|binance|coinbase|launchpad|exchange-based|^gmci/i;

export async function stepComparables(ctx: Ctx, t: Token, n = 5) {
  const sh = ctx.sheet;
  if (!t.coinId) return sh.gap("Comparables: token is not listed as a CoinGecko coin, so it has no CoinGecko category");
  try {
    const g = await once(ctx, `coin:${t.coinId}`, () => ctx.cg.coin(t.coinId!));
    const names: string[] = g.body?.categories ?? [];
    const list = await once(ctx, "cats", () => ctx.cg.categoriesList());
    const all: { category_id: string; name: string }[] = list.body ?? [];
    const pick = names.map((nm) => all.find((c) => c.name === nm)).find((c) => c && !GENERIC_CATEGORIES.test(c.name));
    if (!pick) return sh.gap(`Comparables: no specific CoinGecko category among ${names.join(", ") || "none"}`);
    const m = await once(ctx, `mk:${pick.category_id}`, () => ctx.cg.categoryMarkets(pick.category_id, n + 1));
    const s = src(ctx, m);
    sh.add({ topic: "comparables", label: "Comparison category", value: pick.name, sources: [src(ctx, list), s] });
    const rows: any[] = (m.body ?? []).filter((c: any) => c.id !== t.coinId).slice(0, n);
    for (const c of rows) {
      const mc = num(c.market_cap);
      const vol = num(c.total_volume);
      const ch = num(c.price_change_percentage_24h);
      sh.add({
        topic: "comparables",
        label: `Peer: ${c.name} (${String(c.symbol).toUpperCase()})`,
        value: [mc !== null ? `market cap ${usd(mc)}` : null, vol !== null ? `24h volume ${usd(vol)}` : null, ch !== null ? `24h ${signedPct(ch)}` : null].filter(Boolean).join(", "),
        raw: mc ?? undefined,
        sources: [s],
      });
    }
  } catch (e) {
    sh.gap(`Comparables: ${errMsg(e)}`);
  }
}

/** Gather everything, step by step. A failing step becomes a gap in the memo, never a guess. */
export async function collectAll(ctx: Ctx, input: string): Promise<Token> {
  const t = await resolveToken(ctx, input);
  const steps: [string, (c: Ctx, t: Token) => Promise<unknown>][] = [
    ["identity", stepIdentity],
    ["market", stepMarket],
    ["history", stepHistory],
    ["liquidity", stepLiquidity],
    ["holders", stepHolders],
    ["security", stepSecurity],
    ["comparables", stepComparables],
  ];
  for (const [name, fn] of steps) {
    try {
      await fn(ctx, t);
    } catch (e) {
      ctx.sheet.gap(`${name}: ${errMsg(e)}`);
    }
  }
  return t;
}

export type { Fact };
