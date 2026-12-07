import { THRESHOLDS, KNOWN_PROGRAMS, SPL_TOKEN_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM } from "./config.js";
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

/* ------------------------------------------- Dec 6: Analyst-plan data */

const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** top_holders answers in more than one shape across API versions; take whichever is present. */
export function normalizeTopHolders(body: any): { address: string; label: string | null; amount: number | null; share: number | null; valueUsd: number | null }[] {
  const d = body?.data;
  const raw: any[] = Array.isArray(d?.attributes?.holders) ? d.attributes.holders : Array.isArray(d) ? d : [];
  return raw
    .map((h: any) => {
      const a = h?.attributes ?? h ?? {};
      return {
        address: String(a.address ?? a.wallet_address ?? a.holder_address ?? ""),
        label: typeof a.label === "string" && a.label ? a.label : null,
        amount: num(a.amount ?? a.balance ?? a.amount_owned),
        share: num(a.percentage ?? a.percentage_of_total_supply ?? a.share),
        valueUsd: num(a.value ?? a.value_in_usd ?? a.usd_value),
      };
    })
    .filter((h) => h.address)
    .sort((x, y) => (y.share ?? 0) - (x.share ?? 0));
}

export type HolderKind = "wallet" | "vault" | "unknown";

export interface ClassifiedHolder {
  address: string;
  kind: HolderKind;
  /** Token-account authority, when the holder address is a token account. */
  owner: string | null;
  /** Name of a known program behind a vault, when identified (label only). */
  program: string | null;
}

export interface HolderClassification {
  kinds: Map<string, ClassifiedHolder>;
  /** Sources of the RPC reads, for citing the wallet-only figures. */
  sources: string[];
}

/**
 * Tell pool vaults apart from real wallets among named top holders.
 *
 * CoinGecko's top-holder addresses are usually token accounts, but they can also be
 * owner addresses directly (JUP's top holders are plain wallets). Two RPC reads:
 *  1. the holder addresses themselves: a token account reveals its authority
 *     (parsed.info.owner); a plain account is judged on its own owner/executable.
 *  2. the authorities: an authority that is itself a program (executable), or an
 *     account owned by any program other than the System Program (i.e. a PDA), is
 *     a vault — pool vaults, lock escrows and multisigs all live behind a program.
 * A plain wallet is a system-owned account. Anything unreadable is "unknown".
 * The known-program names are labels only; the decision never uses them.
 */
export async function classifyHolders(ctx: Ctx, addresses: string[]): Promise<HolderClassification> {
  const kinds = new Map<string, ClassifiedHolder>();
  const sources: string[] = [];
  if (!addresses.length) return { kinds, sources };
  const classifyAccount = (address: string, acct: any): { kind: HolderKind; program: string | null } => {
    if (!acct || typeof acct.owner !== "string") return { kind: "unknown", program: null };
    if (acct.executable === true) return { kind: "vault", program: KNOWN_PROGRAMS[address] ?? null };
    if (acct.owner === SYSTEM_PROGRAM) return { kind: "wallet", program: null };
    return { kind: "vault", program: KNOWN_PROGRAMS[acct.owner] ?? null };
  };
  const g = await ctx.rpc.getMultipleAccounts(addresses, `${addresses.length} holder accounts`);
  sources.push(src(ctx, g));
  const infos: any[] = g.body?.value ?? [];
  const owners: string[] = [];
  const pending: { address: string; owner: string | null; direct: any }[] = [];
  addresses.forEach((address, i) => {
    const acct = infos[i];
    const parsed = acct?.data?.parsed;
    if (parsed?.type === "account" && typeof parsed.info?.owner === "string") {
      owners.push(parsed.info.owner);
      pending.push({ address, owner: parsed.info.owner, direct: null });
    } else if (acct) {
      pending.push({ address, owner: null, direct: acct });
    } else {
      kinds.set(address, { address, kind: "unknown", owner: null, program: null });
    }
  });
  const ownerClass = new Map<string, { kind: HolderKind; program: string | null }>();
  const uniqueOwners = [...new Set(owners)];
  if (uniqueOwners.length) {
    const og = await ctx.rpc.getMultipleAccounts(uniqueOwners, `${uniqueOwners.length} owner accounts`);
    sources.push(src(ctx, og));
    const oinfos: any[] = og.body?.value ?? [];
    uniqueOwners.forEach((owner, i) => ownerClass.set(owner, classifyAccount(owner, oinfos[i])));
  }
  for (const p of pending) {
    if (p.owner !== null) {
      const c = ownerClass.get(p.owner) ?? { kind: "unknown", program: null };
      kinds.set(p.address, { address: p.address, kind: c.kind, owner: p.owner, program: c.program });
    } else {
      const c = classifyAccount(p.address, p.direct);
      kinds.set(p.address, { address: p.address, kind: c.kind, owner: null, program: c.program });
    }
  }
  return { kinds, sources };
}

