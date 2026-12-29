import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lineToSend } from '../send.ts';

test('sends the current fares and the newest two months of price changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'send-'));
  mkdirSync(join(dir, 'latest'));
  mkdirSync(join(dir, 'history', 'ncl'), { recursive: true });
  writeFileSync(join(dir, 'latest', 'ncl.json'), '{"line":"ncl"}');
  for (const month of ['2027-01', '2026-11', '2026-12']) writeFileSync(join(dir, 'history', 'ncl', `${month}.ndjson`), month);
  assert.deepEqual(lineToSend(dir, 'ncl'), { file: { line: 'ncl' }, history: { '2026-12': '2026-12', '2027-01': '2027-01' } });
  assert.equal(Object.keys(lineToSend(dir, 'ncl', Infinity).history).length, 3);
  rmSync(dir, { recursive: true });
});
