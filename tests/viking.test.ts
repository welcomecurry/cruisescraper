import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalise } from '../lib/normalise.ts';
import { runScraper } from '../lib/run.ts';
import viking, { localPrice, parseFares, parseSailing, portsFromDirection, readSearch, pricingPage, isoReturn, verifyFareBasis, VIKING_EDITIONS } from '../scrapers/viking.ts';

const hit = {
  Id: 'iconic-western-mediterranean/2027/01/US/USD/13/EBS',
  TcmId: 'iconic-western-mediterranean', VoyageName: 'Iconic Western Mediterranean',
  Direction: 'Barcelona to Rome (Civitavecchia)', Days: 8,
  PageUrl: '/oceans/cruise-destinations/western-mediterranean/iconic-western-mediterranean/index.html?startLocation=barcelona&endLocation=rome&year=2027',
  Cities: ['Barcelona', 'Marseille', 'Rome (Civitavecchia)'],
  Regions: ['Europe', 'Mediterranean'],
  ItineraryDays: ['Day 1: Barcelona', 'Day 2: At sea', 'Day 3: Marseille', 'Day 4: Marseille', 'Day 5: Marseille', 'Day 6: Marseille', 'Day 7: Marseille', 'Day 8: Rome (Civitavecchia)'],
  ItineraryTcmId: '2027-barcelona-rome',
};
const sailing = {
  DepartureDateString: '20270102', Ship: 'OVS', PackageCode: 'OVS270102',
  CruiseName: hit.VoyageName, sailingKey: '20270102|OVS270102|OVS', cruiseDirection: hit.Direction,
  cruiseDirectionCode: 'bar-rom', cruiseDurationWithYear: 'Jan 2 - Jan 9, 2027',
  shipType: 'Viking Vesta', year: '2027', soldOut: false, availableSuiteTypes: ['suite', 'veranda'],
  stateroomSummary: [
    { typeName: 'suite', availability: '1 left', priceRange: '$6,299', lowestCruisePrice: 6299 },
    { typeName: 'veranda', availability: 'Limited Availability', priceRange: '$3,399', lowestCruisePrice: 3399 },
  ],
};

test('Viking: public itinerary data is parsed as JSON, including braces in text', () => {
  const model = { PageData: { Success: true, Value: { Results: [hit], CurrentPromoCode: 'EBS' } } };
  const html = '<script>window.app.superfac.viewModel = ' + JSON.stringify(model) + ';</script>';
  assert.deepEqual(readSearch(html), { hits: [hit], offerCode: 'EBS' });
  assert.equal(pricingPage(hit).pathname.endsWith('/pricing.html'), true);
  assert.throws(() => readSearch('<html>maintenance</html>'));
  assert.throws(() => pricingPage({ ...hit, PageUrl: 'https://example.com/index.html' }));
});

test('Viking: available per-room-type fare, no generic from-price', () => {
  assert.deepEqual(parseFares(sailing), { fares: [
    { cabin: 'SUITE', price: 6299, currency: 'USD' }, { cabin: 'BALCONY', price: 3399, currency: 'USD' },
  ] });
  assert.deepEqual(parseFares({ ...sailing, soldOut: true }), { fares: [], soldOut: 'all' });
  assert.deepEqual(parseFares({ ...sailing, stateroomSummary: [{ ...sailing.stateroomSummary[0]!, availability: 'Wait List' }] }), { fares: [], soldOut: ['SUITE'] });
  assert.deepEqual(parseFares({ ...sailing, stateroomSummary: [{ ...sailing.stateroomSummary[0]!, priceRange: '$6,399' }] }), { fares: [] });
  assert.deepEqual(parseFares({ ...sailing, stateroomSummary: [] }), { fares: [] });
});

test('Viking: dates, direction and precise template days; no inferred reversed itinerary', () => {
  const raw = parseSailing(hit, sailing);
  const result = normalise('viking', raw, '2026-12-30');
  assert.ok(!('rejected' in result));
  assert.equal(result.nights, 7);
  assert.equal(result.ship, 'Viking Vesta');
  assert.equal(result.sailDate, '2027-01-02');
  assert.equal(result.returnDate, '2027-01-09');
  assert.equal(new URL(result.bookingUrl!).searchParams.get('voyageId'), 'OVS270102');
  assert.deepEqual(result.fares.map(f => [f.cabin, f.amount]), [['BALCONY', 339900], ['SUITE', 629900]]);
  assert.equal(result.schedule?.[1]?.port, null);
  const reverse = parseSailing(hit, { ...sailing, cruiseDirection: 'Rome (Civitavecchia) to Barcelona' });
  assert.deepEqual(reverse.ports, ['Rome (Civitavecchia)', 'Barcelona']);
  assert.equal(reverse.schedule, undefined);
  assert.equal(reverse.departurePort, 'Rome (Civitavecchia)');
  const changedYear = parseSailing(hit, { ...sailing, DepartureDateString: '20280102', cruiseDurationWithYear: 'Jan 2 - Jan 9, 2028' });
  assert.equal(changedYear.schedule, undefined);
  assert.deepEqual(portsFromDirection('Roundtrip San Juan, Puerto Rico'), ['San Juan, Puerto Rico']);
  assert.equal(isoReturn('Dec 30, 2026 - Jan 6, 2027'), '2027-01-06');
});


