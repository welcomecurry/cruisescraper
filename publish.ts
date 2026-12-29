/** node publish.ts <results folder> <data folder>: merges every result into the saved data. Exits 1 if a line's prices look wrong. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { publish } from './lib/publish.ts';

const [from = 'out', to = 'data'] = process.argv.slice(2);
const warnOnly = process.env.WARN_ONLY === 'true';
const files = existsSync(from) ? readdirSync(from).filter(f => f.endsWith('.json')).sort() : [];
// The app reads the US files only. Other countries go in a folder of their own, so none can slip into its US prices.
const rows = files.map(f => {
  const result = JSON.parse(readFileSync(join(from, f), 'utf8'));
  const { market } = result.report;
  return publish(market === 'US' ? to : join(to, 'markets', market), result);
});
console.log('| Line | Country | Status | Sailings | Fares | Last good read | Note |\n|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.line} | ${r.market} | ${r.status} | ${r.sailings} | ${r.fares} | ${r.lastGoodAt ?? 'never'} | ${r.message ?? ''} |`);
for (const r of rows) if (r.status === 'failed' && r.message?.includes('nothing was saved')) { console.error(`::${warnOnly ? 'warning' : 'error'} title=${r.line} ${r.market}::${r.message}`); if (!warnOnly) process.exitCode = 1; }
if (!rows.length) { console.error('No results to publish'); process.exit(1); }
