/** Carnival: one search returns itineraries with every sailing and cabin price. */
import { fetchJson, sleep } from '../lib/http.ts';
import { MARKETS, type Market } from '../lib/markets.ts';
import type { Cabin, RawSailing, Scraper, Stop } from '../lib/types.ts';

const PAGE = 100;
/** The two countries whose Carnival site shows prices. The UK address leads to a page without any, and Canadians get the US prices. */
const SITES: Partial<Record<Market, { host: string; locality: string }>> = {
  US: { host: 'www.carnival.com', locality: '1' },
  AU: { host: 'www.carnival.com.au', locality: '7' },
};
const CABINS: [string, Cabin][] = [['interior', 'INTERIOR'], ['oceanview', 'OCEANVIEW'], ['balcony', 'BALCONY'], ['suite', 'SUITE']];

const itineraryKey = (it: any) => String(it.id ?? it.code);

/**
 * The days of the itinerary. The search states them for one of its dates only. An itinerary here is one route, harbor and
 * weekday: asked for other dates on 2026-12-29, 133 of 133 itineraries had the same ports, days and times.
 */
export function scheduleOf(it: any): Stop[] {
  const stops: any[] = (it.leadSailing?.schedule ?? []).filter((s: any) => s.port !== 'Ship Meetups');
  const first = Date.parse(stops[0]?.date);
  return stops.map(s => {
    const day = Math.round((Date.parse(s.date) - first) / 86_400_000) + 1;
    if (/^(fun day at sea|cross)/i.test(s.port)) return { day, port: null };
    const passing = /^cruise |scenic cruising|transit$/i.test(s.port);
    return { day, port: s.port.replace(/^cruise /i, ''), arrive: s.arrive?.slice(11, 16), depart: s.depart?.slice(11, 16), ...(passing && { passing: true as const }) };
  });
}

export function parseItinerary(it: any, host = 'www.carnival.com'): RawSailing[] {
  const schedule = scheduleOf(it);
  return (it.sailings ?? []).map((s: any) => ({
    code: `${it.code}_${s.sailingId}`, sailDate: s.departureDate, returnDate: s.arrivalDate, nights: it.dur,
    ship: s.shipName ?? it.shipName, itinerary: it.itineraryTitle,
    departurePort: it.departurePortName, departurePortCode: it.departurePortCode, region: it.regionName ?? it.regionCode,
    ports: it.portsToDisplay ?? [], schedule, bookingUrl: s.sailingURL ? `https://${host}${s.sailingURL}` : null,
    fares: CABINS.flatMap(([key, cabin]) => {
      const room = s.rooms?.[key];
      return room && !room.soldOut ? [{ cabin, price: room.price, currency: room.priceCurrency }] : [];
    }),
    soldOut: CABINS.flatMap(([key, cabin]) => s.rooms?.[key]?.soldOut ? [cabin] : []),
  }));
}

export default {
  line: 'carnival',
  minSailings: market => market === 'US' ? 700 : 40,
  markets: ['US', 'AU'],
  taxesIncluded: true, // the search page says "Taxes and fees are included"
  async scrape(ctx) {
    // The answer does not reliably say how many pages there are, so read until a page adds nothing new.
    const { host, locality } = SITES[ctx.market]!;
    const seen = new Set<string>();
    for (let page = 1; !ctx.outOfTime(); page++) {
      const params = new URLSearchParams({
        async: 'true', currency: MARKETS[ctx.market].currency, locality, numAdults: '2',
        pageNumber: String(page), pageSize: String(PAGE), showBest: 'true', sort: 'FromPrice',
      });
      const json = await fetchJson(`https://${host}/cruisesearch/api/search?${params}`, {
        headers: { Referer: `https://${host}/cruise-search` },
      });
      const its: any[] = json?.results?.itineraries ?? [];
      const fresh = its.filter(it => !seen.has(itineraryKey(it)));
      for (const it of fresh) seen.add(itineraryKey(it));
      fresh.flatMap(it => parseItinerary(it, host)).forEach(ctx.add);
      const total = json?.results?.totalResults ?? json?.totalResults;
      ctx.log(`page ${page}: ${fresh.length} new of ${its.length} itineraries, ${seen.size} so far, site says ${total ?? 'nothing'}`);
      if (!fresh.length || its.length < PAGE) return;
      await sleep(800);
    }
    throw new Error('ran out of time before the last page');
  },
} satisfies Scraper;
