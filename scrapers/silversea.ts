/**
 * Silversea: its search lists every cruise with one price, and its price service gives a price for each suite type.
 * Prices are per guest and include port fees, taxes, tips, drinks and meals ("Always included", cruise page, 2026-12-29).
 * A suite can have several fares (Basic, Plus with an excursion credit, Last Minute). The lowest one on sale is kept.
 */
import { readPage } from '../lib/browser.ts';
import { eachLimit, fetchJson, sleep, UnexpectedResponseError } from '../lib/http.ts';
import type { Cabin, RawFare, RawSailing, Scraper } from '../lib/types.ts';

const SITE = 'https://www.silversea.com', PRICES = 'https://api2.digital.silversea.com';
const ROWS = 20; // the search never gives more at once

/** Vista and Panorama Suites have a window. The veranda suites are its ordinary rooms with a balcony. All others are larger. */
const CABINS: Record<string, Cabin> = {
  VI: 'OCEANVIEW', PA: 'OCEANVIEW',
  CV: 'BALCONY', SV: 'BALCONY', DX: 'BALCONY', PV: 'BALCONY', DV: 'BALCONY', VR: 'BALCONY',
};

const plain = (v: unknown) => (typeof v === 'string' ? v.replace(/&amp;/g, '&') : null);

export const parseFares = (prices: any): RawFare[] => (prices?.suitePrices ?? []).flatMap((s: any) =>
  s.prices.filter((p: any) => p.price.type !== 'waitlist' && p.price.amount > 0)
    .map((p: any) => ({ cabin: CABINS[s.suiteCategory] ?? 'SUITE', price: p.price.amount, currency: 'USD' })));

export function parseHit(hit: any, prices: any): RawSailing {
  return {
    code: hit.objectID, sailDate: hit.departurePort?.itineraryDate, returnDate: hit.arrivalPort?.itineraryDate, nights: hit.days,
    ship: hit.content?.shipName, itinerary: plain(hit.cruiseName?.en), departurePort: hit.departurePort?.city?.en,
    departurePortCode: hit.departurePort?.cityCode, region: hit.destinationNames?.en?.[0], ports: hit.portNames?.en ?? [],
    bookingUrl: hit.content?.url?.en ? SITE + hit.content.url.en : null,
    fares: parseFares(prices),
    soldOut: hit.available === false ? 'all' : (prices?.suitePrices ?? []).flatMap((s: any) =>
      s.prices.length && s.prices.every((p: any) => p.price.type === 'waitlist') ? [CABINS[s.suiteCategory] ?? 'SUITE'] : []),
  };
}

export default {
  line: 'silversea',
  minSailings: 300,
  taxesIncluded: true,
  priceBasis: 'lowest public fare, tips and drinks included',
  async scrape(ctx) {
    // The price service answers in the currency of the visitor's country and does not name it with the price.
    const visitor = await fetchJson(`${PRICES}/ViewerGeoLocation`, { headers: { Referer: SITE } });
    if (visitor?.defaultCurrency !== 'USD') throw new UnexpectedResponseError(`prices come in ${visitor?.defaultCurrency}, not USD`);

    // The search address with the site's public key comes from its own page, so a new key needs no change here.
    const isSearch = (a: { url: string; json: any }) => a.url.includes('algolia.net') && /^prod_cruises/.test(a.json?.results?.[0]?.index ?? '');
    const [first] = await readPage(ctx, `${SITE}/find-a-cruise.html`, isSearch, 0);
    const indexName = first!.json.results[0].index;
    const search = async (from: number, to: number, page: number) => {
      const json = await fetchJson(first!.url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain', Referer: SITE },
        body: JSON.stringify({ requests: [{
          indexName, page, hitsPerPage: ROWS, distinct: false, attributesToHighlight: [],
          filters: `(departureTimestamp >= ${from}) AND (departureTimestamp < ${to}) AND (visible:true)`,
          attributesToRetrieve: ['objectID', 'available', 'days', 'departurePort', 'arrivalPort', 'cruiseName.en',
            'content.shipName', 'content.url.en', 'destinationNames.en', 'portNames.en'],
        }] }),
      });
      await sleep(150);
      const result = json?.results?.[0];
      if (!result?.hits) throw new UnexpectedResponseError('the search answered without cruises');
      return result;
    };
    // One question never gives more than 1,000 cruises, so ask by year of departure.
    const hits: any[] = [];
    let total = 0;
    const year = new Date().getUTCFullYear();
    for (let y = year; y < year + 6; y++) {
      const from = y === year ? Date.now() : Date.UTC(y), to = y === year + 5 ? Date.UTC(y + 50) : Date.UTC(y + 1);
      for (let page = 0, pages = 1; page < pages && !ctx.outOfTime(); page++) {
        const result = await search(from, to, page);
        hits.push(...result.hits);
        pages = result.nbPages;
        if (!page) total += result.nbHits;
      }
    }

    // At twice this pace it refused after 364 cruises in one of four reads on 2026-12-29.
    const read = await eachLimit(hits, 1, 350, async hit => {
      const prices = hit.available === false ? null : await fetchJson(`${PRICES}/v2/cruisePriceAndOffers/${encodeURIComponent(hit.objectID)}?language=en`, {
        headers: { Referer: SITE }, allowMissing: true,
      });
      ctx.add(parseHit(hit, prices));
    }, ctx.outOfTime);
    ctx.coverage(read, total);
  },
} satisfies Scraper;
