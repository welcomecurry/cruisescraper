/** node plan.ts <plan or targets> [data folder]: prints what to read, as arguments for run.ts. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HAL_GROUP_MARKETS } from './lib/hal-group.ts';
import { EURO, type Market } from './lib/markets.ts';
import { ROYAL_MARKETS } from './lib/royal-group.ts';

/** Every 4 hours. */
const LINES = ['royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america', 'disney',
  'seabourn', 'silversea', 'crystal', 'atlas', 'four-seasons', 'azamara', 'cunard', 'explora', 'princess', 'virgin-voyages',
  // Its Canadian site stands in for the US one, which refuses.
  'msc:CA'];
/** In a job of its own, every 4 hours: its site asks for 10 seconds between requests. */
const SLOW = ['oceania'];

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
  azamara: ['CA', 'GB', 'IE', 'DE', 'FR', 'IT', 'AU', 'ES', 'BR', 'DK', 'FI', 'NO', 'NZ', 'SE'],
  cunard: ['GB', 'AU', 'DE', 'JP'],
  'holland-america': HAL_GROUP_MARKETS.filter(m => m !== 'US'),
  seabourn: HAL_GROUP_MARKETS.filter(m => m !== 'US'),
  crystal: ['CA', 'GB', 'AU', ...EURO],
  explora: ['CA', 'GB', 'IE', 'DE', 'FR', 'IT', 'NL', 'AU', 'AT', 'ES', 'BR', 'BE', 'NZ'],
  'virgin-voyages': ['CA', 'GB', 'AU', 'NZ', ...EURO],
};
/** Lines with one price in euros. All their euro countries share a night, because one read is enough for them. */
const ONE_EURO = ['holland-america', 'seabourn', 'crystal', 'virgin-voyages'];

/** Their US prices are read again just before the other countries', so that both are from the same hour. It takes a minute. */
const WITH_US = ['royal-caribbean', 'celebrity'];

export function plan(name: string, now = new Date()): string[] {
  // A line that refused stops at its first request, and gets its next try 4 hours later.
  if (name === 'nightly' || name === 'between') return LINES;
  if (name === 'slow') return SLOW;
  if (name === 'countries') {
    const night = Math.floor(now.getTime() / 86_400_000) % NIGHTS;
    return Object.entries(COUNTRIES).flatMap(([line, markets]) => {
      const nights = ONE_EURO.includes(line) ? [...markets.filter(m => !EURO.includes(m)).map(m => [m]), EURO] : markets.map(m => [m]);
      const tonight = nights.filter((_, i) => i % NIGHTS === night).flat();
      return (WITH_US.includes(line) && tonight.length ? ['US', ...tonight] : tonight).map(m => `${line}:${m}`);
    });
  }
  return name.split(/\s+/).filter(Boolean);
}

/**
 * GitHub starts scheduled runs late and drops some: on 2026-12-29 the 12:10 check never came. So each schedule has
 * several start times, and all but the first that comes find that there is nothing to do. The hours leave room for a late start.
 */
const HOURS: Record<string, number> = { nightly: 20, between: 3.25, countries: 20, slow: 3.25 };
export type Started = Record<string, string>;

export function due(name: string, started: Started = {}, now = new Date()): boolean {
  // The nightly read covers the lines of a price check too.
  const last = [started[name], name === 'between' ? started.nightly : undefined].map(t => Date.parse(t ?? '') || 0);
  return now.getTime() - Math.max(...last) >= (HOURS[name] ?? 0) * 3_600_000;
}

if (import.meta.main) {
  const [name = '', dir = 'data', note, from = ''] = process.argv.slice(2);
  const read = (file: string) => existsSync(join(dir, file)) ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : {};
  const started: Started = read('started.json');
  // Another run may have saved while this one read: keep its start times, and add when this one started.
  if (note === '--note') {
    const mine: Started = existsSync(from) ? JSON.parse(readFileSync(from, 'utf8')) : {};
    if (name in HOURS && mine[name]) writeFileSync(join(dir, 'started.json'), JSON.stringify({ ...started, [name]: mine[name] }, null, 2) + '\n');
  } else if (process.env.ONLY_IF_DUE === 'true' && !due(name, started)) console.error(`${name} already ran at ${started[name] ?? started.nightly}`);
  else {
    // Saved with the fares, so a run that never got that far does not count.
    if (name in HOURS) writeFileSync(join(dir, 'started.json'), JSON.stringify({ ...started, [name]: new Date().toISOString() }, null, 2) + '\n');
    console.log(plan(name).join(' '));
  }
}
