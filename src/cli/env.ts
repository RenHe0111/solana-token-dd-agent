import { existsSync } from "node:fs";

/** Load ./.env if present (Node >= 20.12 built-in; no dotenv dependency). */
export function loadDotEnv() {
  if (existsSync(".env")) process.loadEnvFile(".env");
}
