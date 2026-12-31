import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { eachLimit, fetchJson, RefusedError, UnexpectedResponseError } from '../lib/http.ts';
import { normalise, toMinor } from '../lib/normalise.ts';
import { portFor, regionFor, regionOfPorts } from '../lib/places.ts';
import { COUNTRIES, due, dueLines, plan, type Read, TURNS } from '../plan.ts';
import { publish } from '../lib/publish.ts';
import { agrees, portsOfCall, readCatalogue, readItineraries, searchFares, scheduleOf, searchSoldOut, taxToAdd, withSolo } from '../lib/royal-group.ts';
import { EURO } from '../lib/markets.ts';
import { runScraper, sameFor } from '../lib/run.ts';
import type { Context, RawSailing, Sailing, Scraper } from '../lib/types.ts';
import carnivalLine, { parseItinerary as carnival } from '../scrapers/carnival.ts';
import { site as celebrity } from '../scrapers/celebrity.ts';
import { parseDoc } from '../scrapers/holland-america.ts';
import hal from '../scrapers/holland-america.ts';
import { bookingUrl as mscUrl, parseCruise } from '../scrapers/msc.ts';
import { parseSailing as disney } from '../scrapers/disney.ts';
import { isCruisetour, parseItinerary as ncl, shipFromCode } from '../scrapers/ncl.ts';

const TODAY = '2026-12-29';
const raw = (o: Partial<RawSailing> = {}): RawSailing =>
  ({ code: 'A1', sailDate: '2027-03-01', fares: [{ cabin: 'INTERIOR', price: 500 }], ...o });

async function serve(t: TestContext, handler: RequestListener) {
  const s = createServer(handler).listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r));
  t.after(() => s.close());
  return `http://127.0.0.1:${(s.address() as { port: number }).port}/x`;
}

test('a brief server error is retried', async t => {
  let n = 0;
  const url = await serve(t, (_, res) => { res.statusCode = ++n < 3 ? 503 : 200; res.end('{"ok":1}'); });
  assert.deepEqual(await fetchJson(url, { backoffMs: 0 }), { ok: 1 });
  assert.equal(n, 3);
});

test('a refusal is not retried', async t => {
  let n = 0;
  const url = await serve(t, (_, res) => { n++; res.statusCode = 403; res.end('no'); });
  await assert.rejects(fetchJson(url, { backoffMs: 0 }), RefusedError);
  assert.equal(n, 1);
});

test('a web page in place of JSON is a clear error', async t => {
  const url = await serve(t, (_, res) => res.end('<!DOCTYPE html>'));
  await assert.rejects(fetchJson(url), UnexpectedResponseError);
});

test('eachLimit stops when told, and reports failures', async () => {
  let n = 0;
  assert.equal(await eachLimit([1, 2, 3, 4], 1, 0, async () => { n++; }, () => n >= 2), 2);
  assert.equal(await eachLimit([1, 2, 3], 1, 0, async i => { if (i === 2) throw new Error('one bad sailing'); }), 2);
  await assert.rejects(eachLimit(Array(20).fill(0), 2, 0, async () => { throw new Error('boom'); }), /boom/);
  let tried = 0;
  await assert.rejects(eachLimit([1, 2, 3], 1, 0, async () => { tried++; throw new RefusedError('no'); }), RefusedError);
  assert.equal(tried, 1);
});

test('fares: cheapest grade per cabin, in cents, never zero', () => {
  const s = normalise('x', raw({ fares: [
    { cabin: 'SUITE', price: 3000 }, { cabin: 'SUITE', price: '2,499.50' }, { cabin: 'BALCONY', price: 0 }, { cabin: 'INTERIOR', price: null },
  ] }), TODAY);
  assert.ok(!('rejected' in s));
  assert.deepEqual(s.fares, [{ cabin: 'SUITE', amount: 249950, currency: 'USD' }]);
  assert.equal(toMinor('call us'), null);
});

test('bad dates and past sailings are rejected, nights are worked out', () => {
  assert.deepEqual(normalise('x', raw({ sailDate: '2027-02-31' }), TODAY), { rejected: 'no valid sail date' });
  assert.deepEqual(normalise('x', raw({ sailDate: '2026-01-01' }), TODAY), { rejected: 'already sailed' });
  const s = normalise('x', raw({ returnDate: '2027-03-08T00:00:00' }), TODAY);
  assert.equal('nights' in s && s.nights, 7);
});

