import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalise } from '../lib/normalise.ts';
import { parseSailing, pricingUrls, SITE } from '../scrapers/viking.ts';

const path = '/oceans/cruise-destinations/western-mediterranean/mediterranean-odyssey/';
const trip = {
  url: SITE + path + 'pricing.html', itinerary: 'Mediterranean Odyssey',
  direction: 'Barcelona (Tarragona) to Venice (Fusina)', ship: 'Viking Mars', travelDates: 'Feb 20 - Mar 4, 2027',
};
const room = (name: string, price: string, status: string) =>
  [name, 'Actual Price\n$16,999\n\nDiscounted Price\n' + price, '$999', 'Holiday Savings', status];

test('Viking deduplicates directions and years, excludes outside sites and mixed river voyages', () => {
  assert.deepEqual(pricingUrls([path + 'index.html?year=2027', SITE + path + 'index.html?year=2028',
    'https://example.org' + path + 'index.html', '/oceans/cruise-destinations/ocean-river-voyages/example/index.html',
    '/oceans/cruise-destinations/specialty/new/index.html']), [trip.url]);
});

test('Viking uses the lowest available cruise price for each category, excluding flights and sold-out grades', () => {
  const raw = parseSailing({ ...trip, rows: [
    room('VERANDA (V2)', '$5,299', 'SOLD OUT'), room('PENTHOUSE VERANDA (PV1)', '$6,499', 'LIMITED AVAILABILITY'),
    room('EXPLORER SUITE (ES1)', '$12,799', '1 LEFT'), room('PENTHOUSE JUNIOR SUITE (PS3)', '$6,999', 'AVAILABLE'),
    room('Unknown', '$100', 'AVAILABLE'),
  ] });
  const s = normalise('viking', raw, '2026-12-29');
  assert.ok('fares' in s);
  assert.equal(s.nights, 12);
  assert.equal(s.ports[0], 'Barcelona (Tarragona)');
  assert.equal(s.soldOut, undefined);
  assert.deepEqual(s.fares, [
    { cabin: 'BALCONY', amount: 649900, currency: 'USD' }, { cabin: 'SUITE', amount: 699900, currency: 'USD' },
  ]);
});

test('Viking preserves explicit sellouts and distinguishes simultaneous ships across New Year', () => {
  const sample = { ...trip, travelDates: 'Dec 24 - Jan 5, 2028', rows: [room('VERANDA', '$5,299', 'SOLD OUT')] };
  const s = parseSailing(sample);
  assert.equal(s.sailDate, '2027-12-24');
  assert.deepEqual(s.soldOut, ['BALCONY']);
  assert.deepEqual(s.fares, []);
  assert.notEqual(s.code, parseSailing({ ...sample, ship: 'Viking Sky' }).code);
});

test('Viking refuses incomplete and foreign prices', () => {
  for (const price of ['CA$6,499', '£4,899', '']) {
    assert.throws(() => parseSailing({ ...trip, rows: [room('VERANDA', price, 'AVAILABLE')] }), /fare/);
  }
  assert.throws(() => parseSailing({ ...trip, rows: [] }), /stateroom/);
});

