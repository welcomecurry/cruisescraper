/**
 * Princess Cruises scraper
 * Uses Princess's internal pricing API at gw.api.princess.com.
 * Requires browser-captured session headers — see SETUP below.
 *
 * SETUP:
 * 1. Open princess.com in Chrome
 * 2. Navigate to any cruise search page
 * 3. Open DevTools > Network, filter for "caps/pc/pricing"
 * 4. Right-click the request → Copy as cURL
 * 5. Extract the headers and save as PRINCESS_HEADERS in your env / GitHub secrets
 *    (JSON object: {"cookie": "...", "x-requested-with": "...", ...})
 *
 * Also need the cruise listing — Princess exposes a search endpoint at:
 *   https://www.princess.com/cruise-search/search/
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET, PRINCESS_HEADERS
 * Run: npx tsx scrapers/princess.ts
 */

const API_URL           = process.env.TRACKER_API_URL!;
const API_SECRET        = process.env.TRACKER_API_SECRET!;
const PRINCESS_HEADERS  = JSON.parse(process.env.PRINCESS_HEADERS ?? '{}');

const PRINCESS_PRICING  = 'https://gw.api.princess.com/pcl-web/internal/caps/pc/pricing/v1/cruises';
const PRINCESS_SEARCH   = 'https://www.princess.com/cruise-search/search/';
const CRUISE_LINE_ID    = 'princess';
const MARKET            = 'en_US';
const CURRENCY          = 'USD';

const CABIN_MAP: Record<string, string> = {
  I: 'INTERIOR',
  O: 'OCEANVIEW',
  B: 'BALCONY',
  M: 'MINI_SUITE',
  S: 'SUITE',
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

async function fetchAllCruiseIds(): Promise<string[]> {
  const ids: string[] = [];
  let start = 0;
  const rows = 100;

  while (true) {
    const url = `${PRINCESS_SEARCH}?currency=${CURRENCY}&numOfPassengers=2&start=${start}&rows=${rows}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept':     'application/json',
        ...PRINCESS_HEADERS,
      },
    });

    if (!res.ok) throw new Error(`Princess search ${res.status} at start ${start}`);
    const json = await res.json() as any;

    // Princess search returns voyage codes in results
    const docs = json?.cruiseSearchResult?.cruiseResult ?? [];
    for (const doc of docs) {
      if (doc.voyageCode) ids.push(doc.voyageCode);
    }

    const total: number = json?.cruiseSearchResult?.totalResults ?? 0;
    start += rows;
    if (start >= total || docs.length === 0) break;
    await delay(500);
  }

  return [...new Set(ids)];
}

async function fetchPricesForCruise(cruiseId: string) {
  const payload = {
    booking: {
      bookingAgency: { agencyCode: 'PCL', currencyCode: CURRENCY },
      currencyCode: CURRENCY,
      guests: [
        { country: 'US', homeCity: 'LAX' },
        { country: 'US', homeCity: 'LAX' },
      ],
      couponCodes: [],
    },
    filters: {
      cruises: [cruiseId],
    },
    leadInBy:      'voyages',
    retrieveFlags: {
      additionalGuestFare: true,
      averageFare:         false,
      fareType:            'BESTFARE',
      roundUpFare:         true,
      brochureFare:        true,
    },
  };

  const res = await fetch(PRINCESS_PRICING, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent':   'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      ...PRINCESS_HEADERS,
    },
    body: JSON.stringify(payload),
  });

  if (res.status === 404 || res.status === 204) return null;
  if (!res.ok) throw new Error(`Princess pricing ${res.status} for ${cruiseId}`);
  return res.json();
}

async function main() {
  if (!process.env.PRINCESS_HEADERS) {
    console.warn('[Princess] PRINCESS_HEADERS not set — session headers required');
  }

  console.log(`[Princess] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    const cruiseIds = await fetchAllCruiseIds();
    console.log(`[Princess] ${cruiseIds.length} cruise IDs found`);

    for (const cruiseId of cruiseIds) {
      const data = await fetchPricesForCruise(cruiseId);
      if (!data) { await delay(200); continue; }

      for (const product of data?.products ?? []) {
        for (const cruise of product?.cruises ?? []) {
          const pricing = cruise.pricing ?? {};

          for (const fareBlock of pricing?.fares ?? []) {
            const categories: Record<string, any> = {};
            for (const cat of fareBlock?.categories ?? []) {
              if (cat.id) categories[cat.id] = cat;
            }

            for (const meta of fareBlock?.metas ?? []) {
              const cabinCode = meta.id ?? '';
              const cabin_type = CABIN_MAP[cabinCode];
              if (!cabin_type) continue;

              const catId = meta.bestCategory;
              const cat   = catId ? categories[catId] : null;
              if (!cat) continue;

              const g1 = cat.guests?.[0];
              if (!g1?.fare) continue;

              const sailDate = cruise.departureDate?.split('T')[0];
              if (!sailDate) continue;

              const sailingRecord = {
                cruise_line_id:      CRUISE_LINE_ID,
                sailing_code:        `${cruiseId}_${sailDate}`,
                itinerary_name:      cruise.name ?? null,
                departure_port:      cruise.departurePort ?? null,
                departure_port_code: null,
                destination_region:  cruise.destinationCode ?? null,
                duration_nights:     cruise.duration ?? null,
                sail_date:           sailDate,
                return_date:         cruise.returnDate?.split('T')[0] ?? null,
                ports_of_call:       [],
                booking_url: `https://www.princess.com/cruise-search/details/?voyageCode=${cruiseId}`,
              };

              const sailing_id = await apiCall('upsertSailing', sailingRecord);
              sailingsScraped++;

              await apiCall('insertPriceSnapshot', {
                sailing_id,
                cabin_type,
                price_per_person: parseFloat(g1.fare),
                currency_code:    pricing.fareCurrency ?? CURRENCY,
                market:           MARKET,
                is_available:     true,
              });
              pricesInserted++;
            }
          }
        }
      }

      await delay(300);
    }

    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[Princess] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    console.error('[Princess] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