test('regions and ports have one name across lines', () => {
  for (const p of ['Fort Lauderdale', 'Fort Lauderdale, Florida, US']) assert.equal(portFor(p), 'Fort Lauderdale, FL');
  for (const p of ['Port Canaveral (Orlando), FL', 'Orlando (Port Canaveral), Florida']) assert.equal(portFor(p), 'Port Canaveral, FL');
  for (const p of ['Honolulu, Oahu', 'Oahu (Honolulu)']) assert.equal(portFor(p), 'Honolulu, HI');
  for (const p of ['Civitavecchia (Rome), Italy', 'Rome (Civitavecchia)']) assert.equal(portFor(p), 'Rome, Italy');
  assert.equal(portFor('Québec City, Canada'), 'Québec City, Canada');
  assert.equal(portFor('London (Southampton), United Kingdom'), 'Southampton, England');
  assert.equal(portFor('Long Beach (Los Angeles), CA'), 'Long Beach, CA');
  assert.equal(portFor('Portland, Maine, US'), 'Portland, ME');
  assert.equal(portFor('TAR'), null);
  assert.equal(regionFor('Western Caribbean', null), 'Caribbean');
  assert.equal(regionFor('Mexican Riviera', null), 'Mexico');
  assert.equal(regionFor('Europe', 'Greek Isles Cruise'), 'Mediterranean');
  assert.equal(regionFor('Europe', 'Danube Escape'), 'Europe');
  assert.equal(regionFor('Repositioning', '14 Night Transatlantic Cruise'), 'Transatlantic');
  assert.equal(regionFor('Extraordinary Journeys', 'Mystery'), null);
});

test('a cruise that names no region gets the one its ports are in', () => {
  assert.equal(regionOfPorts(['Southampton, England, UK', 'Zeebrugge (tours to Bruges), Belgium', 'Rotterdam, Netherlands']), 'Northern Europe');
  assert.equal(regionOfPorts(['Civitavecchia (tours to Rome), Italy', 'Valletta, Malta', 'Kotor, Montenegro']), 'Mediterranean');
  assert.equal(regionOfPorts(['Southampton, England, UK', 'Funchal, Madeira, Portugal', 'La Palma, Spain', 'Vigo, Spain']), 'Europe');
  // Around the world, or with too few ports to tell.
  assert.equal(regionOfPorts(['Sydney, Australia', 'Tokyo, Japan', 'Southampton, England, UK', 'New York, NY, USA']), null);
  assert.equal(regionOfPorts(['Singapore']), null);
});

test('Royal Caribbean reads every page', async t => {
  const all = Array.from({ length: 230 }, (_, i) => ({
    id: `c${i}`, masterSailing: { itinerary: { ship: { name: 'Icon of the Seas' }, totalNights: 7 } },
    sailings: [{ sailDate: '2027-03-01', itinerary: { code: `P${i}`, name: 'Caribbean' } }],
  }));
  const calls: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    const { count, skip } = JSON.parse(init.body as string).variables.pagination;
    calls.push(skip);
    return Response.json({ data: { cruiseSearch: { results: { total: 230, cruises: all.slice(skip, skip + count) } } } });
  });
  let covered: number[] = [];
  const ctx = { market: 'US', currency: 'USD', log() {}, add() {}, outOfTime: () => false, coverage: (...a: number[]) => { covered = a; } } as Context;
  const sailings = await readCatalogue({ ...celebrity }, ctx);
  assert.deepEqual(calls, [0, 100, 200]);
  assert.deepEqual([sailings.length, sailings[0]!.ship, covered], [230, 'Icon of the Seas', [230, 230]]);
  assert.equal(sailings[0]!.bookingUrl, 'https://www.celebritycruises.com/itinerary/P0?sailDate=2027-03-01&packageCode=P0&country=USA');
});

test('the price for one person is asked for, matched by date, and a miss costs only itself', async t => {
  const room = (value: number) => [{ stateroomClass: { id: 'INTERIOR' }, price: { value, currency: { code: 'USD' } } }];
  let answer: () => Response = () => Response.json({ data: { cruiseSearch: { results: { total: 1, cruises: [{ id: 'c', sailings: [
    { sailDate: '2027-03-08', itinerary: { code: 'A1' }, stateroomClassPricing: room(900) }, { sailDate: '2027-03-01', itinerary: { code: 'A1' }, stateroomClassPricing: room(700) }] }] } } } });
  const asked: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => { const v = JSON.parse(String(init.body)).variables; asked.push(v.filters, v.pagination.count); return answer(); });
  const ctx = { log() {} } as unknown as Context;
  const [s, other] = await withSolo(celebrity, [raw(), raw({ code: 'B2' })], ctx);
  assert.deepEqual([asked, s!.solo, other!.solo], [['adults:1', 20], [{ cabin: 'INTERIOR', price: 700, currency: 'USD' }], []]);
  answer = () => new Response('', { status: 403 });
  assert.deepEqual(await withSolo(celebrity, [raw()], ctx), [raw()]);
});

