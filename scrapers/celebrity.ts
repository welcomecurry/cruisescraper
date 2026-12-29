import { ROYAL_CURRENCIES, ROYAL_MARKETS, scrapeRoyalSite, type RoyalSite } from '../lib/royal-group.ts';
import type { Scraper } from '../lib/types.ts';

export const site: RoyalSite = {
  host: 'www.celebritycruises.com',
  brand: 'C',
  // Says taxes are left out in Italy and Spain, yet asks the same amounts as in Germany and France, where it says they are in.
  taxUnclear: ['IT', 'ES'],
  cabins: [
    ['INTERIOR', 'INTERIOR'], ['OUTSIDE', 'OCEANVIEW'], ['OCEANVIEW', 'OCEANVIEW'], ['BALCONY', 'BALCONY'],
    ['AQUA', 'BALCONY'], // AquaClass is a premium balcony
    ['DELUXE', 'SUITE'], ['SKY', 'SUITE'], ['SUITE', 'SUITE'], ['PENTHOUSE', 'SUITE'],
  ],
};

export default {
  line: 'celebrity', markets: ['US', ...ROYAL_MARKETS, 'NZ'], currencies: ROYAL_CURRENCIES,
  minSailings: market => market === 'US' ? 300 : 60, // Ireland is only offered some of the cruises
  priceBasis: 'lowest price of the sailing date', // before 2026-12-29 it was often another date's
  taxesIncluded: market => market === 'IT' || market === 'ES' ? null : true,
  scrape: ctx => scrapeRoyalSite(site, ctx),
} satisfies Scraper;
