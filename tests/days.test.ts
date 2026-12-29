/** The port of each day, and Holland America's ports of call, as the lines' own pages gave them on 2026-12-29. */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pagePorts, withPorts } from '../lib/hal-group.ts';
import { refused, runScraper } from '../lib/run.ts';
import { checkSchedule } from '../lib/normalise.ts';
import type { Context, RawSailing } from '../lib/types.ts';
import { scheduleOf as azamara } from '../scrapers/azamara.ts';
import { scheduleOf as cunard } from '../scrapers/cunard.ts';
import { scheduleOf as msc } from '../scrapers/msc.ts';
import { clock, scheduleOf as oceania } from '../scrapers/oceania.ts';

test('Azamara: the date beside each port says which day it is', () => {
  const li = (port: string, date: string) => `<li><span class="itinerary-static-list__port">${port}</span> <time datetime="${date}">${date}</time></li>`;
  assert.deepEqual(azamara(li('San Antonio, Chile', '2027-03-10') + li('At Sea', '2027-03-11') + li('Iquique, Chile', '2027-03-12'), '2027-03-10'),
    [{ day: 1, port: 'San Antonio, Chile' }, { day: 2, port: null }, { day: 3, port: 'Iquique, Chile' }]);
});

test('Oceania: day and hours of each port, and boarding is no arrival', () => {
  const row = (day: number, port: string, start = '', end = '') => `<tr><td class="itin-date" style="x">Feb</td> <td class="itin-port-name"> <a href="/x/?voyageday=${day}"><span>${port}</span></a> </td>
    <td class="itin-start-time"> <span>${start}</span> </td> <td class="itin-end-time"><span>${end}</span></td></tr>`;
  assert.deepEqual(oceania(row(1, 'Hong Kong, China', 'Embark 1 PM ', '6 PM') + row(2, 'At Sea') + row(3, 'Taipei', '8 AM', '10:30 PM')),
    [{ day: 1, port: 'Hong Kong, China', depart: '18:00' }, { day: 2, port: null }, { day: 3, port: 'Taipei', arrive: '08:00', depart: '22:30' }]);
  assert.deepEqual([clock('12 AM'), clock('12 PM'), clock('')], ['00:00', '12:00', undefined]);
});

test('Cunard: a day at sea that starts at 23:00 is the next day', () => {
  const hit = { departureDate: '2027-04-05T00:00:00', arrivalTimeAtPortIds: ['2027-04-05T18:00:00Z#@#HAM', '2027-04-05T23:00:00Z#@#ATSEADAY', '2027-04-07T06:00:00Z#@#SOU', '2027-04-08T00:00:00Z#@#ATSEADAY'] };
  const names = new Map([['HAM', 'Hamburg'], ['SOU', 'Southampton']]);
  assert.deepEqual(cunard(hit, names), [{ day: 1, port: 'Hamburg' }, { day: 2, port: null }, { day: 3, port: 'Southampton' }, { day: 4, port: null }]);
  assert.equal(checkSchedule(cunard(hit, names), '2027-04-05', '2027-04-08').schedule?.length, 4);
  assert.deepEqual(cunard(hit, new Map()), []);
});

test('MSC: one entry per day, or none at all', () => {
  const days = [{ name: 'Miami, Florida', portCode: 'MIA' }, { name: 'SEADAY', portCode: 'SEADAY' }, { name: 'Miami, Florida', portCode: 'MIA' }];
  assert.deepEqual(msc({ days }, 2).map(d => d.port), ['Miami, Florida', null, 'Miami, Florida']);
  assert.deepEqual(msc({ days }, 3), []);
});

test('Holland America and Seabourn: saved ports are kept, and only a trip without them would need its page', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ports-')), 'x.json');
  const url = (trip: string, code: string) => `https://www.hollandamerica.com/en/us/find-a-cruise/${trip}/${code}`;
  writeFileSync(file, JSON.stringify({ sailings: [{ bookingUrl: url('a7e07b', 'd738'), ports: ['Seattle', 'Juneau'] }] }));
  const ctx = { market: 'US', log: () => {}, outOfTime: () => true } as unknown as Context;
  const list = [{ code: 'D739', bookingUrl: url('a7e07b', 'd739') }, { code: 'N1', bookingUrl: url('b1', 'n1') }] as RawSailing[];
  assert.deepEqual((await withPorts(ctx, 'x', list, file)).map(s => s.ports), [['Seattle', 'Juneau'], []]);
  const place = (name: string) => ({ item: { name } });
  const trip = { '@type': 'TouristTrip', itinerary: { itemListElement: ['Seattle', 'At Sea', 'Scenic cruising Stephens Passage', 'Juneau', 'Juneau'].map(place) } };
  assert.deepEqual(pagePorts(`<script type="application/ld+json">${JSON.stringify(trip)}</script>`), ['Seattle', 'Stephens Passage', 'Juneau']);
});

test('only the country that leads a line keeps the days, and a refusal is told from other failures', async () => {
  const read = async (line: string, market: 'US' | 'CA') => (await runScraper({ line, minSailings: 0, markets: [market], scrape: async ctx => ctx.add({
    code: 'A', sailDate: '2099-02-01', nights: 1, fares: [], schedule: [{ day: 1, port: 'Miami' }, { day: 2, port: 'Nassau' }] }) }, { market, log: () => {} })).file.sailings[0]!.schedule;
  assert.equal((await read('msc', 'CA'))?.length, 2);
  assert.equal((await read('ncl', 'US'))?.length, 2);
  assert.equal(await read('ncl', 'CA'), undefined);
  const report = (status: 'ok' | 'failed', message: string | null) => refused({ status, message } as never);
  assert.deepEqual([report('failed', 'x asked us to wait 30 minutes'), report('failed', 'only 3 sailings'), report('ok', null)], [true, false, false]);
});
