/**
 * Explora Journeys: its journey search answers any visitor's page with every journey and its lowest price per guest, two sharing.
 * Every room on its ships is a suite. Its cruise pages refuse a scraper after a few in a row, so only the search is read.
 */
import { fetchJson, sleep, UnexpectedResponseError } from '../lib/http.ts';
import { locations } from '../lib/ld.ts';
import { MARKETS, type Market } from '../lib/markets.ts';
import type { RawSailing, Scraper } from '../lib/types.ts';

const SITE = 'https://explorajourneys.com';
const SEARCH = 'https://explorajourneysproduction1ianvud5y.org.coveo.com/rest/organizations/explorajourneysproduction1ianvud5y/commerce/v2/search';
const headers = { 'Content-Type': 'application/json', Referer: `${SITE}/us/en/find-your-journey` };

/** What the page does for every visitor who is not signed in: ask for a guest visit, then for the key to the search. */
async function searchKey(): Promise<string> {
  const guest = await fetch(`${SITE}/bin/b2c/usercheck?state=${encodeURIComponent('/us/en/find-your-journey')}`, { method: 'POST', headers });
  const Cookie = guest.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  await guest.body?.cancel();
  await sleep(2_000);
  const answer = await fetchJson(`${SITE}/bin/coveo/auth/token`, { method: 'POST', headers: { ...headers, Cookie } });
  if (!answer?.accessToken) throw new UnexpectedResponseError('the site gave no key for its search');
  return answer.accessToken;
}

const shipName = (name: string) => name.replace(/^EXPLORA\b/, 'Explora');

export function parseJourney(product: any, page: string | undefined): RawSailing {
  const f = product.additionalFields;
  const place = (city: string, country: string) => [city, country].filter(Boolean).join(', ');
  return {
    code: product.ec_product_id, sailDate: f.ec_prd_start_date_day, returnDate: f.ec_prd_end_date_day, nights: f.ec_prd_duration_days,
    ship: shipName(f.ec_prd_ship_name ?? ''), itinerary: product.ec_name,
    departurePort: place(f.ec_prd_start_port, f.ec_prd_start_country), region: product.ec_category?.[0],
    ports: f.ec_prd_intermediate_ports_names ?? [], bookingUrl: page ??
      `${SITE}/us/en/destinations-globe/${(f.ec_prd_destination_id?.[0] ?? '').toLowerCase()}/journeys/${(product.ec_item_group_id ?? '').toLowerCase()}?id-journey=${product.ec_product_id}`,
    fares: f.ec_prd_price_double_sellingprice > 0 ? [{ cabin: 'SUITE', price: f.ec_prd_price_double_sellingprice, currency: String(product.clickUri).match(/_([A-Z]{3})\//)?.[1] }] : [],
  };
}

export default {
  line: 'explora',
  minSailings: 150,
  markets: ['US'],
  priceBasis: 'lowest public fare for a suite, per guest',
  async scrape(ctx) {
    const country = ctx.market.toLowerCase();
    // The address of a journey's page is only in the sitemap. The search knows the journey's code, which ends the address.
    const pages = new Map(locations((await fetchJson<string>(`${SITE}/${country}/en/journey.sitemap.xml`, { text: true })) ?? '')
      .map(u => [new URL(u).searchParams.get('id-journey') ?? '', u]));
    const key = await searchKey();
    let read = 0, total = 1;
    for (let page = 0; read < total && !ctx.outOfTime(); page++) {
      const answer = await fetchJson(SEARCH, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          trackingId: `explorajourneys_${country}`, language: 'en', country: ctx.market, currency: MARKETS[ctx.market as Market].currency, query: '',
          page, perPage: 1_000, clientId: crypto.randomUUID(), context: { view: { url: `${SITE}/${country}/en/find-your-journey` }, capture: false, cart: [] },
        }),
      });
      if (!answer?.products?.length) throw new UnexpectedResponseError(`the search gave ${read} of ${total} journeys`);
      total = answer.pagination.totalEntries;
      read += answer.products.length;
      for (const product of answer.products) ctx.add(parseJourney(product, pages.get(product.ec_product_id)));
      await sleep(500);
    }
    ctx.coverage(read, total);
  },
} satisfies Scraper;
