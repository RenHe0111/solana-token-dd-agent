/** Fails if any git-tracked file looks like it contains a key. Run before every push. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
const rules: [string, RegExp][] = [
  ["Solana keypair byte array", /\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/],
  ["base58 secret key", /\b[1-9A-HJ-NP-Za-km-z]{86,90}\b/],
  ["OpenAI-style key", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["assigned private key", /PRIVATE_KEY[ \t]*=[ \t]*(?!<|your|$)\S{20,}/m],
  ["CoinGecko key in a URL or assignment", /(x_cg_(pro|demo)_api_key=|COINGECKO_API_KEY[ \t]*=[ \t]*(?!<|your|$))\S{10,}/m],
  ["PEM private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];
let bad = 0;
for (const f of files) {
  if (f === "package-lock.json") continue;
  let text: string;
  try {
    text = readFileSync(f, "utf8");
  } catch {
    continue;
  }
  for (const [label, re] of rules) {
    if (re.test(text)) {
      console.error(`possible secret (${label}) in ${f}`);
      bad++;
    }
  }
}
if (bad) process.exit(1);
console.log(`No secrets found in ${files.length} tracked files.`);
