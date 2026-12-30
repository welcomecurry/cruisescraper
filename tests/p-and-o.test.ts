import assert from 'node:assert/strict';
import { test } from 'node:test';
import scraper, { parseFare, parseVoyage } from '../scrapers/p-and-o.ts';
import { normalise } from '../lib/normalise.ts';

const hit = {
  cruiseId: 'K701A', itineraryId: 'K701A', isFlightIncluded: false, isSellable: true, isSoldOut: false,
  shipId: 'AR', shipName: 'Arvia', duration: 2, departDate: '2027-01-01T00:00:00Z', arrivalDate: '2027-01-03T00:00:00Z',
  embarkPortCode: 'BGI',
  cabins: [{ cruiseId: 'K701A', roomTypeId: 'B', party: 2, availableParties: [1, 2], isFlightIncluded: false, lowerPrice: 1919, totalPrice: 3838 }],
};
const detail = {
  id: 'K701A', brand: 'po', locale: 'en_GB', duration: 2, shipId: { id: 'AR', txName: 'Arvia' },
  departDate: '2027-01-01T00:00:00.000Z', arrivalDate: '2027-01-03T00:00:00.000Z',
  txCruiseShortName: 'Caribbean', embarkPortCode: { id: 'BGI', name: 'Bridgetown, Barbados' },
  disembarkPortCode: { id: 'FDF', name: 'Fort de France, Martinique' },
  portsImage: [{ id: 'BGI', txName: 'Bridgetown, Barbados' }, { id: 'FDF', txName: 'Fort de France, Martinique' }],
  portsOfCalls: JSON.stringify([{ dayIndicator: '1', portId: 'BGI', departTime: ' 18:00:00' },
    { dayIndicator: '2', portId: 'ATSEADAY' }, { dayIndicator: '3', portId: 'FDF', arrivalTime: ' 07:00:00' }]),
};

test('P&O uses a public twin-share fare, not the total, a single cabin nor a flight package', () => {
  assert.deepEqual(parseFare(hit, 'B'), [{ cabin: 'BALCONY', price: 1919, currency: 'GBP' }]);
  assert.deepEqual(parseFare(hit, 'I'), []);
  assert.deepEqual(parseFare({ ...hit, isFlightIncluded: true }), []);
  assert.deepEqual(parseFare({ ...hit, isSoldOut: true }), []);
  for (const change of [{ party: 1 }, { availableParties: [1] }, { isFlightIncluded: true }, { totalPrice: 1919 }, { lowerPrice: 0 }, { cruiseId: 'OTHER' }]) {
    assert.deepEqual(parseFare({ ...hit, cabins: [{ ...hit.cabins[0], ...change }] }), []);
  }
});

test('P&O matches itinerary identity and dates, explicit route and GBP price', () => {
  const raw = parseVoyage(hit, detail, parseFare(hit));
  const s = normalise(scraper.line, raw, '2026-12-30', 'GBP');
  assert.ok(!('rejected' in s));
  if ('rejected' in s) return;
  assert.equal(s.id, 'p-and-o:K701A:2027-01-01');
  assert.equal(s.fares[0]?.amount, 191900);
  assert.deepEqual(s.schedule?.map(x => [x.day, x.port]), [[1, 'Bridgetown, Barbados'], [2, null], [3, 'Fort de France, Martinique']]);
  assert.equal(parseVoyage({ ...hit, shipName: undefined }, detail, []).ship, 'Arvia');
  assert.match(s.bookingUrl!, /pocruises\.com\/find-a-cruise\/K701A\/K701A$/);
  assert.throws(() => parseVoyage(hit, { ...detail, id: 'OTHER' }, []), /metadata mismatch/);
  assert.throws(() => parseVoyage(hit, { ...detail, locale: 'en_US' }, []), /metadata mismatch/);
  assert.throws(() => parseVoyage(hit, { ...detail, shipId: 'DIFFERENT' }, []), /metadata mismatch/);
  assert.throws(() => parseVoyage(hit, { ...detail, departDate: '2027-01-02' }, []), /metadata mismatch/);
  assert.deepEqual(scraper.markets, ['GB']);
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plan } from '../plan.ts';
import { lineToSend, readsToSend, toSend } from '../send.ts';

test('P&O runs in the UK market and sends GB as its lead after app-side approval', () => {
  assert.ok(plan('between').includes('p-and-o:GB'));
  assert.ok(!plan('between').includes('p-and-o'));
  const dir = mkdtempSync(join(tmpdir(), 'po-send-'));
  try {
    const path = join(dir, 'markets', 'GB', 'latest');
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'p-and-o.json'), '{}');
    const lead = { line: 'p-and-o', market: 'GB', leads: true };
    assert.deepEqual(toSend(dir), [lead]);
    assert.deepEqual(toSend(dir, false), [lead]);
    const history = join(dir, 'markets', 'GB', 'history', 'p-and-o');
    mkdirSync(history, { recursive: true });
    writeFileSync(join(history, '2026-12.ndjson'), 'rows');
    assert.deepEqual(lineToSend(dir, lead), { file: {}, history: { '2026-12': 'rows' } });
    const check = join(dir, 'markets', 'GB', 'checks', 'p-and-o');
    mkdirSync(check, { recursive: true });
    writeFileSync(join(check, '2026-12.ndjson'), JSON.stringify(['2026-12-30T18:00:00Z', 'ok', 392, 1428, 0]) + '\n');
    assert.deepEqual(readsToSend(dir, new Date('2026-12-31T00:00:00Z')), [{ line: 'p-and-o', market: 'GB', at: '2026-12-30T18:00:00Z', status: 'ok', sailings: 392, fares: 1428, message: null }]);
  } finally { rmSync(dir, { recursive: true }); }
});
