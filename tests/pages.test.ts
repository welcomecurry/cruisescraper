/** Azamara, Cunard, Princess, Explora, Virgin and Oceania, with prices and dates as their own sites gave them on 2026-12-29. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalise } from '../lib/normalise.ts';
import type { RawSailing, Sailing } from '../lib/types.ts';
import * as azamara from '../scrapers/azamara.ts';
import * as cunard from '../scrapers/cunard.ts';
import { parseJourney } from '../scrapers/explora.ts';
import { parseCruise } from '../scrapers/oceania.ts';
import * as princess from '../scrapers/princess.ts';
import * as virgin from '../scrapers/virgin-voyages.ts';

const saved = (line: string, raw: RawSailing) => normalise(line, raw, '2026-12-29') as Sailing;
const fares = (s: Sailing) => s.fares.map(f => [f.cabin, f.amount]);
const ld = (node: unknown) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`;

test('Azamara: a price per room type on sale, and only cruises that have not left', () => {
  const page = (rooms: string) => ld({
    '@type': 'TouristTrip', sku: 'PR290204-015', name: 'WEST AFRICA CRUISE: LOME & PRAIA', departureTime: '2029-02-04', arrivalTime: '2029-02-19',
    additionalProperty: [{ name: 'Ship', value: 'Azamara Pursuit' }], itinerary: { itemListElement: [{ item: { name: 'Cape Town, South Africa' } }, { item: { name: 'Lome, Togo' } }] },
  }) + rooms + '<p>All taxes, fees &amp; local charges included.</p>';
  const room = (name: string, price: string) => `<div class="features-header"><h3>${name}</h3>${price}</div>`;
  const gone = '<div class="card stateroom-card big-lift"><div class="card-headline ">Veranda\n Stateroom\n</div><p class="price">Sold Out</p></div>';
  const price = (n: number) => `<span class="price" data-price="${n}" data-currency="USD">`;
  const s = saved('azamara', azamara.parsePage(page(room('Club Interior', price(4799)) + room('Club Veranda', '') + gone + room('Club Ocean Suite', price(12999))), 'https://www.azamara.com/cruises/x'));
  assert.deepEqual(fares(s), [['INTERIOR', 479900], ['SUITE', 1299900]]);
  assert.deepEqual(s.soldOut, ['BALCONY']);
  assert.deepEqual([s.itinerary, s.ship, s.nights], ['West Africa Cruise: Lome & Praia', 'Azamara Pursuit', 15]);
  const map = ['https://www.azamara.com/cruises/pr290204-015-lome', 'https://www.azamara.com/cruises/pr260204-015-lome', 'https://www.azamara.com/gb/cruises/pr290204-015-lome'];
  assert.deepEqual([azamara.cruisePages(map, 'US', '2026-12-29'), azamara.cruisePages(map, 'GB', '2026-12-29')], [[map[0]], [map[2]]]);
});

test('Cunard: no single cabins, forced flights or zero prices, and taxes go on where they are apart', () => {
  const p = (price: number, o = {}) => ({ price: [{ price, tax: 100, flight: { flightRequired: false }, ...o }] });
  const data = { taxAndFeesCombined: true, isSellable: true, shipCode: 'QA', currencyCode: 'USD', roomTypes: [
    { name: 'Inside', categories: [{ name: 'Single Inside', ...p(900) }, { name: 'Inside', ...p(1200) }, { name: 'Inside', ...p(1000, { flight: { flightRequired: true } }) }] },
    { name: 'Balcony', categories: [{ name: 'Balcony', ...p(0) }] }, { name: 'Queens Grills', categories: [{ name: 'Suite', ...p(9000) }] }] };
  const hit = { cruiseCode: 'H702', departureDate: '2027-01-03', arrivalDate: '2027-01-10', duration: 7, cruiseShortName: 'Western Europe (H702)', itineraryId: 'I7',
    departurePortName: 'Southampton', arrivalTimeAtPortIds: ['1#@#SOU', '2#@#LEH', '3#@#SOU'] };
  const s = saved('cunard', cunard.parseVoyage(hit, data, 'en_US', new Map([['SOU', 'Southampton, England'], ['LEH', 'Le Havre, France']])));
  assert.deepEqual(fares(s), [['INTERIOR', 120000], ['SUITE', 900000]]);
  assert.deepEqual(s.soldOut, ['BALCONY']);
  assert.deepEqual([s.ship, s.itinerary, s.bookingUrl], ['Queen Anne', 'Western Europe', 'https://www.cunard.com/en-us/find-a-cruise/I7/H702']);
  assert.equal(cunard.parsePrices({ ...data, taxAndFeesCombined: false })[0]!.price, 1300);
  assert.deepEqual(cunard.parseVoyage(hit, undefined, 'en_US', new Map()).fares, []);
});

test('Princess: a price per room type in stock, with the dates of its first and last day', () => {
  const offer = (name: string, price: number, availability = 'InStock') => ({ name, price, priceCurrency: 'USD', availability: `https://schema.org/${availability}` });
  const stop = (name: string, description: string) => ({ item: { name, description } });
  const page = ld({ '@type': 'TouristTrip', '@id': 'https://www.princess.com/itinerary-details/?voyageCode=H811A/', name: '16-Day Hawaii', subjectOf: { name: 'Crown Princess' },
    itinerary: { itemListElement: [stop('Los Angeles, California', 'Wed, Mar 29, 2028 (04:00 PM)'), stop('At Sea', 'Thu, Mar 30, 2028'), stop('Hilo, Hawaii', 'Mon, Apr 3, 2028'), stop('Los Angeles, California', 'Fri, Apr 14, 2028 (07:00 AM)')] },
    offers: { offers: [offer('Interior', 1899), offer('Mini-Suite', 3999), offer('Suite', 6999, 'SoldOut')] } });
  const s = saved('princess', princess.parsePage(page, 'H811A'));
  assert.deepEqual(fares(s), [['INTERIOR', 189900], ['MINI_SUITE', 399900]]);
  assert.deepEqual([s.sailDate, s.returnDate, s.nights, s.itinerary, s.ship], ['2028-03-29', '2028-04-14', 16, 'Hawaii', 'Crown Princess']);
  assert.equal(s.schedule, undefined, 'days are missing on this short page');
  assert.deepEqual(princess.scheduleOf([stop('Los Angeles, California', 'Wed, Mar 29, 2028 (04:00 PM)').item, stop('At Sea', 'Thu, Mar 30, 2028').item, stop('Hilo, Hawaii', 'Fri, Mar 31, 2028 (07:00 AM - 12:30 PM)').item])
    .map(d => [d.day, d.port, d.arrive, d.depart]), [[1, 'Los Angeles, California', undefined, '16:00'], [2, null, undefined, undefined], [3, 'Hilo, Hawaii', '07:00', '12:30']]);
  assert.throws(() => princess.parsePage('<html>maintenance</html>', 'H811A'));
});

test('Explora: the price for two sharing, and the page of the journey', () => {
  const product = { ec_product_id: 'EO20270518CPHREY', ec_name: 'An Extended Journey', ec_category: ['Northern Europe, Iceland & Greenland'], ec_item_group_id: 'CPHREY-15-V1',
    clickUri: 'product://CAT_US_en_USD/EO20270518CPHREY', additionalFields: { ec_prd_start_date_day: '2027-05-18', ec_prd_end_date_day: '2027-06-02', ec_prd_duration_days: 15,
      ec_prd_ship_name: 'EXPLORA IV', ec_prd_start_port: 'Copenhagen', ec_prd_start_country: 'Denmark', ec_prd_intermediate_ports_names: ['Copenhagen', 'Aarhus'], ec_prd_destination_id: ['ICE'], ec_prd_price_double_sellingprice: 11210 } };
  const s = saved('explora', parseJourney(product, undefined));
  assert.deepEqual([fares(s), s.ship, s.bookingUrl], [[['SUITE', 1121000]], 'Explora IV', 'https://explorajourneys.com/us/en/destinations-globe/ice/journeys/cphrey-15-v1?id-journey=EO20270518CPHREY']);
  product.additionalFields.ec_prd_price_double_sellingprice = 0;
  assert.deepEqual(parseJourney(product, undefined).fares, []);
});

test('Virgin: half of the total for two, and only cabins on sale', () => {
  const cabin = (name: string, amount: number, isAvailable = true) => ({ code: name.toUpperCase(), submetas: [{ name, isAvailable, lowestAvailablePrice: { totalPrice: { amount, currencyCode: 'USD' } } }] });
  const sailing = { packageCode: '5NTC', startDate: '2027-01-09', endDate: '2027-01-14', duration: 5, shipCode: 'SC', homePort: 'MIA', region: 'CARIBB', ports: ['MIA', 'GDT', 'BIM'] };
  const s = saved('virgin-voyages', virgin.parseSailing(sailing, [cabin('The Insider', 1800, false), cabin('The Sea Terrace', 2206), cabin('Solo Insider', 1500)], 'USD'));
  assert.deepEqual(fares(s), [['BALCONY', 110300]]);
  assert.deepEqual([s.ship, s.itinerary, s.ports[1]], ['Scarlet Lady', 'Grand Turk & Bimini Beach Club', 'Grand Turk, Turks and Caicos']);
  assert.match(s.bookingUrl!, /packageCode=5NTC&voyageId=SC2701095NTC/);
});

test('Oceania: only categories on sale, not those with a waiting list, and no days at sea', () => {
  const row = (name: string, price: string, state: string) => `<tr class="category-row"> <td class="fare-suite-cat"> <a><span class="cat-name">${name}</span></a> </td> <td class="fare-fare1">$33,698</td>
    <td class="fare-fare2">${price}</td> <td class="fare-availabilty"> <a href="/plan-a-cruise/NAU270105/">${state}</a> </td> </tr>`;
  const port = (name: string) => `<td class="itin-port-name"> <a><span>${name}</span></a> </td>`;
  const page = port('Singapore, Singapore') + port('At Sea') + port('Phuket, Thailand') + port('Bali (Benoa), Indonesia') + 'Displayed fares are per person, based on double occupancy and include promotional pricing.' +
    row('OS - Owner’s Suite', '$16,849', 'Wait List') + row('A1 - Concierge Level Veranda', '$8,449', 'Available') + row('B1 - Veranda Stateroom', '$7,999', 'Wait List') + row('F - Inside Stateroom', '$5,149', 'Available') + row('G - Inside Stateroom', '$5,099', 'Guaranteed') + row('B5 - French Veranda', '$6,899', 'Wait List');
  const hit = { id: 'NAU270105', voyageName: 'MALAY & INDONESIAN SHORES', duration: 12, shipName: 'Oceania Nautica', embarkDate: 'January 5, 2027', debarkDate: 'January 17, 2027', embarkPortName: 'Singapore', primaryRegion: 'asia' };
  const s = saved('oceania', parseCruise(hit, page));
  assert.deepEqual(fares(s), [['INTERIOR', 509900], ['BALCONY', 844900]]);
  assert.deepEqual(s.soldOut, ['OCEANVIEW', 'SUITE']);
  assert.deepEqual([s.itinerary, s.sailDate, s.region, s.ports.length], ['Malay & Indonesian Shores', '2027-01-05', 'Asia', 3]);
  assert.throws(() => parseCruise(hit, '<html>maintenance</html>'));
});
