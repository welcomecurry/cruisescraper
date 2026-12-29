/** node plan.ts <plan or targets> [data folder]: prints what to read, as arguments for run.ts. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HAL_GROUP_MARKETS } from './lib/hal-group.ts';
import { EURO, type Market } from './lib/markets.ts';
import { ROYAL_MARKETS } from './lib/royal-group.ts';

/** Read by the price check. Each line has its own pace, below. */
const LINES = ['royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america', 'disney',
  'seabourn', 'silversea', 'crystal', 'atlas', 'four-seasons', 'azamara', 'cunard', 'explora', 'princess', 'virgin-voyages',
  // Its Canadian site stands in for the US one, which refuses.
  'msc:CA'];
/** In a job of its own, every 2 hours: its site asks for 10 seconds between requests, so one read takes over an hour and a half. */
const SLOW = ['oceania'];
/**
 * Hours between the reads of a line, one unless it says so here. Virgin and Silversea refused a visitor who asked faster,
 * and Explora asked for a pause of half an hour. Princess has a page per cruise, over a thousand. MSC's other sites refuse.
 */
const PACE: Record<string, number> = { princess: 2, msc: 2, silversea: 4, 'virgin-voyages': 4, explora: 4 };
/** After a refusal a line rests this long. */
const REST = 4;

/**
 * Other countries. Reading all of them takes hours, and some sites refuse a visitor who asks that much in a row. So there
 * are six reads a day in a job of their own. Each takes the countries of every line that have waited longest, a third of
 * them, so each is read twice a day.
 */
export const TURNS = 3;
/** Explora asked for a pause after three countries in a row. */
const MOST: Record<string, number> = { explora: 2, 'virgin-voyages': 1 };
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

/** Virgin refused everything after four quick full reads in a day, and its US prices are read six times. So one country a day. */
const ONCE_A_DAY = ['virgin-voyages'];

export interface Read { status: string; startedAt?: string; finishedAt: string; lastGoodAt?: string | null; message?: string | null }
export type LastRead = (line: string, market: Market) => Read | undefined;
const HOUR = 3_600_000;

/** When a country was last read well, in ms. One that failed or was cut short counts as 6 hours old, so its next try comes soon but not at once. */
function readAt(read: Read | undefined): number {
  if (!read) return 0;
  const good = Date.parse(read.lastGoodAt ?? '') || 0;
  return read.status === 'ok' ? good : Math.max(good, Date.parse(read.finishedAt) - 6 * HOUR);
}

/** The lines whose time has come. A start can be a few minutes early or late, so 20 minutes are forgiven. */
export function dueLines(last: LastRead, now = new Date()): string[] {
  return LINES.filter(target => {
    const [line = '', market = 'US'] = target.split(':'), read = last(line, market as Market);
    const refused = read && read.status !== 'ok' && /refused|asked us to wait/i.test(read.message ?? '');
    const hours = Math.max(PACE[line] ?? 1, refused ? REST : 0);
    return now.getTime() - (Date.parse(read?.startedAt ?? '') || 0) >= hours * HOUR - 20 * 60_000;
  });
}

/** The countries of one line for the next read: those that have waited longest. */
function next(line: string, markets: Market[], last: LastRead, now: Date): Market[] {
  const groups = ONE_EURO.includes(line) ? [...markets.filter(m => !EURO.includes(m)).map(m => [m]), EURO] : markets.map(m => [m]);
  const tried = Math.max(...markets.map(m => Date.parse(last(line, m)?.finishedAt ?? '') || 0));
  if (ONCE_A_DAY.includes(line) && now.getTime() - tried < 22 * HOUR) return [];
  const age = (group: Market[]) => Math.min(...group.map(m => readAt(last(line, m))));
  return groups.toSorted((a, b) => age(a) - age(b)).slice(0, MOST[line] ?? Math.ceil(groups.length / TURNS)).flat();
}

export function plan(name: string, now = new Date(), last: LastRead = () => undefined): string[] {
  if (name === 'nightly' || name === 'between') return LINES;
  if (name === 'slow') return SLOW;
  if (name === 'countries') {
    return Object.entries(COUNTRIES).flatMap(([line, markets]) => next(line, markets, last, now).map(m => `${line}:${m}`));
  }
  return name.split(/\s+/).filter(Boolean);
}

/**
 * GitHub starts scheduled runs late and drops some: on 2026-12-29 the 12:10 check never came. So each schedule has
 * several start times, and all but the first that comes find that there is nothing to do. The hours leave room for a late start.
 */
const HOURS: Record<string, number> = { nightly: 20, countries: 3.25, slow: 1.7 };
export type Started = Record<string, string>;

export function due(name: string, started: Started = {}, now = new Date()): boolean {
  return now.getTime() - (Date.parse(started[name] ?? '') || 0) >= (HOURS[name] ?? 0) * 3_600_000;
}

if (import.meta.main) {
  const [name = '', dir = 'data', note, from = ''] = process.argv.slice(2);
  const read = (file: string) => existsSync(join(dir, file)) ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : {};
  const started: Started = read('started.json');
  // Another run may have saved while this one read: keep its start times, and add when this one started.
  if (note === '--note') {
    const mine: Started = existsSync(from) ? JSON.parse(readFileSync(from, 'utf8')) : {};
    if (name in HOURS && mine[name]) writeFileSync(join(dir, 'started.json'), JSON.stringify({ ...started, [name]: mine[name] }, null, 2) + '\n');
  } else if (process.env.ONLY_IF_DUE === 'true' && !due(name, started)) console.error(`${name} already ran at ${started[name]}`);
  else {
    // Saved with the fares, so a run that never got that far does not count.
    if (name in HOURS) writeFileSync(join(dir, 'started.json'), JSON.stringify({ ...started, [name]: new Date().toISOString() }, null, 2) + '\n');
    const last: LastRead = (line, market) => read(market === 'US' ? 'status.json' : join('markets', market, 'status.json'))[line];
    // Started by hand, a price check reads every line.
    console.log((name === 'between' && process.env.ONLY_IF_DUE === 'true' ? dueLines(last) : plan(name, new Date(), last)).join(' '));
  }
}
