/**
 * Azamara: its sitemap lists every cruise, in 16 countries' editions, and each cruise's page states the price of each room type.
 * Every page says "average per person, based on double occupancy. All taxes, fees & local charges included."
 */
import { eachLimit, fetchText, UnexpectedResponseError } from '../lib/http.ts';
import { isType, linkedData, locations } from '../lib/ld.ts';
import type { Market } from '../lib/markets.ts';
import type { Cabin, RawFare, RawSailing, Scraper, Stop } from '../lib/types.ts';

const SITE = 'https://www.azamara.com';
const EDITIONS: Market[] = ['US', 'CA', 'GB', 'IE', 'DE', 'FR', 'IT', 'AU', 'ES', 'BR', 'DK', 'FI', 'NO', 'NZ', 'SE'];

export function cabinFor(name: string): Cabin | null {
  if (/suite/i.test(name)) return 'SUITE';
  if (/veranda/i.test(name)) return 'BALCONY';
  if (/ocean ?view/i.test(name)) return 'OCEANVIEW';
  return /interior|inside/i.test(name) ? 'INTERIOR' : null;
}

/** Each room type has a panel with its name and price. */
export const parseRooms = (html: string): RawFare[] => html.split('<div class="features-header').slice(1).flatMap(panel => {
  const cabin = cabinFor(panel.match(/<h3>([^<]*)<\/h3>/)?.[1] ?? '');
  const price = panel.match(/<span class="price" data-price="([\d.]+)"[^>]*data-currency="([A-Z]{3})"/);
  return cabin && price ? [{ cabin, price: price[1], currency: price[2] }] : [];
});

/** Each room type also has a card, which says "Sold Out" in place of the price. */
export const soldOutRooms = (html: string): Cabin[] => html.split(/<div class="card stateroom-card/).slice(1).flatMap(card =>
  /<p class="price"[^>]*>\s*sold out/i.test(card) ? cabinFor(card.match(/<div class="card-headline[^>]*>([^<]*)</)?.[1] ?? '') ?? [] : []);

/** "WEST AFRICA CRUISE: LOME & PRAIA" reads "West Africa Cruise: Lome & Praia" on the page. */
export const title = (name: string) => name.toLowerCase().replace(/(^|[\s:(/-])(?!(?:and|of|the|to|in|with|for|at)\b)(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());

/** The page lists every day with its date, days at sea included. */
export function scheduleOf(html: string, sailDate: string): Stop[] {
  const days = [...html.matchAll(/itinerary-static-list__port">([^<]*)<\/span>\s*<time datetime="(\d{4}-\d\d-\d\d)"/g)];
  return days.map(([, port, date]) => ({
    day: Math.round((Date.parse(date!) - Date.parse(sailDate.slice(0, 10))) / 86_400_000) + 1,
    port: /^(at sea|cross)/i.test(port!.trim()) ? null : port!.trim().replaceAll('&amp;', '&').replace(/&#0?39;|&rsquo;/g, "'"),
  }));
}

export function parsePage(html: string, url: string): RawSailing {
  const trip = linkedData(html).find(n => isType(n, 'TouristTrip'));
  if (!trip?.sku) throw new UnexpectedResponseError(`${new URL(url).pathname} describes no cruise`);
  const ports: string[] = (trip.itinerary?.itemListElement ?? []).map((s: any) => s.item?.name);
  return {
    code: trip.sku, sailDate: trip.departureTime, returnDate: trip.arrivalTime, nights: Number(trip.sku.match(/-(\d+)/)?.[1]),
    ship: trip.additionalProperty?.find((p: any) => p.name === 'Ship')?.value, itinerary: title(trip.name), departurePort: ports[0], ports,
    schedule: scheduleOf(html, String(trip.departureTime)),
    bookingUrl: url, fares: parseRooms(html), soldOut: soldOutRooms(html),
    taxesIncluded: /All taxes, fees (&amp;|&|and) local charges (are )?included/i.test(html),
  };
}

/** Pages of cruises that have not left yet: PR290204-015 leaves on 2029-02-04. */
export function cruisePages(sitemap: string[], market: Market, today: string): string[] {
  const start = `${SITE}/${market === 'US' ? '' : market.toLowerCase() + '/'}cruises/`;
  return [...new Set(sitemap)].filter(u => {
    const date = u.startsWith(start) && u.slice(start.length).match(/^[a-z]{2}(\d\d)(\d\d)(\d\d)-\d+-[^/]+$/);
    return date && !u.endsWith('fares') && `20${date[1]}-${date[2]}-${date[3]}` >= today;
  });
}

export default {
  line: 'azamara',
  minSailings: 200,
  markets: EDITIONS,
  taxesIncluded: true,
  priceBasis: 'lowest public fare per room type, average per person',
  async scrape(ctx) {
    const pages = cruisePages(locations(await fetchText(`${SITE}/sitemap.xml`)), ctx.market, new Date().toISOString().slice(0, 10));
    const read = await eachLimit(pages, 3, 250, async url => ctx.add(parsePage(await fetchText(url), url)), ctx.outOfTime);
    ctx.coverage(read, pages.length);
  },
} satisfies Scraper;