test('prices for one person are kept apart, and dropped when the site answers for two', async () => {
  const solo = (price: number) => raw({ solo: [{ cabin: 'INTERIOR', price }, { cabin: 'SUITE', price: 50, currency: 'EUR' }] });
  const { file, report } = await runScraper(scraper([solo(700)]), at(TODAY));
  assert.deepEqual([file.sailings[0]!.solo, file.sailings[0]!.fares.length, report.fares], [[{ cabin: 'INTERIOR', amount: 70000, currency: 'USD' }], 1, 1]);
  assert.equal((await runScraper(scraper([solo(500)]), at(TODAY))).file.sailings[0]!.solo, undefined);
  assert.equal('solo' in (await runScraper(scraper([raw()]), at(TODAY))).file.sailings[0]!, false);
});

test('Holland America pages until it has them all', async t => {
  const docs = Array.from({ length: 120 }, (_, i) => ({ cruiseId: `H${i}`, departDate: '2099-01-01', price_USD_IN_RESTRICTED_d: 900 }));
  t.mock.method(globalThis, 'fetch', async (u: string) => {
    const q = new URL(u).searchParams, at = Number(q.get('start'));
    return Response.json({ response: { numFound: 120, docs: docs.slice(at, at + Number(q.get('rows'))) } });
  });
  const { report } = await runScraper({ ...hal, minSailings: 100 }, { log() {} });
  assert.deepEqual([report.status, report.sailings, report.fares], ['ok', 120, 120]);
});

test('Carnival reads on until a page adds nothing new', async t => {
  const all = Array.from({ length: 130 }, (_, i) => ({ id: `i${i}`, code: `C${i}`, sailings: [{ sailingId: i, departureDate: '2099-01-01', rooms: { interior: { price: 300 } } }] }));
  t.mock.method(globalThis, 'fetch', async (u: string) => {
    const page = Number(new URL(u).searchParams.get('pageNumber'));
    return Response.json({ results: { itineraries: all.slice((page - 1) * 100, page * 100) } });
  });
  const { report } = await runScraper({ ...carnivalLine, minSailings: 100 }, { log() {} });
  assert.deepEqual([report.status, report.sailings], ['ok', 130]);
});

test('each source is read into the shared shape', () => {
  assert.deepEqual(searchFares(celebrity, [{ stateroomClass: { id: 'AQUA' }, price: { value: 900, currency: { code: 'USD' } } }, { stateroomClass: { id: 'SPA' }, price: { value: 1 } }]),
    [{ cabin: 'BALCONY', price: 900, currency: 'USD' }]);
  const [n] = ncl('GEM7TPA', { itineraryDetails: { title: 'T' }, pricingStateRooms: [
    { sailStartDate: '2027-01-01T00:00', stateroomType: 'INSIDE', status: 'AVAILABLE', combinedPrice: 700, currencyCode: 'USD' },
    { sailStartDate: '2027-01-01T00:00', stateroomType: 'BALCONY', status: 'SOLD_OUT', combinedPrice: 1 },
    { sailStartDate: '2027-01-01T00:00', stateroomType: 'STUDIO', status: 'AVAILABLE', combinedPrice: 500 },
  ] });
  assert.deepEqual([n!.ship, n!.fares.length], ['Norwegian Gem', 1]);
  assert.equal(shipFromCode('XYZ7'), null);
  assert.equal(shipFromCode('PRIDE_AMER7HNL'), 'Pride of America');
  assert.ok(isCruisetour('HNLCRUISETOUR27PRIDE_AMER7HNL') && !isCruisetour('PRIDE_AMER7HNL'));
  assert.ok(isCruisetour('SBDENALIEXBLIS2') && isCruisetour('ROMECRUISETOR34') && isCruisetour('X7', 'Denali Cruisetour'));
  assert.equal(carnival({ code: 'I', sailings: [{ sailingId: 1, rooms: { interior: { price: 9, soldOut: true }, suite: { price: 99 } } }] })[0]!.fares.length, 1);
  assert.equal(parseDoc({ cruiseId: 'H', price_USD_VN_RESTRICTED_d: 5, price_USD_IN_anonymous_d: 9 }).fares.filter(f => f.price).length, 1);
});

const scraper = (sailings: RawSailing[], fail?: string): Scraper => ({
  line: 'x', minSailings: 1,
  async scrape(ctx) { sailings.forEach(ctx.add); if (fail) throw new Error(fail); },
});
const at = (day: string) => ({ now: () => new Date(`${day}T04:00:00Z`), log() {} });

