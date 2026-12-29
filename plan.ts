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
 * Other countries. Reading all of them takes hours, and some sites refuse a visitor who asks that much in a row. So there
 * are six reads a day between the price checks, and each takes the countries of every line that have waited longest.
 */
export const TURNS = 6;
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
/** Lines with one price in euros. All their euro countries share a turn, because one read is enough for them. */
const ONE_EURO = ['holland-america', 'seabourn', 'crystal', 'virgin-voyages'];

/** Their US prices are read again just before the other countries', so that both are from the same hour. It takes a minute. */
const WITH_US = ['royal-caribbean', 'celebrity'];

/** Virgin refused everything after four quick full reads in a day, and its US prices are read six times. So one country a day. */
const ONCE_A_DAY = ['virgin-voyages'];

export interface Read { status: string; finishedAt: string; lastGoodAt?: string | null }
export type LastRead = (line: string, market: Market) => Read | undefined;
const HOUR = 3_600_000;

/** When a country was last read well, in ms. One that failed or was cut short counts as 12 hours old, so its next try comes soon but not at once. */
function readAt(read: Read | undefined): number {
  if (!read) return 0;
  const good = Date.parse(read.lastGoodAt ?? '') || 0;
  return read.status === 'ok' ? good : Math.max(good, Date.parse(read.finishedAt) - 12 * HOUR);
}

/** The countries of one line for the next read: those that have waited longest. */
function next(line: string, markets: Market[], last: LastRead, now: Date): Market[] {
  const groups = ONE_EURO.includes(line) ? [...markets.filter(m => !EURO.includes(m)).map(m => [m]), EURO] : markets.map(m => [m]);
  const tried = Math.max(...markets.map(m => Date.parse(last(line, m)?.finishedAt ?? '') || 0));
  if (ONCE_A_DAY.includes(line) && now.getTime() - tried < 22 * HOUR) return [];
  const age = (group: Market[]) => Math.min(...group.map(m => readAt(last(line, m))));
  return groups.toSorted((a, b) => age(a) - age(b)).slice(0, ONCE_A_DAY.includes(line) ? 1 : Math.ceil(groups.length / TURNS)).flat();
}

export function plan(name: string, now = new Date(), last: LastRead = () => undefined): string[] {
  // A line that refused stops at its first request, and gets its next try 4 hours later.
  if (name === 'nightly' || name === 'between') return LINES;
  if (name === 'slow') return SLOW;
  if (name === 'countries') {
    return Object.entries(COUNTRIES).flatMap(([line, markets]) => {
      const turn = next(line, markets, last, now);
      return (WITH_US.includes(line) && turn.length ? ['US', ...turn] : turn).map(m => `${line}:${m}`);
    });
  }
  return name.split(/\s+/).filter(Boolean);
}

/**
 * GitHub starts scheduled runs late and drops some: on 2026-12-29 the 12:10 check never came. So each schedule has
 * several start times, and all but the first that comes find that there is nothing to do. The hours leave room for a late start.
 */
const HOURS: Record<string, number> = { nightly: 20, between: 3.25, countries: 3.25, slow: 3.25 };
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
    console.log(plan(name, new Date(), (line, market) => read(join('markets', market, 'status.json'))[line]).join(' '));
  }
}
