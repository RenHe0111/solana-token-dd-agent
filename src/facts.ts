/**
 * The fact sheet is the only place numbers come from. Every fact carries the source
 * (endpoint or RPC call) that produced it; the memo and the LLM may only restate facts.
 */

export interface Source {
  id: string; // S1, S2, ...
  provider: "CoinGecko API" | "CoinGecko on-chain API (GeckoTerminal)" | "Solana RPC";
  /** What was called, e.g. "GET /onchain/networks/solana/tokens/{mint}/info" or "getAccountInfo". */
  call: string;
  /** Request URL (never contains a key; keys travel in headers). */
  url: string;
  /** Human-checkable page for the same data, when there is one. */
  viewUrl?: string;
  fetchedAt: string;
  /** Solana slot for RPC reads. */
  slot?: number;
}

export interface Fact {
  id: string; // F1, F2, ...
  topic: "identity" | "market" | "history" | "liquidity" | "holders" | "security" | "comparables";
  label: string;
  /** Display value exactly as it may appear in the memo. */
  value: string;
  /** Raw number behind the value, when there is one. */
  raw?: number;
  sources: string[]; // Source ids
  note?: string;
}

export interface Flag {
  level: "red" | "amber" | "info";
  text: string;
  facts: string[];
}

export class FactSheet {
  readonly sources: Source[] = [];
  readonly facts: Fact[] = [];
  readonly flags: Flag[] = [];
  readonly gaps: string[] = [];

  addSource(s: Omit<Source, "id" | "fetchedAt"> & { fetchedAt?: string }): Source {
    const existing = this.sources.find((x) => x.url === s.url && x.call === s.call);
    if (existing) return existing;
    const src: Source = { ...s, id: `S${this.sources.length + 1}`, fetchedAt: s.fetchedAt ?? new Date().toISOString() };
    this.sources.push(src);
    return src;
  }

  add(f: Omit<Fact, "id">): Fact {
    if (f.sources.length === 0) throw new Error(`fact "${f.label}" has no source`);
    for (const s of f.sources) if (!this.sources.some((x) => x.id === s)) throw new Error(`unknown source ${s}`);
    const fact: Fact = { ...f, id: `F${this.facts.length + 1}` };
    this.facts.push(fact);
    return fact;
  }

  flag(level: Flag["level"], text: string, facts: Fact[]) {
    this.flags.push({ level, text, facts: facts.map((f) => f.id) });
  }

  /** Record that something could not be fetched. The memo says so instead of guessing. */
  gap(text: string) {
    this.gaps.push(text);
  }

  get(label: string): Fact | undefined {
    return this.facts.find((f) => f.label === label);
  }

  source(id: string): Source {
    const s = this.sources.find((x) => x.id === id);
    if (!s) throw new Error(`unknown source ${id}`);
    return s;
  }

  toJSON() {
    return { sources: this.sources, facts: this.facts, flags: this.flags, gaps: this.gaps };
  }
}

/* ------------------------------------------------------------- formatting */

export function usd(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${Math.round(n).toLocaleString("en-US")}`;
  if (a >= 1) return `$${n.toFixed(2)}`;
  if (a === 0) return "$0";
  return `$${n.toPrecision(4)}`;
}

export function pct(n: number, digits = 2): string {
  return `${n.toFixed(digits)}%`;
}

export function signedPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

export function count(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** Parse the string numbers CoinGecko returns ("123.45"); null when absent or not a number. */
export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
