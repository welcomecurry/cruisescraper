/**
 * Crystal: its search lists every cruise. The price of each room type is only on the cruise's own page.
 * "Fares include destination fees (i.e., fees, charges, tolls and taxes ...)", its pages say, and tips are included.
 */
import { eachLimit, fetchJson, fetchText, sleep, UnexpectedResponseError } from '../lib/http.ts';
import { EURO, MARKETS, type Market } from '../lib/markets.ts';
import type { Cabin, RawFare, RawSailing, Scraper } from '../lib/types.ts';

const SITE = 'https://www.crystalcruises.com';
const SHIPS: Record<string, string> = { CSE: 'Crystal Serenity', CSY: 'Crystal Symphony', CGR: 'Crystal Grace' };

/** Null for rooms for one person: their price is not per person for two sharing. */
export function cabinFor(category: string): Cabin | null {
  if (/single|solo/i.test(category)) return null;
  if (/suite|penthouse/i.test(category)) return 'SUITE';
  if (/veranda/i.test(category)) return 'BALCONY';
  return /ocean ?view/i.test(category) ? 'OCEANVIEW' : null;
}

/**
 * The lowest price on sale. EBB10 and EBB20 are the "Explorer fares" the site shows as the price now: lower, and paid in
 * full when booking. The data leaves out port charges and the page adds them: 3,760 + 600 = $4,360 (2027-06-14 from Seward).
 * Each room is there five times, with its own price in US, Canadian and Australian dollars, pounds and euros.
 */
export const parseSuites = (suites: any[], currency = 'USD'): RawFare[] => suites.flatMap(s => {
  const cabin = cabinFor(s.category ?? '');
  const prices = [s.priceDouble, s.priceDoubleEBB10, s.priceDoubleEBB20].filter(p => p > 0);
  return s.currency === currency && s.availability > 0 && cabin && prices.length ? [{ cabin, price: Math.min(...prices) + (s.portCharge ?? 0), currency }] : [];
});

export function readSuites(html: string): any[] {
  const data = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const suites = data && JSON.parse(data).props?.pageProps?.result?.suites;
  if (!Array.isArray(suites)) throw new UnexpectedResponseError('the cruise page holds no rooms');
  return suites;
}

export function parseHit(hit: any, suites: any[], currency = 'USD'): RawSailing {
  const ports: any[] = hit.itinerary ?? [];
  return {
    code: hit.voyageNumber, sailDate: hit.embarkDate, returnDate: hit.debarkDate, nights: hit.days,
    ship: SHIPS[hit.ship] ?? hit.ship, itinerary: hit.voyageName, departurePort: hit.embarkCity, region: hit.destination?.[0],
    ports: ports.map(p => p.city).filter((p, i, all) => p && !/^cruising/i.test(p) && p !== all[i - 1]),
    bookingUrl: `${SITE}/cruises/${hit.slug}`, 
    // On the waiting list the page sells nothing, even where a room still counts as free.
    fares: hit.isOnWaitList ? [] : parseSuites(suites, currency),
    soldOut: suites.flatMap(s => hit.isOnWaitList || s.availability === 0 ? cabinFor(s.category ?? '') ?? [] : []),
  };
}

/** One site for all countries. New Zealand, Japan and the others have no price in their own currency. */
const COUNTRIES: Market[] = ['US', 'CA', 'GB', 'AU', ...EURO];

export default {
  line: 'crystal',
  markets: COUNTRIES,
  oneEuroPrice: true,
  minSailings: 100,
  taxesIncluded: true,
  priceBasis: 'lowest public fare paid in full at booking, tips and drinks included',
  async scrape(ctx) {
    const hits: any[] = [];
    let pages = 1, total = 0;
    for (let page = 0; page < pages && !ctx.outOfTime(); page++) {
      const json = await fetchJson(`${SITE}/api/search?p=${page}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Referer: `${SITE}/search` },
        body: JSON.stringify({ requests: [{ indexName: 'sort_departure_asc', params: { filters: `embarkDateTimestamp > ${Math.floor(Date.now() / 1000)}`, hitsPerPage: 50, page } }] }),
      });
      const result = json?.results?.[0];
      if (!result?.hits) throw new UnexpectedResponseError('the search answered without cruises');
      hits.push(...result.hits);
      pages = result.nbPages;
      total = result.nbHits;
      await sleep(400);
    }
    const read = await eachLimit(hits, 3, 200, async hit => {
      ctx.add(parseHit(hit, readSuites(await fetchText(`${SITE}/cruises/${hit.slug}`)), MARKETS[ctx.market].currency));
    }, ctx.outOfTime);
    ctx.coverage(read, total);
  },
} satisfies Scraper;