test('reading nothing is a failure, and an error keeps what was read', async () => {
  assert.equal((await runScraper(scraper([]), at(TODAY))).report.status, 'failed');
  assert.equal((await runScraper(scraper([raw({ fares: [] })]), at(TODAY))).report.status, 'failed');
  const { report } = await runScraper(scraper([raw()], 'site went away'), at(TODAY));
  assert.deepEqual([report.status, report.message], ['partial', 'site went away']);
});

test('publishing: history only on change, failures keep good data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fares-'));
  const latest = () => JSON.parse(readFileSync(join(dir, 'latest/x.json'), 'utf8'));
  const history = (m: string) => readFileSync(join(dir, `history/x/${m}.ndjson`), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const b = raw({ code: 'B2' });

  publish(dir, await runScraper(scraper([raw(), b]), at('2026-12-29')));
  assert.equal(history('2026-12').length, 2);
  publish(dir, await runScraper(scraper([raw(), b]), at('2026-12-30')));
  assert.equal(history('2026-12').length, 2, 'unchanged prices add nothing');

  publish(dir, await runScraper(scraper([raw({ fares: [{ cabin: 'INTERIOR', price: 450 }] }), b]), at('2027-01-01')));
  assert.deepEqual(history('2027-01'), [['2027-01-01', 'x:A1:2027-03-01', 'INTERIOR', 'USD', 45000, '04:00']]);

  const failed = publish(dir, await runScraper(scraper([]), at('2027-01-02')));
  assert.equal(latest().sailings.length, 2);
  assert.ok(failed.lastGoodAt?.startsWith('2027-01-01'));

  publish(dir, await runScraper(scraper([raw()], 'cut short'), at('2027-01-03')));
  assert.equal(latest().sailings.length, 2, 'a partial read keeps sailings it did not reach');

  publish(dir, await runScraper(scraper([raw()]), at('2027-01-04')));
  assert.deepEqual(history('2027-01').at(-1), ['2027-01-04', 'x:B2:2027-03-01', 'INTERIOR', 'USD', null, '04:00']);
  assert.ok(existsSync(join(dir, 'status.json')));
  const checks = readFileSync(join(dir, 'checks/x/2027-01.ndjson'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(checks.map(c => [c[1], c[4]]), [['ok', 1], ['failed', 0], ['partial', 1], ['ok', 1]], 'every read is logged');
});

test('reading a different price starts history again, with no false price change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fares-'));
  const rows = () => readFileSync(join(dir, 'history/x/2026-12.ndjson'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  publish(dir, await runScraper(scraper([raw(), raw({ code: 'B2' })]), at('2026-12-29')));
  const lower = scraper([raw({ fares: [{ cabin: 'INTERIOR', price: 400 }] })], 'cut short');
  publish(dir, await runScraper({ ...lower, priceBasis: 'lowest' }, at('2026-12-30')));
  assert.deepEqual(rows(), [['2026-12-30', 'x:A1:2027-03-01', 'INTERIOR', 'USD', 40000, '04:00']]);
  const kept = JSON.parse(readFileSync(join(dir, 'latest/x.json'), 'utf8')).sailings.find((s: { code: string }) => s.code === 'B2');
  assert.deepEqual(kept.fares, [], 'a sailing not read again has no price of the new kind');
});

test('each country is read in its own currency, and a price in another currency is refused', async t => {
  const asked: string[] = [];
  let currency = 'AUD';
  t.mock.method(globalThis, 'fetch', async (u: string) => {
    asked.push(u);
    return Response.json({ results: { itineraries: [{ id: 'i', code: 'C', sailings: [{ sailingId: 1, sailingURL: '/x', departureDate: '2099-01-01', rooms: { interior: { price: 300, priceCurrency: currency } } }] }] } });
  });
  const line = { ...carnivalLine, minSailings: 1 };
  const { report, file } = await runScraper(line, { market: 'AU', log() {} });
  assert.deepEqual([report.status, file.market, file.sailings[0]!.fares, file.sailings[0]!.bookingUrl],
    ['ok', 'AU', [{ cabin: 'INTERIOR', amount: 30000, currency: 'AUD' }], 'https://www.carnival.com.au/x']);
  assert.match(asked[0]!, /carnival\.com\.au.*currency=AUD/);
  currency = 'USD';
  assert.equal((await runScraper(line, { market: 'AU', log() {} })).report.status, 'failed');
  assert.equal((await runScraper(line, { market: 'GB', log() {} })).report.status, 'failed', 'a country the line does not read');
});

