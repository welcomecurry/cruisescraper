/** node plan.ts <plan or targets> [status.json]: prints what to read, as arguments for run.ts. */
import { existsSync, readFileSync } from 'node:fs';
import { marketOfTheNight } from './lib/markets.ts';

/** Lines that answer in a few requests, so they can be read many times a day. */
const FAST = ['carnival', 'ncl', 'holland-america'];
const NIGHTLY = ['royal-caribbean', 'celebrity', ...FAST, 'disney', 'virgin-voyages'];

export function plan(name: string, now: Date, status: Record<string, { status: string }> = {}): string[] {
  if (name === 'nightly') return NIGHTLY;
  // A line that refused or failed gets a rest until the nightly read, instead of more requests.
  if (name === 'fast') return FAST.filter(line => status[line]?.status !== 'failed');
  if (name === 'countries') {
    const turn = marketOfTheNight(now);
    return [`royal-caribbean:${turn}`, `celebrity:${turn}`, ...['CA', 'GB', 'DE', 'FR', 'IT', 'AU'].map(m => `ncl:${m}`),
      'carnival:AU', 'disney:GB', 'disney:DE'];
  }
  return name.split(/\s+/).filter(Boolean);
}

if (import.meta.main) {
  const [name = '', file = ''] = process.argv.slice(2);
  console.log(plan(name, new Date(), existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}).join(' '));
}
