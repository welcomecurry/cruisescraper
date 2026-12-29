/**
 * Disney: the search page opens in an ordinary browser. The page asks one service for itineraries and another for the
 * dates and cabin prices of one itinerary. This opens the page, then asks the same two questions from inside it.
 * Prices are for two people, taxes and fees included, and are halved here. Tips are extra.
 */
import type { Page } from 'playwright';
import { eachLimit, RefusedError, sleep, UnexpectedResponseError } from '../lib/http.ts';
import { MARKETS, type Market } from '../lib/markets.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const HOST = 'https://disneycruise.disney.go.com';
/** Canada and Australia are left out: their pages show the US price converted, not a price of their own (2026-12-29). */
const SITES: Partial<Record<Market, string>> = { US: '', GB: '/en-gb', DE: '/de-de' };
/** "DW-VERANDAH": ship, then room type. */
const CABINS: Record<string, Cabin> = { INSIDE: 'INTERIOR', OUTSIDE: 'OCEANVIEW', VERANDAH: 'BALCONY', SUITE: 'SUITE' };

/** The page of one cruise, as the site's own "Continue" button spells it. */
export function cruisePage(site: string, id: string, name: string, day: string, ship: string): string {
  const slug = (text: string) => encodeURIComponent(text.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, ''));
  return `${HOST}${site}/cruises-destinations/list/${id}/${slug(name)}/${day}-${slug(ship)}/`;
}

export function parseSailing(product: any, itinerary: any, s: any, site = ''): RawSailing {
  const rooms: any[] = Object.values(s.travelParties ?? {}).flat();
  return {
    code: s.sailingId, sailDate: s.sailDateFrom, returnDate: s.sailDateTo, nights: s.numberOfNights, ship: s.ship?.name,
    itinerary: product.productName, departurePort: / from (.+)$/.exec(product.productName ?? '')?.[1], departurePortCode: itinerary.portFrom,
    region: s.destination, ports: itinerary.portsOfCall ?? [], 
    bookingUrl: cruisePage(site, s.sailingId, product.productName ?? 'Cruise', String(s.sailDateFrom).slice(0, 10), s.ship?.name ?? 'Disney'),
    fares: s.blockedFromBooking ? [] : rooms.flatMap(r => {
      const cabin = CABINS[String(r.stateroomType).split('-').at(-1)!], sum = r.price?.summary;
      return cabin && r.available && !r.accessible && sum?.total && sum.taxIncluded ? [{ cabin, price: sum.total / 2, currency: sum.currency }] : [];
    }),
    // An accessible room that is free is still no room for most people, so it does not count either way.
    soldOut: s.blockedFromBooking ? 'all' : rooms.flatMap(r => {
      const cabin = CABINS[String(r.stateroomType).split('-').at(-1)!];
      return cabin && r.available === false && !r.accessible ? [cabin] : [];
    }),
  };
}

/** Asks from inside the page, as the page itself does. */
async function ask(page: Page, service: string, body: object): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    const { status, text } = await page.evaluate(async ([url, data]) => {
      const r = await fetch(url!, { method: 'POST', headers: { 'content-type': 'application/json' }, body: data! });
      return { status: r.status, text: await r.text() };
    }, [`/dcl-apps-productavail-vas/${service}/`, JSON.stringify(body)]);
    if (status === 401 || status === 403) throw new RefusedError(`${service} refused the request (${status})`);
    if (status === 200) {
      try { return JSON.parse(text); } catch { throw new UnexpectedResponseError(`${service} did not answer with JSON`); }
    }
    if (attempt === 3) throw new Error(`${service} answered ${status}`);
    await sleep(3_000 * attempt);
  }
}

export default {
  line: 'disney',
  minSailings: 200,
  markets: ['US', 'GB', 'DE'],
  taxesIncluded: true,
  async scrape(ctx) {
    const site = SITES[ctx.market]!;
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const asked = page.waitForRequest(r => r.url().includes('/available-products'), { timeout: 60_000 });
      asked.catch(() => {}); // reported below, once we know what the page answered
      const res = await page.goto(`${HOST}${site}/cruises-destinations/list/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      if (res && [401, 403].includes(res.status())) throw new RefusedError(`the page refused us (${res.status()})`);
      // The page's own question, so ours follow any change on the site.
      const base = (await asked).postDataJSON();
      if (base.currency !== MARKETS[ctx.market].currency) throw new UnexpectedResponseError(`the page shows ${base.currency} prices`);

      const itineraries: { product: any; itinerary: any }[] = [];
      let total = 0;
      for (let n = 1, pages = 1; n <= pages && !ctx.outOfTime(); n++) {
        const json = await ask(page, 'available-products', { ...base, page: n });
        pages = json.totalPages ?? 0;
        total = json.totalAvailableCruises ?? 0;
        for (const product of json.products ?? []) for (const itinerary of product.itineraries ?? []) itineraries.push({ product, itinerary });
        await sleep(500);
      }
      ctx.log(`${itineraries.length} itineraries, ${total} sailings listed`);

      let read = 0;
      await eachLimit(itineraries, 2, 300, async ({ product, itinerary }) => {
        const json = await ask(page, 'available-sailings', { ...base, productId: product.productId, itineraryId: itinerary.itineraryId });
        for (const s of json.sailings ?? []) { ctx.add(parseSailing(product, itinerary, s, site)); read++; }
      }, ctx.outOfTime);
      ctx.coverage(read, total);
    } finally {
      await browser.close();
    }
  },
} satisfies Scraper;