test('a price without taxes is marked on the sailing', () => {
  const without = normalise('x', raw({ taxesIncluded: false }), TODAY), normal = normalise('x', raw(), TODAY);
  assert.ok('taxesIncluded' in without && without.taxesIncluded === false && !('taxesIncluded' in normal));
});

test('prices that all move at once are not saved', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fares-'));
  const many = (price: number) => scraper(Array.from({ length: 120 }, (_, i) => raw({ code: `N${i}`, fares: [{ cabin: 'INTERIOR', price }] })));
  publish(dir, await runScraper(many(500), at('2026-12-29')));
  const wrong = publish(dir, await runScraper(many(250), at('2026-12-30')));
  assert.deepEqual([wrong.status, wrong.lastGoodAt?.slice(0, 10)], ['failed', '2026-12-29']);
  assert.equal(JSON.parse(readFileSync(join(dir, 'latest/x.json'), 'utf8')).sailings[0].fares[0].amount, 50000);
  assert.equal(publish(dir, await runScraper(many(450), at('2026-12-31'))).status, 'ok');
});

test('every line is read in every check, MSC and lines that failed before too', () => {
  const lines = plan('between');
  assert.ok(lines.includes('ncl') && lines.includes('msc:CA') && lines.includes('virgin-voyages'));
  assert.deepEqual(plan('nightly'), lines);
  assert.deepEqual(plan('ncl:CA  carnival'), ['ncl:CA', 'carnival']);
});

test('Disney: the price for two is halved, and rooms that are gone or special are left out', () => {
  const room = (stateroomType: string, total: number, o = {}) =>
    ({ stateroomType, available: true, accessible: false, price: { summary: { currency: 'USD', total, taxIncluded: true } }, ...o });
  const s = disney({ productName: '3-Night Baja Cruise from San Diego' }, { portFrom: 'SAN' }, {
    sailingId: 'DW2230', sailDateFrom: '2027-01-22', sailDateTo: '2027-01-25', numberOfNights: 3, ship: { name: 'Disney Wonder' },
    travelParties: { 0: [room('DW-INSIDE', 1615.76), room('DW-SUITE', 5000, { available: false, price: {} }), room('DW-OUTSIDE', 1, { accessible: true })] },
  });
  assert.deepEqual([s.departurePort, s.fares], ['San Diego', [{ cabin: 'INTERIOR', price: 807.88, currency: 'USD' }]]);
  assert.equal(s.bookingUrl, 'https://disneycruise.disney.go.com/cruises-destinations/list/DW2230/3-Night-Baja-Cruise-from-San-Diego/2027-01-22-Disney-Wonder/');
});

test('Royal Caribbean: a price is compared with the same date, not the first one in the answer', () => {
  const day = (sailDate: string, amount: number) => ({ sailDate, packageCode: 'P', rooms: [{ code: 'BALCONY', pricing: { amount } }] });
  const answer = { sailings: [day('2027-01-22', 338.56), day('2027-04-30', 416.76)] };
  const of = (sailDate: string, price: number) => raw({ code: 'P', sailDate, fares: [{ cabin: 'BALCONY', price }] });
  assert.equal(agrees(celebrity, of('2027-04-30', 416.76), answer), true);
  assert.equal(agrees(celebrity, of('2027-04-30', 338.56), answer), false);
  assert.equal(agrees(celebrity, of('2027-06-01', 338.56), answer), null);
});

test('other countries: one answer prices every date of a cruise, each by its own date', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return Response.json({ sailings: ['2099-01-01', '2099-02-01'].map((sailDate, i) => ({
      sailDate, packageCode: 'P', includesTaxesAndFees: i === 0, taxesAndFees: { amount: 50.25 }, rooms: [{ code: 'BALCONY', pricing: { amount: 100 * (i + 1) } }],
    })) });
  });
  const got: RawSailing[] = [];
  const ctx = { market: 'IT', currency: 'EUR', log() {}, add: (s: RawSailing) => { got.push(s); }, outOfTime: () => false, coverage() {} } as Context;
  await readItineraries({ ...celebrity, taxUnclear: [] }, ['2099-02-01', '2099-01-01'].map(sailDate => raw({ code: 'P', sailDate, fares: [] })), ctx);
  assert.deepEqual(got.map(s => [s.sailDate, s.fares[0]!.price, s.taxesIncluded]), [['2099-01-01', 100, undefined], ['2099-02-01', 250.25, undefined]]);
  assert.ok(requests <= 2);
});

