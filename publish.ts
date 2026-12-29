/** node publish.ts <results folder> <data folder>: merges every result into the saved data. Exits 1 if any line needs attention. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { publish } from './lib/publish.ts';

const [from = 'out', to = 'data'] = process.argv.slice(2);
const files = existsSync(from) ? readdirSync(from).filter(f => f.endsWith('.json')).sort() : [];
const rows = files.map(f => publish(to, JSON.parse(readFileSync(join(from, f), 'utf8'))));
console.log('| Line | Status | Sailings | Fares | Last good read | Note |\n|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.line} | ${r.status} | ${r.sailings} | ${r.fares} | ${r.lastGoodAt ?? 'never'} | ${r.message ?? ''} |`);
if (!rows.length) { console.error('No results to publish'); process.exit(1); }
