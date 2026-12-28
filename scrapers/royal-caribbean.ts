/**
 * Royal Caribbean scraper — updated Dec 2026
 *
 * Two-step approach (GraphQL schema changed from documented version):
 *   Step 1: GraphQL cruiseSearch → catalog of all cruises + sailing dates
 *   Step 2: REST /itinerary/api/v1/sailings → per-sailing cabin pricing
 *
 * REST cabin codes: INTERIOR, OUTSIDE (oceanview), BALCONY, DELUXE (suite)
 *
 * Rate limiting: RCCL aggressively rate-limits by IP. Pacing is conservative.
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/royal-caribbean.ts
 */

import { randomUUID } from 'crypto';

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const RCCL_GRAPHQL  = 'https://www.royalcaribbean.com/graph';
const RCCL_PRICING  = 'https://www.royalcaribbean.com/itinerary/api/v1/sailings';
const CRUISE_LINE_ID = 'royal-caribbean';
const MARKET         = 'en_US';
const CURRENCY       = 'USD';

// RCCL REST cabin codes → canonical types
const CABIN_MAP: Record<string, string> = {
  INTERIOR:  'INTERIOR',
  OUTSIDE:   'OCEANVIEW',
  BALCONY:   'BALCONY',
  DELUXE:    'SUITE',
  SUITE:     'SUITE',
  JUNIOR:    'SUITE',
  GRAND:     'SUITE',
  SKY:       'SUITE',
  STAR:      'SUITE',
};

// ── GraphQL catalog ───────────────────────────────────────────────────────────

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
  const res = await fetch(RCCL_GRAPHQL, {
    method: 'POST',
    headers: {
      'Content-Type':    'application/json',
      'Accept':          'application/json',
      'User-Agent':      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Origin':          'https://www.royalcaribbean.com',
      'Referer':         'https://www.royalcaribbean.com/cruises',
      'x-session-id':    sessionId,
      'x-brand':         'R',
      'x-channel':       'WEB',
      'x-country-code':  'US',
      'x-currency-code': 'USD',
    },
    body: JSON.stringify({
      operationName: 'cruiseSearch_Catalogue',
      query:         CATALOGUE_QUERY,
    }),
  });

  if (res.status === 429) throw new Error('Rate limited (429) on catalog fetch');
  if (!res.ok) throw new Error(`RCCL GraphQL returned ${res.status}`);

  const json = await res.json() as any;
  if (json.errors?.length) throw new Error(`GraphQL errors: ${json.errors[0].message}`);

  return json?.data?.cruiseSearch?.results ?? {};
}

// ── REST pricing ──────────────────────────────────────────────────────────────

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

  const res = await fetch(`${RCCL_PRICING}?${params}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Accept':     'application/json',
      'Referer':    'https://www.royalcaribbean.com',
    },
  });

  if (res.status === 404) return null; // sailing no longer available
  if (res.status === 429) throw new Error('Rate limited (429) on pricing');
  if (!res.ok) return null; // skip non-fatal errors
  return res.json() as Promise<any>;
}

// ── Database API ──────────────────────────────────────────────────────────────

function delay(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function apiCall(fn: string, ...args: unknown[]) {
  const READ = new Set(['getStats']);
  const body = READ.has(fn) ? args : [API_SECRET, ...args];
  const res = await fetch(`${API_URL}/_api/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`API /${fn} → ${res.status}`);
  return (await res.json() as any).result;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`[RCCL] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);
  const sessionId  = randomUUID();

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    // Step 1: Fetch full sailing catalog via GraphQL
    console.log('[RCCL] Fetching catalog via GraphQL...');
    const { total, cruises = [] } = await fetchCatalogue(sessionId);
    console.log(`[RCCL] Catalog: ${total} cruises`);

    // Step 2: For each sailing, fetch pricing via REST
    for (const cruise of cruises) {
      for (const sailing of cruise.sailings ?? []) {
        const itin    = sailing.itinerary ?? {};
        const pkgCode = itin.code;
        if (!pkgCode || !sailing.sailDate) continue;

        // Upsert the sailing record
        const sailingRecord = {
          cruise_line_id:      CRUISE_LINE_ID,
          sailing_code:        `${pkgCode}_${sailing.sailDate}`,
          itinerary_name:      itin.name ?? null,
          departure_port:      itin.departurePort?.name ?? null,
          departure_port_code: itin.departurePort?.code ?? null,
          destination_region:  itin.destination?.code ?? null,
          duration_nights:     null, // not in GraphQL, derive from REST if needed
          sail_date:           sailing.sailDate,
          return_date:         null,
          ports_of_call:       [],
          booking_url: `https://www.royalcaribbean.com/cruises/${pkgCode}`,
        };

        const sailing_id = await apiCall('upsertSailing', sailingRecord);
        sailingsScraped++;

        // Fetch REST pricing with conservative rate limiting
        await delay(400);
        const pricingData = await fetchPricing(pkgCode, sailing.sailDate);

        if (pricingData?.sailings?.[0]?.rooms) {
          const rooms: any[] = pricingData.sailings[0].rooms;
          const usedTypes    = new Set<string>();

          for (const room of rooms) {
            const rawCode   = (room.code ?? '').toUpperCase();
            // Match by prefix to handle JUNIOR SUITE, GRAND SUITE, etc.
            let cabin_type: string | undefined;
            for (const [key, val] of Object.entries(CABIN_MAP)) {
              if (rawCode.startsWith(key)) { cabin_type = val; break; }
            }

            if (!cabin_type)                    continue;
            if (usedTypes.has(cabin_type))       continue;
            if (!room.pricing?.amount)           continue;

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

          // Update duration from REST response
          const endDate = pricingData.sailings[0].endDate;
          if (endDate && sailing.sailDate) {
            const nights = Math.round(
              (new Date(endDate).getTime() - new Date(sailing.sailDate).getTime()) / 86_400_000
            );
            await apiCall('upsertSailing', { ...sailingRecord, duration_nights: nights, return_date: endDate });
          }
        }

        if (sailingsScraped % 100 === 0) {
          console.log(`[RCCL] ${sailingsScraped} sailings processed, ${pricesInserted} prices`);
        }
      }
    }

    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[RCCL] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    console.error('[RCCL] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