test('Royal Caribbean and Celebrity: taxes are added once, and only when the site states them', () => {
  const day = (amount: number, flag: boolean, tax?: number) => ({ includesTaxesAndFees: flag, ...(tax !== undefined && { taxesAndFees: { amount: tax } }), rooms: [{ code: 'BALCONY', pricing: { amount } }] });
  assert.equal(taxToAdd(celebrity, day(700, true, 146), false), 0);
  assert.equal(taxToAdd(celebrity, day(700, false, 146), false), 146);
  assert.equal(taxToAdd(celebrity, day(700, false), false), null);
  assert.equal(taxToAdd(celebrity, day(700, false, 0), false), 0);
  // Italy and Spain at Celebrity: Germany's price tells which of the two it is.
  assert.equal(taxToAdd(celebrity, day(941, false, 146), true, day(941, true, 146)), 0);
  assert.equal(taxToAdd(celebrity, day(795, false, 146), true, day(941, true, 146)), 146);
  assert.equal(taxToAdd(celebrity, day(941, false), true, day(941, true)), 0);
  assert.equal(taxToAdd(celebrity, day(700, false, 146), true, day(941, true, 146)), null);
  assert.equal(taxToAdd(celebrity, day(795, false, 146), true), null);
});

/** Runs the plan every 4 hours from an empty start, and says what each read took. */
function readsOf(count: number, failing: string[] = []) {
  const saved = new Map<string, Read>();
  return Array.from({ length: count }, (_, i) => {
    const now = new Date(Date.UTC(2027, 0, 1, 2 + 4 * i)), at = now.toISOString();
    const targets = plan('countries', now, (line, market) => saved.get(`${line}:${market}`));
    for (const t of targets) saved.set(t, failing.includes(t) ? { ...saved.get(t), status: 'failed', finishedAt: at } : { status: 'ok', finishedAt: at, lastGoodAt: at });
    return targets;
  });
}

test('every country of every line is read twice a day, and a failed one sooner', () => {
  const half = readsOf(TURNS).flat();
  for (const [line, markets] of Object.entries(COUNTRIES)) {
    if (!['virgin-voyages', 'explora'].includes(line)) for (const m of markets) assert.ok(half.includes(`${line}:${m}`), `${line}:${m}`);
  }
  // Explora gets two at a time, because it asked for a pause after three.
  const explora = readsOf(7).map(r => r.filter(t => t.startsWith('explora')));
  assert.ok(explora.every(r => r.length === 2) && new Set(explora.flat()).size === COUNTRIES.explora!.length);
  // Virgin gets one a day, with its euro countries together.
  assert.deepEqual(readsOf(30).map(r => r.filter(t => t.startsWith('virgin'))).filter(r => r.length).map(r => r[0]),
    ['CA', 'GB', 'AU', 'NZ', 'IE'].map(m => `virgin-voyages:${m}`));
  const tries = (failing: string[]) => readsOf(18, failing).filter(r => r.includes('celebrity:GB')).length;
  assert.ok(tries(['celebrity:GB']) > tries([]), `${tries(['celebrity:GB'])} and ${tries([])}`);
});

test('MSC: cruise-only prices by cabin, and a link to the one sailing', () => {
  const price = (cabinType: string, fullPrice: number, o = {}) => ({ cabinType, fullPrice, hasHotel: false, hasFlight: false, ...o });
  const s = parseCruise('www.msccruises.ca', { itineraryName: '', mainArea: 'MED', embkPort: 'PMO', shipName: 'MSC Euribia', days: [
    { name: 'Palermo (Monreale), Italy', portCode: 'PMO' }, { name: 'SEADAY', portCode: 'SEADAY' }, { name: 'Barcelona, Spain', portCode: 'BCN' },
  ] }, { cruiseId: 'ER20270303PMOPMO', departureDate: '2027-03-03', numberOfNights: 7, prices: [price('INS', 1559), price('INS', 900, { hasFlight: true }), price('YTC', 4489)] });
  assert.deepEqual([s.itinerary, s.ports, s.region], ['7-Night Mediterranean Cruise from Palermo', ['Barcelona, Spain'], 'Mediterranean']);
  assert.deepEqual(s.fares.map(f => [f.cabin, f.price]), [['INTERIOR', 1559], ['SUITE', 4489]]);
  assert.equal(mscUrl('www.msccruises.ca', 'ER1', '2027-03-03'), 'https://www.msccruises.ca/search-result?departureDateFrom=03%2F03%2F2027&departureDateTo=03%2F03%2F2027&passengers=2%7C0%7C0%7C0&cids=ER1');
});

