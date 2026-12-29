/** Virgin Voyages: the voyage finder page loads its sailings as JSON. */
import { readPage } from '../lib/browser.ts';
import type { Cabin, RawSailing, Scraper } from '../lib/types.ts';

export function cabinType(name: string): Cabin | null {
  const n = name.toUpperCase();
  if (/INSIDER|INTERIOR/.test(n)) return 'INTERIOR';
  if (/SEA[\s_-]?VIEW/.test(n)) return 'OCEANVIEW';
  if (/TERRACE|BALCONY/.test(n)) return 'BALCONY';
  if (/ROCKSTAR|SUITE|LOFT|BRILLIANT/.test(n)) return 'SUITE';
  return null;
}
const list = (json: any): any[] => json?.voyages ?? json?.data?.voyages ?? json?.sailings ?? [];

export function parseVoyage(v: any): RawSailing {
  return {
    code: String(v.id ?? v.packageCode ?? v.voyageId ?? ''), sailDate: v.departureDate ?? v.sailDate, returnDate: v.returnDate,
    nights: v.nights ?? v.duration, ship: v.ship?.name ?? v.shipName, itinerary: v.name ?? v.title,
    departurePort: v.embarkationPort ?? v.departurePort, departurePortCode: v.embarkationPortCode, region: v.destination ?? v.region,
    ports: (v.ports ?? []).map((p: any) => p?.name ?? p),
    bookingUrl: v.packageCode ? `https://www.virginvoyages.com/book/voyage-planner/find-a-voyage?packageCode=${encodeURIComponent(v.packageCode)}` : null,
    fares: (v.cabinClasses ?? v.pricing?.cabinClasses ?? []).flatMap((c: any) => {
      const cabin = cabinType(c.name ?? c.code ?? '');
      return cabin ? [{ cabin, price: c.pricePerPerson, currency: 'USD' }] : [];
    }),
  };
}

export default {
  line: 'virgin-voyages',
  minSailings: 40,
  async scrape(ctx) {
    const answers = await readPage(ctx, 'https://www.virginvoyages.com/book/voyage-planner/find-a-voyage',
      a => Array.isArray(list(a.json)) && list(a.json).length > 0);
    answers.flatMap(a => list(a.json)).map(parseVoyage).forEach(ctx.add);
  },
} satisfies Scraper;
