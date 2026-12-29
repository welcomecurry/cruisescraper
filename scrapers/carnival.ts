/** Carnival: one search returns itineraries with every sailing and cabin price. */
import { fetchJson, sleep } from '../lib/http.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const PAGE = 100;
const CABINS: [string, Cabin][] = [['interior', 'INTERIOR'], ['oceanview', 'OCEANVIEW'], ['balcony', 'BALCONY'], ['suite', 'SUITE']];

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
  async scrape(ctx) {
    let page = 1, last = 1, read = 0, total: number | null = null;
    do {
      const params = new URLSearchParams({
        async: 'true', currency: 'USD', locality: '1', numAdults: '2',
        pageNumber: String(page), pageSize: String(PAGE), showBest: 'true', sort: 'FromPrice',
      });
      const json = await fetchJson(`https://www.carnival.com/cruisesearch/api/search?${params}`, {
        headers: { Referer: 'https://www.carnival.com/cruise-search' },
      });
      const its: any[] = json?.results?.itineraries ?? [];
      its.flatMap(parseItinerary).forEach(ctx.add);
      read += its.length;
      total = json?.totalResults ?? total;
      last = json?.lastPage ?? 1;
      ctx.log(`page ${page} of ${last}: ${read} itineraries, site says ${total ?? 'nothing'}`);
      if (!its.length) break;
      await sleep(800);
    } while (++page <= last && !ctx.outOfTime());
    if (page <= last) ctx.coverage(page - 1, last);
  },
} satisfies Scraper;
