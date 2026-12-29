/** node plan.ts <plan or targets> [status.json]: prints what to read, as arguments for run.ts. */
import { existsSync, readFileSync } from 'node:fs';
import { OTHER_MARKETS } from './lib/markets.ts';

const LINES = ['royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america', 'disney'];
/** Tried once a night only, because it has never worked. */
const HOPEFUL = ['virgin-voyages'];

export function plan(name: string, status: Record<string, { status: string }> = {}): string[] {
  if (name === 'nightly') return [...LINES, ...HOPEFUL];
  // A line that refused or failed gets a rest until the nightly read, instead of more requests.
  if (name === 'between') return LINES.filter(line => status[line]?.status !== 'failed');
  if (name === 'countries') {
    return [...['royal-caribbean', 'celebrity'].flatMap(line => OTHER_MARKETS.map(m => `${line}:${m}`)),
      ...['CA', 'GB', 'DE', 'FR', 'IT', 'AU'].map(m => `ncl:${m}`), 'carnival:AU', 'disney:GB', 'disney:DE'];
  }
  return name.split(/\s+/).filter(Boolean);
}

if (import.meta.main) {
  const [name = '', file = ''] = process.argv.slice(2);
  console.log(plan(name, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}).join(' '));
}
