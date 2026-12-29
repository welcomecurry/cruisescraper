/** Holland America: a search index, read in small pages. Asking for 500 rows at once made it answer 500. */
import { fetchJson, sleep } from '../lib/http.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const PAGE = 50;
const CABINS: [string, Cabin][] = [['IN', 'INTERIOR'], ['OV', 'OCEANVIEW'], ['VN', 'BALCONY'], ['NS', 'SUITE'], ['PS', 'SUITE']];

export function parseDoc(doc: any): RawSailing {
  return {
    code: doc.cruiseId ?? doc.id, sailDate: doc.departDate, returnDate: doc.arrivalDate, nights: doc.duration,
    ship: doc.shipName, itinerary: doc.voyageName, departurePort: doc.portOfCallNames?.[0], region: doc.destinationIds?.[0],
    ports: doc.portOfCallNames ?? [], bookingUrl: doc.contentPath ? `https://www.hollandamerica.com${doc.contentPath}` : null,
    fares: CABINS.map(([key, cabin]) => ({ cabin, price: doc[`price_USD_${key}_anonymous_d`], currency: 'USD' })),
  };
}

export default {
  line: 'holland-america',
  minSailings: 200,
  async scrape(ctx) {
    let total = Infinity, read = 0;
    while (read < total && !ctx.outOfTime()) {
      const json = await fetchJson(`https://www.hollandamerica.com/search/halcruisesearch?start=${read}&rows=${PAGE}&wt=json`, {
        headers: { Referer: 'https://www.hollandamerica.com/en_US/find-a-cruise.html' },
      });
      const docs: any[] = json?.response?.docs ?? [];
      total = json?.response?.numFound ?? 0;
      if (!read) ctx.log(`raw: ${JSON.stringify(docs.slice(0, 2).map(d => Object.fromEntries(Object.entries(d).filter(([k]) => !/^fare_|^excursion|^price_USD_(HCA|HAL|2ANNI|ANNI)|^price_(?!USD)|promo/i.test(k))))).slice(0, 9000)}`);
      docs.map(parseDoc).forEach(ctx.add);
      read += docs.length;
      if (!docs.length) break;
      await sleep(400);
    }
    ctx.coverage(read, total);
  },
} satisfies Scraper;
