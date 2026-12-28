/**
 * Celebrity Cruises scraper — updated Dec 2026
 *
 * Same Royal Caribbean Group architecture as RCCL:
 *   Step 1: GraphQL at celebritycruises.com/graph → sailing catalog
 *   Step 2: REST /itinerary/api/v1/sailings at celebritycruises.com → pricing
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/celebrity.ts
 */

import { randomUUID } from 'crypto';

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const CELEBRITY_GRAPHQL = 'https://www.celebritycruises.com/graph';
const CELEBRITY_PRICING = 'https://www.celebritycruises.com/itinerary/api/v1/sailings';
const CRUISE_LINE_ID    = 'celebrity';
const MARKET            = 'en_US';
const CURRENCY          = 'USD';

const CABIN_MAP: Record<string, string> = {
  INTERIOR:  'INTERIOR',
  OUTSIDE:   'OCEANVIEW',
  OCEANVIEW: 'OCEANVIEW',
  BALCONY:   'BALCONY',
  AQUA:      'BALCONY',  // AquaClass is a Celebrity-specific balcony premium
  DELUXE:    'SUITE',
  SKY:       'SUITE',
  SUITE:     'SUITE',
  PENTHOUSE: 'SUITE',
};

const CATALOGUE_QUERY = `
  query cruiseSearch_Catalogue {
    cruiseSearch(search: {}) {
      results {
        total
        cruises {
          id
          sailings {
            id
            sailDate
            itinerary {
              code
              name
              departurePort { code name }
              destination { code name }
            }
          }
        }
      }
    }
  }
`;

async function fetchCatalogue(sessionId: string) {
  const res = await fetch(CELEBRITY_GRAPHQL, {
    method: 'POST',
    headers: {
      'Content-Type':    'application/json',
      'Accept':          'application/json',
      'User-Agent':      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Origin':          'https://www.celebritycruises.com',
      'Referer':         'https://www.celebritycruises.com/cruises',
      'x-session-id':    sessionId,
      'x-brand':         'C',
      'x-channel':       'WEB',
      'x-country-code':  'US',
      'x-currency-code': 'USD',
    },
    body: JSON.stringify({
      operationName: 'cruiseSearch_Catalogue',
      query:         CATALOGUE_QUERY,
    }),
  });

  if (!res.ok) throw new Error(`Celebrity GraphQL returned ${res.status}`);
  const json = await res.json() as any;
  if (json.errors?.length) throw new Error(json.errors[0].message);
  return json?.data?.cruiseSearch?.results ?? {};
}

async function fetchPricing(packageCode: string, sailDate: string) {
  const params = new URLSearchParams({
    packageCode,
    sailDate,
    adults:       '2',
    children:     '0',
    countryCode:  'USA',
    currencyCode: 'USD',
    languageCode: 'en',
    officeCode:   'MIA',
  });

  const res = await fetch(`${CELEBRITY_PRICING}?${params}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Accept':     'application/json',
      'Referer':    'https://www.celebritycruises.com',
    },
  });

  if (res.status === 404 || !res.ok) return null;
  return res.json() as Promise<any>;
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
  console.log(`[Celebrity] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);
  const sessionId  = randomUUID();

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    const { total, cruises = [] } = await fetchCatalogue(sessionId);
    console.log(`[Celebrity] Catalog: ${total} cruises`);

    for (const cruise of cruises) {
      for (const sailing of cruise.sailings ?? []) {
        const itin    = sailing.itinerary ?? {};
        const pkgCode = itin.code;
        if (!pkgCode || !sailing.sailDate) continue;

        const sailingRecord = {
          cruise_line_id:      CRUISE_LINE_ID,
          sailing_code:        `${pkgCode}_${sailing.sailDate}`,
          itinerary_name:      itin.name ?? null,
          departure_port:      itin.departurePort?.name ?? null,
          departure_port_code: itin.departurePort?.code ?? null,
          destination_region:  itin.destination?.code ?? null,
          duration_nights:     null,
          sail_date:           sailing.sailDate,
          return_date:         null,
          ports_of_call:       [],
          booking_url: `https://www.celebritycruises.com/cruises/${pkgCode}`,
        };

        const sailing_id = await apiCall('upsertSailing', sailingRecord);
        sailingsScraped++;

        await delay(400);
        const pricingData = await fetchPricing(pkgCode, sailing.sailDate);

        if (pricingData?.sailings?.[0]?.rooms) {
          const rooms     = pricingData.sailings[0].rooms as any[];
          const usedTypes = new Set<string>();

          for (const room of rooms) {
            const rawCode = (room.code ?? '').toUpperCase();
            let cabin_type: string | undefined;
            for (const [key, val] of Object.entries(CABIN_MAP)) {
              if (rawCode.startsWith(key)) { cabin_type = val; break; }
            }
            if (!cabin_type || usedTypes.has(cabin_type) || !room.pricing?.amount) continue;
            usedTypes.add(cabin_type);

            await apiCall('insertPriceSnapshot', {
              sailing_id,
              cabin_type,
              price_per_person: room.pricing.amount,
              currency_code:    CURRENCY,
              market:           MARKET,
              is_available:     true,
            });
            pricesInserted++;
          }
        }

        if (sailingsScraped % 100 === 0) {
          console.log(`[Celebrity] ${sailingsScraped} sailings, ${pricesInserted} prices`);
        }
      }
    }

    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[Celebrity] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    console.error('[Celebrity] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
