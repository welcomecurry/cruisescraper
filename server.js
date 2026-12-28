// Secret is passed as the first argument on all write functions.
// Set API_SECRET under Secrets in the Data view.
// Leave it unset during local dev — the check is skipped.
function checkSecret(ctx, secret) {
  const expected = ctx.env.API_SECRET;
  if (expected && secret !== expected) throw new Error('Unauthorized');
}

// ── Schema & seed ─────────────────────────────────────────────────────────────

export async function initDb(ctx) {
  await ctx.sql.batch([
    [`CREATE TABLE IF NOT EXISTS cruise_lines (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       website_url TEXT
     )`, []],

    [`CREATE TABLE IF NOT EXISTS ships (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       cruise_line_id TEXT NOT NULL REFERENCES cruise_lines(id),
       name TEXT NOT NULL,
       ship_code TEXT,
       UNIQUE(cruise_line_id, ship_code)
     )`, []],

    [`CREATE TABLE IF NOT EXISTS sailings (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       cruise_line_id TEXT NOT NULL REFERENCES cruise_lines(id),
       ship_id INTEGER REFERENCES ships(id),
       sailing_code TEXT NOT NULL,
       itinerary_name TEXT,
       departure_port TEXT,
       departure_port_code TEXT,
       destination_region TEXT,
       duration_nights INTEGER,
       sail_date TEXT NOT NULL,
       return_date TEXT,
       ports_of_call TEXT,
       booking_url TEXT,
       first_seen_at TEXT DEFAULT (datetime('now')),
       last_seen_at TEXT DEFAULT (datetime('now')),
       UNIQUE(cruise_line_id, sailing_code, sail_date)
     )`, []],

    [`CREATE TABLE IF NOT EXISTS price_snapshots (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       sailing_id INTEGER NOT NULL REFERENCES sailings(id),
       cabin_type TEXT NOT NULL,
       price_per_person REAL,
       currency_code TEXT NOT NULL DEFAULT 'USD',
       market TEXT NOT NULL DEFAULT 'en_US',
       is_available INTEGER DEFAULT 1,
       scraped_at TEXT DEFAULT (datetime('now'))
     )`, []],

    [`CREATE TABLE IF NOT EXISTS scrape_runs (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       cruise_line_id TEXT NOT NULL,
       started_at TEXT DEFAULT (datetime('now')),
       completed_at TEXT,
       status TEXT DEFAULT 'running',
       sailings_scraped INTEGER DEFAULT 0,
       prices_inserted INTEGER DEFAULT 0,
       error_message TEXT
     )`, []],

    [`CREATE INDEX IF NOT EXISTS idx_snapshots_sailing
       ON price_snapshots(sailing_id)`, []],
    [`CREATE INDEX IF NOT EXISTS idx_snapshots_scraped_at
       ON price_snapshots(scraped_at)`, []],
    [`CREATE INDEX IF NOT EXISTS idx_sailings_date
       ON sailings(sail_date)`, []],
    [`CREATE INDEX IF NOT EXISTS idx_sailings_line
       ON sailings(cruise_line_id)`, []],
    [`CREATE INDEX IF NOT EXISTS idx_sailings_port
       ON sailings(departure_port_code)`, []],

    [`INSERT OR IGNORE INTO cruise_lines (id, name, website_url) VALUES
       ('royal-caribbean', 'Royal Caribbean',    'https://www.royalcaribbean.com'),
       ('ncl',             'Norwegian Cruise Line', 'https://www.ncl.com'),
       ('princess',        'Princess Cruises',   'https://www.princess.com'),
       ('celebrity',       'Celebrity Cruises',  'https://www.celebritycruises.com'),
       ('msc',             'MSC Cruises',        'https://www.msccruises.com'),
       ('disney',          'Disney Cruise Line', 'https://disneycruise.disney.go.com'),
       ('carnival',        'Carnival Cruise Line','https://www.carnival.com'),
       ('holland-america', 'Holland America Line','https://www.hollandamerica.com'),
       ('virgin-voyages',  'Virgin Voyages',     'https://www.virginvoyages.com'),
       ('viking',          'Viking Ocean Cruises','https://www.vikingcruises.com')
     `, []]
  ]);

  return { ok: true };
}

// ── Read ──────────────────────────────────────────────────────────────────────

