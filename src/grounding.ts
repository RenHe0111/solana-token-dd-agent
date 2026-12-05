import type { FactSheet } from "./facts.js";

/**
 * Grounding check for model-written text: every number in it must appear in a fact
 * (value, label or note) or a source the agent actually fetched. Citation markers like
 * [S3] / [F12] and the thresholds quoted in flags are allowed. Anything else is invented.
 */

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const norm = (s: string) => {
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? String(n) : s;
};

export function allowedNumbers(sheet: FactSheet): Set<string> {
  const allowed = new Set<string>();
  const take = (text: string | undefined) => {
    for (const m of (text ?? "").matchAll(NUMBER)) allowed.add(norm(m[0]));
  };
  for (const f of sheet.facts) {
    take(f.value);
    take(f.label);
    take(f.note);
  }
  for (const f of sheet.flags) take(f.text);
  for (const s of sheet.sources) {
    if (s.slot) take(String(s.slot));
  }
  // Day counts and list ordinals the memo shape itself uses.
  for (const x of ["7", "24", "30", "1", "2", "3", "10"]) allowed.add(x);
  return allowed;
}

export interface GroundingResult {
  ok: boolean;
  ungrounded: string[];
}

export function checkGrounding(text: string, sheet: FactSheet): GroundingResult {
  const allowed = allowedNumbers(sheet);
  // Citation markers and base58 addresses are not figures.
  const stripped = text.replace(/\[[SF]\d+\]/g, " ").replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, " ");
  const ungrounded: string[] = [];
  for (const m of stripped.matchAll(NUMBER)) {
    if (!allowed.has(norm(m[0]))) ungrounded.push(m[0]);
  }
  return { ok: ungrounded.length === 0, ungrounded: [...new Set(ungrounded)] };
}
