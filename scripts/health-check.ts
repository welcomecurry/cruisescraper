/**
 * Health check — runs after each daily scrape.
 * Flags any cruise line that completed runs but inserted 0 prices
 * within the last 25 hours (the "silent failure" trap from the CruiseDen post).
 *
 * Exits 1 if any line is unhealthy, so GitHub Actions marks the job failed.
 */

const API_URL    = process.env.TRACKER_API_URL!;
const API_SECRET = process.env.TRACKER_API_SECRET!;

async function apiCall(fn: string, ...args: unknown[]) {
  const body = fn === 'getStats' ? args : [API_SECRET, ...args];
  const res = await fetch(`${API_URL}/_api/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`API /${fn} → ${res.status}`);
  return (await res.json() as any).result;
}

async function main() {
  const stats = await apiCall('getStats');
  console.log(`\nDatabase: ${stats.sailings} sailings, ${stats.snapshots} snapshots\n`);

  const LINES = [
    'royal-caribbean', 'celebrity', 'ncl', 'carnival', 'holland-america',
    'princess', 'msc', 'disney', 'virgin-voyages', 'viking',
  ];

  // Group recent runs by line
  const byLine: Record<string, any[]> = {};
  for (const run of stats.runs ?? []) {
    if (!byLine[run.cruise_line_id]) byLine[run.cruise_line_id] = [];
    byLine[run.cruise_line_id].push(run);
  }

  let unhealthy = 0;
  for (const line of LINES) {
    const runs = byLine[line] ?? [];
    const latest = runs[0];

    if (!latest) {
      console.warn(`⚠️  ${line}: no runs recorded`);
      unhealthy++;
      continue;
    }

    if (latest.status === 'failed') {
      console.error(`❌ ${line}: last run FAILED — ${latest.error_message ?? '(no message)'}`);
      unhealthy++;
      continue;
    }

    if (latest.status === 'completed' && latest.prices_inserted === 0) {
      console.error(`❌ ${line}: run completed but inserted 0 prices — SILENT FAILURE`);
      unhealthy++;
      continue;
    }

    console.log(`✅ ${line}: ${latest.sailings_scraped} sailings, ${latest.prices_inserted} prices — ${latest.started_at}`);
  }

  if (unhealthy > 0) {
    console.error(`\n${unhealthy} line(s) unhealthy`);
    process.exit(1);
  }

  console.log('\nAll lines healthy');
}

main().catch(err => {
  console.error('Health check error:', err.message);
  process.exit(1);
});
