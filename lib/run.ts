import { MARKETS, type Market } from './markets.ts';
import { checkSoldOut, checkSolo, normalise } from './normalise.ts';
import { CABINS, SCHEMA_VERSION, type LineFile, type RunReport, type Sailing, type Scraper } from './types.ts';

/** Lead market: MSC uses Canada; P&O is a UK-only line. Other lines use US. */
const LEADS = (line: string): Market => line === 'msc' ? 'CA' : line === 'p-and-o' ? 'GB' : 'US';

/** The site told us to stop, so its other countries wait for their next turn. */
export const refused = ({ status, message }: RunReport) => status !== 'ok' && /refused|asked us to wait/i.test(message ?? '');

/** Runs one scraper. Never throws: a failure is part of the report. */
export async function runScraper(
  scraper: Scraper,
  { market = 'US' as Market, budgetMs = 40 * 60_000, now = () => new Date(), log = console.log as (m: string) => void } = {},
): Promise<{ report: RunReport; file: LineFile }> {
  const label = market === 'US' ? scraper.line : `${scraper.line} ${market}`;
  const priceBasis = (typeof scraper.priceBasis === 'function' ? scraper.priceBasis(market) : scraper.priceBasis) ?? null;
  const taxesIncluded = (typeof scraper.taxesIncluded === 'function' ? scraper.taxesIncluded(market) : scraper.taxesIncluded) ?? null;
  const minSailings = typeof scraper.minSailings === 'function' ? scraper.minSailings(market) : scraper.minSailings;
  const currency = scraper.currencies?.[market] ?? MARKETS[market].currency;
  const started = now();
  const today = started.toISOString().slice(0, 10);
  const sailings = new Map<string, Sailing>();
  const reasons = new Map<string, number>(), whole = new Set<string>();
  let read: number | null = null, expected: number | null = null, error: string | null = null;

  try {
    if (!(scraper.markets ?? ['US']).includes(market)) throw new Error(`does not read prices for ${market}`);
    await scraper.scrape({
      market, currency,
      log: m => log(`[${label}] ${m}`),
      add: raw => {
        const s = normalise(scraper.line, raw, today, currency);
        // The app takes the days of a trip from the US file. The other countries' files would only repeat them.
        if ('schedule' in s && market !== LEADS(scraper.line)) delete s.schedule;
        if ('rejected' in s) reasons.set(s.rejected, (reasons.get(s.rejected) ?? 0) + 1);
        else if (!(sailings.get(s.id)?.fares.length) || s.fares.length) {
          sailings.set(s.id, s);
          if (raw.soldOut === 'all') whole.add(s.id);
        }
      },
      coverage: (r, e) => { read = r; expected = e; },
      outOfTime: () => now().getTime() - started.getTime() > budgetMs,
    });
  } catch (err) {
    error = (err as Error).message;
  }

  checkSoldOut([...sailings.values()], whole);
  const list = [...sailings.values()].sort((a, b) => a.id < b.id ? -1 : 1);
  const fares = list.reduce((n, s) => n + s.fares.length, 0);
  const noSolo = checkSolo(list), alone = list.filter(s => s.solo).length;
  if (noSolo || alone) log(`[${label}] ${noSolo ?? `prices for one person on ${alone} sailings`}`);
  const gone = CABINS.map(c => `${c} ${list.filter(s => s.soldOut?.includes(c)).length}`).join(', ');
  if (list.some(s => s.soldOut)) log(`[${label}] sold out: ${gone}. Whole cruises: ${list.filter(s => s.soldOut && !s.fares.length).length}`);
  const notes: string[] = [];
  if (error) notes.push(error);
  if (list.length < minSailings) notes.push(`only ${list.length} sailings, expected at least ${minSailings}`);
  if (list.length && !fares) notes.push('no fares');
  const short = read !== null && expected !== null && read < expected * 0.95;
  if (short) notes.push(`read ${read} of ${expected}`);

  const useless = list.length < minSailings || !fares;
  const status = useless ? 'failed' : error || short ? 'partial' : 'ok';
  if (reasons.size) log(`[${label}] rejected: ${[...reasons].map(([k, n]) => `${k} ${n}`).join(', ')}`);

  const finishedAt = now().toISOString();
  return {
    report: {
      line: scraper.line, market, status, startedAt: started.toISOString(), finishedAt,
      sailings: list.length, fares, rejected: [...reasons.values()].reduce((a, b) => a + b, 0),
      expected, read, message: notes.join('; ') || null,
    },
    file: { schema: SCHEMA_VERSION, line: scraper.line, market, checkedAt: finishedAt, taxesIncluded, priceBasis, sailings: list },
  };
}

export type Result = Awaited<ReturnType<typeof runScraper>>;
/** What was read for one country, saved for another that has the same price. */
export const sameFor = ({ report, file }: Result, market: Market): Result => ({ report: { ...report, market }, file: { ...file, market } });
