/**
 * Carnival Cruise Line scraper
 * Single search endpoint returns all sailings with per-cabin pricing.
 * Up to 1000 itineraries per call, paginated by pageNumber.
 *
 * Env: TRACKER_API_URL, TRACKER_API_SECRET
 * Run: npx tsx scrapers/carnival.ts
 */

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

const CARNIVAL_SEARCH = 'https://www.carnival.com/cruisesearch/api/search';
const CRUISE_LINE_ID  = 'carnival';
const MARKET          = 'en_US';
const CURRENCY        = 'USD';
const PAGE_SIZE       = 100;

// Carnival room keys → canonical cabin types
const CABIN_MAP: Record<string, string> = {
  interior: 'INTERIOR',
  oceanview: 'OCEANVIEW',
  balcony:   'BALCONY',
  suite:     'SUITE',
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

async function fetchPage(pageNumber: number): Promise<any> {
  const params = new URLSearchParams({
    async:      'true',
    currency:   CURRENCY,
    locality:   '1',
    numAdults:  '2',
    pageNumber: String(pageNumber),
    pageSize:   String(PAGE_SIZE),
    showBest:   'true',
    sort:       'FromPrice',
  });

  const res = await fetch(`${CARNIVAL_SEARCH}?${params}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Accept':     'application/json',
      'Referer':    'https://www.carnival.com/cruise-search',
    },
  });

  if (!res.ok) throw new Error(`Carnival search ${res.status} page ${pageNumber}`);
  return res.json();
}

async function main() {
  console.log(`[Carnival] Starting — ${new Date().toISOString()}`);
  const { run_id } = await apiCall('startScrapeRun', CRUISE_LINE_ID);

  let sailingsScraped = 0;
  let pricesInserted  = 0;

  try {
    let pageNumber  = 1;
    let totalPages  = 1;

    do {
      const json = await fetchPage(pageNumber);
      totalPages = json.lastPage ?? 1;
      const itins = json.results?.itineraries ?? [];

      for (const itin of itins) {
        for (const sailing of itin.sailings ?? []) {
          const depDate = sailing.departureDate?.split('T')[0];
          if (!depDate) continue;

          const ports: string[] = itin.portsToDisplay ?? [];
          const sailingRecord = {
            cruise_line_id:      CRUISE_LINE_ID,
            sailing_code:        `${itin.code}_${sailing.sailingId}`,
            itinerary_name:      itin.itineraryTitle ?? null,
            departure_port:      itin.departurePortName ?? null,
            departure_port_code: itin.departurePortCode ?? null,
            destination_region:  itin.regionCode ?? null,
            duration_nights:     itin.dur ?? null,
            sail_date:           depDate,
            return_date:         sailing.arrivalDate?.split('T')[0] ?? null,
            ports_of_call:       ports,
            booking_url: `https://www.carnival.com${sailing.sailingURL ?? ''}`,
          };

          const sailing_id = await apiCall('upsertSailing', sailingRecord);
          sailingsScraped++;

          const rooms: Record<string, any> = sailing.rooms ?? {};
          for (const [roomKey, cabin_type] of Object.entries(CABIN_MAP)) {
            const room = rooms[roomKey];
            if (!room || room.soldOut || !room.price) continue;

            await apiCall('insertPriceSnapshot', {
              sailing_id,
              cabin_type,
              price_per_person: room.price,
              currency_code:    room.priceCurrency ?? CURRENCY,
              market:           MARKET,
              is_available:     true,
            });
            pricesInserted++;
          }
        }
      }

      console.log(`[Carnival] Page ${pageNumber}/${totalPages} — ${sailingsScraped} sailings`);
      pageNumber++;
      if (pageNumber <= totalPages) await delay(800);

    } while (pageNumber <= totalPages);

    await apiCall('completeScrapeRun', run_id, sailingsScraped, pricesInserted);
    console.log(`[Carnival] Done — ${sailingsScraped} sailings, ${pricesInserted} prices`);

  } catch (err: any) {
    console.error('[Carnival] Error:', err.message);
    await apiCall('failScrapeRun', run_id, err.message);
    process.exit(1);
  }
}

main();
