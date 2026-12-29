/**
 * Cunard: its search lists every voyage, and its price service gives the price of each room type of one voyage.
 * Both say per country if taxes and fees are in the price (`taxAndFeesCombined`).
 */
import { eachLimit, fetchJson, sleep, UnexpectedResponseError } from '../lib/http.ts';
import { MARKETS, type Market } from '../lib/markets.ts';
import type { Cabin, RawFare, RawSailing, Scraper, Stop } from '../lib/types.ts';

const SITE = 'https://www.cunard.com';
/** The countries Cunard has a site for. */
const LOCALES: Partial<Record<Market, string>> = { US: 'en_US', GB: 'en_GB', AU: 'en_AU', DE: 'de_DE', JP: 'ja_JP' };

/** Some voyages in the search name no ship. The first letter of every voyage's code stands for it: M818C is on Queen Mary 2. */
const SHIPS: Record<string, string> = { M: 'Queen Mary 2', H: 'Queen Anne', Q: 'Queen Elizabeth', V: 'Queen Victoria' };

export function cabinFor(name: string): Cabin | null {
  if (/inside/i.test(name)) return 'INTERIOR';
  if (/ocean ?view/i.test(name)) return 'OCEANVIEW';
  if (/balcony/i.test(name)) return 'BALCONY';
  return /grill|suite/i.test(name) ? 'SUITE' : null;
}

/** Cabins for one person, and prices that force a flight on you, are not the price for two sharing. 0 is not on sale. */
export const parsePrices = (data: any): RawFare[] => (data.roomTypes ?? []).flatMap((room: any) => {
  const cabin = cabinFor(room.name ?? '');
  const prices = (room.categories ?? []).filter((c: any) => !/single|solo/i.test(c.name)).flatMap((c: any) => c.price ?? [])
    .filter((p: any) => p.price > 0 && !p.flight?.flightRequired).map((p: any) => p.price + (data.taxAndFeesCombined ? 0 : p.tax ?? 0));
  return cabin && prices.length ? [{ cabin, price: Math.min(...prices), currency: data.currencyCode }] : [];
});

/** The service lists a room type with only prices of 0 when there is none left. */
export const goneRooms = (data: any): Cabin[] => (data?.roomTypes ?? []).flatMap((room: any) => {
  const categories = (room.categories ?? []).filter((c: any) => !/single|solo/i.test(c.name));
  return categories.length && categories.every((c: any) => (c.price ?? []).every((p: any) => p.price === 0)) ? cabinFor(room.name ?? '') ?? [] : [];
});

/** The search names its ports in the list for its port filter. Days at sea are not in it. */
export const portNames = (page: any): Map<string, string> => new Map(
  (page.filterList ?? []).filter((f: any) => f.type === 'portOfCalls').flatMap((f: any) => f.attributes?.options ?? []).map((o: any) => [o.code, o.name]));

/**
 * "2027-04-09T08:30:00Z#@#VGO": the date of each port and day at sea. A day at sea starts at midnight local time, which reads
 * as 23:00 of the day before for half of Europe. The hours of ports have the same doubt, so only the days are kept.
 */
export function scheduleOf(hit: any, names: Map<string, string>): Stop[] {
  const first = Date.parse(String(hit.departureDate).slice(0, 10));
  const stops = ((hit.arrivalTimeAtPortIds ?? []) as string[]).map(s => {
    const [time, code] = s.split('#@#') as [string, string], sea = code === 'ATSEADAY';
    return { day: Math.floor((Date.parse(time) + (sea ? 3 * 3_600_000 : 0) - first) / 86_400_000) + 1, port: sea ? null : names.get(code), sea };
  });
  return stops.some(s => !s.sea && !s.port) ? [] : stops.map(({ day, port }) => ({ day, port: port ?? null }));
}

export function parseVoyage(hit: any, data: any, locale: string, names: Map<string, string>): RawSailing {
  const stops: string[] = (hit.arrivalTimeAtPortIds ?? []).map((s: string) => s.split('#@#')[1]);
  const ports = stops.flatMap(code => names.get(code) ?? []);
  return {
    code: hit.cruiseCode, sailDate: hit.departureDate, returnDate: hit.arrivalDate, nights: Number(hit.duration), ship: hit.shipName ?? SHIPS[hit.cruiseCode[0]],
    itinerary: String(hit.cruiseShortName ?? '').replace(/\s*\(\w+\)$/, ''),
    departurePort: hit.departurePortName, departurePortCode: stops[0],
    ports: ports.filter((name, i) => name !== ports[i - 1]),
    bookingUrl: `${SITE}/${locale.toLowerCase().replace('_', '-')}/find-a-cruise/${hit.itineraryId}/${hit.cruiseCode}`,
    fares: hit.isSoldOut || !data?.isSellable ? [] : parsePrices(data),
    soldOut: hit.isSoldOut ? 'all' : goneRooms(data), schedule: scheduleOf(hit, names),
  };
}

export default {
  line: 'cunard',
  minSailings: 200,
  markets: Object.keys(LOCALES) as Market[],
  taxesIncluded: true,
  priceBasis: 'lowest public fare per room type',
  async scrape(ctx) {
    const locale = LOCALES[ctx.market]!;
    const headers = { brand: 'cunard', locale, country: ctx.market, currencyCode: MARKETS[ctx.market].currency };
    const hits: any[] = [], names = new Map<string, string>();
    for (let total = 1; hits.length < total;) {
      const page = await fetchJson(`${SITE}/search/cunard_${locale}/cruisesearch?rows=100&start=${hits.length}`, { headers });
      if (!page?.searchResults?.length) throw new UnexpectedResponseError(`the search gave ${hits.length} of ${total} voyages`);
      total = Number(page.results);
      hits.push(...page.searchResults);
      for (const [code, name] of portNames(page)) names.set(code, name);
      await sleep(500);
    }
    const read = await eachLimit(hits, 3, 250, async hit => {
      const answer = await fetchJson(`${SITE}/api/v2/price/cruise/${hit.cruiseCode}`, { headers, allowMissing: true });
      ctx.add(parseVoyage(hit, answer?.data, locale, names));
    }, ctx.outOfTime);
    ctx.coverage(read, hits.length);
  },
} satisfies Scraper;
