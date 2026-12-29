/** The five luxury lines, with prices and dates as their own sites gave them on 2026-12-29. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { normalise } from '../lib/normalise.ts';
import type { RawSailing, Sailing } from '../lib/types.ts';
import { parseNode, price as atlasPrice } from '../scrapers/atlas.ts';
import { cabinFor, parseHit as crystalHit, parseSuites, readSuites } from '../scrapers/crystal.ts';
import { parseVoyage } from '../scrapers/four-seasons.ts';
import { parseDoc } from '../scrapers/seabourn.ts';
import { parseFares, parseHit } from '../scrapers/silversea.ts';
import { toSend } from '../send.ts';

const saved = (line: string, raw: RawSailing) => normalise(line, raw, '2026-12-29') as Sailing;
const fares = (s: Sailing) => s.fares.map(f => [f.cabin, f.amount]);

test('Seabourn: the public price of each suite type, and no fare for a missing one', () => {
  const doc = {
    cruiseId: '6937', departDate: '2029-05-26T00:00:00Z', arrivalDate: '2029-06-09T00:00:00Z', duration: 14, shipName: 'Seabourn Quest#@#SQ',
    contentPath: '/find-a-cruise/e9n14j/6937', price_USD_OV_anonymous_d: 7999, price_USD_VS_anonymous_d: 10999, price_USD_PH_anonymous_d: 15999,
    price_USD_PS_anonymous_d: -1, price_USD_OW_anonymous_d: 0, taxesAndFeesCombined_USD_anonymous: true,
  };
  const s = saved('seabourn', parseDoc(doc));
  assert.deepEqual(fares(s), [['OCEANVIEW', 799900], ['BALCONY', 1099900], ['SUITE', 1599900]]);
  assert.equal(s.ship, 'Seabourn Quest');
  assert.equal(s.soldOut, undefined);
  assert.deepEqual(saved('seabourn', parseDoc({ ...doc, price_USD_OV_anonymous_d: 0 })).soldOut, ['OCEANVIEW']);
  assert.equal(s.bookingUrl, 'https://www.seabourn.com/en/us/find-a-cruise/e9n14j/6937');
  // In Germany the search answers in euros, and visitors get the site for Europe.
  const europe = parseDoc({ ...doc, price_EUR_OV_anonymous_d: 7499 }, 'DE');
  assert.deepEqual(europe.fares, [{ cabin: 'OCEANVIEW', price: 7499, currency: 'EUR' }]);
  assert.equal(europe.bookingUrl, 'https://www.seabourn.com/en/eu/find-a-cruise/e9n14j/6937');
  assert.deepEqual(saved('seabourn', parseDoc({ ...doc, soldOut: true })).fares, []);
  assert.equal(saved('seabourn', parseDoc({ ...doc, taxesAndFeesCombined_USD_anonymous: false })).taxesIncluded, false);
});

test('Silversea: the lowest fare on sale of each suite type, never a waitlisted one', () => {
  const prices = { suitePrices: [
    { suiteCategory: 'CV', prices: [{ fare: 'Basic', price: { type: 'discounted', amount: 7900, originalAmount: 9400 } }, { fare: 'Plus', price: { type: 'discounted', amount: 9900 } }] },
    { suiteCategory: 'VI', prices: [{ fare: 'Basic', price: { type: 'waitlist' } }] },
    { suiteCategory: 'ME', prices: [{ fare: 'Basic', price: { type: 'price', amount: 11200 } }] },
  ] };
  assert.equal(parseFares(prices).length, 3);
  const s = saved('silversea', parseHit({
    objectID: 'SL270721012', days: 12, departurePort: { itineraryDate: '2027-07-21', city: { en: 'Southampton' } }, arrivalPort: { itineraryDate: '2027-08-02' },
    cruiseName: { en: 'Norway &amp; Denmark' }, content: { shipName: 'Silver Spirit', url: { en: '/destinations/x-sl270721012.html' } },
  }, prices));
  assert.deepEqual(fares(s), [['BALCONY', 790000], ['SUITE', 1120000]]);
  assert.equal(s.itinerary, 'Norway & Denmark');
  assert.deepEqual(parseFares(null), []);
});

test('Four Seasons: the price is for the suite, so half of it per person', () => {
  const [raw] = parseVoyage({
    slug: 'grand-med', title: 'Grand Mediterranean *featuring* Taormina', parentRegion: ['mediterranean'], sailActivities: ['Salerno', 'At Sea', 'Dubrovnik'],
    itineraries: [{ voyageId: 'FS-I-270725-009', sailDays: 9, fromDate: '2027-07-25T13:00:00', toDate: '2027-08-03T10:00:00', ship: 'Four Seasons I', price: 32900, currency: 'USD' }],
  });
  const s = saved('four-seasons', raw!);
  assert.deepEqual(fares(s), [['SUITE', 1645000]]);
  assert.deepEqual([s.sailDate, s.returnDate, s.region, s.itinerary], ['2027-07-25', '2027-08-03', 'Mediterranean', 'Grand Mediterranean featuring Taormina']);
  assert.deepEqual(s.ports, ['Salerno', 'Dubrovnik']);
});

test('Atlas: a promotion comes off and taxes go on, as its page does. Other prices are ready to show', () => {
  const kobe = { itinPortCharges: '660.00', itinTotalPricePo: 12377, itinPromotionsPo: { promotionGuests: 2, promotionValue: -2475.4 },
    itinTotalPriceV1: 16488, itinPromotionsV1: { promotionGuests: 2, promotionValue: -3297.6 } };
  assert.equal(Math.round(atlasPrice(kobe, 'Po')!), 11799);
  assert.equal(Math.round(atlasPrice(kobe, 'V1')!), 15499);
  assert.equal(atlasPrice({ itinTotalPriceOg: 5173.1, itinPromotionsOg: { promotionValue: null }, itinPortCharges: '440' }, 'Og'), 5173.1);
  assert.equal(atlasPrice({ ...kobe, itinPortCharges: null }, 'Po'), null);
  assert.equal(atlasPrice(kobe, 'Ao'), null);
  const s = saved('atlas', parseNode({ title: '8-Night Las Palmas to Malaga 4.15.27', slug: '8-night-las-palmas-to-malaga-4-15-27', itineraryFieldGroup: {
    itinCode: 'WTR270415', itinBegDate: '2027-04-15T00:00:00+00:00', itinEndDate: '2027-04-23T00:00:00+00:00', itinDuration: 8, itinTotalPriceOg: 5173.1, itinTotalPriceV2: 6253.1,
    itinPort: [{ itinPortComments: 'Las Palmas, Spain' }, { itinPortComments: 'Strait of Gibraltar Scenic Navigation' }, { itinPortComments: 'Málaga, Spain' }],
  } }));
  assert.equal(s.itinerary, '8-Night Las Palmas to Malaga');
  assert.deepEqual(fares(s), [['OCEANVIEW', 517310], ['BALCONY', 625310]]);
  assert.deepEqual(s.ports, ['Las Palmas, Spain', 'Málaga, Spain']);
});

test('Crystal: US prices of rooms on sale for two, at the price its page shows now', () => {
  const suite = { category: 'Premium Ocean View', currency: 'USD', availability: 5, portCharge: 600, priceDouble: 4700, priceDoubleEBB10: 3760, priceDoubleEBB20: 3760 };
  assert.deepEqual(parseSuites([suite, { ...suite, currency: 'GBP', priceDouble: 100 }, { ...suite, availability: 0, priceDouble: 90 },
    { ...suite, category: 'Single Ocean View', priceDouble: 80 }, { ...suite, category: 'Aquamarine Suite', priceDouble: 6700, priceDoubleEBB10: null, priceDoubleEBB20: null }]),
  [{ cabin: 'OCEANVIEW', price: 4360, currency: 'USD' }, { cabin: 'SUITE', price: 7300, currency: 'USD' }]);
  const pounds = { ...suite, currency: 'GBP', portCharge: 400, priceDouble: 3800, priceDoubleEBB10: 3420, priceDoubleEBB20: 3420 };
  assert.deepEqual(parseSuites([suite, pounds], 'GBP'), [{ cabin: 'OCEANVIEW', price: 3820, currency: 'GBP' }]);
  assert.deepEqual(crystalHit({ slug: 'x', isOnWaitList: true }, [suite]).fares, []);
  assert.equal(cabinFor('PREMIUM VERANDA'), 'BALCONY');
  assert.equal(cabinFor('SAPPHIRE VERANDA SUITE'), 'SUITE');
  assert.deepEqual(readSuites('<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"result":{"suites":[1]}}}}</script>'), [1]);
  assert.throws(() => readSuites('<html>maintenance</html>'));
});

test('lines not approved for the site yet are saved but not sent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'send-'));
  mkdirSync(join(dir, 'latest'));
  for (const line of ['disney', 'viking', 'crystal']) writeFileSync(join(dir, 'latest', `${line}.json`), '{}');
  assert.deepEqual(toSend(dir).map(i => i.line), ['crystal', 'disney']);
});
