/** Shared request handling: timeouts, retries with backoff, and clear errors. */

/** Says what this is, instead of passing for a browser. The five working sites accept it (2026-12-29). */
const USER_AGENT = 'fare-checker/2.0';

/** The site refused us. Never retried and never worked around. */
export class RefusedError extends Error {}
/** The site answered, but not with what the scraper understands. */
export class UnexpectedResponseError extends Error {}

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  attempts?: number;
  timeoutMs?: number;
  /** Return null instead of throwing on 404. */
  allowMissing?: boolean;
  /** Give the answer as text instead of reading it as JSON. */
  text?: boolean;
  /** First backoff step. Tests set this to 0. */
  backoffMs?: number;
}

function retryAfterMs(res: Response): number | null {
  const v = res.headers.get('retry-after');
  if (!v) return null;
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - Date.now();
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

export async function fetchJson<T = any>(url: string, opt: RequestOptions = {}): Promise<T | null> {
  const { attempts = 4, timeoutMs = 45_000, allowMissing = false, backoffMs = 2_000 } = opt;
  const where = new URL(url).host + new URL(url).pathname;
  let last: Error = new Error(`${where}: no attempt made`);

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let wait = backoffMs * 2 ** (attempt - 1) * (0.75 + Math.random() / 2);
    try {
      const res = await fetch(url, {
        method: opt.method ?? 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: opt.text ? 'text/html' : 'application/json', ...opt.headers },
        body: opt.body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404 && allowMissing) return null;
      if (res.status === 401 || res.status === 403) {
        throw new RefusedError(`${where} refused the request (${res.status})`);
      }
      const text = await res.text();
      if (res.ok && opt.text) return text as T;
      if (res.ok) {
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new UnexpectedResponseError(
            `${where} answered ${res.status} with ${res.headers.get('content-type') ?? 'unknown content'} instead of JSON`,
          );
        }
      }
      last = new Error(`${where} answered ${res.status}: ${text.slice(0, 200).replace(/\s+/g, ' ')}`);
      if (res.status !== 429 && res.status < 500) throw new UnexpectedResponseError(last.message);
      const asked = retryAfterMs(res);
      if (asked !== null) {
        // The site named a wait. Honour it, or give up if it is too long to sit out.
        if (asked > 5 * 60_000) throw new RefusedError(`${where} asked us to wait ${Math.round(asked / 60_000)} minutes`);
        wait = Math.max(wait, asked);
      }
    } catch (err) {
      if (err instanceof RefusedError || err instanceof UnexpectedResponseError) throw err;
      if (err !== last) last = new Error(`${where}: ${(err as Error).message}`);
    }
    if (attempt < attempts) await sleep(wait);
  }
  throw last;
}

/** A web page, with the same retries. */
export const fetchText = async (url: string, opt: RequestOptions = {}) => (await fetchJson<string>(url, { ...opt, text: true })) ?? '';

const MAX_FAILURES_IN_A_ROW = 8;

/**
 * Runs work over items, a fixed number at a time, with a pause after each. Returns how many succeeded.
 * One bad item is skipped. A refusal, or many failures in a row, ends the run: the site is not well.
 */
export async function eachLimit<T>(
  items: readonly T[], limit: number, pauseMs: number, work: (item: T, index: number) => Promise<void>,
  stop: () => boolean = () => false,
): Promise<number> {
  let next = 0, done = 0, inARow = 0;
  let failure: unknown;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !stop() && failure === undefined) {
      const i = next++;
      try {
        await work(items[i]!, i);
        done++;
        inARow = 0;
      } catch (err) {
        if (err instanceof RefusedError || ++inARow >= MAX_FAILURES_IN_A_ROW) {
          failure ??= err;
          return;
        }
      }
      if (pauseMs) await sleep(pauseMs);
    }
  }));
  if (failure !== undefined) throw failure;
  return done;
}
