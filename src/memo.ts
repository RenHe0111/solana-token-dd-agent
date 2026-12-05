import type { Token } from "./collect.js";
import type { Fact, FactSheet } from "./facts.js";

export const ATTRIBUTION = "Data provided by CoinGecko (https://www.coingecko.com/en/api). On-chain reads from Solana mainnet RPC.";
export const DISCLAIMER = "Not investment advice. Figures are as fetched at the times listed under Sources.";

const SECTIONS: [Fact["topic"], string][] = [
  ["identity", "Token"],
  ["market", "Market"],
  ["history", "Price history"],
  ["liquidity", "Liquidity and pools"],
  ["holders", "Holders"],
  ["security", "Security"],
  ["comparables", "Comparables"],
];

const cite = (f: Fact) => f.sources.map((s) => `[${s}]`).join("");

/** The sources list: every citation in the memo resolves to a call here. */
export function renderSources(sheet: FactSheet, only?: Set<string>): string {
  return sheet.sources
    .filter((s) => !only || only.has(s.id))
    .map((s) => {
      const extra = [s.slot ? `slot ${s.slot}` : null, s.fetchedAt].filter(Boolean).join(", ");
      return `[${s.id}] ${s.provider}: ${s.call}\n     ${s.url}${s.viewUrl ? `\n     view: ${s.viewUrl}` : ""}\n     fetched ${extra}`;
    })
    .join("\n");
}

/** Deterministic memo used when no LLM key is set (and as the fallback if an LLM memo fails grounding). */
export function templateMemo(t: Token, sheet: FactSheet): string {
  const out: string[] = [];
  out.push(`DUE-DILIGENCE MEMO: ${t.name} (${t.symbol})`);
  out.push(`Mint ${t.mint}`);
  out.push("");
  const red = sheet.flags.filter((f) => f.level === "red");
  const amber = sheet.flags.filter((f) => f.level === "amber");
  out.push(
    `VERDICT: ${red.length ? `${red.length} red flag(s)` : "no red flags"}, ${amber.length} caution(s). ` +
      (red.length ? "Read the red flags before anything else." : "Nothing here is a reason to trust it blindly either."),
  );
  if (sheet.flags.length) {
    out.push("");
    out.push("FLAGS");
    for (const f of [...red, ...amber, ...sheet.flags.filter((x) => x.level === "info")]) {
      const facts = f.facts.map((id) => sheet.facts.find((x) => x.id === id)!).filter(Boolean);
      out.push(`  ${f.level.toUpperCase().padEnd(5)} ${f.text} ${[...new Set(facts.flatMap((x) => x.sources))].map((s) => `[${s}]`).join("")}`);
    }
  }
  for (const [topic, title] of SECTIONS) {
    const facts = sheet.facts.filter((f) => f.topic === topic && !(topic === "identity" && (f.label === "Name" || f.label === "Symbol" || f.label === "Mint address")));
    if (!facts.length) continue;
    out.push("");
    out.push(title.toUpperCase());
    for (const f of facts) out.push(`  ${f.label}: ${f.value} ${cite(f)}${f.note ? `  (${f.note})` : ""}`);
  }
  if (sheet.gaps.length) {
    out.push("");
    out.push("NOT AVAILABLE (left out rather than guessed)");
    for (const g of sheet.gaps) out.push(`  - ${g}`);
  }
  out.push("");
  out.push("SOURCES");
  out.push(renderSources(sheet));
  out.push("");
  out.push(ATTRIBUTION);
  out.push(DISCLAIMER);
  return out.join("\n");
}
