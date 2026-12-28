/**
 * Disney Cruise Line scraper
 * Disney's search is Akamai-protected and blocks automated Chromium.
 * Uses real Chrome (must be installed on the runner) via Playwright.
 *
 * Endpoints (documented via DevTools 2026-10-02):
 *   POST /dcl-apps-productavail-vas/available-products/  → itineraries + sailing IDs
 *   POST /dcl-apps-productavail-vas/available-sailings/  → dates + per-cabin prices
 *
 * REQUIRES:
 *   - Google Chrome installed (GitHub Actions: browser-actions/setup-chrome)
 *   - npx playwright install chrome
 *
 * Disney cabin types: DD-INTERIOR, DD-OCEANVIEW, DD-VERANDAH, DD-CONCIERGE
 * Disney balcony = Verandah.
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/disney.ts
 */

import { chromium } from 'playwright';

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const BASE          = 'https://disneycruise.disney.go.com';
const PRODUCTS_URL  = `${BASE}/dcl-apps-productavail-vas/available-products/`;
const SAILINGS_URL  = `${BASE}/dcl-apps-productavail-vas/available-sailings/`;
const LIST_PAGE     = `${BASE}/cruises-destinations/list/`;
const CRUISE_LINE_ID = 'disney';
const MARKET         = 'en_US';
const CURRENCY       = 'USD';

const CABIN_MAP: Record<string, string> = {
  'DD-INTERIOR':  'INTERIOR',
  'DD-OCEANVIEW': 'OCEANVIEW',
  'DD-VERANDAH':  'BALCONY',
  'DD-CONCIERGE': 'SUITE',
};

function delay(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function apiCall(fn: string, ...args: unknown[]) {
  const body = fn === 'getStats' ? args : [API_SECRET, ...args];
  const res = await fetch(`${API_URL}/_api/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`API /${fn} → ${res.status}`);
  return (await res.json() as any).result;
}

const DCL_HEADERS = {
  'content-type':                  'application/json',
  'accept':                        'application/json, text/plain, */*',
  'x-use-voyage-svc':              'true',
  'x-disney-internal-is-cast':     'false',
  'x-bypass-product-avail-svc':    'false',
};

const BASE_BODY = {
  currency:   CURRENCY,
  region:     'INTL',
  storeId:    'DCL',
  affiliations: [],
  partyMix: [{
    adultCount:    2,
    childCount:    0,
    nonAdultAges:  [],
    accessible:    false,
    partyMixId:    '0',
  }],
  includeAdvancedBookingPrices: true,
  pageHistory:        false,
  exploreMorePage:    1,
  exploreMorePageHistory: false,
  sorts: [{ criteria: 'RECOMMENDED', order: 'ASC', region: 'NC' }],
};

async function main() {
  console.log(`[Disney] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  // Disney requires real Chrome to bypass Akamai
  const browser = await chromium.launch({
    headless: true,
    channel:  'chrome', // requires Google Chrome installed
    args:     ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const context = await browser.newContext({
    userAgent:  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    locale:     'en-US',
    timezoneId: 'America/New_York',
  });
  const page = await context.newPage();

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    // Load the cruise list page first to establish session / cookies
    await page.goto(LIST_PAGE, { waitUntil: 'networkidle', timeout: 30000 });
    await delay(2000);

    // Fetch all itineraries
    let pageNum  = 1;
    let totalPages = 1;
    const itineraries: any[] = [];

    do {
      const body = { ...BASE_BODY, page: pageNum, filters: [] };
      const resp = await page.evaluate(async ({ url, body, hdrs }: any) => {
        const r = await fetch(url, { method: 'POST', headers: hdrs, body: JSON.stringify(body) });
        return { status: r.status, json: await r.json() };
      }, { url: PRODUCTS_URL, body, hdrs: DCL_HEADERS });

      if (resp.status !== 200) throw new Error(`DCL products ${resp.status}`);

      totalPages = resp.json.totalPages ?? 1;
      for (const prod of resp.json.products ?? []) {
        for (const itin of prod.itineraries ?? []) {
          itineraries.push({
            productId:   prod.productId,
            productName: prod.productName,
            itineraryId: itin.itineraryId,
            ports:       itin.portsOfCall ?? [],
          });
        }
      }

      pageNum++;
      if (pageNum <= totalPages) await delay(1000);
    } while (pageNum <= totalPages);

    console.log(`[Disney] ${itineraries.length} itineraries found`);

    for (const itin of itineraries) {
      const body = {
        ...BASE_BODY,
        filters:     [],
        productId:   itin.productId,
        itineraryId: itin.itineraryId,
      };

      const resp = await page.evaluate(async ({ url, body, hdrs }: any) => {
        const r = await fetch(url, { method: 'POST', headers: hdrs, body: JSON.stringify(body) });
        return { status: r.status, json: await r.json() };
      }, { url: SAILINGS_URL, body, hdrs: DCL_HEADERS });

      if (resp.status !== 200) {
        console.warn(`[Disney] sailings ${resp.status} for ${itin.itineraryId}`);
        continue;
      }

      for (const sailing of resp.json.sailings ?? []) {
        const sailDate = sailing.sailDateFrom?.split('T')[0];
        if (!sailDate) continue;

        const sailingRecord = {
          cruise_line_id:      CRUISE_LINE_ID,
          sailing_code:        sailing.packageCode ?? `${itin.itineraryId}_${sailDate}`,
          itinerary_name:      itin.productName ?? null,
          departure_port:      itin.ports?.[0] ?? null,
          departure_port_code: null,
          destination_region:  null,
          duration_nights:     null,
          sail_date:           sailDate,
          return_date:         sailing.sailDateTo?.split('T')[0] ?? null,
          ports_of_call:       itin.ports,
          booking_url: `https://disneycruise.disney.go.com/book/cruise-booking/?packageCode=${sailing.packageCode}`,
        };

        const sailing_id = await apiCall('upsertSailing', sailingRecord);
        sailingsScraped++;

        const parties: any[] = Object.values(sailing.travelParties ?? {}).flat();
        const usedTypes = new Set<string>();

        for (const tp of parties) {
          const rawType   = tp.stateroomType ?? '';
          const cabin_type = CABIN_MAP[rawType];
          if (!cabin_type || !tp.available || !tp.price) continue;
          if (usedTypes.has(cabin_type)) continue;
          usedTypes.add(cabin_type);

          const total = tp.price.summary?.total;
          if (!total) continue;

          // DCL price is total for party — convert to per person for 2 adults
          const perPerson = parseFloat(total) / 2;

          await apiCall('insertPriceSnapshot', {
            sailing_id,
            cabin_type,
            price_per_person: perPerson,
            currency_code:    CURRENCY,
            market:           MARKET,
            is_available:     true,
          });
          pricesInserted++;
        }
      }

      await delay(500);
    }

    await browser.close();
    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[Disney] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    await browser.close().catch(() => {});
    console.error('[Disney] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