export async function stepTopHolders(ctx: Ctx, t: Token) {
  const sh = ctx.sheet;
  try {
    const g = await once(ctx, `top:${t.mint}`, () => ctx.cg.onchainTopHolders(t.mint, 10));
    const s = src(ctx, g);
    const holders = normalizeTopHolders(g.body);
    if (!holders.length) return sh.gap("Named top holders: endpoint returned no holders");
    // Separate pool vaults from real wallets, so a vault's share is not read as a whale's.
    let kinds = new Map<string, ClassifiedHolder>();
    let rpcSources: string[] = [];
    try {
      const c = await classifyHolders(ctx, holders.slice(0, 10).map((h) => h.address));
      kinds = c.kinds;
      rpcSources = c.sources;
    } catch (e) {
      sh.gap(`Holder classification (Solana RPC getMultipleAccounts): ${errMsg(e)} — vaults not separated, raw shares only`);
    }
    const kindTag = (h: (typeof holders)[number]) => {
      const k = kinds.get(h.address);
      if (!k || k.kind === "unknown") return "";
      return k.kind === "vault" ? ` (vault${k.program ? ` — ${k.program}` : ""})` : " (wallet)";
    };
    const topFacts: Fact[] = [];
    for (const [i, h] of holders.slice(0, 5).entries()) {
      const parts = [h.share !== null ? pct(h.share) : null, h.amount !== null ? `${count(h.amount)} tokens` : null, h.valueUsd !== null ? usd(h.valueUsd) : null].filter(Boolean);
      const f = sh.add({ topic: "holders", label: `Top holder #${i + 1}`, value: `${shortAddr(h.address)}${h.label ? ` (${h.label})` : ""}${kindTag(h)}: ${parts.join(", ") || "share not reported"}`, raw: h.share ?? undefined, sources: [s], note: h.address });
      topFacts.push(f);
    }
    const top5 = holders.slice(0, 5).reduce((a, h) => a + (h.share ?? 0), 0);
    if (holders.slice(0, 5).every((h) => h.share !== null))
      sh.add({ topic: "holders", label: "Top 5 named holders' combined share", value: pct(top5), raw: top5, sources: [s], note: "computed from named top holders" });
    // Wallet-only view: vaults excluded, and the concentration flag only fires on wallets.
    const wallets = holders.filter((h) => kinds.get(h.address)?.kind === "wallet");
    if (rpcSources.length && wallets.length) {
      const topWallets = wallets.slice(0, 5);
      if (topWallets.every((h) => h.share !== null)) {
        const wsum = topWallets.reduce((a, h) => a + (h.share ?? 0), 0);
        const vaults = holders.filter((h) => kinds.get(h.address)?.kind === "vault").length;
        sh.add({
          topic: "holders",
          label: "Top 5 wallets (excluding pool vaults) combined share",
          value: pct(wsum),
          raw: wsum,
          sources: [s, ...rpcSources],
          note: `computed from the ${topWallets.length} largest wallet holder(s) among the top 10; ${vaults} vault(s) excluded`,
        });
      }
      const biggest = wallets.find((h) => h.share !== null && h.share > THRESHOLDS.topHolderPct);
      if (biggest) {
        const f = topFacts[holders.slice(0, 5).indexOf(biggest)] ?? topFacts[0]!;
        sh.flag("amber", `Largest single wallet holds over ${THRESHOLDS.topHolderPct}%`, [f]);
      }
    } else if (!rpcSources.length) {
      // Classification unavailable: keep the old raw-holder flag rather than saying nothing.
      const first = holders[0]!;
      if (first.share !== null && first.share > THRESHOLDS.topHolderPct)
        sh.flag("amber", `Largest single holder owns over ${THRESHOLDS.topHolderPct}%`, [topFacts[0]!]);
    }
  } catch (e) {
    sh.gap(`Named top holders (CoinGecko top_holders, Analyst plan): ${errMsg(e)}`);
  }
}

