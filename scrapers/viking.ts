/**
 * Viking Ocean Cruises scraper
 * Viking's search page renders a list of itineraries. Each itinerary has a
 * pricing page at /oceans/cruise-destinations/{region}/{name}/pricing.html
 * containing window.viking_page_data with pricing and sailing dates.
 *
 * We use Playwright to:
 * 1. Fetch the search page (by region) to get all itinerary URLs
 * 2. For each itinerary, fetch the pricing page and extract sailing data
 *
 * Viking cabin types: Veranda (balcony), DV (Deluxe Veranda), PV, Explorer Suite,
 * Penthouse Suite, Owner's Suite
 * We normalise to: BALCONY, SUITE
 *
 * REQUIRES: npx playwright install chromium
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/viking.ts
 */

import { chromium } from 'playwright';

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const VIKING_BASE    = 'https://www.vikingcruises.com';
const CRUISE_LINE_ID = 'viking';
const MARKET         = 'en_US';
const CURRENCY       = 'USD';

// Viking regions to scrape
const REGIONS = [
  'Mediterranean', 'Northern Europe', 'Caribbean', 'Antarctica',
  'North America', 'South America', 'Asia', 'Africa',
  'Australia and New Zealand', 'Arctic', 'World Cruises',
];

// Viking stateroom class → canonical type
function normaliseCabin(raw: string): string {
  const upper = raw.toUpperCase();
  if (upper.includes('SUITE') || upper.includes('PENTHOUSE') || upper.includes('OWNER')) return 'SUITE';
  if (upper.includes('VERANDA') || upper.includes('BALCONY') || upper.includes('DV') || upper.includes('PV')) return 'BALCONY';
  return 'BALCONY'; // Viking's cheapest is always a Veranda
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
  console.log(`[Viking] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent:  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    locale:     'en-US',
    timezoneId: 'America/New_York',
  });

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    const page = await context.newPage();

    // Collect all itinerary pricing URLs
    const pricingUrls = new Set<string>();

    for (const region of REGIONS) {
      const url = `${VIKING_BASE}/oceans/search-cruises/index.html?Regions=${encodeURIComponent(region)}`;
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
      await delay(2000);

      // Extract all pricing page links
      const links = await page.$$eval('a[href*="/pricing"]', (els) =>
        els.map((el: any) => el.href).filter((h: string) => h.includes('cruise-destinations'))
      );
      for (const link of links) pricingUrls.add(link);

      console.log(`[Viking] ${region}: found ${links.length} itineraries`);
      await delay(1000);
    }

    console.log(`[Viking] ${pricingUrls.size} unique itinerary pricing pages`);

    for (const pricingUrl of pricingUrls) {
      try {
        await page.goto(pricingUrl, { waitUntil: 'networkidle', timeout: 30000 });
        await delay(1500);

        // Extract window.viking_page_data
        const pageData = await page.evaluate(() => (window as any).viking_page_data);
        if (!pageData) {
          // Try JSON-LD as fallback
          const jsonld = await page.$eval(
            'script[type="application/ld+json"]',
            (el: any) => { try { return JSON.parse(el.textContent); } catch { return null; } }
          ).catch(() => null);

          if (!jsonld) continue;
        }

        const cruiseName = pageData?.cruise?.name ?? pageData?.name ?? null;
        const region     = pageData?.cruise?.region ?? null;
        const ports      = (pageData?.cruise?.ports ?? []).map((p: any) => p.name ?? p);

        for (const sailing of pageData?.sailings ?? pageData?.departures ?? []) {
          const sailDate = sailing.departureDate ?? sailing.date;
          if (!sailDate) continue;

          const sailingRecord = {
            cruise_line_id:      CRUISE_LINE_ID,
            sailing_code:        sailing.id ?? sailing.departureId ?? `${pricingUrl}_${sailDate}`,
            itinerary_name:      cruiseName,
            departure_port:      sailing.departurePort ?? null,
            departure_port_code: null,
            destination_region:  region,
            duration_nights:     sailing.nights ?? pageData?.cruise?.nights ?? null,
            sail_date:           sailDate?.split('T')[0],
            return_date:         sailing.returnDate?.split('T')[0] ?? null,
            ports_of_call:       ports,
            booking_url:         pricingUrl,
          };

          const sailing_id = await apiCall('upsertSailing', sailingRecord);
          sailingsScraped++;

          // Extract per-stateroom prices
          const staterooms = sailing.staterooms ?? sailing.cabinTypes ?? [];
          const usedTypes  = new Set<string>();

          for (const sr of staterooms) {
            const cabin_type = normaliseCabin(sr.name ?? sr.code ?? '');
            const price      = sr.price ?? sr.cruiseFare ?? sr.startingFrom;
            if (!price || usedTypes.has(cabin_type)) continue;
            usedTypes.add(cabin_type);

            await apiCall('insertPriceSnapshot', {
              sailing_id,
              cabin_type,
              price_per_person: parseFloat(String(price).replace(/[^0-9.]/g, '')),
              currency_code:    CURRENCY,
              market:           MARKET,
              is_available:     sailing.available !== false,
            });
            pricesInserted++;
          }

          // Fall back to lead price
          if (usedTypes.size === 0) {
            const lead = sailing.price ?? sailing.startingFrom;
            if (lead) {
              await apiCall('insertPriceSnapshot', {
                sailing_id,
                cabin_type:       'BALCONY',
                price_per_person: parseFloat(String(lead).replace(/[^0-9.]/g, '')),
                currency_code:    CURRENCY,
                market:           MARKET,
                is_available:     true,
              });
              pricesInserted++;
            }
          }
        }

      } catch (err: any) {
        console.warn(`[Viking] Skipping ${pricingUrl}: ${err.message}`);
      }

      await delay(800);
    }

    await browser.close();
    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[Viking] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    await browser.close().catch(() => {});
    console.error('[Viking] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
