# Solana Token DD Agent

Give it a ticker or a Solana mint address. It writes a short due-diligence memo (market, price history, liquidity and pools, holder concentration, mint and freeze authority, same-category peers) in which **every figure is cited** to the CoinGecko API endpoint or Solana RPC call that returned it.

Built for **Long Tail: AI Agents with CoinGecko Data** (CoinGecko API x Superteam, 1-15 December 2026). New project, started 3 December 2026.

```
$ npx tsx src/cli/dd.ts JUP
DUE-DILIGENCE MEMO: Jupiter (JUP)
VERDICT: no red flags, 1 caution(s).
FLAGS
  AMBER Concentrated: top 10 holders own over 50% [S5]
MARKET
  Price (USD): $0.2187 [S1]
  Liquidity in tracked pools: $3.28M [S1]
...
SECURITY
  Mint authority (on-chain): none (supply is fixed) [S6]
...
SOURCES
[S1] CoinGecko on-chain API: GET /onchain/networks/solana/tokens/{address}
[S6] Solana RPC: getAccountInfo(JUPy...vCN)  slot 476997489
```
(figures from a live run on 2026-12-03; yours will differ)

## Why

Token research agents tend to make numbers up. This one cannot ship a number it did not fetch:

1. **Facts, not prose, come first.** Every tool call adds *facts* to a fact sheet, and every fact must carry a source (endpoint URL or RPC call + slot). A fact without a source is a runtime error.
2. **The LLM only restates facts.** The model (Vercel AI SDK, `generateText` with tools) writes the memo citing fact ids like `[F5]`.
3. **Then it is checked.** Every number in the model's text must appear in a fetched fact. If any does not, the memo is rejected and the deterministic template memo (built from the same facts) is printed instead, with the offending numbers listed.
4. **Gaps are stated.** If an endpoint fails or rate-limits, the memo says what could not be checked. It never fills the gap.
5. **The chain beats the aggregator.** Mint and freeze authority are read straight from the mint account and cross-checked against CoinGecko's token info. A disagreement is flagged.

## Try it without a terminal

Open this repo in a browser → **Actions** → **Run demo** → **Run workflow**. The JUP due-diligence memo appears on the run's summary page. No install, no API key: the run replays the recorded responses in `fixtures/jup`.

## Setup

Node 20.19+.

```bash
npm install
cp .env.example .env     # optional: every key is optional
npx tsx src/cli/dd.ts JUP                                          # by ticker
npx tsx src/cli/dd.ts DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263   # by mint (BONK)
npx tsx src/cli/dd.ts JUP --offline    # replays recorded responses, no network, no keys
npm test
```