// Optional offline browser test. Set VIKING_TEST_CHROMIUM to a Chromium executable.
test('Viking reads expanded cards through the shared runner and stops on refusal', {
  skip: !process.env.VIKING_TEST_CHROMIUM,
}, async () => {
  const { chromium } = await import('playwright');
  const { runScraper } = await import('../lib/run.ts');
  const { default: viking, readViking } = await import('../scrapers/viking.ts');
  const browser = await chromium.launch({ executablePath: process.env.VIKING_TEST_CHROMIUM });
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
    let refuse = false;
    let second = '';
    const blocked = SITE + path.replace('/mediterranean-odyssey/', '/second/') + 'pricing.html';
    const requests: string[] = [];
    await page.route('**/*', route => {
      const url = route.request().url();
      requests.push(url);
      if (refuse || url === blocked) return route.fulfill({ status: 403, headers: { 'x-amz-cf-id': 'test-id_42==' }, body: 'Denied' });
      if (url === SITE + '/oceans/sitemap.html') return route.fulfill({ contentType: 'text/html',
        body: '<a href="' + path + 'index.html">Cruise</a>' + second });
      if (url !== trip.url) return route.abort();
      return route.fulfill({ contentType: 'text/html', body: '<h1>Mediterranean Odyssey</h1>' +
        '<section class="river-cruises-table"><div>Barcelona to Venice</div>' +
        '<button aria-label="More information. See details for this sailing" onclick="this.nextElementSibling.hidden=false">More Info</button>' +
        '<div class="river-cruises-details" hidden>TRAVEL DATES<div>Feb 20 - Mar 4, 2027</div><div>Viking Mars</div>' +
        '<table class="cruises-stateroom-table"><tr><th>STATEROOM</th><th>CRUISE FARE*</th><th>AIR</th><th>OFFER</th><th>AVAILABILITY</th></tr>' +
        '<tr><td>VERANDA</td><td>$5,299</td><td>$999</td><td></td><td>SOLD OUT</td></tr>' +
        '<tr><td>EXPLORER SUITE</td><td>Actual Price<br>$14,599<br>Discounted Price<br>$12,799</td><td>$999</td><td></td><td>1 LEFT</td></tr>' +
        '</table></div></section>' });
    });
    const run = () => runScraper({ ...viking, minSailings: 1, scrape: ctx => readViking(page, ctx) },
      { now: () => new Date('2026-12-29T00:00:00Z') });
    const result = await run();
    assert.equal(result.report.status, 'ok', JSON.stringify(result.report));
    assert.deepEqual(result.file.sailings[0]?.fares, [{ cabin: 'SUITE', amount: 1279900, currency: 'USD' }]);
    assert.equal(result.report.read, 1);
    requests.length = 0;
    second = '<a href="' + blocked.replace('pricing.html', 'index.html') + '">Second</a>';
    const interrupted = await run();
    assert.equal(interrupted.report.read, 1);
    assert.equal(interrupted.report.status, 'failed');
    assert.match(interrupted.report.message!, /403/);
    assert.deepEqual(interrupted.file.sailings, []);
    assert.deepEqual(requests, [SITE + '/oceans/sitemap.html', trip.url, blocked]);
    requests.length = 0;
    refuse = true;
    const denied = await run();
    assert.equal(denied.report.status, 'failed');
    assert.match(denied.report.message!, /403.*CloudFront request ID test-id_42==/);
    assert.deepEqual(requests, [SITE + '/oceans/sitemap.html']);
  } finally {
    await browser.close();
  }
});

test('offline Viking saved page preview counts unopened cards and refuses unrelated sources', {
  skip: !process.env.VIKING_TEST_CHROMIUM,
}, async () => {
  const { chromium } = await import('playwright');
  const { preview } = await import('../scrapers/viking-saved.ts');
  const browser = await chromium.launch({ executablePath: process.env.VIKING_TEST_CHROMIUM });
  try {
    const page = await browser.newPage({ offline: true, javaScriptEnabled: false });
    const html = `<!-- saved from url=(0120)${trip.url}?year=2027 -->
      <h1>Mediterranean Odyssey</h1>
      <section class="river-cruises-table">Mar 22</section>
      <section class="river-cruises-table"><div>Barcelona (Tarragona) to Venice (Fusina)</div>
      <div class="river-cruises-details">TRAVEL DATES<div>Feb 20 - Mar 4, 2027</div><div>Viking Mars</div>
      <table class="cruises-stateroom-table">
      <tr><th>STATEROOM</th><th>CRUISE FARE*</th><th>AIR</th><th>OFFER</th><th>AVAILABILITY</th></tr>
      <tr><td>EXPLORER SUITE (ES3)</td><td>Actual Price<br>$12,999<br>Discounted Price<br>$10,999</td><td>$999</td><td></td><td>1 LEFT</td></tr>
      <tr><td>PENTHOUSE JUNIOR SUITE (PS3)</td><td>Actual Price<br>$10,749<br>Discounted Price<br>$6,999</td><td>$999</td><td></td><td>3 LEFT</td></tr>
      </table></div></section><script>document.body.innerHTML = ''</script>`;
    const captured = new Date('2026-12-29');
    const result = await preview(page, html, captured);
    assert.equal(result.source, trip.url);
    assert.equal(result.unopened, 1);
    assert.deepEqual(result.sailings[0]?.fares, [{ cabin: 'SUITE', amount: 699900, currency: 'USD' }]);
    await assert.rejects(preview(page, html.replace(SITE, 'https://example.org'), captured), /original Viking/);
    await assert.rejects(preview(page, html.replace('cruises-stateroom-table', 'absent'), captured), /No expanded/);
  } finally {
    await browser.close();
  }
});