export async function stepHolderTrend(ctx: Ctx, t: Token) {
  const sh = ctx.sheet;
  try {
    const g = await once(ctx, `hc:${t.mint}`, () => ctx.cg.onchainHoldersChart(t.mint, 30));
    const s = src(ctx, g);
    // The API answers [timestamp, count] pairs; timestamps are ISO strings in the
    // live response (the docs example uses them), numbers in some fixtures.
    const toMs = (v: unknown): number | null => {
      if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
      if (typeof v === "string") {
        const ms = Date.parse(v);
        return Number.isFinite(ms) ? ms : null;
      }
      return null;
    };
    const list: [number, number][] = (g.body?.data?.attributes?.token_holders_list ?? [])
      .map((p: any) => (Array.isArray(p) ? [toMs(p[0]), num(p[1])] : [null, null]))
      .filter((p: any): p is [number, number] => p[0] !== null && p[1] !== null);
    if (list.length < 2) return sh.gap("Holder trend: holders_chart returned fewer than 2 points");
    const [first, last] = [list[0]!, list[list.length - 1]!];
    const f0 = sh.add({ topic: "holders", label: "Holder count, 30d ago (chart)", value: count(first[1]), raw: first[1], sources: [s], note: `chart point ${new Date(first[0]).toISOString().slice(0, 10)}` });
    const f1 = sh.add({ topic: "holders", label: "Holder count, latest (chart)", value: count(last[1]), raw: last[1], sources: [s], note: `chart point ${new Date(last[0]).toISOString().slice(0, 10)}` });
    if (first[1] > 0) {
      const change = ((last[1] - first[1]) / first[1]) * 100;
      const f = sh.add({ topic: "holders", label: "30d holder change", value: signedPct(change), raw: change, sources: [s], note: `computed from ${list.length} chart points` });
      if (change < -THRESHOLDS.holderDropPct) sh.flag("amber", `Holder count fell over ${THRESHOLDS.holderDropPct}% in 30 days`, [f0, f1, f]);
    }
  } catch (e) {
    sh.gap(`Holder trend (CoinGecko holders_chart, Analyst plan): ${errMsg(e)}`);
  }
}

/** Largest-reserve pool for the token, from the already-cached pools call. */
async function topPoolAddress(ctx: Ctx, t: Token): Promise<{ address: string; name: string } | null> {
  const g = await once(ctx, `pools:${t.mint}`, () => ctx.cg.onchainPools(t.mint));
  const pools: any[] = g.body?.data ?? [];
  const ranked = pools
    .map((p) => ({ address: String(p.attributes?.address ?? ""), name: String(p.attributes?.name ?? "?"), reserve: num(p.attributes?.reserve_in_usd) ?? 0 }))
    .filter((p) => p.address)
    .sort((x, y) => y.reserve - x.reserve);
  return ranked[0] ?? null;
}

const sig = (n: number) => {
  if (!Number.isFinite(n)) return "?";
  const s = Number(n.toPrecision(6)).toString();
  return s;
};

