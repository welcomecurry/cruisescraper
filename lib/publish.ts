/**
 * Merges one run into the saved data.
 *
 *   latest/<line>.json          current sailings and fares
 *   history/<line>/<month>.ndjson  one row each time a fare changes; a price holds until the next row
 *   checks/<line>/<month>.ndjson   one row per read, so it shows when unchanged prices were confirmed
 *   status.json                 last run and last good read of every line
 *
 * When a line starts reading a different price (priceBasis), its old history is removed. Keeping it would show
 * a price change that never happened.
 *
 * A failed run never replaces good data. A partial run updates what it saw and keeps the rest.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Fare, LineFile, RunReport, Sailing } from './types.ts';

/** [date, sailing id, cabin, currency, amount in minor units or null once the cabin is no longer offered, UTC time] */
export type HistoryRow = [string, string, string, string, number | null, string];
/** [when, status, sailings, fares, price changes] */
export type CheckRow = [string, string, number, number, number];
export interface LineStatus extends RunReport { lastGoodAt: string | null }

const readJson = <T>(path: string): T | null => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;

export function changes(before: Sailing[], after: Sailing[], date: string, time: string): HistoryRow[] {
  const old = new Map<string, { s: Sailing; f: Fare }>(before.flatMap(s => s.fares.map(f => [`${s.id}|${f.cabin}`, { s, f }] as const)));
  const rows: HistoryRow[] = [];
  for (const s of after) for (const f of s.fares) {
    const key = `${s.id}|${f.cabin}`;
    const was = old.get(key)?.f;
    if (!was || was.amount !== f.amount || was.currency !== f.currency) rows.push([date, s.id, f.cabin, f.currency, f.amount, time]);
    old.delete(key);
  }
  // Left over: offered before, not now. Sailings that have departed simply end.
  for (const { s, f } of old.values()) if (s.sailDate >= date) rows.push([date, s.id, f.cabin, f.currency, null, time]);
  return rows;
}

/** How the usual price moved since the last read: 1 is no change. Null when too few fares can be compared. */
export function usualChange(before: Sailing[], after: Sailing[]): number | null {
  const old = new Map(before.flatMap(s => s.fares.map(f => [`${s.id}|${f.cabin}|${f.currency}`, f.amount] as const)));
  const ratios = after.flatMap(s => s.fares.flatMap(f => {
    const was = old.get(`${s.id}|${f.cabin}|${f.currency}`);
    return was ? [f.amount / was] : [];
  })).sort((a, b) => a - b);
  return ratios.length < 100 ? null : ratios[ratios.length >> 1]!;
}

export function publish(dir: string, { report, file }: { report: RunReport; file: LineFile }): LineStatus {
  const { line } = report;
  const date = report.finishedAt.slice(0, 10), time = report.finishedAt.slice(11, 16);
  let changed = 0;
  const latestPath = join(dir, 'latest', `${line}.json`);
  const statusPath = join(dir, 'status.json');
  const previous = readJson<LineFile>(latestPath);
  const statuses = readJson<Record<string, LineStatus>>(statusPath) ?? {};
  let { status, message } = report;

  const upcoming = (previous?.sailings ?? []).filter(s => s.sailDate >= date);
  const newBasis = previous !== null && (previous.priceBasis ?? null) !== file.priceBasis;
  // Half the sailings vanishing overnight is a broken read, not a sale.
  if (status === 'ok' && file.sailings.length < upcoming.length / 2) {
    status = 'partial';
    message = `only ${file.sailings.length} sailings, ${upcoming.length} known before`;
  }

  // Sales move some prices. Half of them moving this far overnight means a different price is being read.
  const change = newBasis ? null : usualChange(upcoming, file.sailings);
  if (status !== 'failed' && change !== null && (change < 0.7 || change > 1.4)) {
    status = 'failed';
    message = `the usual price changed by ${Math.round((change - 1) * 100)}% since the last read, so nothing was saved`;
  }

  if (status !== 'failed') {
    let sailings = file.sailings;
    if (status === 'partial') {
      const seen = new Set(sailings.map(s => s.id));
      const kept = upcoming.filter(s => !seen.has(s.id)).map(s => newBasis ? { ...s, fares: [] } : s);
      sailings = [...sailings, ...kept].sort((a, b) => a.id < b.id ? -1 : 1);
    }
    if (newBasis) rmSync(join(dir, 'history', line), { recursive: true, force: true });
    const rows = changes(newBasis ? [] : upcoming, sailings, date, time);
    changed = rows.length;
    if (rows.length) {
      mkdirSync(join(dir, 'history', line), { recursive: true });
      appendFileSync(join(dir, 'history', line, `${date.slice(0, 7)}.ndjson`), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    }
    mkdirSync(join(dir, 'latest'), { recursive: true });
    // One sailing per line keeps the daily git differences small.
    const { sailings: _, ...head } = file;
    writeFileSync(latestPath, `${JSON.stringify(head).slice(0, -1)},"sailings":[\n${sailings.map(s => JSON.stringify(s)).join(',\n')}\n]}\n`);
  }

  const check: CheckRow = [report.finishedAt, status, report.sailings, report.fares, changed];
  mkdirSync(join(dir, 'checks', line), { recursive: true });
  appendFileSync(join(dir, 'checks', line, `${date.slice(0, 7)}.ndjson`), JSON.stringify(check) + '\n');

  const result: LineStatus = {
    ...report, status, message,
    lastGoodAt: status === 'ok' ? report.finishedAt : statuses[line]?.lastGoodAt ?? null,
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(statusPath, JSON.stringify({ ...statuses, [line]: result }, null, 2) + '\n');
  return result;
}
