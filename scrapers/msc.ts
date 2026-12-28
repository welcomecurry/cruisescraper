/**
 * MSC Cruises scraper (US market)
 * MSC search is Algolia-backed and JS-rendered. We intercept the Algolia
 * search requests fired as the page loads to capture all sailings + prices.
 *
 * REQUIRES: npx playwright install chromium
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/msc.ts
 */

import { chromium } from 'playwright';

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const CRUISE_LINE_ID = 'msc';
const MARKET         = 'en_US';
const CURRENCY       = 'USD';

// MSC cabin type codes → canonical
const CABIN_MAP: Record<string, string> = {
  INS: 'INTERIOR',
  OUT: 'OCEANVIEW',
  BAL: 'BALCONY',
  SUI: 'SUITE',
  YTC: 'SUITE',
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

async function main() {
  console.log(`[MSC] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    locale: 'en-US',
    timezoneId: 'America/New_York',
  });

  let sailingsScraped = 0;
  let pricesInserted  = 0;
  const capturedSailings: any[] = [];

  try {
    const page = await context.newPage();

    // Intercept Algolia search responses
    page.on('response', async (response) => {
      const url = response.url();
      if (!url.includes('algolia') && !url.includes('-dsn.algolia.net')) return;
      if (response.status() !== 200) return;

      try {
        const json = await response.json();
        for (const result of json?.results ?? []) {
          for (const hit of result?.hits ?? []) {
            capturedSailings.push(hit);
          }
        }
      } catch { /* not JSON or not a search response */ }
    });

    // Load each page of the MSC search to trigger all Algolia calls
    let pageNum = 1;
    let hasMore = true;

    while (hasMore) {
      const url = `https://www.msccruisesusa.com/search?page=${pageNum}`;
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
      await delay(2000);

      // Check if there are more results
      const moreBtn = await page.$('[data-testid="load-more"], .btn-load-more, .show-more');
      if (!moreBtn || pageNum >= 200) hasMore = false;
      else pageNum++;
    }

    console.log(`[MSC] Captured ${capturedSailings.length} Algolia hits`);

    // Deduplicate by sailing ID
    const seen = new Set<string>();
    for (const hit of capturedSailings) {
      const id = hit.objectID ?? hit.cruise_id;
      if (!id || seen.has(id)) continue;
      seen.add(id);

      const sailDate = hit.departure_date ?? hit.departureDate;
      if (!sailDate) continue;

      const sailingRecord = {
        cruise_line_id:      CRUISE_LINE_ID,
        sailing_code:        id,
        itinerary_name:      hit.title ?? hit.name ?? null,
        departure_port:      hit.departure_port ?? null,
        departure_port_code: hit.embarkation_port_code ?? null,
        destination_region:  hit.destination_code ?? hit.area ?? null,
        duration_nights:     hit.duration_nights ?? hit.nights ?? null,
        sail_date:           sailDate,
        return_date:         null,
        ports_of_call:       hit.ports ?? [],
        booking_url:         hit.url ?? null,
      };

      const sailing_id = await apiCall('upsertSailing', sailingRecord);
      sailingsScraped++;

      // MSC returns per-cabin prices in various shapes
      const prices = hit.cabin_prices ?? hit.prices ?? {};
      for (const [code, cabin_type] of Object.entries(CABIN_MAP)) {
        const price = prices[code] ?? prices[code.toLowerCase()];
        if (!price || typeof price !== 'number') continue;

        await apiCall('insertPriceSnapshot', {
          sailing_id,
          cabin_type,
          price_per_person: price,
          currency_code:    CURRENCY,
          market:           MARKET,
          is_available:     true,
        });
        pricesInserted++;
      }

      // Fall back: single from-price if no per-cabin breakdown
      if (pricesInserted === 0 && hit.price) {
        await apiCall('insertPriceSnapshot', {
          sailing_id,
          cabin_type:       'INTERIOR',
          price_per_person: hit.price,
          currency_code:    CURRENCY,
          market:           MARKET,
          is_available:     true,
        });
        pricesInserted++;
      }
    }

    await browser.close();
    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[MSC] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    await browser.close().catch(() => {});
    console.error('[MSC] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
