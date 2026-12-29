import { scrapeRoyalSite, type RoyalSite } from '../lib/royal-group.ts';
import { OTHER_MARKETS } from '../lib/markets.ts';
import type { Scraper } from '../lib/types.ts';

export const site: RoyalSite = {
  host: 'www.celebritycruises.com',
  brand: 'C',
  cabins: [
    ['INTERIOR', 'INTERIOR'], ['OUTSIDE', 'OCEANVIEW'], ['OCEANVIEW', 'OCEANVIEW'], ['BALCONY', 'BALCONY'],
    ['AQUA', 'BALCONY'], // AquaClass is a premium balcony
    ['DELUXE', 'SUITE'], ['SKY', 'SUITE'], ['SUITE', 'SUITE'], ['PENTHOUSE', 'SUITE'],
  ],
};

export default {
  line: 'celebrity', markets: OTHER_MARKETS,
  minSailings: market => market === 'US' ? 300 : 60, // Ireland is only offered some of the cruises
  taxesIncluded: true,
  scrape: ctx => scrapeRoyalSite(site, ctx),
} satisfies Scraper;
