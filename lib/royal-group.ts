/**
 * Royal Caribbean and Celebrity run the same system on two sites. The search service lists every cruise with its
 * sailings and the lowest price per room type for each date, a page at a time.
 *
 * The itinerary page has a second service, which answers with every date of a cruise, whatever date is asked for. Until
 * 2026-12-29 the first date in that answer was taken for the one asked for, so most cruises with several dates showed
 * one price for all of them. Matched by date, both services agreed on 111 of 112 balcony prices.
 *
 * So US prices come from the search, about 20 requests, and a sample is checked against the itinerary service on every
 * run. The search has US prices only, whatever country it is asked for, so other countries use the itinerary service.
 */
import { randomUUID } from 'node:crypto';
import { eachLimit, fetchJson, sleep, UnexpectedResponseError } from './http.ts';
import { MARKETS, type Market } from './markets.ts';
import type { Cabin, Context, RawFare, RawSailing, Stop } from './types.ts';

/** Countries other than the US that both sites price (2026-12-29). Brazil and Japan are sold in US dollars. */
export const ROYAL_MARKETS: Market[] = ['CA', 'GB', 'IE', 'DE', 'FR', 'IT', 'NL', 'AU', 'AT', 'ES', 'BR', 'JP', 'BE', 'NO'];
export const ROYAL_CURRENCIES = { BR: 'USD', JP: 'USD' };

/**
 * In these countries the site shows prices without taxes and fees, and states their amount per person beside them. It
 * is added here. Checked on 2026-12-29: in all 12 sailings asked, the sum was the price shown in Germany (for Italy and
 * Spain) or in the US (for Japan). Brazil has prices of its own, with the same tax amount as the US.
 */
export const priceBasis = (market: Market): string =>
  ['IT', 'ES', 'BR', 'JP'].includes(market) ? 'lowest price of the sailing date, taxes and fees added' : 'lowest price of the sailing date';

export interface RoyalSite {
  host: string;
  brand: string;
  /** Room code prefix to cabin type. */
  cabins: [string, Cabin][];
  /** Countries whose amounts come with or without taxes from one hour to the next, whatever the site's tax flag says. */
  taxUnclear?: readonly Market[];
}

const PAGE = 100;
/** For one adult the site leaves cruises out of longer pages: 483 of 1129 came with 100 a page, all with 20 (2026-12-31). */
const SOLO_PAGE = 20;
const QUERY = `query cruiseSearch_Cruises($pagination: CruiseSearchPagination, $filters: String) {
  cruiseSearch(pagination: $pagination, filters: $filters) {
    results {
      total
      cruises {
        id
        masterSailing { itinerary { ship { code name } totalNights } }
        sailings {
          id
          sailDate
          itinerary { code name departurePort { code name } destination { code name } days { number type ports { activity arrivalTime departureTime port { name region } } } }
          stateroomClassPricing { price { value currency { code } } stateroomClass { id } }
        }
      }
    }
  }
}`;

/** The same search, with only what tells the price of each sailing. */
const PRICES = `query cruiseSearch_Cruises($pagination: CruiseSearchPagination, $filters: String) {
  cruiseSearch(pagination: $pagination, filters: $filters) {
    results { total cruises { id sailings { sailDate itinerary { code } stateroomClassPricing { price { value currency { code } } stateroomClass { id } } } } }
  }
}`;

const cabinOf = (site: RoyalSite, code: unknown) => {
  const name = String(code ?? '').toUpperCase();
  return site.cabins.find(([prefix]) => name.startsWith(prefix))?.[1];
};

/** The search lists a room type without a price when it is gone. The itinerary service then leaves it out. */
export const searchSoldOut = (site: RoyalSite, classes: any[]): Cabin[] =>
  classes.flatMap(c => c?.price === null ? cabinOf(site, c.stateroomClass?.id) ?? [] : []);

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

const dayOf = (v: unknown) => String(v ?? '').slice(0, 10);

