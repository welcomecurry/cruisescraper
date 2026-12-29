import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lineToSend, toSend } from '../send.ts';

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