export async function getStats(ctx) {
  const [lines]     = await ctx.sql('SELECT COUNT(*) as count FROM cruise_lines');
  const [sailings]  = await ctx.sql('SELECT COUNT(*) as count FROM sailings');
  const [snapshots] = await ctx.sql('SELECT COUNT(*) as count FROM price_snapshots');
  const runs = await ctx.sql(
    `SELECT cruise_line_id, status, sailings_scraped, prices_inserted, started_at, error_message
     FROM scrape_runs ORDER BY started_at DESC LIMIT 20`
  );
  return { lines: lines.count, sailings: sailings.count, snapshots: snapshots.count, runs };
}

export async function getPriceHistory(ctx, sailing_id, cabin_type) {
  return ctx.sql(
    `SELECT price_per_person, currency_code, market, is_available, scraped_at
     FROM price_snapshots
     WHERE sailing_id = ? AND cabin_type = ?
     ORDER BY scraped_at ASC`,
    sailing_id, cabin_type
  );
}

// ── Write (secret required) ───────────────────────────────────────────────────

export async function upsertSailing(ctx, secret, sailing) {
  checkSecret(ctx, secret);

  const existing = await ctx.sql(
    `SELECT id FROM sailings
     WHERE cruise_line_id = ? AND sailing_code = ? AND sail_date = ?`,
    sailing.cruise_line_id, sailing.sailing_code, sailing.sail_date
  );

  if (existing.length > 0) {
    await ctx.sql(
      `UPDATE sailings
       SET last_seen_at = datetime('now'),
           itinerary_name = ?, departure_port = ?, departure_port_code = ?,
           destination_region = ?, duration_nights = ?, booking_url = ?
       WHERE id = ?`,
      sailing.itinerary_name, sailing.departure_port, sailing.departure_port_code,
      sailing.destination_region, sailing.duration_nights, sailing.booking_url,
      existing[0].id
    );
    return existing[0].id;
  }

  const result = await ctx.sql(
    `INSERT INTO sailings
       (cruise_line_id, ship_id, sailing_code, itinerary_name, departure_port,
        departure_port_code, destination_region, duration_nights, sail_date,
        return_date, ports_of_call, booking_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    sailing.cruise_line_id, sailing.ship_id ?? null, sailing.sailing_code,
    sailing.itinerary_name, sailing.departure_port, sailing.departure_port_code,
    sailing.destination_region, sailing.duration_nights, sailing.sail_date,
    sailing.return_date ?? null, JSON.stringify(sailing.ports_of_call ?? []),
    sailing.booking_url ?? null
  );
  return result.lastInsertRowid;
}

export async function insertPriceSnapshot(ctx, secret, snapshot) {
  checkSecret(ctx, secret);
  await ctx.sql(
    `INSERT INTO price_snapshots
       (sailing_id, cabin_type, price_per_person, currency_code, market, is_available)
     VALUES (?, ?, ?, ?, ?, ?)`,
    snapshot.sailing_id, snapshot.cabin_type, snapshot.price_per_person,
    snapshot.currency_code ?? 'USD', snapshot.market ?? 'en_US',
    snapshot.is_available ? 1 : 0
  );
}

export async function startScrapeRun(ctx, secret, cruise_line_id) {
  checkSecret(ctx, secret);
  const result = await ctx.sql(
    `INSERT INTO scrape_runs (cruise_line_id, status) VALUES (?, 'running')`,
    cruise_line_id
  );
  return { run_id: result.lastInsertRowid };
}

export async function completeScrapeRun(ctx, secret, run_id, sailings_scraped, prices_inserted) {
  checkSecret(ctx, secret);
  await ctx.sql(
    `UPDATE scrape_runs
     SET status = 'completed', completed_at = datetime('now'),
         sailings_scraped = ?, prices_inserted = ?
     WHERE id = ?`,
    sailings_scraped, prices_inserted, run_id
  );
}

// ── API test endpoints ────────────────────────────────────────────────────────

export async function testRccl(ctx) {
  const sessionId = crypto.randomUUID();

  // Try 1: GraphQL catalogue query (the full scraper approach)
  const gqlRes = await fetch('https://www.royalcaribbean.com/graph', {
    method: 'POST',
    headers: {
      'Content-Type':   'application/json',
      'Accept':         'application/json',
      'User-Agent':     'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Origin':         'https://www.royalcaribbean.com',
      'Referer':        'https://www.royalcaribbean.com/cruises',
      'x-session-id':   sessionId,
      'x-brand':        'R',
      'x-channel':      'WEB',
      'x-country-code': 'US',
      'x-currency-code':'USD',
    },
    body: JSON.stringify({
      operationName: 'cruiseSearch_Catalogue',
      // Final: working query - pricing in REST not GraphQL
      query: 'query cruiseSearch_Catalogue { cruiseSearch(search: {}) { results { total cruises { id sailings { id sailDate itinerary { code name departurePort { code name } destination { code name } } } } } } }',
    }),
  });

  const gqlStatus = gqlRes.status;
  const gqlBody   = await gqlRes.text();

  // Try 2: introspect the cruiseSearch field to get exact arg types and return fields
  const introspectRes = await fetch('https://www.royalcaribbean.com/graph', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent':   'Mozilla/5.0',
      'x-session-id': sessionId,
      'x-brand':      'R',
    },
    body: JSON.stringify({
      query: '{ __type(name: "Query") { fields { name args { name type { name kind ofType { name kind } } } type { name kind ofType { name kind } } } } }',
    }),
  });
  const introspectStatus = introspectRes.status;
  const introspectJson   = await introspectRes.json().catch(() => null);
  const fields = introspectJson?.data?.__type?.fields ?? [];
  const cruiseSearchField = fields.find(f => f.name === 'cruiseSearch');

  return {
    gql: { status: gqlStatus, body: gqlBody.slice(0, 400) },
    introspect: { status: introspectStatus, cruiseSearch: cruiseSearchField },
  };
}

export async function testRcclPricing(ctx) {
  // Test REST pricing endpoint with a known sailing (SR03X043 / 2027-01-21)
  const params = new URLSearchParams({
    packageCode:  'SR03X043',
    sailDate:     '2027-01-21',
    adults:       '2',
    children:     '0',
    countryCode:  'USA',
    currencyCode: 'USD',
    languageCode: 'en',
    officeCode:   'MIA',
  });
  const res = await fetch(`https://www.royalcaribbean.com/itinerary/api/v1/sailings?${params}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Accept':     'application/json',
      'Referer':    'https://www.royalcaribbean.com',
    },
  });
  const status = res.status;
  const json   = await res.json().catch(() => null);
  const rooms  = json?.sailings?.[0]?.rooms ?? [];
  // Extract just the pricing fields to understand the structure
  const pricingSummary = rooms.map(r => ({
    code:    r.code,
    pricing: r.pricing,
    price:   r.price,
    amount:  r.amount,
  }));
  return { status, roomCount: rooms.length, pricingSummary };
}

