/**
 * Royal Caribbean and Celebrity run the same system on two sites.
 *   1. The search service lists every cruise and its sailings, a page at a time.
 *   2. The itinerary service prices one sailing.
 * The search can also return prices, but on 2026-12-29 they differed from the sailing's own page in 5 of 11
 * Celebrity checks, by up to 24%, so they are not used.
 * Its answer says includesTaxesAndFees: true (6 of 6 sailings on the same day, three per brand).
 * The first version of these scrapers never asked for page 2, so it stopped at about 70 sailings.
 */
import { randomUUID } from 'node:crypto';
import { eachLimit, fetchJson, sleep, UnexpectedResponseError } from './http.ts';
import { MARKETS, type Market } from './markets.ts';
import type { Cabin, Context, RawFare, RawSailing } from './types.ts';

export interface RoyalSite {
  host: string;
  brand: string;
  /** Room code prefix to cabin type. */
  cabins: [string, Cabin][];
  /** Countries where the site's own tax flag does not fit its prices. */
  taxUnclear?: readonly Market[];
}

const PAGE = 100;
const QUERY = `query cruiseSearch_Cruises($pagination: CruiseSearchPagination) {
  cruiseSearch(pagination: $pagination) {
    results {
      total
      cruises {
        id
        masterSailing { itinerary { ship { code name } totalNights } }
        sailings {
          id
          sailDate
          itinerary { code name departurePort { code name } destination { code name } }
        }
      }
    }
  }
}`;

export function roomFares(site: RoyalSite, rooms: any[]): RawFare[] {
  return rooms.flatMap(room => {
    const code = String(room?.code ?? '').toUpperCase();
    const cabin = site.cabins.find(([prefix]) => code.startsWith(prefix))?.[1];
    return cabin && room.pricing?.amount ? [{ cabin, price: room.pricing.amount }] : [];
  });
}

/**
 * The page of one sailing. The site's own links have the cruise's name before the code, but the code alone opens the
 * same page (3 of 3 checked on 2026-12-29). /cruises/<code> does not: it opens the general cruise search.
 */
export function bookingUrl(host: string, code: string, sailDate: string, market: Market): string {
  const params = new URLSearchParams({ sailDate: sailDate.slice(0, 10), packageCode: code, country: MARKETS[market].iso3 });
  return `https://${host}/itinerary/${encodeURIComponent(code)}?${params}`;
}

export async function readCatalogue(site: RoyalSite, ctx: Context): Promise<RawSailing[]> {
  const { currency } = MARKETS[ctx.market];
  const session = randomUUID();
  const cruises = new Map<string, any>();
  let total = Infinity;

  for (let skip = 0; skip < total; skip += PAGE) {
    const json = await fetchJson(`https://${site.host}/graph`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Origin: `https://${site.host}`, Referer: `https://${site.host}/cruises`,
        'x-session-id': session, 'x-brand': site.brand, 'x-channel': 'WEB', 'x-country-code': ctx.market, 'x-currency-code': currency,
      },
      body: JSON.stringify({ operationName: 'cruiseSearch_Cruises', query: QUERY, variables: { pagination: { count: PAGE, skip } } }),
    });
    if (json?.errors?.length) throw new UnexpectedResponseError(`search: ${json.errors.map((e: any) => e.message).join(' | ').slice(0, 600)}`);
    const results = json?.data?.cruiseSearch?.results;
    if (!results) throw new UnexpectedResponseError('search: no results in the answer');
    total = results.total ?? 0;

    const before = cruises.size;
    for (const c of results.cruises ?? []) cruises.set(c.id, c);
    if (cruises.size === before) break; // the page added nothing: the end, or paging is being ignored
    await sleep(400);
  }
  ctx.coverage(cruises.size, total);
  ctx.log(`${cruises.size} of ${total} cruises listed`);

  return [...cruises.values()].flatMap(cruise => {
    const master = cruise.masterSailing?.itinerary ?? {};
    return (cruise.sailings ?? []).flatMap((s: any): RawSailing[] => {
      const it = s.itinerary ?? {};
      if (!it.code || !s.sailDate) return [];
      return [{
        code: it.code, sailDate: s.sailDate, nights: master.totalNights, ship: master.ship?.name,
        itinerary: it.name, departurePort: it.departurePort?.name, departurePortCode: it.departurePort?.code,
        region: it.destination?.name ?? it.destination?.code, bookingUrl: bookingUrl(site.host, it.code, s.sailDate, ctx.market), fares: [],
      }];
    });
  });
}

export async function scrapeRoyalSite(site: RoyalSite, ctx: Context): Promise<void> {
  const { iso3, currency } = MARKETS[ctx.market];
  const sailings = await readCatalogue(site, ctx);
  // Soonest first, so a run that hits its time budget has the fares people can book now.
  sailings.sort((a, b) => a.sailDate < b.sailDate ? -1 : 1);
  ctx.log(`${sailings.length} sailings to price`);

  let priced = 0;
  const done = await eachLimit(sailings, 4, 200, async sailing => {
    const params = new URLSearchParams({
      packageCode: sailing.code, sailDate: sailing.sailDate, adults: '2', children: '0',
      countryCode: iso3, currencyCode: currency, languageCode: 'en', officeCode: 'MIA',
    });
    const json = await fetchJson(`https://${site.host}/itinerary/api/v1/sailings?${params}`, {
      headers: { Referer: `https://${site.host}` }, allowMissing: true,
    });
    const detail = json?.sailings?.[0];
    if (detail) {
      const taxesIncluded = detail.includesTaxesAndFees === false && !site.taxUnclear?.includes(ctx.market) ? false : undefined;
      ctx.add({ ...sailing, returnDate: detail.endDate, taxesIncluded, fares: roomFares(site, detail.rooms ?? []) });
      if (++priced % 250 === 0) ctx.log(`${priced} sailings priced`);
    }
  }, ctx.outOfTime);
  if (done < sailings.length) ctx.coverage(done, sailings.length);
}
