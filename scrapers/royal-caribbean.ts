import { scrapeRoyalSite, type RoyalSite } from '../lib/royal-group.ts';
import { OTHER_MARKETS } from '../lib/markets.ts';
import type { Scraper } from '../lib/types.ts';

export const site: RoyalSite = {
  host: 'www.royalcaribbean.com',
  brand: 'R',
  taxUnclear: ['IT'],
  cabins: [
    ['INTERIOR', 'INTERIOR'], ['OUTSIDE', 'OCEANVIEW'], ['BALCONY', 'BALCONY'],
    ['DELUXE', 'SUITE'], ['SUITE', 'SUITE'], ['JUNIOR', 'SUITE'], ['GRAND', 'SUITE'], ['SKY', 'SUITE'], ['STAR', 'SUITE'],
  ],
};

export default {
  line: 'royal-caribbean', markets: OTHER_MARKETS, taxesIncluded: market => market === 'IT' ? null : true,
  priceBasis: 'lowest price of the sailing date', // before 2026-12-29 it was often another date's
  minSailings: market => market === 'US' ? 500 : 100, // Ireland is only offered some of the cruises
  scrape: ctx => scrapeRoyalSite(site, ctx),
} satisfies Scraper;
