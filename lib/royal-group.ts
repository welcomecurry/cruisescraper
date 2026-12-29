/**
 * Royal Caribbean and Celebrity run the same system on two sites. The search service lists every cruise with its
 * sailings and the lowest price per room type for each date, a page at a time.
 *
 * The itinerary page has a second service, which answers with every date of a cruise, whatever date is asked for. Until
 * 2026-12-29 the first date in that answer was taken for the one asked for, so most cruises with several dates showed
 * one price for all of them. Matched by date, both services agreed on 111 of 112 balcony prices. So the search is what
 * is saved, and a sample of it is checked against the itinerary service on every run.
 */
import { randomUUID } from 'node:crypto';
import { fetchJson, sleep, UnexpectedResponseError } from './http.ts';
import { MARKETS, type Market } from './markets.ts';
import type { Cabin, Context, RawFare, RawSailing } from './types.ts';

export interface RoyalSite {
  host: string;
  brand: string;
  /** Room code prefix to cabin type. */
  cabins: [string, Cabin][];
  /** Countries where the site says for some sailings that taxes are left out, so nothing is claimed. */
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
          stateroomClassPricing { price { value currency { code } } stateroomClass { id } }
        }
      }
    }
  }
}`;

const cabinOf = (site: RoyalSite, code: unknown) => {
  const name = String(code ?? '').toUpperCase();
  return site.cabins.find(([prefix]) => name.startsWith(prefix))?.[1];
};

export function searchFares(site: RoyalSite, classes: any[]): RawFare[] {
  return classes.flatMap(c => {
    const cabin = cabinOf(site, c?.stateroomClass?.id);
    return cabin && c.price?.value ? [{ cabin, price: c.price.value, currency: c.price.currency?.code }] : [];
  });
}

/** Lowest price per cabin type. */
function lowest(site: RoyalSite, rooms: [unknown, unknown][]): Map<Cabin, number> {
  const low = new Map<Cabin, number>();
  for (const [code, price] of rooms) {
    const cabin = cabinOf(site, code);
    if (cabin && typeof price === 'number' && price > 0) low.set(cabin, Math.min(price, low.get(cabin) ?? Infinity));
  }
  return low;
}

/** Whether the itinerary service shows the same prices for this sailing. Null when it does not have the date. */
export function agrees(site: RoyalSite, sailing: RawSailing, answer: any): boolean | null {
  const day = String(sailing.sailDate).slice(0, 10);
  const detail = (answer?.sailings ?? []).find((d: any) => d.sailDate?.startsWith(day) && (!d.packageCode || d.packageCode === sailing.code));
  if (!detail) return null;
  const page = lowest(site, (detail.rooms ?? []).map((r: any) => [r.code, r.pricing?.amount]));
  const search = new Map<Cabin, number>();
  for (const f of sailing.fares) search.set(f.cabin, Math.min(Number(f.price), search.get(f.cabin) ?? Infinity));
  return [...search].every(([cabin, price]) => Math.abs((page.get(cabin) ?? 0) - price) <= price * 0.01);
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
        region: it.destination?.name ?? it.destination?.code, bookingUrl: `https://${site.host}/cruises/${it.code}`, fares: searchFares(site, s.stateroomClassPricing ?? []),
      }];
    });
  });
}

const SAMPLE = 24;

export async function scrapeRoyalSite(site: RoyalSite, ctx: Context): Promise<void> {
  const { iso3, currency } = MARKETS[ctx.market];
  const sailings = await readCatalogue(site, ctx);
  const priced = sailings.filter(s => s.fares.length);
  ctx.log(`${sailings.length} sailings, ${priced.length} with prices`);

  let same = 0, compared = 0, withoutTax = 0;
  const step = Math.max(1, Math.floor(priced.length / SAMPLE));
  for (let i = 0; i < priced.length && compared < SAMPLE; i += step) {
    const sailing = priced[i]!;
    const params = new URLSearchParams({
      packageCode: sailing.code, sailDate: sailing.sailDate.slice(0, 10), adults: '2', children: '0',
      countryCode: iso3, currencyCode: currency, languageCode: 'en', officeCode: 'MIA',
    });
    const answer = await fetchJson(`https://${site.host}/itinerary/api/v1/sailings?${params}`, {
      headers: { Referer: `https://${site.host}` }, allowMissing: true,
    }).catch(err => { ctx.log(`sample: ${(err as Error).message}`); return null; });
    const agreed = agrees(site, sailing, answer);
    if (agreed !== null) {
      compared++;
      if (agreed) same++;
      else ctx.log(`sample: ${sailing.code} ${sailing.sailDate} differs from its itinerary page`);
      if (answer.sailings.some((d: any) => d.includesTaxesAndFees === false)) withoutTax++;
    }
    await sleep(200);
  }
  ctx.log(`sample: ${same} of ${compared} sailings match their itinerary page, ${withoutTax} say taxes are not included`);
  if (compared >= 8 && same < compared * 0.75) {
    throw new UnexpectedResponseError(`only ${same} of ${compared} sampled prices match the itinerary pages`);
  }
  if (withoutTax && !site.taxUnclear?.includes(ctx.market)) throw new UnexpectedResponseError('some prices no longer include taxes and fees');
  sailings.forEach(ctx.add);
}
