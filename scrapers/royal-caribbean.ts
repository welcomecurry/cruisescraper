import { scrapeRoyalSite, type RoyalSite } from '../lib/royal-group.ts';
import { OTHER_MARKETS } from '../lib/markets.ts';
import type { Scraper } from '../lib/types.ts';

export const site: RoyalSite = {
  host: 'www.royalcaribbean.com',
  brand: 'R',
  cabins: [
    ['INTERIOR', 'INTERIOR'], ['OUTSIDE', 'OCEANVIEW'], ['BALCONY', 'BALCONY'],
    ['DELUXE', 'SUITE'], ['SUITE', 'SUITE'], ['JUNIOR', 'SUITE'], ['GRAND', 'SUITE'], ['SKY', 'SUITE'], ['STAR', 'SUITE'],
  ],
};

export default {
  line: 'royal-caribbean', markets: OTHER_MARKETS, taxesIncluded: true,
  minSailings: market => market === 'US' ? 500 : 100, // Ireland is only offered some of the cruises
  scrape: ctx => scrapeRoyalSite(site, ctx),
} satisfies Scraper;
