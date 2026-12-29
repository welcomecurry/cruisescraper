/** Holland America: a search index, read in small pages. Asking for 500 rows at once made it answer 500. */
import { fetchJson, sleep } from '../lib/http.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const PAGE = 50;
const CABINS: [string, Cabin][] = [['IN', 'INTERIOR'], ['OV', 'OCEANVIEW'], ['LA', 'OCEANVIEW'], // a Lanai room opens onto the shared deck
  ['VN', 'BALCONY'], ['VS', 'MINI_SUITE'], ['SS', 'MINI_SUITE'], // Vista and Signature suites sit between a balcony and a full suite
  ['NS', 'SUITE'], ['PS', 'SUITE']];

/** "7-DAY EASTERN CARIBBEAN" to "7-Day Eastern Caribbean". */
const titleCase = (v: string | null) => v && v.toLowerCase().replace(/(^|[\s\-/(&])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());

/**
 * The index holds several prices per cabin. RESTRICTED is the "from" price the site shows anyone: it matched the
 * sailing's own page in 3 of 3 checks on 2026-12-29 (Y710 $999, D710 $699, K710 $949). The "anonymous" price is a
 * more flexible fare and is often hundreds of dollars higher. Those pages also say "All taxes and fees included".
 */
const price = (doc: any, cabin: string) => doc[`price_USD_${cabin}_RESTRICTED_d`];

/** Names come with their code attached: "Rotterdam#@#RN". */
const name = (v: unknown) => (typeof v === 'string' ? v.split('#@#')[0]! : null);

/** 0 is sold out and -1 is not on this ship. With 0, another of the index's fares can still be for sale. */
const soldOut = (doc: any): Cabin[] => CABINS.flatMap(([key, cabin]) =>
  doc[`price_USD_${key}_RESTRICTED_d`] === 0 && !Object.keys(doc).some(k => k.startsWith(`price_USD_${key}_`) && doc[k] > 0) ? [cabin] : []);

export function parseDoc(doc: any): RawSailing {
  return {
    code: doc.cruiseId ?? doc.id, sailDate: doc.departDate, returnDate: doc.arrivalDate, nights: doc.duration,
    ship: name(doc.shipName), itinerary: titleCase(name(doc.name)), departurePort: name(doc.embarkPortName), departurePortCode: doc.embarkPortCode,
    region: name(doc.regionNames?.[0]) ?? name(doc.destinationNames?.[0]), bookingUrl: doc.contentPath ? `https://www.hollandamerica.com${doc.contentPath}` : null,
    fares: CABINS.map(([key, cabin]) => ({ cabin, price: price(doc, key), currency: 'USD' })),
    soldOut: doc.soldOut ? 'all' : soldOut(doc),
  };
}

export default {
  line: 'holland-america',
  minSailings: 200,
  taxesIncluded: true,
  priceBasis: 'lowest public fare',
  async scrape(ctx) {
    let total = Infinity, read = 0;
    while (read < total && !ctx.outOfTime()) {
      const json = await fetchJson(`https://www.hollandamerica.com/search/halcruisesearch?start=${read}&rows=${PAGE}&wt=json`, {
        headers: { Referer: 'https://www.hollandamerica.com/en_US/find-a-cruise.html' },
      });
      const docs: any[] = json?.response?.docs ?? [];
      total = json?.response?.numFound ?? 0;
      docs.filter(d => !d.tourId).map(parseDoc).forEach(ctx.add);
      read += docs.length;
      if (!docs.length) break;
      await sleep(400);
    }
    ctx.coverage(read, total);
  },
} satisfies Scraper;