test('Viking: foreign finder must confirm market AND currency; links stay on country origin', () => {
  const html = (r: typeof hit) => '<script>window.app.superfac.viewModel = ' + JSON.stringify({ PageData: { Success: true, Value: { Results: [r], CurrentPromoCode: 'EBS' } } }) + ';</script>';
  for (const market of ['CA', 'GB', 'AU'] as const) {
    const e = VIKING_EDITIONS[market];
    const local = { ...hit, Id: `voyage/2027/01/${market}/${e.currency}/13/EBS` };
    assert.equal(readSearch(html(local), market).hits[0]!.Id, local.Id);
    assert.equal(pricingPage(local, market).origin, e.site);
    assert.throws(() => readSearch(html(hit), market), /price edition/);
    assert.throws(() => readSearch(html({ ...local, Id: local.Id.replace(e.currency, 'USD') }), market), /price edition/);
    assert.throws(() => readSearch(html({ ...local, Id: '' }), market), /price edition/);
    assert.throws(() => pricingPage({ ...local, PageUrl: 'https://www.vikingcruises.com' + local.PageUrl }, market), /unexpected pricing path/);
  }
  assert.equal(readSearch(html({ ...hit, Id: 'voyage/2027/01/UK/GBP/13/EBS' }), 'GB').hits.length, 1);
});

test('Viking: native currency formats and identical sailing IDs across country editions', () => {
  const examples = { CA: ['CAD $3,399', 'CA$3,399', '$3,399'], GB: ['£3,399', 'GBP 3,399'], AU: ['AU$3,399', 'A$3,399', '$3,399'] } as const;
  const us = normalise('viking', parseSailing(hit, sailing), '2026-12-30', 'USD');
  assert.ok(!('rejected' in us));
  for (const market of ['CA', 'GB', 'AU'] as const) {
    for (const label of examples[market]) assert.equal(localPrice(label, market), 3399);
    assert.equal(localPrice('US$3,399', market), null);
    const local = { ...sailing, availableSuiteTypes: ['veranda'], stateroomSummary: [{ ...sailing.stateroomSummary[1]!, priceRange: examples[market][0] }] };
    const raw = parseSailing(hit, local, market);
    const result = normalise('viking', raw, '2026-12-30', VIKING_EDITIONS[market].currency);
    assert.ok(!('rejected' in result));
    assert.equal(result.id, us.id);
    assert.equal(new URL(result.bookingUrl!).origin, VIKING_EDITIONS[market].site);
    assert.deepEqual(result.fares, [{ cabin: 'BALCONY', amount: 339900, currency: VIKING_EDITIONS[market].currency }]);
  }
  assert.equal(localPrice('$3,399', 'GB'), null);
  assert.equal(localPrice('£3,399', 'AU'), null);
  assert.equal(localPrice('AU$3,399', 'CA'), null);
  assert.equal(localPrice('CA$3,399', 'US'), null);
  assert.equal(isoReturn('2 Jan - 9 Jan 2027'), '2027-01-09');
});

test('Viking: official fare-basis checks fail closed on other editions', () => {
  const us = 'Cruise fares listed are cruise only in U.S. dollars, per person, based on double occupancy';
  const ca = 'Cruise fares listed are cruise only in CAD dollars, per person, based on double occupancy and for CA residents only.';
  const gb = 'From £2,190. All prices are per-person based on double occupancy and reflect our current offers.';
  const au = 'All prices are in Australian dollars, per-person, based on double occupancy and reflect our current offers.';
  verifyFareBasis(us, 'US'); verifyFareBasis(ca, 'CA'); verifyFareBasis(gb, 'GB'); verifyFareBasis(au, 'AU');
  for (const market of ['CA', 'GB', 'AU'] as const) assert.throws(() => verifyFareBasis(us, market));
  assert.throws(() => verifyFareBasis(ca, 'AU'));
  assert.throws(() => verifyFareBasis('From $2,190. All prices are per-person based on double occupancy', 'GB'));
});

test('Viking: regional 403 stops immediately and cannot produce publishable fares', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('Forbidden', { status: 403 }); });
  for (const market of ['CA', 'GB', 'AU'] as const) {
    calls = 0;
    const result = await runScraper(viking, { market, log: () => {} });
    assert.equal(calls, 1);
    assert.equal(result.report.status, 'failed');
    assert.match(result.report.message ?? '', /refused.*403/);
    assert.equal(result.file.sailings.length, 0);
  }
});
