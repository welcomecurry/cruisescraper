import { useEffect, useState } from 'react';
import { initDb, getStats } from '../server.js';

export default function App() {
  const [stats, setStats] = useState(null);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    initDb().then(() => {
      setInitialized(true);
      return getStats();
    }).then(setStats);
  }, []);

  if (!initialized) return <div style={{ fontFamily: 'monospace', padding: 32 }}>Initializing database...</div>;

  return (
    <div style={{ fontFamily: 'monospace', padding: 32 }}>
      <h2>Cruise tracker — pipeline status</h2>
      {stats && (
        <>
          <p>Cruise lines: {stats.lines}</p>
          <p>Sailings tracked: {stats.sailings}</p>
          <p>Price snapshots: {stats.snapshots}</p>
          <h3>Recent scrape runs</h3>
          {stats.runs.length === 0
            ? <p>No scrape runs yet.</p>
            : stats.runs.map((r, i) => (
              <div key={i} style={{ marginBottom: 8 }}>
                <strong>{r.cruise_line_id}</strong> — {r.status} — {r.sailings_scraped} sailings, {r.prices_inserted} prices — {r.started_at}
              </div>
            ))
          }
        </>
      )}
    </div>
  );
}
