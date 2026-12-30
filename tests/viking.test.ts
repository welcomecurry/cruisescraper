import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalise } from '../lib/normalise.ts';
import { parseFares, parseSailing, portsFromDirection, readSearch, pricingPage, isoReturn } from '../scrapers/viking.ts';

const hit = {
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