export async function stepPoolFlow(ctx: Ctx, t: Token) {
  const sh = ctx.sheet;
  let pool: { address: string; name: string } | null = null;
  try {
    pool = await topPoolAddress(ctx, t);
  } catch (e) {
    return sh.gap(`Top-pool flow: could not list pools: ${errMsg(e)}`);
  }
  if (!pool) return sh.gap("Top-pool flow: no pool with an address listed for this token");
  try {
    const g = await once(ctx, `ohlcv:${pool.address}`, () => ctx.cg.onchainPoolOhlcv(pool.address, 14));
    const s = src(ctx, g);
    const candles: number[][] = (g.body?.data?.attributes?.ohlcv_list ?? []).filter((c: any) => Array.isArray(c) && c.length >= 6 && c.every((x: any) => Number.isFinite(x)));
    if (candles.length >= 2) {
      // GeckoTerminal returns candles newest-first; sort oldest-first before comparing closes.
      const sorted = [...candles].sort((a, b) => a[0]! - b[0]!);
      const closes = sorted.map((c) => c[4]!);
      const highs = sorted.map((c) => c[2]!);
      const lows = sorted.map((c) => c[3]!);
      sh.add({ topic: "liquidity", label: "Top pool 14d high (pool price)", value: sig(Math.max(...highs)), raw: Math.max(...highs), sources: [s], note: `${pool.name}, ${candles.length} daily candles` });
      sh.add({ topic: "liquidity", label: "Top pool 14d low (pool price)", value: sig(Math.min(...lows)), raw: Math.min(...lows), sources: [s], note: `${pool.name}, ${candles.length} daily candles` });
      const change = ((closes[closes.length - 1]! - closes[0]!) / closes[0]!) * 100;
      sh.add({ topic: "liquidity", label: "Top pool 14d price change", value: signedPct(change), raw: change, sources: [s], note: `first close ${sig(closes[0]!)} to last close ${sig(closes[closes.length - 1]!)}` });
    } else {
      sh.gap("Top-pool OHLCV: fewer than 2 daily candles returned");
    }
  } catch (e) {
    sh.gap(`Top-pool OHLCV (CoinGecko pool ohlcv): ${errMsg(e)}`);
  }
  try {
    const g = await once(ctx, `trades:${pool.address}`, () => ctx.cg.onchainPoolTrades(pool.address));
    const s = src(ctx, g);
    const trades: any[] = (g.body?.data ?? []).map((d: any) => d?.attributes ?? d ?? {});
    if (!trades.length) return sh.gap("Top-pool trades: no trades returned for the last 24h");
    let buys = 0;
    let sells = 0;
    let buyVol = 0;
    let sellVol = 0;
    let largest: { vol: number; kind: string; tx: string } | null = null;
    for (const tr of trades) {
      const vol = num(tr.volume_in_usd) ?? 0;
      if (tr.kind === "buy") {
        buys++;
        buyVol += vol;
      } else if (tr.kind === "sell") {
        sells++;
        sellVol += vol;
      }
      if (vol > 0 && (!largest || vol > largest.vol)) largest = { vol, kind: String(tr.kind ?? "?"), tx: String(tr.tx_hash ?? "") };
    }
    sh.add({ topic: "liquidity", label: "Top pool trades (last 24h)", value: `${count(trades.length)} trades: ${count(buys)} buys, ${count(sells)} sells`, raw: trades.length, sources: [s], note: `${pool.name}; endpoint returns at most the last 300 trades` });
    const ratioF = sh.add({ topic: "liquidity", label: "Buy vs sell volume (24h)", value: `${usd(buyVol)} buys vs ${usd(sellVol)} sells`, raw: buyVol > 0 ? sellVol / buyVol : sellVol > 0 ? Infinity : 0, sources: [s], note: "computed from returned trades" });
    if (buyVol > 0 && sellVol / buyVol > THRESHOLDS.sellBuyRatio)
      sh.flag("amber", `Selling dominates recent flow in the top pool: sell volume over ${THRESHOLDS.sellBuyRatio}x buy volume`, [ratioF]);
    if (largest) sh.add({ topic: "liquidity", label: "Largest single trade (24h)", value: `${usd(largest.vol)} ${largest.kind}${largest.tx ? ` (tx ${shortAddr(largest.tx)})` : ""}`, raw: largest.vol, sources: [s] });
  } catch (e) {
    sh.gap(`Top-pool trades (CoinGecko pool trades): ${errMsg(e)}`);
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
    ["topHolders", stepTopHolders],
    ["holderTrend", stepHolderTrend],
    ["poolFlow", stepPoolFlow],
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
