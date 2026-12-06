import { describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { runDdAgent } from "../src/agent.js";
import { replayCtx } from "./helpers.js";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const step = (content: unknown[], finish: "tool-calls" | "stop") => ({ content, finishReason: { unified: finish, raw: undefined }, usage, warnings: [] });
const call = (id: string, toolName: string, input: unknown) => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) });

function model(finalText: string) {
  return new MockLanguageModelV4({
    doGenerate: [
      step([call("c1", "resolveToken", { query: "JUP" })], "tool-calls"),
      step([call("c2", "marketData", {}), call("c3", "holders", {})], "tool-calls"),
      step([{ type: "text", text: finalText }], "stop"),
    ] as never,
  });
}

describe("due-diligence agent (mock model, recorded data)", () => {
  it("keeps a memo whose numbers are all tool facts, and appends the cited sources", async () => {
    const ctx = replayCtx("fixtures/jup");
    const m = model("VERDICT: no red flags; top 10 holders own 64.64% [F12].\nMARKET: price $0.2187 [F5].");
    const out = await runDdAgent({ model: m, ctx, query: "JUP" });
    expect(ctx.sheet.get("Price (USD)")!.id).toBe("F5");
    expect(ctx.sheet.get("Top 10 holders' share")!.id).toBe("F12");
    expect(out.grounded).toBe(true);
    expect(out.usedFallback).toBe(false);
    expect(out.text).toContain("[F5] Price (USD): $0.2187 <- S1");
    expect(out.text).toContain("[S1] CoinGecko on-chain API (GeckoTerminal)");
    expect(out.text).toContain("Data provided by CoinGecko");
    expect(out.steps).toBe(3);
    const tools = (m.doGenerateCalls[0] as { tools?: { name: string }[] }).tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual(["comparables", "holderTrend", "holders", "marketData", "onchainSecurity", "poolFlow", "pools", "priceHistory", "resolveToken", "topHolders"]);
  });

  it("rejects a memo with an invented number and prints the template memo instead", async () => {
    const ctx = replayCtx("fixtures/jup");
    const out = await runDdAgent({ model: model("VERDICT: JUP will hit $5 by March [F5]."), ctx, query: "JUP" });
    expect(out.usedFallback).toBe(true);
    expect(out.ungrounded).toContain("5");
    expect(out.text).toContain("model memo rejected");
    expect(out.text).toContain("DUE-DILIGENCE MEMO: Jupiter (JUP)");
  });
});
