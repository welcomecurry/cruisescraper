/**
 * Seabourn: the same kind of search index as its sister line Holland America, with ships of suites only.
 * The "anonymous" price is the one its cruise pages show: 3 of 3 pages matched on 2026-12-29 (6937 $7,999,
 * P853A $12,899, 8980A $14,399), each with "All taxes and fees included".
 */
import { edition, HAL_GROUP_MARKETS, withPorts } from '../lib/hal-group.ts';
import { fetchJson, sleep } from '../lib/http.ts';
import type { Market } from '../lib/markets.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const PAGE = 50;
const CABINS: [string, Cabin][] = [['OV', 'OCEANVIEW'], ['VS', 'BALCONY'], // Ocean View Suite, Veranda Suite
  ['PH', 'SUITE'], ['PS', 'SUITE'], ['PA', 'SUITE'], ['OW', 'SUITE']]; // Penthouse, Penthouse Spa, Panorama, Owner's

/** Names come with their code attached: "Seabourn Quest#@#SQ". */
const name = (v: unknown) => (typeof v === 'string' ? v.split('#@#')[0]! : null);

/** 0 is sold out and -1 is not on this ship. With 0, another of the index's fares can still be for sale. */
const soldOut = (doc: any, currency: string): Cabin[] => CABINS.flatMap(([key, cabin]) =>
  doc[`price_${currency}_${key}_anonymous_d`] === 0 && !Object.keys(doc).some(k => k.startsWith(`price_${currency}_${key}_`) && doc[k] > 0) ? [cabin] : []);

export function parseDoc(doc: any, market: Market = 'US'): RawSailing {
  const { currency, site } = edition(market);
  return {
    code: doc.cruiseId, sailDate: doc.departDate, returnDate: doc.arrivalDate, nights: doc.duration,
    ship: name(doc.shipName), itinerary: name(doc.name), departurePort: name(doc.embarkPortName), departurePortCode: doc.embarkPortCode,
    region: name(doc.regionNames?.[0]) ?? name(doc.destinationNames?.[0]),
    bookingUrl: doc.contentPath ? `https://www.seabourn.com/${site}${doc.contentPath}` : null,
    ...(doc[`taxesAndFeesCombined_${currency}_anonymous`] === false && { taxesIncluded: false }),
    // Sold out is 0 and not on this ship is -1. Neither is a fare.
    fares: doc.soldOut ? [] : CABINS.map(([key, cabin]) => ({ cabin, price: doc[`price_${currency}_${key}_anonymous_d`], currency }))
      .filter(f => f.price > 0),
    soldOut: doc.soldOut ? 'all' : soldOut(doc, currency),
  };
}

export default {
  line: 'seabourn',
  markets: HAL_GROUP_MARKETS,
  oneEuroPrice: true,
  minSailings: 300,
  taxesIncluded: true,
  priceBasis: 'lowest public fare',
  async scrape(ctx) {
    const { site, query, headers } = edition(ctx.market);
    const sailings: RawSailing[] = [];
    let total = Infinity, read = 0;
    while (read < total && !ctx.outOfTime()) {
      const json = await fetchJson(`https://www.seabourn.com/search/sbncruisesearch?start=${read}&rows=${PAGE}&wt=json&${query}`, {
        headers: { ...headers, brand: 'sbn', Referer: `https://www.seabourn.com/${site}/find-a-cruise` },
      });
      const docs: any[] = json?.response?.docs ?? [];
      total = json?.response?.numFound ?? 0;
      docs.filter(d => !d.tourId).forEach(d => sailings.push(parseDoc(d, ctx.market))); // with a tourId, the price is for a cruise and a land tour
      read += docs.length;
      if (!docs.length) break;
      await sleep(400);
    }
    (await withPorts(ctx, 'seabourn', sailings)).forEach(ctx.add);
    ctx.coverage(read, total);
  },
} satisfies Scraper;
