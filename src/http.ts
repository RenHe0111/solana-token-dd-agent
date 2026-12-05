import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One HTTP exchange, reduced to what the agent needs. Headers are never stored. */
export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  body?: string;
  headers?: Record<string, string>;
}
export interface HttpResponse {
  status: number;
  body: unknown;
}
export type Fetcher = (req: HttpRequest) => Promise<HttpResponse>;

export class HttpError extends Error {
  override name = "HttpError";
  constructor(message: string, readonly status: number, readonly url: string) {
    super(message);
  }
}

/** Stable file name for a request (method + URL + body; headers, and so keys, excluded). */
export function fixtureName(req: HttpRequest): string {
  const h = createHash("sha256").update(`${req.method} ${req.url}\n${req.body ?? ""}`).digest("hex");
  return `${h.slice(0, 16)}.json`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Real network. Retries a 429 once, honouring Retry-After up to 15 s. */
export function liveFetcher(opts: { timeoutMs?: number; retry429?: boolean } = {}): Fetcher {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  return async (req) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(req.url, {
        method: req.method,
        body: req.body,
        headers: { accept: "application/json", ...(req.body ? { "content-type": "application/json" } : {}), ...req.headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* keep text */
      }
      if (res.status === 429 && attempt === 0 && opts.retry429 !== false) {
        const wait = Math.min(Number(res.headers.get("retry-after") ?? "5") || 5, 15) * 1000;
        await sleep(wait);
        continue;
      }
      return { status: res.status, body };
    }
  };
}

/** Wraps a fetcher and saves every exchange to `dir` (request without headers + response). */
export function recordingFetcher(inner: Fetcher, dir: string): Fetcher {
  mkdirSync(dir, { recursive: true });
  return async (req) => {
    if (/[?&](api[-_]?key|key|token)=/i.test(req.url)) {
      throw new Error("refusing to record a request whose URL carries a key; record against the default public endpoints");
    }
    const res = await inner(req);
    const file = join(dir, fixtureName(req));
    const { headers: _drop, ...request } = req;
    writeFileSync(file, JSON.stringify({ request, response: res }, null, 2) + "\n");
    return res;
  };
}

/** Offline: answers only from recorded fixtures; an unrecorded request is an error, never a guess. */
export function replayFetcher(dir: string): Fetcher {
  return async (req) => {
    const file = join(dir, fixtureName(req));
    if (!existsSync(file)) throw new HttpError(`no recorded fixture for ${req.method} ${req.url}`, 0, req.url);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { response: HttpResponse };
    return saved.response;
  };
}
