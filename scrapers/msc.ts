/** MSC (US site): sailings come from the search service behind the search page. */
import { readPage } from '../lib/browser.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const CABINS: [string, Cabin][] = [['INS', 'INTERIOR'], ['OUT', 'OCEANVIEW'], ['BAL', 'BALCONY'], ['SUI', 'SUITE'], ['YTC', 'SUITE']];

export function parseHit(hit: any): RawSailing {
  const prices = hit.cabin_prices ?? hit.prices ?? {};
  return {
    code: String(hit.objectID ?? hit.cruise_id ?? ''), sailDate: hit.departure_date ?? hit.departureDate,
    nights: hit.duration_nights ?? hit.nights, ship: hit.ship_name ?? hit.ship, itinerary: hit.title ?? hit.name,
    departurePort: hit.departure_port, departurePortCode: hit.embarkation_port_code, region: hit.destination_code ?? hit.area,
    ports: hit.ports ?? [], bookingUrl: hit.url,
    // A bare "from" price is dropped: it does not say which cabin it is for.
    fares: CABINS.map(([key, cabin]) => ({ cabin, price: prices[key] ?? prices[key.toLowerCase()], currency: 'USD' })),
  };
}
const hits = (json: any): any[] => (json?.results ?? []).flatMap((r: any) => r?.hits ?? []);

export default {
  line: 'msc',
  minSailings: 100,
  async scrape(ctx) {
    const answers = await readPage(ctx, 'https://www.msccruisesusa.com/search', a => a.url.includes('algolia') && hits(a.json).length > 0);
    answers.flatMap(a => hits(a.json)).map(parseHit).forEach(ctx.add);
  },
} satisfies Scraper;
