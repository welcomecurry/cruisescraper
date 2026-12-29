/**
 * Virgin Voyages: the service behind its booking pages lists every sailing, and gives the price of each cabin type of one sailing.
 * It asks for the total for two people. The booking page shows half of it as "per Sailor (incl. Taxes & Fees)".
 */
import { readFileSync } from 'node:fs';
import { eachLimit, fetchJson, UnexpectedResponseError } from '../lib/http.ts';
import { EURO, MARKETS } from '../lib/markets.ts';
import type { Cabin, RawFare, RawSailing, Scraper } from '../lib/types.ts';

const SITE = 'https://www.virginvoyages.com';
const SHIPS: Record<string, string> = { SC: 'Scarlet Lady', VL: 'Valiant Lady', RS: 'Resilient Lady', BR: 'Brilliant Lady' };

const SAILINGS = `query ($input: SailingsQueryInput!) { allSailings(input: $input) {
  homePort region startDate endDate packageCode shipCode duration ports minPrice } }`;
const CABINS = `query CabinCategoriesAvailability($value: CabinCategoriesAvailabilityRequest!) { cabinCategoriesAvailability(value: $value) {
  availableCategories { code submetas { name isAvailable lowestAvailablePrice { totalPrice { amount currencyCode } } } } } }`;

async function ask(query: string, variables: unknown): Promise<any> {
  const json = await fetchJson(`${SITE}/graphql`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
  });
  if (!json?.data) throw new UnexpectedResponseError(`the booking service said ${JSON.stringify(json?.errors ?? json).slice(0, 200)}`);
  return json.data;
}

export function cabinFor(category: string): Cabin | null {
  if (/INSIDER/i.test(category)) return 'INTERIOR';
  if (/SEA VIEW/i.test(category)) return 'OCEANVIEW';
  if (/TERRACE/i.test(category)) return 'BALCONY';
  return /ROCKSTAR/i.test(category) ? 'SUITE' : null;
}

/** Cabins for one person are left out: these prices are for two sharing. */
export const parseCabins = (categories: any[]): RawFare[] => categories.flatMap(c => {
  const cabin = cabinFor(c.code ?? '');
  return (c.submetas ?? []).flatMap((s: any) => {
    const total = s.lowestAvailablePrice?.totalPrice;
    return cabin && s.isAvailable && !/solo/i.test(s.name) && total?.amount > 0 ? [{ cabin, price: total.amount / 2, currency: total.currencyCode }] : [];
  });
});

/** A type is gone when none of its cabins for two is available. */
export const goneCabins = (categories: any[]): Cabin[] => categories.flatMap(c => {
  const forTwo = (c.submetas ?? []).filter((s: any) => !/solo/i.test(s.name));
  return forTwo.length && forTwo.every((s: any) => s.isAvailable === false) ? cabinFor(c.code ?? '') ?? [] : [];
});

/** SC2701095NTC: Scarlet Lady, 2027-01-09, voyage 5NTC. */
export const voyageId = (s: any) => s.shipCode + s.startDate.slice(2).replaceAll('-', '') + s.packageCode;

/** The names the booking page gives its voyages and ports. The service only has codes. A new code shows without a name until it is added here. */
const NAMES: { voyages: Record<string, string>; ports: Record<string, string> } = JSON.parse(readFileSync(new URL('./virgin-names.json', import.meta.url), 'utf8'));
const REGIONS: Record<string, string> = { CARIBB: 'Caribbean', EUROPE: 'Europe', TRANSA: 'Transatlantic' };

export function parseSailing(s: any, categories: any[], currency: string): RawSailing {
  const port = (code: string) => NAMES.ports[code] ?? null;
  return {
    code: s.packageCode, sailDate: s.startDate, returnDate: s.endDate, nights: s.duration, ship: SHIPS[s.shipCode] ?? null,
    itinerary: NAMES.voyages[s.packageCode] ?? null, departurePort: port(s.homePort), departurePortCode: s.homePort,
    region: REGIONS[String(s.region).replace(/\W+$/, '')] ?? null, ports: (s.ports ?? []).map(port),
    bookingUrl: `${SITE}/book/voyage-planner/pre-checkout?packageCode=${s.packageCode}&voyageId=${voyageId(s)}&currencyCode=${currency}`,
    fares: parseCabins(categories),
    soldOut: goneCabins(categories),
  };
}

export default {
  line: 'virgin-voyages',
  markets: ['US', 'CA', 'GB', 'AU', 'NZ', ...EURO], // its service knows these six currencies and no other
  oneEuroPrice: true,
  minSailings: 150,
  taxesIncluded: true,
  priceBasis: 'lowest public fare per cabin type, two sailors',
  async scrape(ctx) {
    const currency = MARKETS[ctx.market].currency;
    const { allSailings: sailings } = await ask(SAILINGS, { input: { currencyCode: currency, travelParty: 2 } });
    // One at a time: it refused everything (401 and 403) after four quick full reads on 2026-12-29.
    const read = await eachLimit(sailings as any[], 1, 1_000, async s => {
      const { cabinCategoriesAvailability: cabins } = await ask(CABINS, { value: {
        accessKeys: [], cabins: [{ cabinSeqNo: 1, isAccessible: false, travelParty: [{ ageCategory: 'ADULT', count: 2 }] }], currencyCode: currency, voyageId: voyageId(s),
      } });
      ctx.add(parseSailing(s, cabins?.[0]?.availableCategories ?? [], currency));
    }, ctx.outOfTime);
    ctx.coverage(read, sailings.length);
  },
} satisfies Scraper;
