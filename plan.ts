/** node plan.ts <plan or targets> [data folder]: prints what to read, as arguments for run.ts. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Market } from './lib/markets.ts';
import { ROYAL_MARKETS } from './lib/royal-group.ts';

/** Every 4 hours. */
const LINES = ['royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america', 'disney',
  'seabourn', 'silversea', 'crystal', 'atlas', 'four-seasons'];
/** Once a night: MSC takes 8 minutes, and its Canadian site stands in for the US one, which refuses. Virgin has never worked. */
const ONCE = ['msc:CA', 'virgin-voyages'];

/**
 * Other countries. One country of Royal Caribbean takes 5 minutes, so all of them take over an hour. GitHub's free
 * minutes do not stretch to that every night, so each is read every sixth night. Lines are read at the same time.
 */
export const NIGHTS = 6;
export const COUNTRIES: Record<string, Market[]> = {
  'royal-caribbean': ROYAL_MARKETS,
  celebrity: [...ROYAL_MARKETS, 'NZ'],
  ncl: ['CA', 'GB', 'DE', 'FR', 'IT', 'AU', 'ES', 'BR', 'NZ'],
  msc: ['AU', 'NZ', 'BE', 'NL', 'DK', 'FI', 'NO', 'SE'],
  carnival: ['AU'],
  disney: ['GB', 'DE'],
};

/** Their US prices are read again just before the other countries', so that both are from the same hour. It takes a minute. */
const WITH_US = ['royal-caribbean', 'celebrity'];

export function plan(name: string, status: Record<string, { status: string }> = {}, now = new Date()): string[] {
  if (name === 'nightly') return [...LINES, ...ONCE];
  // A line that refused or failed gets a rest until the nightly read, instead of more requests.
  if (name === 'between') return LINES.filter(line => status[line]?.status !== 'failed');
  if (name === 'countries') {
    const night = Math.floor(now.getTime() / 86_400_000) % NIGHTS;
    return Object.entries(COUNTRIES).flatMap(([line, markets]) => {
      const tonight = markets.filter((_, i) => i % NIGHTS === night);
      return (WITH_US.includes(line) && tonight.length ? ['US', ...tonight] : tonight).map(m => `${line}:${m}`);
    });
  }
  return name.split(/\s+/).filter(Boolean);
}

if (import.meta.main) {
  const [name = '', dir = 'data'] = process.argv.slice(2);
  const file = join(dir, 'status.json');
  console.log(plan(name, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}).join(' '));
}
