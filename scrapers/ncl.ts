/** Norwegian: the search lists itinerary codes, then one call per itinerary returns every date and cabin price. */
import { eachLimit, fetchJson, sleep } from '../lib/http.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const API = 'https://www.ncl.com/api/vacations';
const PAGE = 50;
const HEADERS = { Origin: 'https://www.ncl.com', Referer: 'https://www.ncl.com/cruises' };

const CABINS: Record<string, Cabin> = {
  INSIDE: 'INTERIOR', OCEANVIEW: 'OCEANVIEW', BALCONY: 'BALCONY', MINISUITE: 'MINI_SUITE', SUITE: 'SUITE', HAVEN: 'SUITE',
  // STUDIO is left out: it is priced for one person, so it does not compare with the others.
};
const SHIPS = ['Aqua', 'Aura', 'Bella', 'Bliss', 'Breakaway', 'Dawn', 'Encore', 'Epic', 'Escape', 'Gem', 'Getaway', 'Jade', 'Jewel', 'Joy',
  'Luna', 'Pearl', 'Prima', 'Sky', 'Spirit', 'Star', 'Sun', 'Viva'];

/** Itinerary codes hold the ship before the number of nights: GEM7TPA... is Norwegian Gem. */
export function shipFromCode(code: string): string | null {
  if (/PRIDE_AMER\d/.test(code)) return 'Pride of America';
  const name = /^([A-Z]+)\d/.exec(code)?.[1];
  const ship = SHIPS.find(s => s.toUpperCase() === name);
  return ship ? `Norwegian ${ship}` : null;
}

/** Cruise plus hotel nights and tours on land. The cruise alone is listed separately, and the prices do not compare. */
export const isCruisetour = (code: string, title?: string) => /CRUISET|^[NS]B/.test(code) || /cruise ?tour/i.test(title ?? '');

export function parseItinerary(code: string, data: any): RawSailing[] {
  const it = data?.itineraryDetails ?? {};
  const byDate = new Map<string, any[]>();
  for (const room of data?.pricingStateRooms ?? []) {
    const date = room.sailStartDate?.split('T')[0];
    if (date) byDate.set(date, [...(byDate.get(date) ?? []), room]);
  }
  return [...byDate].map(([sailDate, rooms]) => ({
    code, sailDate, returnDate: rooms[0].sailEndDate, nights: it.duration?.itinerary, ship: shipFromCode(code),
    itinerary: it.title, departurePort: it.embarkationPort?.title, departurePortCode: it.embarkationPort?.code,
    region: it.destinations?.[0]?.title ?? it.destinations?.[0]?.code, ports: (it.portsOfCall ?? []).map((p: any) => p.title),
    bookingUrl: `https://www.ncl.com/vacation-builder?itineraryCode=${code}`,
    fares: rooms.flatMap(r => {
      const cabin = CABINS[r.stateroomType];
      return cabin && r.status === 'AVAILABLE' ? [{ cabin, price: r.combinedPrice, currency: r.currencyCode }] : [];
    }),
  }));
}

export default {
  line: 'ncl',
  minSailings: 700,
  async scrape(ctx) {
    const codes = new Set<string>(), tours = new Set<string>();
    let total = Infinity;
    for (let offset = 0; offset < total; offset += PAGE) {
      const json = await fetchJson(`${API}/search?guests=2&limit=${PAGE}&offset=${offset}`, { headers: HEADERS });
      total = json?.total ?? 0;
      for (const it of json?.itineraries ?? []) if (it.code) (isCruisetour(it.code, it.title) ? tours : codes).add(it.code);
      await sleep(400);
    }
    ctx.log(`${codes.size + tours.size} of ${total} itineraries listed, ${tours.size} with land tours left out`);

    let read = 0;
    const done = await eachLimit([...codes], 3, 300, async code => {
      const data = await fetchJson(`${API}/sailings/${code}?guests=2`, { headers: HEADERS, allowMissing: true });
      if (data && !isCruisetour(code, data.itineraryDetails?.title)) parseItinerary(code, data).forEach(ctx.add);
      if (++read % 100 === 0) ctx.log(`${read} itineraries read`);
    }, ctx.outOfTime);
    ctx.coverage(done + tours.size, total);
  },
} satisfies Scraper;