test('Royal Caribbean: ports of call leave out sea days, the start and the end', () => {
  const day = (activity: string, name: string, region: string | null) => ({ ports: [{ activity, port: { name, region } }] });
  assert.deepEqual(portsOfCall([day('EMBARK', 'San Diego', 'California'), day('CRUISING', 'Cruising', null), day('DOCKED', 'Ensenada', 'Mexico'),
    day('TENDERED', 'Catalina Island', 'California'), day('DEBARK', 'San Diego', 'California')]), ['Ensenada, Mexico', 'Catalina Island, California']);
  assert.deepEqual(portsOfCall(undefined), []);
});

test('a spare scheduled start does nothing, and a late or missing one does not cost the next', () => {
  const at = (t: string) => new Date(`2027-01-02T${t}:00Z`);
  assert.ok(due('nightly', {}, at('04:02')));
  assert.ok(!due('nightly', { nightly: at('04:03').toISOString() }, at('04:22')));
  assert.ok(due('nightly', { nightly: '2027-01-01T05:30:00Z' }, at('04:02')));
  // The check every 4 hours goes by when each line was last read, whichever read that was.
  const lines = (read: Partial<Read>, clock: string) => dueLines(() => ({ status: 'ok', startedAt: at('05:08').toISOString(), finishedAt: at('05:12').toISOString(), ...read }), at(clock));
  assert.deepEqual(lines({}, '05:37'), []);
  assert.deepEqual(lines({}, '08:07'), []);
  for (const line of ['carnival', 'princess', 'msc:CA', 'virgin-voyages']) assert.ok(lines({}, '09:07').includes(line), line);
  // One that failed or refused gets its next try at the next check.
  assert.ok(!lines({ status: 'failed', message: 'only 3 sailings' }, '08:07').includes('carnival') && lines({ status: 'failed', message: 'only 3 sailings' }, '09:07').includes('carnival'));
  assert.ok(!lines({ status: 'failed', message: 'x refused the request (403)' }, '08:07').includes('carnival') && lines({ status: 'failed', message: 'x refused the request (403)' }, '09:07').includes('carnival'));
  assert.ok(dueLines(() => undefined).includes('carnival'));
});

test('sold out: only cabins the ship sells on another date, never one with a fare, and all of them for a whole cruise', async () => {
  const day = (code: string, sailDate: string, cabins: string[], soldOut?: any): any => ({
    code, sailDate, nights: 7, ship: 'Ship', itinerary: 'Trip', departurePort: 'Miami', ports: [], bookingUrl: 'https://www.example.com/x',
    fares: cabins.map(cabin => ({ cabin, price: 500, currency: 'USD' })), soldOut,
  });
  const { file } = await runScraper({
    line: 'carnival', minSailings: 1, async scrape(ctx) {
      ctx.add(day('A', '2027-01-03', ['INTERIOR', 'BALCONY']));
      ctx.add(day('B', '2027-01-10', ['INTERIOR'], ['INTERIOR', 'BALCONY', 'SUITE']));
      ctx.add(day('C', '2027-01-17', [], 'all'));
    },
  }, { now: () => new Date('2026-12-29T00:00:00Z'), log: () => {} });
  assert.deepEqual(file.sailings.map(s => s.soldOut), [undefined, ['BALCONY'], ['INTERIOR', 'BALCONY']]);
  assert.ok(!('soldOut' in file.sailings[0]!));
});

test('Celebrity: river and Concierge rooms count, so the lowest price is not a dearer room', () => {
  const room = (id: string, value: number | null) => ({ stateroomClass: { id }, price: value === null ? null : { value, currency: { code: 'USD' } } });
  const raw = (rooms: any[]): any => ({ code: 'RB7RC063', sailDate: '2028-12-30', nights: 7, fares: searchFares(celebrity, rooms), soldOut: searchSoldOut(celebrity, rooms) });
  const seen = (rooms: any[]) => { const s: any = normalise('celebrity', raw(rooms), '2026-12-29'); return [s.fares.map((f: any) => [f.cabin, f.amount]), s.soldOut]; };
  assert.deepEqual(seen([room('RIVER_VIEW', 3798.5), room('RIVER_INFINITE', 4924.5), room('BALCONY', 5698.5), room('DELUXE', 6698.5)]),
    [[['OCEANVIEW', 379850], ['BALCONY', 492450], ['SUITE', 669850]], undefined]);
  assert.deepEqual(seen([room('BALCONY', null), room('CONCIERGE', 2043), room('INTERIOR', null)]), [[['BALCONY', 204300]], ['INTERIOR']]);
});

