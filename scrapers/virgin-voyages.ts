/**
 * Virgin Voyages scraper
 * VV's voyage planner is a React SPA. We navigate through it with Playwright
 * and intercept the JSON API calls that return sailing data and pricing.
 *
 * REQUIRES: npx playwright install chromium
 *
 * Virgin Voyages cabin classes:
 *   Sea Terrace (balcony), Insider (interior), Brilliant Suite, Mega Rockstar Suite,
 *   Rockstar Quarters (suite), The Loft (suite)
 * We normalise to: INTERIOR, BALCONY, SUITE
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/virgin-voyages.ts
 */

import { chromium } from 'playwright';

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const VV_FIND_A_VOYAGE = 'https://www.virginvoyages.com/book/voyage-planner/find-a-voyage';
const CRUISE_LINE_ID   = 'virgin-voyages';
const MARKET           = 'en_US';
const CURRENCY         = 'USD';

// VV cabin class codes → canonical type (varies by API version)
const CABIN_CLASS_MAP: Record<string, string> = {
  SEA_TERRACE:  'BALCONY',
  INSIDER:      'INTERIOR',
  MEGA_ROCKSTAR: 'SUITE',
  ROCKSTAR:     'SUITE',
  BRILLIANT:    'SUITE',
  LOFT:         'SUITE',
  // Fallback patterns
  BALCONY:      'BALCONY',
  INTERIOR:     'INTERIOR',
  SUITE:        'SUITE',
};

function normaliseCabinClass(raw: string): string | null {
  const upper = raw.toUpperCase().replace(/[\s-]/g, '_');
  for (const [key, val] of Object.entries(CABIN_CLASS_MAP)) {
    if (upper.includes(key)) return val;
  }
  return null;
}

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

async function main() {
  console.log(`[VV] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent:  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    locale:     'en-US',
    timezoneId: 'America/New_York',
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
  });

  const capturedVoyages: any[] = [];
  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    const page = await context.newPage();

    // Intercept voyage listing and pricing API responses
    page.on('response', async (response) => {
      const url = response.url();
      if (response.status() !== 200) return;

      // VV API calls related to voyages
      if (!url.includes('virginvoyages.com') &&
          !url.includes('api.virginvoyages.com')) return;
      if (!url.includes('voyage') && !url.includes('sailing') &&
          !url.includes('itinerary') && !url.includes('pricing')) return;

      try {
        const json = await response.json();
        if (json?.voyages || json?.sailings || json?.data?.voyages) {
          capturedVoyages.push({ url, json });
        }
      } catch { /* not JSON */ }
    });

    // Load the find-a-voyage page
    await page.goto(VV_FIND_A_VOYAGE, { waitUntil: 'networkidle', timeout: 30000 });
    await delay(3000);

    // Scroll to trigger lazy loading
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('End');
      await delay(1500);
    }

    console.log(`[VV] Captured ${capturedVoyages.length} API responses`);

    // Parse captured voyages
    for (const { json } of capturedVoyages) {
      const voyages = json?.voyages ?? json?.data?.voyages ?? json?.sailings ?? [];

      for (const voyage of voyages) {
        const sailDate = voyage.departureDate ?? voyage.sailDate;
        if (!sailDate) continue;

        const sailingRecord = {
          cruise_line_id:      CRUISE_LINE_ID,
          sailing_code:        voyage.id ?? voyage.packageCode ?? voyage.voyageId,
          itinerary_name:      voyage.name ?? voyage.title ?? null,
          departure_port:      voyage.embarkationPort ?? voyage.departurePort ?? null,
          departure_port_code: voyage.embarkationPortCode ?? null,
          destination_region:  voyage.destination ?? voyage.region ?? null,
          duration_nights:     voyage.nights ?? voyage.duration ?? null,
          sail_date:           sailDate?.split('T')[0],
          return_date:         voyage.returnDate?.split('T')[0] ?? null,
          ports_of_call:       voyage.ports?.map((p: any) => p.name ?? p) ?? [],
          booking_url: `https://www.virginvoyages.com/book/voyage-planner/find-a-voyage?packageCode=${voyage.packageCode}`,
        };

        if (!sailingRecord.sailing_code) continue;

        const sailing_id = await apiCall('upsertSailing', sailingRecord);
        sailingsScraped++;

        // VV pricing: cabinClasses array or pricePerSailor
        const cabinClasses = voyage.cabinClasses ?? voyage.pricing?.cabinClasses ?? [];
        let insertedAny = false;

        for (const cc of cabinClasses) {
          const cabin_type = normaliseCabinClass(cc.name ?? cc.code ?? '');
          if (!cabin_type || !cc.pricePerPerson) continue;

          await apiCall('insertPriceSnapshot', {
            sailing_id,
            cabin_type,
            price_per_person: cc.pricePerPerson,
            currency_code:    CURRENCY,
            market:           MARKET,
            is_available:     true,
          });
          pricesInserted++;
          insertedAny = true;
        }

        // Fall back to lead price if no breakdown
        if (!insertedAny) {
          const leadPrice = voyage.pricePerSailor ?? voyage.price ?? voyage.leadPrice;
          if (leadPrice) {
            await apiCall('insertPriceSnapshot', {
              sailing_id,
              cabin_type:       'INTERIOR',
              price_per_person: leadPrice,
              currency_code:    CURRENCY,
              market:           MARKET,
              is_available:     true,
            });
            pricesInserted++;
          }
        }
      }
    }

    await browser.close();
    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[VV] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    await browser.close().catch(() => {});
    console.error('[VV] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
