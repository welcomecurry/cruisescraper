/**
 * Norwegian Cruise Line scraper
 * Step 1: search endpoint → itinerary codes
 * Step 2: per-itinerary endpoint → all sailing dates + per-stateroom prices
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/ncl.ts
 */

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const NCL_SEARCH   = 'https://www.ncl.com/api/vacations/search';
const NCL_SAILING  = 'https://www.ncl.com/api/vacations/sailings';
const CRUISE_LINE_ID = 'ncl';
const MARKET        = 'en_US';
const CURRENCY      = 'USD';
const PAGE_SIZE     = 50;

const CABIN_MAP: Record<string, string> = {
  INSIDE:    'INTERIOR',
  OCEANVIEW: 'OCEANVIEW',
  BALCONY:   'BALCONY',
  MINISUITE: 'MINI_SUITE',
  STUDIO:    'INTERIOR',  // solo cabins — map to interior
  SUITE:     'SUITE',
  HAVEN:     'SUITE',
};

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  'Accept':     'application/json',
  'Origin':     'https://www.ncl.com',
  'Referer':    'https://www.ncl.com/cruises',
};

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

async function fetchAllItineraryCodes(): Promise<string[]> {
  const codes = new Set<string>();
  let offset = 0;

  while (true) {
    const url = `${NCL_SEARCH}?guests=2&limit=${PAGE_SIZE}&offset=${offset}`;
    const res  = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`NCL search ${res.status} at offset ${offset}`);
    const json = await res.json() as any;

    for (const itin of json.itineraries ?? []) {
      if (itin.code) codes.add(itin.code);
    }

    const total: number = json.total ?? 0;
    offset += PAGE_SIZE;
    if (offset >= total) break;
    await delay(500);
  }

  return [...codes];
}

async function fetchSailingPrices(itinCode: string) {
  const url = `${NCL_SAILING}/${itinCode}?guests=2`;
  const res  = await fetch(url, { headers: HEADERS });
  if (res.status === 404) return null; // itinerary no longer sold
  if (!res.ok) throw new Error(`NCL sailings ${res.status} for ${itinCode}`);
  return res.json() as Promise<any>;
}

async function main() {
  console.log(`[NCL] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    const codes = await fetchAllItineraryCodes();
    console.log(`[NCL] ${codes.length} itinerary codes found`);

    for (const code of codes) {
      const data = await fetchSailingPrices(code);
      if (!data) continue;

      const itin = data.itineraryDetails ?? {};
      const ports = (itin.portsOfCall ?? []).map((p: any) => p.title).filter(Boolean);

      // Group pricingStateRooms by sailing date to build one record per sailing
      const bySailing = new Map<string, any[]>();
      for (const sr of data.pricingStateRooms ?? []) {
        const date = sr.sailStartDate?.split('T')[0];
        if (!date) continue;
        if (!bySailing.has(date)) bySailing.set(date, []);
        bySailing.get(date)!.push(sr);
      }

      for (const [sailDate, staterooms] of bySailing) {
        const first = staterooms[0];
        const sailingRecord = {
          cruise_line_id:      CRUISE_LINE_ID,
          sailing_code:        `${code}_${sailDate}`,
          itinerary_name:      itin.title ?? null,
          departure_port:      itin.embarkationPort?.title ?? null,
          departure_port_code: itin.embarkationPort?.code ?? null,
          destination_region:  itin.destinations?.[0]?.code ?? null,
          duration_nights:     itin.duration?.itinerary ?? null,
          sail_date:           sailDate,
          return_date:         first?.sailEndDate?.split('T')[0] ?? null,
          ports_of_call:       ports,
          booking_url: `https://www.ncl.com/cruises/${code}`,
        };

        const sailing_id = await apiCall('upsertSailing', sailingRecord);
        sailingsScraped++;

        const seen = new Set<string>();
        for (const sr of staterooms) {
          const cabin_type = CABIN_MAP[sr.stateroomType];
          if (!cabin_type)                          continue;
          if (!sr.combinedPrice || sr.status !== 'AVAILABLE') continue;
          if (seen.has(cabin_type))                 continue; // keep cheapest (first)
          seen.add(cabin_type);

          await apiCall('insertPriceSnapshot', {
            sailing_id,
            cabin_type,
            price_per_person: sr.combinedPrice,
            currency_code:    sr.currencyCode ?? CURRENCY,
            market:           MARKET,
            is_available:     true,
          });
          pricesInserted++;
        }

        await delay(100);
      }

      console.log(`[NCL] ${code} — ${sailingsScraped} sailings so far`);
      await delay(400);
    }

    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[NCL] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    console.error('[NCL] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
