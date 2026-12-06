# PLAN — CoinGecko Long Tail, AI Agents track

Rules: https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/
Cash prizes this track: 1st $3,000 / 2nd $2,000 / 3rd $1,250 USDC (4th-5th: API plan only). Results 22 Dec 2026.
Judging: usefulness, CoinGecko data at work, execution (runs from README), Solana integration, design + 3-minute demo.

## Done (2026-12-03, scaffold)
- Fact-sheet pipeline: CoinGecko coins + on-chain endpoints, Solana RPC mint account + largest accounts, flags, gaps
- Vercel AI SDK agent (10 tools) with a numeric grounding gate and template fallback
- CLI `npx tsx src/cli/dd.ts <mint|ticker>` live / `--offline` / `--record`
- Recorded live fixtures (JUP by ticker, BONK by mint), 21 tests, typecheck clean
- README with CoinGecko / Solana sections, attribution, .env.example, MIT LICENSE

## Blocked on the user
1. Register on Superteam Earn (own account; payout wallet must be one whose key **he** controls, not the make.fun wallet).
2. Claim the complimentary Analyst key: https://tally.so/r/4arjxO — by **2026-12-12 23:59 UTC** (Beijing Sun 12-13 07:59). The form asks for email, name, Superteam Earn profile link, country (GitHub/X optional). Do it early: the build should be tested on the key well before the deadline.
3. Later: his yes to create the public GitHub repo, and final submission on Superteam Earn.

## Remaining build steps (target dates, Beijing time)
- By Sun 12-06: once the key arrives, put it in `.env` (`COINGECKO_PLAN=pro`), re-record fixtures with the key path, add paid-plan data (verify each endpoint and plan in docs.coingecko.com first):
  - `/onchain/networks/solana/tokens/{address}/top_holders` (named top holders instead of only percentages)
  - `/onchain/networks/solana/tokens/{address}/holders_chart` (holder trend)
  - `/onchain/networks/solana/pools/{pool}/trades` or OHLCV for the top pool (recent flow)
  - Coin Insights for "why did it move" context, if exposed on the key
  - **Verified 2026-12-06 (Analyst key, JUP):** top_holders 200 — named holders with amount/percentage/value as strings, top-5 combined 57.06%, single-holder >20% flag fires; holders_chart 200 — timestamps are ISO strings (docs example agrees), parser fixed to accept ISO or epoch (was epoch-only, would have printed 'Invalid Date'), 829,622 → 825,107 (-0.54%, 26 points); regression test pins both live shapes, 22/22 pass. Solana RPC: getAccountInfo reads fine; getTokenLargestAccounts 429s on the public RPC (known, recorded as a gap). Fixtures still public-only; re-recording needs the user's decision.
- By Tue 12-08: better holders read (largest accounts → owner wallets via `getMultipleAccounts`, label pool vaults so they are not counted as whales); Solana wallet-connect or Blink output if time allows (judges score Solana integration).
- By Thu 12-10: a small web page or Telegram/Discord output so judges can try it without a terminal; screenshots for README.
- By Sat 12-12: real LLM runs (needs an OPENAI_API_KEY decision; template mode works without it), grounding-gate stats on 10+ tokens incl. a known rug.
- By Mon 12-14: 3-minute demo video (YouTube/Loom), final README, secret scan, public repo (with his yes).
- Hard deadline: submit on Superteam Earn by **2026-12-15 23:59 UTC** (Beijing Wed 12-16 07:59). Aim to submit by Mon 12-14.

## Known limits
- Keyless CoinGecko is about 5 calls/minute; one memo uses ~8 calls. Fine for testing, not for demos.
- Public Solana RPC rate-limits `getTokenLargestAccounts`; the memo reports it as a gap. Use `SOLANA_RPC_URL` for a provider.
- Rules: no API keys committed; leaked keys or fabricated results disqualify. Not a template reskin: Builder Kit recipes must not be copied.
