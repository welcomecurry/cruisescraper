/** Carnival: one search returns itineraries with every sailing and cabin price. */
import { fetchJson, sleep } from '../lib/http.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const PAGE = 100;
const CABINS: [string, Cabin][] = [['interior', 'INTERIOR'], ['oceanview', 'OCEANVIEW'], ['balcony', 'BALCONY'], ['suite', 'SUITE']];

const itineraryKey = (it: any) => String(it.id ?? it.code);

export function parseItinerary(it: any): RawSailing[] {
  return (it.sailings ?? []).map((s: any) => ({
    code: `${it.code}_${s.sailingId}`, sailDate: s.departureDate, returnDate: s.arrivalDate, nights: it.dur,
    ship: s.shipName ?? it.shipName, itinerary: it.itineraryTitle,
    departurePort: it.departurePortName, departurePortCode: it.departurePortCode, region: it.regionName ?? it.regionCode,
    ports: it.portsToDisplay ?? [], bookingUrl: s.sailingURL ? `https://www.carnival.com${s.sailingURL}` : null,
    fares: CABINS.flatMap(([key, cabin]) => {
      const room = s.rooms?.[key];
      return room && !room.soldOut ? [{ cabin, price: room.price, currency: room.priceCurrency }] : [];
    }),
  }));
}

export default {
  line: 'carnival',
  minSailings: 700,
  taxesIncluded: true, // the search page says "Taxes and fees are included"
  async scrape(ctx) {
    // The answer does not reliably say how many pages there are, so read until a page adds nothing new.
    const seen = new Set<string>();
    for (let page = 1; !ctx.outOfTime(); page++) {
      const params = new URLSearchParams({
        async: 'true', currency: 'USD', locality: '1', numAdults: '2',
        pageNumber: String(page), pageSize: String(PAGE), showBest: 'true', sort: 'FromPrice',
      });
      const json = await fetchJson(`https://www.carnival.com/cruisesearch/api/search?${params}`, {
        headers: { Referer: 'https://www.carnival.com/cruise-search' },
      });
      const its: any[] = json?.results?.itineraries ?? [];
      const fresh = its.filter(it => !seen.has(itineraryKey(it)));
      for (const it of fresh) seen.add(itineraryKey(it));
      fresh.flatMap(parseItinerary).forEach(ctx.add);
      const total = json?.results?.totalResults ?? json?.totalResults;
      ctx.log(`page ${page}: ${fresh.length} new of ${its.length} itineraries, ${seen.size} so far, site says ${total ?? 'nothing'}`);
      if (!fresh.length || its.length < PAGE) return;
      await sleep(800);
    }
    throw new Error('ran out of time before the last page');
  },
} satisfies Scraper;