| Variable | Default | Effect |
| --- | --- | --- |
| `COINGECKO_API_KEY` | none | Without it, the keyless public CoinGecko API (and CoinGecko's public GeckoTerminal API for on-chain data) is used: about 5 calls a minute. |
| `COINGECKO_PLAN` | `pro` when a key is set | `pro` → `pro-api.coingecko.com` + `x-cg-pro-api-key` (Analyst/Lite/Pro, incl. the hackathon key). `demo` → `api.coingecko.com` + `x-cg-demo-api-key`. |
| `SOLANA_RPC_URL` | public mainnet RPC | The public RPC often rate-limits `getTokenLargestAccounts`; a provider URL gives full holder reads. A custom URL is never printed in citations. |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | none / `gpt-5-mini` | With a key, the AI SDK agent writes the memo. Without one, the template memo is printed. |

Flags: `--offline` (replay `fixtures/<query>`), `--record <dir>` (live run that saves every response, never headers or keys), `--template` (skip the LLM), `--json` (also print the fact sheet).

## How CoinGecko API is used

| Endpoint | Used for |
| --- | --- |
| `GET /search` | Ticker → CoinGecko coin candidates (ranked by market cap) |
| `GET /coins/{id}` | Solana contract address (`platforms.solana`), rank, 7d/30d/1y change, all-time high, categories |
| `GET /coins/{id}/market_chart` | 30 days of daily prices → 30d high, low, range |
| `GET /coins/categories/list` + `GET /coins/markets?category=` | Peers in the token's most specific category |
| `GET /onchain/networks/solana/tokens/{address}` | Price, market cap, FDV, 24h DEX volume, liquidity in tracked pools |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Top pools by reserve, DEX, pool age |
| `GET /onchain/networks/solana/tokens/{address}/info` | Holder count and distribution (top 10 / 11-20 / 21-40), authorities as CoinGecko reports them, honeypot check, trust score |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | Named top holders (address, amount, share) — **Analyst plan or above**; the keyless API answers 401, recorded as a gap. Each holder is then classified on-chain (see below): pool vaults are labelled and excluded from the wallet-only top-5 share, and the concentration flag only fires on wallets |
| `GET /onchain/networks/solana/tokens/{address}/holders_chart?days=30` | Holder count trend, 30 daily points — **Analyst plan or above**; same 401-as-gap behaviour |
| `GET /onchain/networks/solana/pools/{pool_address}/ohlcv/day?aggregate=1&limit=14` | 14 daily candles for the top pool (GeckoTerminal returns newest-first; the agent sorts oldest-first before comparing closes) |
| `GET /onchain/networks/solana/pools/{pool_address}/trades` | Last 300 trades in 24h for the top pool: buy/sell counts and volumes, largest trade |

Flags derived from this data: top-10 holders over 50%, liquidity under $100,000, 24h volume over 5x liquidity, a top pool under 30 days old, honeypot. Thresholds live in `src/config.ts`.

## How Solana is used

The agent reads the chain directly over Solana JSON-RPC, so the security section does not depend on any aggregator:

- `getAccountInfo(mint, jsonParsed)`: supply and decimals, **mint authority**, **freeze authority**, token program (SPL Token or Token-2022) and Token-2022 extensions. A live mint or freeze authority, or a `transferFeeConfig` / `permanentDelegate` / `transferHook` extension, is a red flag.
- `getTokenLargestAccounts(mint)`: share of supply in the 10 largest token accounts, as an on-chain cross-check of CoinGecko's holder distribution.
- CoinGecko's reported authorities are compared with the chain; disagreements are flagged and the chain wins.
- Every RPC citation includes the slot it was read at and a Solscan link.

## Architecture

```
src/cli/dd.ts        CLI: live / --offline / --record
src/agent.ts         Vercel AI SDK agent + grounding gate + fallback
src/tools.ts         AI SDK tools: resolveToken, marketData, priceHistory, pools, holders, topHolders, holderTrend, poolFlow, onchainSecurity, comparables
src/collect.ts       the research steps; each adds facts, flags and gaps
src/sources.ts       CoinGecko client and Solana RPC client (key only in headers)
src/facts.ts         FactSheet: facts must cite sources
src/grounding.ts     numbers in model text must match fetched facts
src/memo.ts          deterministic memo + sources list + attribution
src/http.ts          live / recording / replay fetchers
fixtures/            recorded live responses (JUP, BONK) for offline tests
```

## Screenshots

Offline demo run for JUP (`npx tsx src/cli/dd.ts JUP --offline --template`), recorded with the hackathon Analyst key:

![Due-diligence memo overview](docs/screenshots/memo-overview.png)

![Holder concentration: top-5 wallets vs pool vaults](docs/screenshots/holder-concentration.png)

![Sources and verification section](docs/screenshots/sources-and-verification.png)

## Submission checklist (Superteam Earn, by 15 Dec 2026 23:59 UTC)

- [ ] Public GitHub repo with this README, `.env.example`, LICENSE
- [x] Live run with the hackathon Analyst key (`COINGECKO_PLAN=pro`) recorded
- [ ] Demo video, 3 minutes max (YouTube/Loom/X), viewable by link
- [x] 2-4 screenshots/GIFs in this README
- [ ] Superteam Earn submission: repo link, demo link, how CoinGecko API is used, how Solana is used
- [ ] No keys committed (`npm run check-secrets`)

## Attribution

Data provided by [CoinGecko](https://www.coingecko.com/en/api). Every memo ends with this line and lists each CoinGecko endpoint it used. On-chain reads come from Solana mainnet RPC.

Not investment advice.

## License

MIT