export async function testPipeline(ctx) {
  // End-to-end: fetch one RCCL sailing, price it, write to DB
  const sessionId = crypto.randomUUID();

  // 1. GraphQL catalog — get one cruise + first sailing
  const gqlRes = await fetch('https://www.royalcaribbean.com/graph', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'Accept': 'application/json',
      'User-Agent':   'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Origin':       'https://www.royalcaribbean.com',
      'x-session-id': sessionId, 'x-brand': 'R', 'x-channel': 'WEB',
    },
    body: JSON.stringify({
      operationName: 'cruiseSearch_Catalogue',
      query: 'query cruiseSearch_Catalogue { cruiseSearch(search: {}) { results { total cruises { id sailings { id sailDate itinerary { code name departurePort { code name } destination { code name } } } } } } }',
    }),
  });
  const gqlJson = await gqlRes.json();
  const cruises = gqlJson?.data?.cruiseSearch?.results?.cruises ?? [];
  const firstCruise  = cruises[0];
  const firstSailing = firstCruise?.sailings?.[0];
  if (!firstSailing) return { error: 'No sailings found in GraphQL' };

  const pkgCode  = firstSailing.itinerary?.code;
  const sailDate = firstSailing.sailDate;

  // 2. REST pricing
  const params = new URLSearchParams({ packageCode: pkgCode, sailDate, adults: '2', children: '0', countryCode: 'USA', currencyCode: 'USD', languageCode: 'en', officeCode: 'MIA' });
  const pricingRes = await fetch(`https://www.royalcaribbean.com/itinerary/api/v1/sailings?${params}`, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
  });
  const pricingJson = await pricingRes.json();
  const rooms = pricingJson?.sailings?.[0]?.rooms ?? [];

  // 3. Write to DB
  const run_id = await ctx.sql('INSERT INTO scrape_runs (cruise_line_id, status) VALUES (?, ?)', 'royal-caribbean', 'running');
  const itin = firstSailing.itinerary ?? {};
  const dbResult = await ctx.sql(
    'INSERT OR IGNORE INTO sailings (cruise_line_id, sailing_code, itinerary_name, departure_port, departure_port_code, destination_region, sail_date, booking_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    'royal-caribbean', `${pkgCode}_${sailDate}`,
    itin.name, itin.departurePort?.name, itin.departurePort?.code,
    itin.destination?.code, sailDate,
    `https://www.royalcaribbean.com/cruises/${pkgCode}`
  );

  const sailing_id = dbResult.lastInsertRowid;
  let pricesInserted = 0;
  if (sailing_id) {
    for (const room of rooms) {
      const amount = room.pricing?.amount;
      if (!amount) continue;
      await ctx.sql('INSERT INTO price_snapshots (sailing_id, cabin_type, price_per_person, currency_code, market) VALUES (?, ?, ?, ?, ?)',
        sailing_id, room.code, amount, 'USD', 'en_US');
      pricesInserted++;
    }
  }

  // run_id is the INSERT result with lastInsertRowid
  const runRowId = run_id?.lastInsertRowid ?? 1;
  await ctx.sql('UPDATE scrape_runs SET status = ?, completed_at = datetime(\'now\'), sailings_scraped = ?, prices_inserted = ? WHERE id = ?',
    'completed', 1, pricesInserted, runRowId);

  const [stats] = await ctx.sql('SELECT COUNT(*) as s FROM sailings WHERE cruise_line_id = ?', 'royal-caribbean');
  const [snapStats] = await ctx.sql('SELECT COUNT(*) as p FROM price_snapshots');

  return {
    gqlTotal:   gqlJson?.data?.cruiseSearch?.results?.total,
    testSailing: { code: pkgCode, date: sailDate, name: itin.name, port: itin.departurePort?.name },
    pricingRooms: rooms.map(r => ({ code: r.code, price: r.pricing?.amount })),
    dbSailings:   stats.s,
    dbPrices:     snapStats.p,
  };
}

