/**
 * Atlas Ocean Voyages: one answer lists every voyage with a price for each suite type, per guest for two sharing.
 * Its voyage pages say "Government Taxes and Fees per guest are included in the fares shown".
 */
import { readPage } from '../lib/browser.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

const SITE = 'https://atlasoceanvoyages.com';
/** Suite types by the code on its pages: "ADVENTURE OCEAN SUITE (AO)". The ones ending in G are "guarantee": the line picks the room. */
const CABINS: Record<string, Cabin> = {
  Ao: 'OCEANVIEW', Og: 'OCEANVIEW', Po: 'OCEANVIEW', Cp: 'OCEANVIEW', // Adventure Ocean, Panorama Ocean
  H1: 'OCEANVIEW', H2: 'OCEANVIEW', Hg: 'OCEANVIEW', // Horizon: a tall window that opens
  V1: 'BALCONY', V2: 'BALCONY', V3: 'BALCONY', Vg: 'BALCONY', Cv: 'BALCONY', // Veranda
  D1: 'SUITE', D2: 'SUITE', Dg: 'SUITE', Js: 'SUITE', Ds: 'SUITE', Ns: 'SUITE', Ph1: 'SUITE', Ph2: 'SUITE', Os2: 'SUITE',
};
const KEYS = Object.keys(CABINS);
/**
 * Without a promotion the price is ready to show. With one, the page takes the promotion off (given as a negative amount
 * for all guests together) and adds taxes: Kobe, November 6, 2028: 12,377 - 2,475.40 / 2 + 660 = $11,799 on its page.
 */
export function price(f: any, key: string): number | null {
  const total = Number(f[`itinTotalPrice${key}`]);
  if (!(total > 0)) return null;
  const promotion = f[`itinPromotions${key}`];
  if (!promotion?.promotionValue) return total;
  const guests = Number(promotion.promotionGuests), taxes = Number(f.itinPortCharges);
  // Without both numbers the price would be a guess.
  return guests > 0 && taxes > 0 && promotion.promotionValue < 0 ? total + promotion.promotionValue / guests + taxes : null;
}

const plain = (v: string) => v.replace(/&#8217;/g, '’').replace(/&#8211;/g, '–').replace(/&amp;/g, '&').replace(/ – Captain’s Choice$/, '');

export function parseNode(node: any): RawSailing {
  const f = node.itineraryFieldGroup;
  const ports: string[] = (f.itinPort ?? []).map((p: any) => plain(p.itinPortComments ?? '')).filter((p: string) => p && !/at sea|navigation|crossing/i.test(p));
  return {
    code: f.itinCode, sailDate: f.itinBegDate, returnDate: f.itinEndDate, nights: f.itinDuration,
    // "8-Night Las Palmas to Malaga 4.15.27" ends in the date.
    ship: f.itinFacilityName, itinerary: plain(node.title ?? '').replace(/\s+\d+\.\d+\.\d+\s*$/, ''),
    departurePort: ports[0], departurePortCode: f.itinPort?.[0]?.itinPortLocation, region: node.categories?.edges?.[0]?.node.name,
    ports: ports.filter((p, i) => p !== ports[i - 1]), bookingUrl: `${SITE}/destination/${node.slug}`,
    fares: KEYS.map(k => ({ cabin: CABINS[k]!, price: price(f, k), currency: 'USD' })),
  };
}

export default {
  line: 'atlas',
  minSailings: 60,
  taxesIncluded: true,
  priceBasis: 'lowest public fare',
  async scrape(ctx) {
    // Its service answers only the questions its own pages ask, so this opens the search page and keeps the answer.
    const [answer] = await readPage(ctx, `${SITE}/search`, a => a.url.includes('/graphql') && !!a.json?.data?.itineraries?.edges, 0);
    answer!.json.data.itineraries.edges.map((e: any) => parseNode(e.node)).forEach(ctx.add);
  },
} satisfies Scraper;
