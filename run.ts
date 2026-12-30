/**
 * node run.ts <line>[:<country>] ...: runs scrapers and writes out/<line>.<country>.json for each.
 * Different lines run side by side. The countries of one line take turns, so no site gets more traffic at once.
 * Exits 1 if one failed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { EURO, isMarket, type Market } from './lib/markets.ts';
import { type Result, refused, runScraper, sameFor } from './lib/run.ts';
import type { RunStatus, Scraper } from './lib/types.ts';

export const LINES = ['royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america', 'disney', 'msc', 'virgin-voyages',
  'seabourn', 'silversea', 'crystal', 'atlas', 'four-seasons', 'azamara', 'cunard', 'princess', 'explora', 'oceania', 'viking', 'p-and-o'];
/** Lines whose failure does not fail the run, for one whose site is down for long. */
const MAY_FAIL: string[] = [];

/** All lines and countries share this time. What has not started by then is left for another night. */
const END = Date.now() + Number(process.env.BUDGET_MINUTES ?? 45) * 60_000;

const turns = new Map<string, Market[]>();
for (const arg of process.argv.slice(2)) {
  const [line = '', market = 'US'] = arg.split(':');
  if (!LINES.includes(line) || !isMarket(market)) {
    console.error(`${arg} is not <${LINES.join(' | ')}>[:<country>]`);
    process.exit(2);
  }
  turns.set(line, [...(turns.get(line) ?? []), market]);
}
if (!turns.size) { console.error('Name at least one line'); process.exit(2); }

/** The price in euros of each line that has one for all euro countries. */
const inEuros = new Map<string, Result>();

async function run(line: string, market: Market): Promise<{ status: RunStatus; stop: boolean }> {
  const scraper: Scraper = (await import(`./scrapers/${line}.ts`)).default;
  const oneEuro = scraper.oneEuroPrice && EURO.includes(market), known = oneEuro && inEuros.get(line);
  const result = known ? sameFor(known, market) : await runScraper(scraper, { market, budgetMs: END - Date.now() });
  if (oneEuro && result.report.status === 'ok') inEuros.set(line, result);
  writeFileSync(`out/${line}.${market}.json`, JSON.stringify(result));
  const { status, sailings, fares, message } = result.report;
  const label = `[${line} ${market}]`;
  console.log(`${label} ${status}: ${sailings} sailings, ${fares} fares${message ? ` (${message})` : ''}`);
  // Shows in the log when a site stops filling in a field, and what one sailing looks like.
  const list = result.file.sailings;
  const fields = ['ship', 'itinerary', 'departurePort', 'region', 'nights', 'returnDate', 'bookingUrl'] as const;
  if (list.length) {
    const filled = fields.map(f => `${f} ${Math.round((100 * list.filter(s => s[f] !== null).length) / list.length)}%`);
    console.log(`${label} filled in: ${filled.join(', ')}, fares ${Math.round((100 * list.filter(s => s.fares.length).length) / list.length)}%`);
    console.log(`${label} example: ${JSON.stringify(list[Math.floor(list.length / 2)])}`);
  }
  if (status !== 'ok') console.log(`::${status === 'failed' && !MAY_FAIL.includes(line) && process.env.WARN_ONLY !== 'true' ? 'error' : 'warning'} title=${line} ${market}::${message}`);
  return { status, stop: refused(result.report) };
}

mkdirSync('out', { recursive: true });
let failed = false;
await Promise.all([...turns].map(async ([line, markets]) => {
  for (const market of markets) {
    if (Date.now() > END - 60_000) { console.log(`::warning title=${line} ${market}::not started, out of time`); continue; }
    const { status, stop } = await run(line, market);
    if (status === 'failed' && !MAY_FAIL.includes(line)) failed = true;
    if (stop) { console.log(`[${line}] the site told us to stop, so its other countries wait for their next turn`); break; }
  }
}));
process.exit(failed && process.env.WARN_ONLY !== 'true' ? 1 : 0);