/** Every date of the cruise that the itinerary service knows, or null when the country is not offered it. */
function askItinerary(site: RoyalSite, { market, currency }: Pick<Context, 'market' | 'currency'>, sailing: RawSailing): Promise<any> {
  const { iso3 } = MARKETS[market];
  const params = new URLSearchParams({
    packageCode: sailing.code, sailDate: dayOf(sailing.sailDate), adults: '2', children: '0',
    countryCode: iso3, currencyCode: currency, languageCode: 'en', officeCode: 'MIA',
  });
  return fetchJson(`https://${site.host}/itinerary/api/v1/sailings?${params}`, { headers: { Referer: `https://${site.host}` }, allowMissing: true });
}

/** Whether the itinerary service shows the same prices for this sailing. Null when it does not have the date. */
export function agrees(site: RoyalSite, sailing: RawSailing, answer: any): boolean | null {
  const detail = (answer?.sailings ?? []).find((d: any) => dayOf(d.sailDate) === dayOf(sailing.sailDate) && d.packageCode === sailing.code);
  if (!detail) return null;
  const page = lowest(site, (detail.rooms ?? []).map((r: any) => [r.code, r.pricing?.amount]));
  const search = new Map<Cabin, number>();
  for (const f of sailing.fares) search.set(f.cabin, Math.min(Number(f.price), search.get(f.cabin) ?? Infinity));
  return [...search].every(([cabin, price]) => Math.abs((page.get(cabin) ?? 0) - price) <= price * 0.01);
}

/**
 * The page of one sailing. The site's own links have the cruise's name before the code, but the code alone opens the
 * same page (3 of 3 checked on 2026-12-29). /cruises/<code> does not: it opens the general cruise search.
 */
export function bookingUrl(host: string, code: string, sailDate: string, market: Market): string {
  const params = new URLSearchParams({ sailDate: sailDate.slice(0, 10), packageCode: code, country: MARKETS[market].iso3 });
  return `https://${host}/itinerary/${encodeURIComponent(code)}?${params}`;
}

/** Where the ship stops, without the days at sea, the start and the end. */
export function portsOfCall(days: any): string[] {
  const calls: any[] = (days ?? []).flatMap((d: any) => d.ports ?? []).filter((p: any) => p.port?.name && !/CRUISING|EMBARK|DEBARK/.test(p.activity ?? ''));
  return [...new Set(calls.map(p => [p.port.name, p.port.region].filter(Boolean).join(', ')))];
}

/**
 * The port of each day. The sailing date is the day people board the ship: with a tour on land before it, the line's day 1 is
 * earlier (checked on 2026-12-29: two such trips with 2 and 3 days on land have the same sailing date).
 */
export function scheduleOf(days: any[] | undefined): Stop[] {
  const list = days ?? [];
  const boards = list.find(d => d.ports?.some((p: any) => p.activity === 'EMBARK'))?.number ?? 1;
  return list.flatMap((d: any): Stop[] => {
    const day = d.number - boards + 1;
    const stops = (d.ports ?? []).filter((p: any) => p.port?.name && !/^(cruising$|international date ?line)/i.test(p.port.name));
    if (!stops.length) return [{ day, port: null }];
    return stops.map((p: any) => ({
      day, port: [p.port.name.replace(/ (\(Cruising\)|- Scenic)$/, ''), p.port.region].filter(Boolean).join(', '),
      arrive: p.arrivalTime?.slice(0, 5), depart: p.departureTime?.slice(0, 5), ...(p.activity === 'CRUISING' && { passing: true as const }),
    }));
  });
}

