import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkAlerts, lineToSend, readsToSend, toSend } from '../send.ts';

test('sends the current fares and the newest two months of price changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'send-'));
  mkdirSync(join(dir, 'latest'));
  mkdirSync(join(dir, 'history', 'ncl'), { recursive: true });
  writeFileSync(join(dir, 'latest', 'ncl.json'), '{"line":"ncl"}');
  for (const month of ['2027-01', '2026-11', '2026-12']) writeFileSync(join(dir, 'history', 'ncl', `${month}.ndjson`), month);
  const us = { line: 'ncl', market: 'US', leads: true };
  assert.deepEqual(lineToSend(dir, us), { file: { line: 'ncl' }, history: { '2026-12': '2026-12', '2027-01': '2027-01' } });
  assert.equal(Object.keys(lineToSend(dir, us, Infinity).history).length, 3);
  rmSync(dir, { recursive: true });
});

test('sends the US first, then the country that stands in for it, then the others without history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'send-'));
  const save = (folder: string, line: string) => {
    for (const part of ['latest', join('history', line)]) mkdirSync(join(dir, folder, part), { recursive: true });
    writeFileSync(join(dir, folder, 'latest', `${line}.json`), JSON.stringify({ line, folder }));
    writeFileSync(join(dir, folder, 'history', line, '2026-12.ndjson'), 'rows');
  };
  const names = (countries?: boolean) => toSend(dir, countries).map((i) => `${i.line}:${i.market}`);
  save('', 'ncl');
  assert.deepEqual(names(), ['ncl:US']);
  save('markets/AU', 'msc');
  save('markets/AU', 'ncl');
  assert.deepEqual(names(), ['ncl:US', 'ncl:AU'], 'MSC waits for Canada');
  save('markets/CA', 'msc');
  assert.deepEqual(names(), ['ncl:US', 'msc:CA', 'msc:AU', 'ncl:AU']);
  assert.deepEqual(names(false), ['ncl:US', 'msc:CA']);
  assert.deepEqual(toSend(dir).slice(1, 3).map((i) => lineToSend(dir, i)), [
    { file: { line: 'msc', folder: 'markets/CA' }, history: { '2026-12': 'rows' } },
    { file: { line: 'msc', folder: 'markets/AU' }, history: {} },
  ]);
  rmSync(dir, { recursive: true });
});

test('reports every read of the last two weeks, failed ones too, with the message of the newest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'send-'));
  const checks = (folder: string, line: string, month: string, rows: unknown[][]) => {
    mkdirSync(join(dir, folder, 'checks', line), { recursive: true });
    writeFileSync(join(dir, folder, 'checks', line, `${month}.ndjson`), rows.map((r) => JSON.stringify(r) + '\n').join(''));
  };
  assert.deepEqual(readsToSend(dir), []);
  checks('', 'ncl', '2026-12', [['2026-12-10T04:00:00.000Z', 'ok', 9, 9, 0], ['2026-12-31T20:00:00.000Z', 'ok', 5, 20, 3]]);
  checks('', 'ncl', '2027-01', [['2027-01-01T04:00:00.000Z', 'failed', 0, 0, 0]]);
  writeFileSync(join(dir, 'status.json'), JSON.stringify({ ncl: { finishedAt: '2027-01-01T04:00:00.000Z', message: 'refused' } }));
  checks('markets/CA', 'msc', '2026-12', [['2026-12-31T05:00:00.000Z', 'partial', 2, 4, 1]]);
  assert.deepEqual(readsToSend(dir, new Date('2027-01-01T05:00:00Z')), [
    { line: 'ncl', market: 'US', at: '2026-12-31T20:00:00.000Z', status: 'ok', sailings: 5, fares: 20, message: null },
    { line: 'ncl', market: 'US', at: '2027-01-01T04:00:00.000Z', status: 'failed', sailings: 0, fares: 0, message: 'refused' },
    { line: 'msc', market: 'CA', at: '2026-12-31T05:00:00.000Z', status: 'partial', sailings: 2, fares: 4, message: null },
  ]);
  rmSync(dir, { recursive: true });
});

test('asks for the alerts again while emails are left, and stops when none get through', async () => {
  const calls = async (answers: object[]) => {
    let n = 0;
    const post = (async () => Response.json({ held: [], ...answers[Math.min(n++, answers.length - 1)] })) as typeof fetch;
    await checkAlerts(false, post, async () => 'token');
    return n;
  };
  assert.equal(await calls([{ email: 'off' }]), 1);
  assert.equal(await calls([{ email: { sent: 300, failed: 0, left: 300 } }, { email: { sent: 300, failed: 0, left: 0 } }]), 2);
  assert.equal(await calls([{ email: { sent: 0, failed: 9, left: 50 } }]), 1);
  assert.equal(await calls([{ email: { sent: 1, failed: 0, left: 50 } }]), 8);
});
