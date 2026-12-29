/**
 * Four Seasons Yachts: one answer lists every voyage with its lowest price, which is for a whole suite.
 * Halved here, because every fare in this repository is per person for two sharing. 2 of 2 voyage pages matched on
 * 2026-12-29 ("Fares from USD $32,900 per suite"). Lunch, dinner, drinks and excursions cost extra; tips are not expected.
 */
import { fetchJson, UnexpectedResponseError } from '../lib/http.ts';
import type { RawSailing, Scraper } from '../lib/types.ts';

const SITE = 'https://www.fourseasonsyachts.com';
const words = (slug: string) => slug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

export function parseVoyage(voyage: any): RawSailing[] {
  return (voyage.itineraries ?? []).map((i: any) => ({
    code: i.voyageId, sailDate: i.fromDate, returnDate: i.toDate, nights: i.sailDays, ship: i.ship,
    itinerary: voyage.title?.replace(/[*\u200b]/g, ''), departurePort: i.fromPort?.name, departurePortCode: i.fromPort?.code,
    region: words(voyage.parentRegion?.[0] ?? voyage.region ?? ''),
    ports: (voyage.sailActivities ?? []).filter((p: string) => !/^at sea/i.test(p)),
    bookingUrl: `${SITE}/voyages/${voyage.slug}?id=${i.voyageId}`,
    fares: i.price > 0 && !i.waitList ? [{ cabin: 'SUITE', price: i.price / 2, currency: i.currency }] : [],
    soldOut: i.waitList ? ['SUITE'] : [],
  }));
}

export default {
  line: 'four-seasons',
  minSailings: 60,
  priceBasis: 'lowest suite price, halved for two sharing',
  async scrape(ctx) {
    const voyages = await fetchJson<any[]>(`${SITE}/api/voyage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Referer: `${SITE}/voyages` }, body: '{"keyId":"search-data"}',
    });
    if (!Array.isArray(voyages)) throw new UnexpectedResponseError('the voyage list is not a list');
    voyages.flatMap(parseVoyage).forEach(ctx.add);
  },
} satisfies Scraper;
