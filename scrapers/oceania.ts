/**
 * Oceania: its cruise finder lists every cruise, and each cruise's page has a table with the price and availability of each category.
 * The finder's own price can belong to a category with a waiting list only, so it is not used.
 */
import { fetchJson, fetchText, sleep, UnexpectedResponseError } from '../lib/http.ts';
import type { Cabin, RawFare, RawSailing, Scraper, Stop } from '../lib/types.ts';

const SITE = 'https://www.oceaniacruises.com';
/** Its robots.txt asks for 10 seconds between requests, so a full read takes an hour and a half. */
const PACE = 10_000;
const PER_PAGE = 100;

export function cabinFor(name: string): Cabin | null {
  if (/solo/i.test(name)) return null;
  if (/suite/i.test(name)) return 'SUITE';
  // A French veranda is a window that opens, without a balcony to sit on.
  if (/french/i.test(name)) return 'OCEANVIEW';
  if (/veranda/i.test(name)) return 'BALCONY';
  if (/ocean ?view/i.test(name)) return 'OCEANVIEW';
  return /inside/i.test(name) ? 'INTERIOR' : null;
}

const text = (html = '') => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ').trim();

const rowsOf = (html: string) => html.split('<tr class="category-row">').slice(1);
const cell = (row: string, name: string) => text(row.match(new RegExp(`<td class="${name}[^"]*"[^>]*>([\\s\\S]*?)</td>`))?.[1]);
const cabinOf = (row: string) => cabinFor(text(row.match(/<span class="cat-name">([\s\S]*?)<\/span>/)?.[1]));

/** "Guaranteed" is on sale too: the line picks the room. The other categories say "Wait List" or "Sold Out". */
export const parseTable = (html: string): RawFare[] => rowsOf(html).flatMap(row => {
  const cabin = cabinOf(row), price = cell(row, 'fare-fare2').match(/^\$([\d,]+)$/)?.[1];
  return cabin && price && /^(available|limited|guarantee)/i.test(cell(row, 'fare-availabilty')) ? [{ cabin, price: price.replaceAll(',', ''), currency: 'USD' }] : [];
});
export const goneCategories = (html: string): Cabin[] =>
  rowsOf(html).flatMap(row => /^(wait ?list|sold ?out)/i.test(cell(row, 'fare-availabilty')) ? cabinOf(row) ?? [] : []);

const REGIONS: Record<string, string> = {
  southamerica: 'South America', mediterranean: 'Mediterranean', panamacanal: 'Panama Canal', asia: 'Asia', caribbean: 'Caribbean', alaska: 'Alaska', africa: 'Africa',
};
const day = (text: string) => new Date(`${text} UTC`).toISOString().slice(0, 10);
const title = (name: string) => name.toLowerCase().replace(/(^|[\s:(/-])(?!(?:and|of|the|to|in|with|for|at)\b)(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());

/** "8 AM", "6:30 PM" or "Embark 1 PM" to "08:00". */
export function clock(words: string): string | undefined {
  const m = words.match(/(\d{1,2})(?::(\d\d))? ?([AP])M/i);
  return m ? `${String(Number(m[1]) % 12 + (/p/i.test(m[3]!) ? 12 : 0)).padStart(2, '0')}:${m[2] ?? '00'}` : undefined;
}

/** The table of the itinerary: its links say which day of the trip a row is. "Embark 1 PM" is when guests may board, not an arrival. */
export const scheduleOf = (html: string): Stop[] => html.split('<td class="itin-date"').slice(1).flatMap((row): Stop[] => {
  const day = Number(row.match(/voyageday=(\d+)/)?.[1]), port = text(row.match(/<td class="itin-port-name">([\s\S]*?)<\/td>/)?.[1]);
  const time = (name: string) => text(row.match(new RegExp(`<td class="${name}">([\\s\\S]*?)</td>`))?.[1]);
  if (!day || !port) return [];
  if (/^(at sea|cross)/i.test(port)) return [{ day, port: null }];
  const arrive = /embark/i.test(time('itin-start-time')) ? undefined : clock(time('itin-start-time')), depart = clock(time('itin-end-time'));
  const passing = /^cruising/i.test(port);
  return [{ day, port: port.replace(/^cruising (in |the )?/i, ''), ...(arrive && { arrive }), ...(depart && { depart }), ...(passing && { passing: true as const }) }];
});

export function parseCruise(hit: any, html: string): RawSailing {
  if (!html.includes('class="category-row"')) throw new UnexpectedResponseError(`the page of ${hit.id} has no price table`);
  if (!/fares are per person, based on double occupancy|Fares are based on double occupancy/i.test(html)) throw new UnexpectedResponseError(`the page of ${hit.id} no longer says that prices are for two sharing`);
  const ports = [...html.matchAll(/<td class="itin-port-name">([\s\S]*?)<\/td>/g)].map(m => text(m[1])).filter(p => p && !/^(at sea|cruising|cross)/i.test(p));
  return {
    code: hit.id, sailDate: day(hit.embarkDate), returnDate: day(hit.debarkDate), nights: hit.duration, ship: hit.shipName, itinerary: title(hit.voyageName),
    departurePort: ports[0] ?? hit.embarkPortName, ports: ports.filter((p, i) => p !== ports[i - 1]), region: REGIONS[hit.primaryRegion] ?? hit.primaryRegion,
    bookingUrl: `${SITE}/cruises/${hit.id}`, fares: parseTable(html), soldOut: goneCategories(html), schedule: scheduleOf(html),
  };
}

export default {
  line: 'oceania',
  minSailings: 200,
  priceBasis: 'lowest promotional fare on sale per room type',
  async scrape(ctx) {
    const hits: any[] = [];
    for (let page = 1, total = 1; hits.length < total; page++) {
      const answer = await fetchJson(`${SITE}/api/cruise-details/v1/cruises?pageSize=${PER_PAGE}&page=${page}`);
      if (!answer?.results?.length) throw new UnexpectedResponseError(`the finder gave ${hits.length} of ${total} cruises`);
      total = answer.pagination.totalRecords;
      hits.push(...answer.results);
      await sleep(PACE);
    }
    let read = 0, unclear = 0;
    for (const hit of hits) {
      if (ctx.outOfTime()) break;
      const html = await fetchText(`${SITE}/cruises/${hit.id}/`);
      try {
        ctx.add(parseCruise(hit, html));
        read++;
      } catch (e) {
        // One odd page must not cost the whole read. Many mean that the site changed.
        console.log(`[oceania] ${(e as Error).message}`);
        if (++unclear > 20) throw e;
      }
      await sleep(PACE);
    }
    ctx.coverage(read, hits.length);
  },
} satisfies Scraper;
