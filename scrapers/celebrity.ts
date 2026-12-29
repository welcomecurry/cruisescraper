import { scrapeRoyalSite, type RoyalSite } from '../lib/royal-group.ts';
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

export default { line: 'celebrity', minSailings: 300, taxesIncluded: true, scrape: ctx => scrapeRoyalSite(site, ctx) } satisfies Scraper;