export async function testNcl(ctx) {
  const res = await fetch('https://www.ncl.com/api/vacations/search?guests=2&limit=2&offset=0', {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
  });
  const status = res.status;
  const json   = await res.json().catch(() => null);
  return { status, total: json?.total, sample: json?.itineraries?.[0] };
}

export async function testCarnival(ctx) {
  const res = await fetch(
    'https://www.carnival.com/cruisesearch/api/search?async=true&currency=USD&locality=1&numAdults=2&pageNumber=1&pageSize=2&showBest=true&sort=FromPrice',
    { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } }
  );
  const status = res.status;
  const json   = await res.json().catch(() => null);
  return { status, totalResults: json?.totalResults, sample: json?.results?.itineraries?.[0]?.id };
}

export async function testHal(ctx) {
  const res = await fetch(
    'https://www.hollandamerica.com/search/halcruisesearch?rows=2&wt=json',
    { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Referer': 'https://www.hollandamerica.com' } }
  );
  const status = res.status;
  const json   = await res.json().catch(() => null);
  const docs   = json?.response?.docs ?? [];
  return { status, numFound: json?.response?.numFound, sample: docs[0] ? { id: docs[0].cruiseId, sailDate: docs[0].departDate, price: docs[0]['price_USD_IN_anonymous_d'] } : null };
}

export async function testNclSailing(ctx) {
  // Test the per-sailing price endpoint with a known itinerary code
  const res = await fetch('https://www.ncl.com/api/vacations/sailings/GEM7TPABPIRTBCZMTPA?guests=2', {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
  });
  const status = res.status;
  const json   = await res.json().catch(() => null);
  return { status, itinerary: json?.itineraryDetails?.title, sailingCount: json?.pricingStateRooms?.length, sample: json?.pricingStateRooms?.[0] };
}

export async function failScrapeRun(ctx, secret, run_id, error_message) {
  checkSecret(ctx, secret);
  await ctx.sql(
    `UPDATE scrape_runs
     SET status = 'failed', completed_at = datetime('now'), error_message = ?
     WHERE id = ?`,
    error_message, run_id
  );
}