/** Every cruise in the search, a page at a time. Without filters it answers for two adults. */
async function search(site: RoyalSite, query: string, page = PAGE, filters?: string): Promise<{ cruises: any[]; total: number }> {
  const session = randomUUID();
  const cruises = new Map<string, any>();
  let total = Infinity;

  for (let skip = 0; skip < total; skip += page) {
    const json = await fetchJson(`https://${site.host}/graph`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Origin: `https://${site.host}`, Referer: `https://${site.host}/cruises`,
        'x-session-id': session, 'x-brand': site.brand, 'x-channel': 'WEB', 'x-country-code': 'US', 'x-currency-code': 'USD',
      },
      body: JSON.stringify({ operationName: 'cruiseSearch_Cruises', query, variables: { pagination: { count: page, skip }, ...(filters && { filters }) } }),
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
  return { cruises: [...cruises.values()], total };
}

export async function readCatalogue(site: RoyalSite, ctx: Context): Promise<RawSailing[]> {
  const { cruises, total } = await search(site, QUERY);
  ctx.coverage(cruises.length, total);
  ctx.log(`${cruises.length} of ${total} cruises listed`);

  return cruises.flatMap(cruise => {
    const master = cruise.masterSailing?.itinerary ?? {};
    return (cruise.sailings ?? []).flatMap((s: any): RawSailing[] => {
      const it = s.itinerary ?? {};
      if (!it.code || !s.sailDate) return [];
      const schedule = scheduleOf(it.days), sailDate = Date.parse(dayOf(s.sailDate));
      // Days on land before boarding count as nights, but the ship is back that much sooner after its sailing date.
      const returnDate = schedule[0] && schedule[0].day < 1 ? new Date(sailDate + (schedule.at(-1)!.day - 1) * 86_400_000).toISOString() : undefined;
      return [{
        code: it.code, sailDate: s.sailDate, returnDate, schedule, nights: master.totalNights, ship: master.ship?.name,
        itinerary: it.name, departurePort: it.departurePort?.name, departurePortCode: it.departurePort?.code,
        ports: portsOfCall(it.days), region: it.destination?.name ?? it.destination?.code, bookingUrl: bookingUrl(site.host, it.code, s.sailDate, ctx.market), fares: searchFares(site, s.stateroomClassPricing ?? []),
        ...(ctx.market === 'US' && { soldOut: searchSoldOut(site, s.stateroomClassPricing ?? []) }),
      }];
    });
  });
}

/**
 * What one person alone pays: the search's own filter for one adult, about 95 more requests for both lines. It gave the prices of the
 * itinerary pages for one adult (2026-12-31). A miss leaves the solo prices out and costs nothing else.
 */
export async function withSolo(site: RoyalSite, sailings: RawSailing[], ctx: Context): Promise<RawSailing[]> {
  try {
    const { cruises, total } = await search(site, PRICES, SOLO_PAGE, 'adults:1');
    ctx.log(`prices for one person: ${cruises.length} of ${total} cruises`);
    const solo = new Map<string, RawFare[]>(cruises.flatMap(c => (c.sailings ?? []).map((s: any) => [`${s.itinerary?.code}|${dayOf(s.sailDate)}`, searchFares(site, s.stateroomClassPricing ?? [])] as const)));
    return sailings.map(s => ({ ...s, solo: solo.get(`${s.code}|${dayOf(s.sailDate)}`) ?? [] }));
  } catch (e) {
    ctx.log(`prices for one person: ${(e as Error).message}`);
    return sailings;
  }
}

const SAMPLE = 24;

/** Compares some of the search's US prices with the itinerary service, before any is saved. */
async function checkSample(site: RoyalSite, sailings: RawSailing[], ctx: Context): Promise<void> {
  const priced = sailings.filter(s => s.fares.length);
  let same = 0, compared = 0;
  const step = Math.max(1, Math.floor(priced.length / SAMPLE));
  for (let i = 0; i < priced.length && compared < SAMPLE; i += step) {
    const sailing = priced[i]!;
    const answer = await askItinerary(site, ctx, sailing).catch(err => { ctx.log(`sample: ${(err as Error).message}`); return null; });
    const agreed = agrees(site, sailing, answer);
    if (agreed !== null) {
      if (answer.sailings.some((d: any) => d.includesTaxesAndFees === false)) throw new UnexpectedResponseError('US prices no longer include taxes and fees');
      compared++;
      if (agreed) same++;
      else ctx.log(`sample: ${sailing.code} ${sailing.sailDate} differs from its itinerary page`);
    }
    await sleep(200);
  }
  ctx.log(`sample: ${same} of ${compared} sailings match their itinerary page`);
  if (compared < 8 || same < compared * 0.75) {
    throw new UnexpectedResponseError(`only ${same} of ${compared} sampled prices match the itinerary pages`);
  }
}

/**
 * What to add to a sailing's prices so that they include taxes and fees, or null when that can't be told.
 * `same` is the same sailing in a country with the same currency whose prices always include them.
 */
export function taxToAdd(site: RoyalSite, d: any, unclear: boolean, same?: any): number | null {
  if (!unclear && d.includesTaxesAndFees !== false) return 0;
  const stated = d.taxesAndFees?.amount;
  const tax = typeof stated === 'number' && stated > 0 ? stated : null;
  // Nothing to add: Celebrity's river cruises. Japan's prices for all 344 rooms equalled the US ones, which include taxes (2026-12-29).
  if (!unclear) return stated === 0 ? 0 : tax;
  const rooms = (x: any) => lowest(site, (x?.rooms ?? []).map((r: any) => [r.code, r.pricing?.amount]));
  const theirs = rooms(same);
  const gaps = [...rooms(d)].flatMap(([cabin, price]) => theirs.has(cabin) ? [theirs.get(cabin)! - price] : []);
  const all = (gap: number) => gaps.length > 0 && gaps.every(g => Math.abs(g - gap) <= 3);
  return all(0) ? 0 : tax !== null && all(tax) ? tax : null; // river cruises state no tax
}

/** Other countries' prices. One answer covers every date of a cruise, so most sailings need no request of their own. */
export async function readItineraries(site: RoyalSite, sailings: RawSailing[], ctx: Context): Promise<void> {
  const key = (code: unknown, date: unknown) => `${code}|${dayOf(date)}`;
  const waiting = new Map(sailings.map(s => [key(s.code, s.sailDate), s]));
  const unclear = !!site.taxUnclear?.includes(ctx.market);
  let requests = 0, found = 0, added = 0, unknown = 0;
  // Celebrity began refusing on 2026-12-29 after nine countries in a row at twice this pace.
  await eachLimit([...sailings].sort((a, b) => a.sailDate < b.sailDate ? -1 : 1), 3, 300, async sailing => {
    if (!waiting.has(key(sailing.code, sailing.sailDate))) return;
    requests++;
    const answer = await askItinerary(site, ctx, sailing);
    const same = new Map<string, any>();
    if (unclear && answer?.sailings?.length) {
      const german = await askItinerary(site, { market: 'DE', currency: 'EUR' }, sailing);
      for (const d of german?.sailings ?? []) if (d.includesTaxesAndFees === true) same.set(key(d.packageCode, d.sailDate), d);
    }
    for (const d of answer?.sailings ?? []) {
      const known = waiting.get(key(d.packageCode, d.sailDate));
      if (!known) continue;
      waiting.delete(key(d.packageCode, d.sailDate));
      found++;
      const tax = taxToAdd(site, d, unclear, same.get(key(d.packageCode, d.sailDate)));
      if (tax) added++;
      if (tax === null) unknown++;
      const fares = [...lowest(site, (d.rooms ?? []).map((r: any) => [r.code, r.pricing?.amount]))]
        .map(([cabin, price]) => ({ cabin, price: Math.round((price + (tax ?? 0)) * 100) / 100 }));
      const taxesIncluded = tax === null ? false : undefined;
      ctx.add({ ...known, returnDate: d.endDate, taxesIncluded, fares });
    }
    waiting.delete(key(sailing.code, sailing.sailDate)); // not offered in this country
  }, ctx.outOfTime);
  ctx.log(`${found} sailings offered in ${ctx.market}, ${requests} requests, taxes added to ${added}, not known for ${unknown}`);
  ctx.coverage(sailings.length - waiting.size, sailings.length);
}

export async function scrapeRoyalSite(site: RoyalSite, ctx: Context): Promise<void> {
  const sailings = await readCatalogue(site, ctx);
  if (ctx.market !== 'US') return readItineraries(site, sailings, ctx);
  await checkSample(site, sailings, ctx);
  (await withSolo(site, sailings, ctx)).forEach(ctx.add);
}
