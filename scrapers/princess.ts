/**
 * Princess: it publishes a sitemap of its cruise pages, and each page states its dates, ports and the price of each room type
 * for search engines. Beside the prices visitors see, the page says "avg/person ... includes taxes and fees". Those pages answer a scraper that says what it is. US prices only: the other sites publish no such pages.
 */
import { eachLimit, fetchText, UnexpectedResponseError } from '../lib/http.ts';
import { isType, linkedData, locations } from '../lib/ld.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const SITE = 'https://www.princess.com';

export function cabinFor(name: string): Cabin | null {
  if (/mini/i.test(name)) return 'MINI_SUITE';
  if (/suite/i.test(name)) return 'SUITE';
  if (/balcony/i.test(name)) return 'BALCONY';
  if (/ocean ?view/i.test(name)) return 'OCEANVIEW';
  return /interior|inside/i.test(name) ? 'INTERIOR' : null;
}

/** "Wed, Mar 29, 2028 (07:00 AM - 03:00 PM)" */
export function day(text: string): string | null {
  const m = text.match(/([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/);
  const month = m ? 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]!) / 3 + 1 : 0;
  return m && month >= 1 ? `${m[3]}-${String(month).padStart(2, '0')}-${m[2]!.padStart(2, '0')}` : null;
}

export function parsePage(html: string, code: string): RawSailing {
  const trip = linkedData(html).find(n => isType(n, 'TouristTrip') && n.offers !== undefined && String(n['@id']).includes(`voyageCode=${code}/`))
    ?? linkedData(html).find(n => isType(n, 'TouristTrip') && String(n['@id']).includes(`voyageCode=${code}/`));
  const stops: any[] = (trip?.itinerary?.itemListElement ?? []).map((s: any) => s.item);
  const days = stops.map(s => day(s?.description ?? '')).filter(d => d !== null);
  if (!days.length) throw new UnexpectedResponseError(`the page of ${code} describes no cruise`);
  const offers: any[] = [trip.offers?.offers ?? []].flat();
  const names: string[] = stops.map(s => s.name).filter(Boolean);
  return {
    code, sailDate: days[0]!, returnDate: days.at(-1), ship: trip.subjectOf?.name, itinerary: String(trip.name).replace(/^\d+-Day /, ''),
    departurePort: names[0], region: linkedData(html).find(n => isType(n, 'WebPage'))?.about?.name,
    ports: names.filter((n, i) => !/^at sea/i.test(n) && n !== names[i - 1]),
    bookingUrl: `${SITE}/itinerary-details/?voyageCode=${code}`,
    fares: offers.flatMap(o => {
      const cabin = cabinFor(o.name ?? '');
      return cabin && /InStock|LimitedAvailability/.test(o.availability ?? '') ? [{ cabin, price: o.price, currency: o.priceCurrency }] : [];
    }),
    soldOut: offers.flatMap(o => /SoldOut|OutOfStock/.test(o.availability ?? '') ? cabinFor(o.name ?? '') ?? [] : []),
  };
}

export default {
  line: 'princess',
  minSailings: 400,
  taxesIncluded: true,
  priceBasis: 'lowest public fare per room type',
  async scrape(ctx) {
    const codes = [...new Set(locations(await fetchText(`${SITE}/itinerary-sitemap.xml`)).flatMap(u => new URL(u).searchParams.get('voyageCode') ?? []))];
    const read = await eachLimit(codes, 3, 250, async code => {
      ctx.add(parsePage(await fetchText(`${SITE}/itinerary-details?voyageCode=${code}`), code));
    }, ctx.outOfTime);
    ctx.coverage(read, codes.length);
  },
} satisfies Scraper;
