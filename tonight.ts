/** Prints what "Other countries" reads tonight, as arguments for run.ts. */
import { marketOfTheNight } from './lib/markets.ts';

const turn = marketOfTheNight(new Date());
console.log([
  `royal-caribbean:${turn}`, `celebrity:${turn}`,
  ...['CA', 'GB', 'DE', 'FR', 'IT', 'AU'].map(m => `ncl:${m}`),
  'carnival:AU',
].join(' '));
