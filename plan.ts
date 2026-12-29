/** node plan.ts <plan or targets> [data folder]: prints what to read, as arguments for run.ts. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Market } from './lib/markets.ts';
import { ROYAL_MARKETS } from './lib/royal-group.ts';

/** Every 4 hours. MSC's US site refuses the visit, so its Canadian one stands in. */
const LINES = ['royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america', 'disney', 'msc:CA'];
/** Tried once a night only, because it has never worked. */
const HOPEFUL = ['virgin-voyages'];

/**
 * Other countries. One country of Royal Caribbean takes 5 minutes, so all of them take over an hour. GitHub's free
 * minutes do not stretch to that every night, so each is read every fourth night. Lines are read at the same time.
 */
export const NIGHTS = 4;
export const COUNTRIES: Record<string, Market[]> = {
  'royal-caribbean': ROYAL_MARKETS,
  celebrity: [...ROYAL_MARKETS, 'NZ'],
  ncl: ['CA', 'GB', 'DE', 'FR', 'IT', 'AU', 'ES', 'BR', 'NZ'],
  msc: ['AU', 'NZ', 'BE', 'NL', 'DK', 'FI', 'NO', 'SE'],
  carnival: ['AU'],
  disney: ['GB', 'DE'],
};

export function plan(name: string, status: Record<string, { status: string }> = {}, now = new Date()): string[] {
  if (name === 'nightly') return [...LINES, ...HOPEFUL];
  // A line that refused or failed gets a rest until the nightly read, instead of more requests.
  if (name === 'between') return LINES.filter(line => status[line]?.status !== 'failed');
  if (name === 'countries') {
    const night = Math.floor(now.getTime() / 86_400_000) % NIGHTS;
    return Object.entries(COUNTRIES).flatMap(([line, markets]) => markets.filter((_, i) => i % NIGHTS === night).map(m => `${line}:${m}`));
  }
  return name.split(/\s+/).filter(Boolean);
}

if (import.meta.main) {
  const [name = '', dir = 'data'] = process.argv.slice(2);
  const last = LINES.flatMap(target => {
    const [line, market] = target.split(':') as [string, string?];
    const file = join(dir, market ? `markets/${market}` : '', 'status.json');
    const status = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))[line] : undefined;
    return status ? [[target, status]] : [];
  });
  console.log(plan(name, Object.fromEntries(last)).join(' '));
}