test('the days of a trip: every day is there, with sea days, two ports in a day, and only when it adds up', () => {
  const day = (number: number, ...ports: [string, string, string | null, string?, string?][]) =>
    ({ number, ports: ports.map(([activity, name, region, arrivalTime, departureTime]) => ({ activity, arrivalTime, departureTime, port: { name, region } })) });
  const trip = (days: any[], nights: number, returnDate?: string) =>
    normalise('royal-caribbean', { code: 'X', sailDate: '2027-05-21', returnDate, nights, schedule: scheduleOf(days), fares: [] }, '2026-12-29') as Sailing;
  const days = [day(1, ['EMBARK', 'Seattle', 'Washington', undefined, '16:00:00']), day(2, ['CRUISING', 'Cruising', null]),
    day(3, ['CRUISING', 'Tracy Arm Fjord (Cruising)', 'Alaska', '06:30:00', '10:30:00'], ['DOCKED', 'Juneau', 'Alaska', '13:30:00', '22:00:00']), day(4, ['DEBARK', 'Seattle', 'Washington', '07:00:00'])];
  assert.deepEqual(trip(days, 3).schedule, [
    { day: 1, port: 'Seattle, Washington', depart: '16:00' }, { day: 2, port: null },
    { day: 3, port: 'Tracy Arm Fjord, Alaska', arrive: '06:30', depart: '10:30', passing: true }, { day: 3, port: 'Juneau, Alaska', arrive: '13:30', depart: '22:00' },
    { day: 4, port: 'Seattle, Washington', arrive: '07:00' },
  ]);
  assert.equal(trip(days, 2).schedule, undefined, 'a day too many, as across the date line');
  assert.equal(trip([days[0], days[2], days[3]], 3).schedule, undefined, 'a day is missing');
  // Two days on land first: the sailing date is the day of boarding.
  const tour = [day(1, ['TOURING', 'Anchorage', 'Alaska']), day(2, ['TOURING', 'Denali', 'Alaska'], ['EMBARK', 'Seward', 'Alaska', undefined, '20:00:00']), day(3, ['DEBARK', 'Vancouver', null, '07:00:00'])];
  assert.deepEqual(trip(tour, 2, '2027-05-22').schedule?.map(s => [s.day, s.port]), [[0, 'Anchorage, Alaska'], [1, 'Denali, Alaska'], [1, 'Seward, Alaska'], [2, 'Vancouver']]);
});

test('Carnival: the days of the itinerary, without its club meetups', () => {
  const stop = (n: number, port: string, arrive: string | null, depart: string | null) =>
    ({ date: `2027-02-2${n}T00:00:00+00:00`, port, arrive: arrive && `2027-02-2${n}T${arrive}:00+00:00`, depart: depart && `2027-02-2${n}T${depart}:00+00:00` });
  const [raw] = carnival({ code: 'BHY', dur: 3, leadSailing: { schedule: [stop(2, 'Miami', null, '15:30'), stop(3, 'Fun Day At Sea', null, null), stop(3, 'Ship Meetups', null, null),
    stop(4, 'Celebration Key™', '08:00', '16:00'), stop(5, 'Miami', '08:00', null)] }, sailings: [{ sailingId: 1, departureDate: '2027-04-05T00:00:00Z', arrivalDate: '2027-04-08T00:00:00Z' }] });
  assert.deepEqual((normalise('carnival', raw!, '2026-12-29') as Sailing).schedule, [
    { day: 1, port: 'Miami', depart: '15:30' }, { day: 2, port: null }, { day: 3, port: 'Celebration Key™', arrive: '08:00', depart: '16:00' }, { day: 4, port: 'Miami', arrive: '08:00' },
  ]);
});

test('a line with one price in euros is planned once for all euro countries, and that read counts for each', async () => {
  const lines = ['holland-america', 'seabourn', 'crystal', 'virgin-voyages'];
  for (const line of lines) {
    const reads = readsOf(line === 'virgin-voyages' ? 30 : TURNS);
    const euros = reads.map(r => r.filter(t => EURO.some(m => t === `${line}:${m}`))).filter(r => r.length);
    assert.ok(euros.length && euros.every(r => r.length === EURO.length), line);
    const scraper = (await import(`../scrapers/${line}.ts`)).default;
    assert.equal(scraper.oneEuroPrice, true);
    assert.deepEqual([...COUNTRIES[line]!, 'US'].sort(), [...scraper.markets].sort());
  }
  const read = await runScraper({ line: 'x', minSailings: 0, markets: ['IE'], scrape: async () => {} }, { market: 'IE', log: () => {} });
  const again = sameFor(read, 'DE');
  assert.deepEqual([again.report.market, again.file.market, again.file.checkedAt, read.file.market], ['DE', 'DE', read.file.checkedAt, 'IE']);
});
