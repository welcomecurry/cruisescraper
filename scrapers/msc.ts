/**
 * MSC: opens the search page of each open country site and turns its pages, 8 itineraries at a time, keeping the cabin
 * prices that each page loads. About 190 pages per country. The search service refuses questions that do not come from
 * the page itself (403), so it is not asked directly.
 *
 * The US, UK, German, Austrian, Swiss and Irish sites refuse the visit (401), so their prices are not read.
 */
import type { Response } from 'playwright';
import { RefusedError, sleep, UnexpectedResponseError } from '../lib/http.ts';
import type { Market } from '../lib/markets.ts';
import type { Cabin, RawSailing, Scraper, Stop } from '../lib/types.ts';

/** Sites that open in an ordinary browser and show prices (2026-12-29). */
const SITES: Partial<Record<Market, string>> = {
  CA: 'www.msccruises.ca', AU: 'www.msccruises.com.au', NZ: 'www.msccruises.co.nz', BE: 'www.msccruises.be', NL: 'www.msccruises.nl',
  DK: 'www.msccruises.dk', FI: 'www.msccruises.fi', NO: 'www.msccruises.no', SE: 'www.msccruises.se',
};
const CABINS: Record<string, Cabin> = { INS: 'INTERIOR', OUT: 'OCEANVIEW', BAL: 'BALCONY', SUI: 'SUITE', YTC: 'SUITE' };
const AREAS: Record<string, string> = {
  CAR: 'Caribbean', NCA: 'Caribbean', SOC: 'Caribbean', MED: 'Mediterranean', MEW: 'Mediterranean', NOR: 'Northern Europe', WEE: 'Europe',
  FAE: 'Asia', ALA: 'Alaska', SAM: 'South America', SOA: 'South America', SAF: 'Africa',
};
const PER_PAGE = 8;

/** The search answers with one entry per day, days at sea included. A list of another length than the trip is not used. */
export const scheduleOf = (itinerary: any, nights: number): Stop[] => itinerary.days?.length !== nights + 1 ? []
  : itinerary.days.map((d: any, i: number) => ({ day: i + 1, port: d.portCode === 'SEADAY' ? null : d.name }));

/** One sailing. `fullPrice` is per person with port taxes. The hotel service charge, MSC's tips, is extra, as on other lines. */
export function parseCruise(host: string, itinerary: any, cruise: any): RawSailing {
  const port = (code: string) => (itinerary.days ?? []).find((d: any) => d.portCode === code)?.name;
  const from = port(itinerary.embkPort) ?? null, area = AREAS[itinerary.mainArea] ?? null;
  const stops = [...new Set<string>((itinerary.days ?? []).filter((d: any) => d.portCode !== 'SEADAY' && d.portCode !== itinerary.embkPort).map((d: any) => d.name))];
  return {
    code: cruise.cruiseId, sailDate: cruise.departureDate, nights: cruise.numberOfNights, ship: itinerary.shipName,
    itinerary: itinerary.itineraryName || [`${cruise.numberOfNights}-Night`, area, 'Cruise', from && `from ${from.replace(/\s*[(,].*/, '')}`].filter(Boolean).join(' '),
    departurePort: from, departurePortCode: itinerary.embkPort, region: area, ports: stops, schedule: scheduleOf(itinerary, Number(cruise.numberOfNights)), bookingUrl: bookingUrl(host, cruise.cruiseId, cruise.departureDate),
    fares: (cruise.prices ?? []).flatMap((p: any) => {
      const cabin = CABINS[p.cabinType];
      return cabin && !p.hasHotel && !p.hasFlight ? [{ cabin, price: p.fullPrice }] : [];
    }),
  };
}

/** The site's own search page, showing this sailing only. */
export function bookingUrl(host: string, id: string, date: string): string {
  const day = encodeURIComponent(date.slice(0, 10).split('-').reverse().join('/'));
  return `https://${host}/search-result?departureDateFrom=${day}&departureDateTo=${day}&passengers=2%7C0%7C0%7C0&cids=${id}`;
}

const isPrices = (r: Response) => r.url().includes('/search/graphql') && !!r.request().postData()?.includes('getSearchDataPrices');
const isList = (r: Response) => r.url().includes('/search/graphql') && !!r.request().postData()?.includes('getSearchDataFilters');

export default {
  line: 'msc',
  minSailings: 500,
  markets: Object.keys(SITES) as Market[],
  taxesIncluded: true,
  priceBasis: 'lowest price with port taxes, without the hotel service charge',
  async scrape(ctx) {
    const host = SITES[ctx.market]!;
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.route(/\.(jpe?g|png|gif|webp|svg|woff2?|mp4)(\?|$)/i, route => route.abort()); // lighter for both sides
      const expected = new Set<string>(), read = new Set<string>(), areas = new Set<string>();
      page.on('response', async r => {
        if (isList(r)) for (const c of (await r.json().catch(() => null))?.data?.searchResults?.content?.results ?? []) expected.add(c.cruiseId);
      });
      /** Does something that loads a page of results, and keeps them. */
      const load = async (act: () => Promise<unknown>) => {
        const [answer] = await Promise.all([page.waitForResponse(isPrices, { timeout: 30_000 }), act()]);
        for (const { itinerary, cruises } of (await answer.json())?.data?.searchResults?.content?.detailedResults ?? []) {
          if (!AREAS[itinerary.mainArea]) areas.add(itinerary.mainArea);
          for (const cruise of cruises) { ctx.add(parseCruise(host, itinerary, cruise)); read.add(cruise.cruiseId); }
        }
      };
      const open = async (n: number) => {
        const res = await page.goto(`https://${host}/search-result?passengers=2%7C0%7C0%7C0&page=${n}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        if (res && [401, 403].includes(res.status())) throw new RefusedError(`the page refused us (${res.status()})`);
      };

      await load(() => open(1));
      const counter = page.locator('.pagination-wrp__counter');
      const total = Number(/(\d+)\D*$/.exec((await counter.innerText({ timeout: 15_000 })).trim())?.[1]);
      if (!total) throw new UnexpectedResponseError('the search page does not say how many cruises there are');
      const pages = Math.ceil(total / PER_PAGE);
      ctx.log(`${total} itineraries on ${pages} pages, ${expected.size} sailings`);
      for (let n = 2, missed = 0; n <= pages && !ctx.outOfTime(); n++) {
        await sleep(400);
        try {
          await load(() => page.locator('.paginate-links .right-arrow a').click({ timeout: 10_000 }));
        } catch {
          if (++missed > 8) throw new Error(`page ${n} of ${pages} and others before it did not load`);
          await load(() => open(n)).catch(() => ctx.log(`page ${n} did not load`));
        }
      }
      if (areas.size) ctx.log(`areas without a name: ${[...areas].join(', ')}`);
      ctx.coverage(read.size, expected.size || read.size);
    } finally {
      await browser.close();
    }
  },
} satisfies Scraper;
