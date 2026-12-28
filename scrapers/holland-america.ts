/**
 * Holland America Line scraper
 * Uses HAL's Solr-based search endpoint which returns all sailings as JSON.
 * Price fields follow the pattern: price_USD_{CABIN}_anonymous_d
 *
 * Cabin codes: IN = Interior, OV = Ocean View, VN = Verandah (balcony),
 *              NS = Neptune Suite, PS = Pinnacle Suite
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/holland-america.ts
 */

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const HAL_SEARCH     = 'https://www.hollandamerica.com/search/halcruisesearch';
const CRUISE_LINE_ID = 'holland-america';
const MARKET         = 'en_US';
const CURRENCY       = 'USD';
const ROWS           = 500;

// HAL Solr cabin code suffix → canonical cabin type
const CABIN_SUFFIXES: Array<[string, string]> = [
  ['IN', 'INTERIOR'],
  ['OV', 'OCEANVIEW'],
  ['VN', 'BALCONY'],
  ['NS', 'SUITE'],
  ['PS', 'SUITE'],
];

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

async function fetchAllSailings(): Promise<any[]> {
  const res = await fetch(`${HAL_SEARCH}?rows=${ROWS}&wt=json`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Accept':     'application/json',
      'Referer':    'https://www.hollandamerica.com/en_US/find-a-cruise.html',
    },
  });

  if (!res.ok) throw new Error(`HAL search ${res.status}`);
  const json = await res.json() as any;
  return json?.response?.docs ?? [];
}

async function main() {
  console.log(`[HAL] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    const docs = await fetchAllSailings();
    console.log(`[HAL] ${docs.length} sailings returned`);

    for (const doc of docs) {
      // HAL departure date is an ISO string
      const sailDate = doc.departDate?.split('T')[0];
      const arrDate  = doc.arrivalDate?.split('T')[0];
      if (!sailDate) continue;

      const portCodes: string[] = doc.destinationIds ?? [];
      const sailingRecord = {
        cruise_line_id:      CRUISE_LINE_ID,
        sailing_code:        doc.cruiseId ?? doc.id,
        itinerary_name:      doc.voyageName ?? null,
        departure_port:      doc.portOfCallNames?.[0] ?? null,
        departure_port_code: null, // HAL Solr doesn't expose embark port code directly
        destination_region:  portCodes[0] ?? null,
        duration_nights:     doc.duration ?? null,
        sail_date:           sailDate,
        return_date:         arrDate ?? null,
        ports_of_call:       doc.portOfCallNames ?? [],
        booking_url: `https://www.hollandamerica.com${doc.contentPath ?? ''}`,
      };

      const sailing_id = await apiCall('upsertSailing', sailingRecord);
      sailingsScraped++;

      // Extract prices by cabin suffix
      const usedTypes = new Set<string>();
      for (const [suffix, cabin_type] of CABIN_SUFFIXES) {
        if (usedTypes.has(cabin_type)) continue; // keep first (cheapest suffix)

        const priceKey = `price_USD_${suffix}_anonymous_d`;
        const price: number = doc[priceKey];
        if (!price || price <= 0) continue;

        await apiCall('insertPriceSnapshot', {
          sailing_id,
          cabin_type,
          price_per_person: price,
          currency_code:    CURRENCY,
          market:           MARKET,
          is_available:     true,
        });
        pricesInserted++;
        usedTypes.add(cabin_type);
      }

      await delay(50);
    }

    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[HAL] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    console.error('[HAL] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
