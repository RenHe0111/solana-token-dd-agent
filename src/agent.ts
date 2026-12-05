import { generateText, stepCountIs, type LanguageModel } from "ai";
import type { Ctx, Token } from "./collect.js";
import { checkGrounding } from "./grounding.js";
import { ATTRIBUTION, DISCLAIMER, renderSources, templateMemo } from "./memo.js";
import { createDdTools } from "./tools.js";

export const SYSTEM_PROMPT = `You are a careful token due-diligence analyst for Solana tokens.
You have tools that read CoinGecko API data and the Solana chain. Each returns facts with ids (F1, F2...).
Process:
1. Call resolveToken with the user's ticker or mint address.
2. Call marketData, priceHistory, pools, holders, then onchainSecurity, then comparables. Each tool once.
Rules, no exceptions:
- Every number you write must be copied from a tool fact, and must be followed by that fact's id in brackets, e.g. "price $0.2169 [F5]".
- Never compute, round, estimate or recall a number yourself. If a figure is missing, say it is not available.
- If a tool returns ok:false, say what could not be checked. Do not fill the gap.
- Prefer the on-chain read when CoinGecko and the chain disagree, and say that they disagree.
Write plain text, under 300 words, in this shape:
VERDICT: one or two sentences, red flags first.
MARKET: / LIQUIDITY: / HOLDERS: / SECURITY: / COMPARABLES: one to three lines each.
WHAT TO CHECK NEXT: one or two lines.
Do not add a sources list; it is appended automatically.`;

export interface DdAgentResult {
  text: string;
  grounded: boolean;
  ungrounded: string[];
  usedFallback: boolean;
  steps: number;
}

function tokenFromSheet(ctx: Ctx): Token | null {
  const v = (l: string) => ctx.sheet.get(l)?.value;
  const mint = v("Mint address");
  if (!mint) return null;
  return { input: mint, mint, coinId: v("CoinGecko coin id") ?? null, name: v("Name") ?? "?", symbol: v("Symbol") ?? "?" };
}

/**
 * The LLM writes the memo from tool facts only. Its text is then checked: if any
 * number in it is not a fetched fact, the memo is rejected and the deterministic
 * template memo (built from the same facts) is printed instead.
 */
export async function runDdAgent(opts: { model: LanguageModel; ctx: Ctx; query: string; maxSteps?: number }): Promise<DdAgentResult> {
  const { ctx } = opts;
  const result = await generateText({
    model: opts.model,
    system: SYSTEM_PROMPT,
    prompt: `Write a due-diligence memo for: ${opts.query}`,
    tools: createDdTools(ctx),
    stopWhen: stepCountIs(opts.maxSteps ?? 10),
  });
  const token = tokenFromSheet(ctx);
  const g = checkGrounding(result.text, ctx.sheet);
  if (!token) {
    return { text: `Could not resolve "${opts.query}".\n${result.text}`, grounded: g.ok, ungrounded: g.ungrounded, usedFallback: false, steps: result.steps.length };
  }
  if (!g.ok || !result.text.trim()) {
    return {
      text: `[model memo rejected: numbers not found in fetched data: ${g.ungrounded.join(", ") || "(empty memo)"}]\n\n${templateMemo(token, ctx.sheet)}`,
      grounded: false,
      ungrounded: g.ungrounded,
      usedFallback: true,
      steps: result.steps.length,
    };
  }
  const cited = new Set<string>();
  for (const m of result.text.matchAll(/\[F(\d+)\]/g)) {
    const f = ctx.sheet.facts.find((x) => x.id === `F${m[1]}`);
    f?.sources.forEach((s) => cited.add(s));
  }
  const factIndex = ctx.sheet.facts
    .filter((f) => result.text.includes(`[${f.id}]`))
    .map((f) => `[${f.id}] ${f.label}: ${f.value} <- ${f.sources.join(", ")}`)
    .join("\n");
  const text = [
    `DUE-DILIGENCE MEMO: ${token.name} (${token.symbol})`,
    `Mint ${token.mint}`,
    "",
    result.text.trim(),
    "",
    "FACTS CITED",
    factIndex,
    "",
    "SOURCES",
    renderSources(ctx.sheet, cited),
    "",
    ATTRIBUTION,
    DISCLAIMER,
  ].join("\n");
  return { text, grounded: true, ungrounded: [], usedFallback: false, steps: result.steps.length };
}
