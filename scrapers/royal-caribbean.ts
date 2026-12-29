import { scrapeRoyalSite, type RoyalSite } from '../lib/royal-group.ts';
import type { Scraper } from '../lib/types.ts';

export const site: RoyalSite = {
  host: 'www.royalcaribbean.com',
  brand: 'R',
  cabins: [
    ['INTERIOR', 'INTERIOR'], ['OUTSIDE', 'OCEANVIEW'], ['BALCONY', 'BALCONY'],
    ['DELUXE', 'SUITE'], ['SUITE', 'SUITE'], ['JUNIOR', 'SUITE'], ['GRAND', 'SUITE'], ['SKY', 'SUITE'], ['STAR', 'SUITE'],
  ],
};

export default { line: 'royal-caribbean', minSailings: 500, taxesIncluded: true, scrape: ctx => scrapeRoyalSite(site, ctx) } satisfies Scraper;
