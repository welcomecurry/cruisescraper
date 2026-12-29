/** node run.ts <line>: runs one scraper and writes out/<line>.json. Exits 1 if it failed. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { runScraper } from './lib/run.ts';
import type { Scraper } from './lib/types.ts';

export const LINES = ['royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america', 'msc', 'virgin-voyages', 'princess-look', 'cunard-look'];

const line = process.argv[2] ?? '';
if (!LINES.includes(line)) {
  console.error(`Usage: node run.ts <${LINES.join(' | ')}>`);
  process.exit(2);
}
const scraper: Scraper = (await import(`./scrapers/${line}.ts`)).default;
const result = await runScraper(scraper, { budgetMs: Number(process.env.BUDGET_MINUTES ?? 40) * 60_000 });
mkdirSync('out', { recursive: true });
writeFileSync(`out/${line}.json`, JSON.stringify(result));
const { status, sailings, fares, message } = result.report;
console.log(`[${line}] ${status}: ${sailings} sailings, ${fares} fares${message ? ` (${message})` : ''}`);
// Shows in the log when a site stops filling in a field, and what one sailing looks like.
const list = result.file.sailings;
const fields = ['ship', 'itinerary', 'departurePort', 'region', 'nights', 'returnDate', 'bookingUrl'] as const;
if (list.length) {
  const filled = fields.map(f => `${f} ${Math.round((100 * list.filter(s => s[f] !== null).length) / list.length)}%`);
  console.log(`[${line}] filled in: ${filled.join(', ')}, fares ${Math.round((100 * list.filter(s => s.fares.length).length) / list.length)}%`);
  console.log(`[${line}] example: ${JSON.stringify(list[Math.floor(list.length / 2)])}`);
}
if (status !== 'ok') console.log(`::${status === 'failed' ? 'error' : 'warning'} title=${line}::${message}`);
process.exit(status === 'failed' ? 1 : 0);
