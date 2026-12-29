/**
 * Royal Caribbean and Celebrity run the same system on two sites.
 *   1. The search service lists every cruise and its sailings with prices, a page at a time.
 *   2. The itinerary service prices one sailing. Slow, so it only spot-checks the search prices,
 *      and prices everything when the search has none or the two disagree.
 * The first version of these scrapers never asked for page 2, so it stopped at about 70 sailings.
 */
import { randomUUID } from 'node:crypto';
import { eachLimit, fetchJson, sleep, UnexpectedResponseError } from './http.ts';
import type { Cabin, Context, RawFare, RawSailing } from './types.ts';

export interface RoyalSite {
  host: string;
  brand: string;
  /** Room code prefix to cabin type. */
  cabins: [string, Cabin][];
}

const PAGE = 100;
const query = (priced: boolean) => `query cruiseSearch_Cruises($pagination: CruiseSearchPagination) {
  cruiseSearch(pagination: $pagination) {
    results {
      total
      cruises {
        id
        masterSailing { itinerary { ship { code name } totalNights } }
        sailings {
          id
          sailDate
          ${priced ? 'endDate stateroomClassPricing { price { value currency { code } } stateroomClass { id content { code } } }' : ''}
          itinerary { code name departurePort { code name } destination { code name } }
        }
      }
    }
  }
}`;

const cabinFor = (site: RoyalSite, code: unknown) => {
  const c = String(code ?? '').toUpperCase();
  return site.cabins.find(([prefix]) => c.startsWith(prefix))?.[1];
};

export function roomFares(site: RoyalSite, rooms: any[]): RawFare[] {
  return rooms.flatMap(room => {
    const cabin = cabinFor(site, room?.code);
    return cabin && room.pricing?.amount ? [{ cabin, price: room.pricing.amount, currency: 'USD' }] : [];
  });
}

export function searchFares(site: RoyalSite, classes: any[]): RawFare[] {
  return classes.flatMap(c => {
    const cabin = cabinFor(site, c?.stateroomClass?.content?.code) ?? cabinFor(site, c?.stateroomClass?.id);
    const price = c?.price?.value;
    return cabin && price ? [{ cabin, price, currency: c.price.currency?.code ?? 'USD' }] : [];
  });
}

const lowest = (fares: RawFare[]) => {
  const m = new Map<string, number>();
  for (const f of fares) m.set(f.cabin, Math.min(m.get(f.cabin) ?? Infinity, Number(f.price)));
  return m;
};
/** Same cheapest price for every cabin both sources offer, give or take 1%, and at least one cabin in common. */
export function agree(a: RawFare[], b: RawFare[]): boolean {
  const y = lowest(b);
  const both = [...lowest(a)].filter(([cabin]) => y.has(cabin));
  return both.length > 0 && both.every(([cabin, price]) => Math.abs(price - y.get(cabin)!) <= price * 0.01);
}

export async function readCatalogue(site: RoyalSite, ctx: Context, priced = false): Promise<RawSailing[]> {
  const session = randomUUID();
  const cruises = new Map<string, any>();
  let total = Infinity;

  for (let skip = 0; skip < total; skip += PAGE) {
    const json = await fetchJson(`https://${site.host}/graph`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Origin: `https://${site.host}`, Referer: `https://${site.host}/cruises`,
        'x-session-id': session, 'x-brand': site.brand, 'x-channel': 'WEB', 'x-country-code': 'US', 'x-currency-code': 'USD',
      },
      body: JSON.stringify({ operationName: 'cruiseSearch_Cruises', query: query(priced), variables: { pagination: { count: PAGE, skip } } }),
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
        code: it.code, sailDate: s.sailDate, returnDate: s.endDate, nights: master.totalNights, ship: master.ship?.name,
        itinerary: it.name, departurePort: it.departurePort?.name, departurePortCode: it.departurePort?.code,
        region: it.destination?.name ?? it.destination?.code, bookingUrl: `https://${site.host}/cruises/${it.code}`,
        fares: searchFares(site, s.stateroomClassPricing ?? []),
      }];
    });
  });
}

async function readPrices(site: RoyalSite, sailing: RawSailing): Promise<RawSailing | null> {
  const params = new URLSearchParams({
    packageCode: sailing.code, sailDate: sailing.sailDate, adults: '2', children: '0',
    countryCode: 'USA', currencyCode: 'USD', languageCode: 'en', officeCode: 'MIA',
  });
  const json = await fetchJson(`https://${site.host}/itinerary/api/v1/sailings?${params}`, {
    headers: { Referer: `https://${site.host}` }, allowMissing: true,
  });
  const detail = json?.sailings?.[0];
  return detail ? { ...sailing, returnDate: detail.endDate ?? sailing.returnDate, fares: roomFares(site, detail.rooms ?? []) } : null;
}

const CHECKS = 12;

/** Prices a spread of sailings both ways. True when the search prices can be trusted. */
async function searchPricesHold(site: RoyalSite, sailings: RawSailing[], ctx: Context): Promise<boolean> {
  const withFares = sailings.filter(s => s.fares.length);
  ctx.log(`search gave prices for ${withFares.length} of ${sailings.length} sailings`);
  if (withFares.length < sailings.length / 2) return false;
  let same = 0, compared = 0;
  const step = Math.max(1, Math.floor(withFares.length / CHECKS));
  for (let i = 0; i < withFares.length && compared < CHECKS; i += step) {
    const s = withFares[i]!;
    const detail = await readPrices(site, s);
    await sleep(300);
    if (!detail?.fares.length) continue;
    compared++;
    if (agree(s.fares, detail.fares)) same++;
    else ctx.log(`differs: ${s.code} ${s.sailDate} search ${JSON.stringify([...lowest(s.fares)])} sailing page ${JSON.stringify([...lowest(detail.fares)])}`);
  }
  ctx.log(`${same} of ${compared} spot checks agree`);
  return compared >= CHECKS / 2 && same >= compared * 0.8;
}

export async function scrapeRoyalSite(site: RoyalSite, ctx: Context): Promise<void> {
  let sailings: RawSailing[] | null = null;
  try {
    sailings = await readCatalogue(site, ctx, true);
  } catch (err) {
    if (!(err instanceof UnexpectedResponseError)) throw err;
    ctx.log(`search with prices did not work, reading without them: ${err.message}`);
  }
  if (sailings && await searchPricesHold(site, sailings, ctx)) {
    sailings.forEach(ctx.add);
    return;
  }

  sailings ??= await readCatalogue(site, ctx);
  // Soonest first, so a run that hits its time budget has the fares people can book now.
  sailings.sort((a, b) => a.sailDate < b.sailDate ? -1 : 1);
  ctx.log(`${sailings.length} sailings to price one by one`);
  let priced = 0;
  const done = await eachLimit(sailings, 3, 300, async sailing => {
    const full = await readPrices(site, sailing);
    if (full) {
      ctx.add(full);
      if (++priced % 250 === 0) ctx.log(`${priced} sailings priced`);
    }
  }, ctx.outOfTime);
  if (done < sailings.length) ctx.coverage(done, sailings.length);
}
