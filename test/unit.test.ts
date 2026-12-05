import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { coinGeckoConfig } from "../src/config.js";
import { FactSheet, pct, signedPct, usd } from "../src/facts.js";
import { checkGrounding } from "../src/grounding.js";
import { fixtureName, recordingFetcher, replayFetcher } from "../src/http.js";
import { CoinGecko } from "../src/sources.js";

describe("config", () => {
  it("is keyless public by default", () => {
    const c = coinGeckoConfig({});
    expect(c.plan).toBe("public");
    expect(c.header).toBeNull();
    expect(c.onchainBase).toBe("https://api.geckoterminal.com/api/v2");
  });
  it("defaults a key to the pro API (the hackathon Analyst key) and sends it as a header", () => {
    const c = coinGeckoConfig({ COINGECKO_API_KEY: "CG-test" });
    expect(c.coinsBase).toBe("https://pro-api.coingecko.com/api/v3");
    expect(c.onchainBase).toBe("https://pro-api.coingecko.com/api/v3/onchain");
    expect(c.header).toEqual({ name: "x-cg-pro-api-key", value: "CG-test" });
  });
  it("supports demo keys", () => {
    const c = coinGeckoConfig({ COINGECKO_API_KEY: "CG-test", COINGECKO_PLAN: "demo" });
    expect(c.header?.name).toBe("x-cg-demo-api-key");
    expect(c.coinsBase).toBe("https://api.coingecko.com/api/v3");
  });
  it("rejects an unknown plan", () => {
    expect(() => coinGeckoConfig({ COINGECKO_API_KEY: "k", COINGECKO_PLAN: "gold" })).toThrow();
  });
  it("never puts the key in a URL or a citation", async () => {
    const seen: { url: string; headers?: Record<string, string> }[] = [];
    const cg = new CoinGecko(async (r) => (seen.push(r), { status: 200, body: { data: {} } }), coinGeckoConfig({ COINGECKO_API_KEY: "CG-secret" }));
    const g = await cg.onchainToken("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
    expect(seen[0]!.url).not.toContain("CG-secret");
    expect(seen[0]!.headers).toEqual({ "x-cg-pro-api-key": "CG-secret" });
    expect(JSON.stringify(g.source)).not.toContain("CG-secret");
  });
});

describe("fixtures", () => {
  it("names fixtures without headers and never stores them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dd-"));
    const req = { method: "GET" as const, url: "https://example.test/x", headers: { "x-cg-pro-api-key": "CG-secret" } };
    expect(fixtureName(req)).toBe(fixtureName({ method: "GET", url: "https://example.test/x" }));
    const f = recordingFetcher(async () => ({ status: 200, body: { ok: 1 } }), dir);
    await f(req);
    const file = readdirSync(dir)[0]!;
    expect(readFileSync(join(dir, file), "utf8")).not.toContain("CG-secret");
    expect(await replayFetcher(dir)({ method: "GET", url: "https://example.test/x" })).toEqual({ status: 200, body: { ok: 1 } });
  });
  it("refuses to record a URL that carries a key", async () => {
    const f = recordingFetcher(async () => ({ status: 200, body: {} }), mkdtempSync(join(tmpdir(), "dd-")));
    await expect(f({ method: "POST", url: "https://rpc.example/?api-key=abc" })).rejects.toThrow(/refusing/);
  });
  it("errors on an unrecorded request instead of guessing", async () => {
    await expect(replayFetcher(mkdtempSync(join(tmpdir(), "dd-")))({ method: "GET", url: "https://x.test" })).rejects.toThrow(/no recorded fixture/);
  });
});

describe("formatting", () => {
  it("formats money and percentages", () => {
    expect(usd(1_488_486_317)).toBe("$1.49B");
    expect(usd(3_244_052)).toBe("$3.24M");
    expect(usd(447_374.4)).toBe("$447,374");
    expect(usd(0.21693354)).toBe("$0.2169");
    expect(pct(64.6391)).toBe("64.64%");
    expect(signedPct(-7.6)).toBe("-7.60%");
    expect(signedPct(3)).toBe("+3.00%");
  });
});

describe("grounding check", () => {
  function sheet() {
    const s = new FactSheet();
    const src = s.addSource({ provider: "CoinGecko API", call: "GET /coins/{id}", url: "https://api.coingecko.com/api/v3/coins/x" });
    s.add({ topic: "market", label: "Price (USD)", value: "$0.2187", raw: 0.2187, sources: [src.id] });
    s.add({ topic: "holders", label: "Top 10 holders' share", value: "64.64%", raw: 64.64, sources: [src.id] });
    s.add({ topic: "holders", label: "Holder count", value: "825,247", raw: 825247, sources: [src.id] });
    return s;
  }
  it("accepts text whose numbers all come from facts", () => {
    expect(checkGrounding("Price $0.2187 [F1]; top 10 hold 64.64% [F2] across 825,247 holders [F3].", sheet()).ok).toBe(true);
  });
  it("rejects invented or recomputed numbers", () => {
    const r = checkGrounding("Price $0.22 [F1], up 12% this week; 825,247 holders [F3].", sheet());
    expect(r.ok).toBe(false);
    expect(r.ungrounded).toEqual(["0.22", "12"]);
  });
  it("ignores citation markers and addresses", () => {
    expect(checkGrounding("See [S1][F3] and JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN.", sheet()).ok).toBe(true);
  });
  it("refuses a fact without a source", () => {
    expect(() => new FactSheet().add({ topic: "market", label: "x", value: "1", sources: [] })).toThrow();
  });
});
