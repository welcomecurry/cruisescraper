/**
 * MSC: the home page of each open country site loads every sailing it sells, without cabin prices. This opens that page,
 * then asks the page's own search service for the cabin prices, 100 sailings at a time, from inside the page.
 *
 * The US, UK, German, Austrian, Swiss and Irish sites refuse the visit (401), so their prices are not read, and must not
 * be asked for through another country's site.
 */
import type { Page, Response } from 'playwright';
import { RefusedError, sleep, UnexpectedResponseError } from '../lib/http.ts';
import type { Market } from '../lib/markets.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

/** Sites that open in an ordinary browser and show prices (2026-12-29). */
const SITES: Partial<Record<Market, string>> = {
  CA: 'www.msccruises.ca', AU: 'www.msccruises.com.au', NZ: 'www.msccruises.co.nz', BE: 'www.msccruises.be', NL: 'www.msccruises.nl',
  DK: 'www.msccruises.dk', FI: 'www.msccruises.fi', NO: 'www.msccruises.no', SE: 'www.msccruises.se',
};
const CABINS: Record<string, Cabin> = { INS: 'INTERIOR', OUT: 'OCEANVIEW', BAL: 'BALCONY', SUI: 'SUITE', YTC: 'SUITE' };
const AREAS: Record<string, string> = {
  CAR: 'Caribbean', NCA: 'Caribbean', SOC: 'Caribbean', MED: 'Mediterranean', MEW: 'Mediterranean', NOR: 'Northern Europe', WEE: 'Europe',
  FAE: 'Asia', ALA: 'Alaska', SAM: 'South America', SAF: 'Africa',
};
const PER_REQUEST = 100;
const QUERY = `query getSearchDataPrices($input: SearchRequestModelInput!) { searchResults(input: $input) { content { detailedResults {
  itinerary { itineraryName mainArea embkPort shipName days { name portCode } }
  cruises { cruiseId departureDate numberOfNights prices { fullPrice cabinType hasHotel hasFlight } }
} } } }`;

/** One sailing. `fullPrice` is per person with port taxes. The hotel service charge, MSC's tips, is extra, as on other lines. */
export function parseCruise(host: string, itinerary: any, cruise: any): RawSailing {
  const port = (code: string) => (itinerary.days ?? []).find((d: any) => d.portCode === code)?.name;
  const from = port(itinerary.embkPort) ?? null, area = AREAS[itinerary.mainArea] ?? null;
  const stops = [...new Set<string>((itinerary.days ?? []).filter((d: any) => d.portCode !== 'SEADAY' && d.portCode !== itinerary.embkPort).map((d: any) => d.name))];
  return {
    code: cruise.cruiseId, sailDate: cruise.departureDate, nights: cruise.numberOfNights, ship: itinerary.shipName,
    itinerary: itinerary.itineraryName || [`${cruise.numberOfNights}-Night`, area, 'Cruise', from && `from ${from.replace(/\s*[(,].*/, '')}`].filter(Boolean).join(' '),
    departurePort: from, departurePortCode: itinerary.embkPort, region: area, ports: stops, bookingUrl: bookingUrl(host, cruise.cruiseId, cruise.departureDate),
    fares: (cruise.prices ?? []).flatMap((p: any) => {
      const cabin = CABINS[p.cabinType];
      return cabin && !p.hasHotel && !p.hasFlight ? [{ cabin, price: p.fullPrice }] : [];
    }),
  };
}

/** The site's own search page, showing this sailing only. */
export function bookingUrl(host: string, id: string, date: string): string {
  const day = encodeURIComponent(date.slice(0, 10).split('-').reverse().join('/'));
  return `https://${host}/Search%20Result?departureDateFrom=${day}&departureDateTo=${day}&passengers=2%7C0%7C0%7C0&cids=${id}`;
}

async function ask(page: Page, url: string, headers: Record<string, string>, body: object): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    const { status, text } = await page.evaluate(async ([u, h, b]) => {
      const r = await fetch(u, { method: 'POST', headers: h, body: b });
      return { status: r.status, text: await r.text() };
    }, [url, headers, JSON.stringify(body)] as const);
    if (status === 401 || status === 403) throw new RefusedError(`the search refused the request (${status})`);
    if (status === 200) {
      const json = JSON.parse(text);
      if (json.data?.searchResults) return json.data.searchResults.content;
      throw new UnexpectedResponseError(`the search answered ${text.slice(0, 200)}`);
    }
    if (attempt === 3) throw new Error(`the search answered ${status}`);
    await sleep(3_000 * attempt);
  }
}

export default {
  line: 'msc',
  minSailings: 500,
  markets: Object.keys(SITES) as Market[],
  taxesIncluded: true,
  priceBasis: 'lowest price with port taxes, without the hotel service charge',
  async scrape(ctx) {
    const host = SITES[ctx.market];
    if (!host) throw new RefusedError(`MSC's site for ${ctx.market} refuses the visit`);
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const listed: Promise<Response> = page.waitForResponse(r => r.url().includes('/search/graphql') && !!r.request().postData()?.includes('getSearchDataFilters'), { timeout: 60_000 });
      listed.catch(() => {});
      const res = await page.goto(`https://${host}/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      if (res && [401, 403].includes(res.status())) throw new RefusedError(`the page refused us (${res.status()})`);
      const answer = await listed, asked = answer.request();
      const { input } = asked.postDataJSON().variables;
      const list: any[] = (await answer.json())?.data?.searchResults?.content?.results ?? [];
      const ids = list.map(c => c.cruiseId);
      ctx.log(`${ids.length} sailings listed for ${input.lang}`);
      // The headers the page itself sends.
      const { accept = '*/*', 'x-aka-ckey': key } = asked.headers();
      const headers = { accept, 'content-type': 'application/json', ...(key && { 'x-aka-ckey': key }) };

      let read = 0;
      const areas = new Set<string>();
      for (let i = 0; i < ids.length && !ctx.outOfTime(); i += PER_REQUEST) {
        const some = ids.slice(i, i + PER_REQUEST);
        const content = await ask(page, asked.url(), headers, {
          operationName: 'getSearchDataPrices', query: QUERY,
          variables: { input: { ...input, cruiseIdList: some, details: true, priceTypes: null } },
        });
        for (const { itinerary, cruises } of content?.detailedResults ?? []) {
          if (!AREAS[itinerary.mainArea]) areas.add(itinerary.mainArea);
          for (const cruise of cruises) ctx.add(parseCruise(host, itinerary, cruise));
        }
        read += some.length;
        await sleep(500);
      }
      if (areas.size) ctx.log(`areas without a name: ${[...areas].join(', ')}`);
      ctx.coverage(read, ids.length);
    } finally {
      await browser.close();
    }
  },
} satisfies Scraper;
