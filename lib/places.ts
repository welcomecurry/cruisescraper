/** One set of names for regions and departure ports, whatever each site calls them. */

type Rule = [RegExp, string];

// Checked in order against the site's region, then against the itinerary name.
const REGIONS: Rule[] = [
  [/transatlantic/i, 'Transatlantic'],
  [/transpacific/i, 'Transpacific'],
  [/bahamas|cococay/i, 'Bahamas'],
  [/caribbean/i, 'Caribbean'],
  [/panama/i, 'Panama Canal'],
  [/alaska|glacier|inside passage/i, 'Alaska'],
  [/hawaii/i, 'Hawaii'],
  [/bermuda/i, 'Bermuda'],
  [/galapagos|galápagos|south america|antarctic|amazon|patagonia|\bchile|\bbrazil/i, 'South America'],
  [/mediterranean|greek|greece|italy|croatia|adriatic|riviera(?<!mexican riviera)|spain/i, 'Mediterranean'],
  [/northern europe|baltic|scandinavia|norw|fjord|british isles|iceland|ireland|scotland|arctic|greenland/i, 'Northern Europe'],
  [/mexic|baja|cabo|ensenada/i, 'Mexico'],
  [/new england|canada|québec|quebec/i, 'Canada & New England'],
  [/pacific (coast|northwest)|california coast|west coast/i, 'Pacific Coast'],
  [/austral|new zealand|south pacific|tahiti|polynesia|fiji/i, 'Australia & South Pacific'],
  [/asia|japan|china|korea|singapore|india|bali|thailand|vietnam/i, 'Asia'],
  [/africa/i, 'Africa'],
  [/europe/i, 'Europe'],
];
const match = (v: string | null, rules = REGIONS) => (v && rules.find(([re]) => re.test(v))?.[1]) || null;
const IN_EUROPE = REGIONS.filter(([, name]) => name === 'Mediterranean' || name === 'Northern Europe');

// When neither says it, the countries on the way do. France, Spain and Portugal have coasts on both seas.
const COUNTRIES: Rule[] = [
  [/italy|greece|croatia|malta|montenegro|turkey|slovenia|cyprus|monaco|gibraltar/i, 'Mediterranean'],
  [/england|scotland|ireland|united kingdom|\buk$|germany|netherlands|belgium|norway|denmark|sweden|finland|iceland|estonia|latvia|poland/i, 'Northern Europe'],
  [/france|spain|portugal/i, 'Europe'],
  [/, alaska|, ak$/i, 'Alaska'],
  [/brazil|argentina|chile|uruguay|\bperu$|falkland|ecuador|antarctic/i, 'South America'],
  [/japan|china|korea|singapore|india$|indonesia|thailand|vietnam|malaysia|philippines|taiwan|sri lanka/i, 'Asia'],
  [/australia|new zealand|fiji|polynesia|new caledonia|vanuatu|samoa/i, 'Australia & South Pacific'],
  [/south africa|namibia|mozambique|kenya|tanzania|madagascar|senegal|ghana/i, 'Africa'],
];
const EUROPE = ['Mediterranean', 'Northern Europe', 'Europe'];

/** The region that most ports are in, and none if the cruise goes around the world. */
export function regionOfPorts(ports: string[]): string | null {
  const found = ports.map(p => match(p, COUNTRIES)).filter(r => r !== null);
  if (found.length < 2 || found.length < ports.length * 0.75) return null;
  const share = (r: string) => found.filter(f => f === r).length / found.length;
  const main = [...new Set(found)].find(r => share(r) >= 0.75);
  return main ?? (found.every(r => EUROPE.includes(r)) ? (share('Northern Europe') === 0 && share('Mediterranean') >= 0.4 ? 'Mediterranean' : 'Europe') : null);
}

export function regionFor(siteRegion: string | null, itinerary: string | null): string | null {
  const region = match(siteRegion);
  // "Europe" alone is vague. The itinerary name often says which part.
  if (region === 'Europe') return match(itinerary, IN_EUROPE) ?? region;
  return region ?? match(itinerary);
}

const STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', california: 'CA', florida: 'FL', hawaii: 'HI', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', 'new jersey': 'NJ', 'new york': 'NY', pennsylvania: 'PA', texas: 'TX', virginia: 'VA', washington: 'WA',
};

// By city, with accents and anything after a comma or in brackets removed.
const PORTS: Record<string, string> = Object.fromEntries(`
Amsterdam, Netherlands|Athens, Greece=piraeus|Auckland, New Zealand|Bali, Indonesia=benoa|Baltimore, MD|Baltra, Galapagos=baltra island
Barcelona, Spain|Basel, Switzerland|Boston, MA|Brisbane, Australia|Brussels, Belgium|Budapest, Hungary|Buenos Aires, Argentina
Dover, England|Rotterdam, Netherlands|Cape Liberty, NJ=bayonne|Cartagena, Colombia|Colón, Panama|Copenhagen, Denmark|Fort Lauderdale, FL=port everglades|Galveston, TX
Hong Kong|Honolulu, HI=oahu|Istanbul, Turkey|Jacksonville, FL|Lisbon, Portugal|Long Beach, CA|Los Angeles, CA=san pedro|Miami, FL|New Orleans, LA
New York, NY=new york city,brooklyn,manhattan|Nuremberg, Germany|Port Canaveral, FL=orlando|Papeete, Tahiti|Philadelphia, PA|Québec City, Canada
Regensburg, Germany|Reykjavik, Iceland|Rome, Italy=civitavecchia|San Diego, CA|San Francisco, CA|San Juan, Puerto Rico|Santiago, Chile=valparaiso,san antonio
Seattle, WA|Seoul, South Korea=incheon|Seward, AK|Shanghai, China|Singapore|Southampton, England|Stockholm, Sweden|Sydney, Australia|Tampa, FL
Tokyo, Japan=yokohama|Vancouver, Canada|Venice, Italy=ravenna,trieste|Vienna, Austria|Vilshofen, Germany|Whittier, AK
`.trim().split(/[|\n]/).flatMap(entry => {
  const [name, also] = entry.split('=') as [string, string?];
  return [key(name), ...(also?.split(',') ?? [])].map(k => [k, name]);
}));

function key(v: string): string {
  return v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s*[(,].*$/, '').trim();
}

/** "City, ST" in the US, "City, Country" elsewhere, by the name travelers use. */
export function portFor(sitePort: string | null): string | null {
  if (!sitePort || /^[A-Z]{3}$/.test(sitePort)) return null; // a bare code tells a customer nothing
  const inBrackets = /\(([^)]+)\)/.exec(sitePort)?.[1];
  // "London (Southampton)" sails from Southampton. Otherwise the first name decides, then the one in brackets.
  const known = (inBrackets && key(inBrackets) === 'southampton' ? PORTS.southampton : undefined)
    ?? PORTS[key(sitePort)] ?? (inBrackets ? PORTS[key(inBrackets)] : undefined);
  if (known) return known;
  const [city, ...rest] = sitePort.replace(/\s*\([^)]*\)/g, '').split(/,\s*/).filter(p => !/^(US|USA|United States)$/i.test(p));
  const last = rest.at(-1);
  return last ? `${city}, ${STATES[last.toLowerCase()] ?? last}` : city || null;
}
