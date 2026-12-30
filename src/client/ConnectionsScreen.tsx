import { useState } from 'react';
import type { Dot } from '../shared/types';
import { ConnectionsSection } from './ConnectionsSection';

// The tools each Dot can use, one Dot at a time. These used to sit inside the
// Dot's "…" form; they live here now so they are easy to find.
export function ConnectionsScreen({
  dots,
  initialDotId,
}: {
  dots: Dot[];
  initialDotId: string;
}) {
  const [dotId, setDotId] = useState(initialDotId);
  const dot = dots.find((item) => item.id === dotId) ?? dots[0];
  return (
    <main className="main-content">
      <div className="page-heading">
        <div>
          <span className="eyebrow">YOUR WORKSPACE</span>
          <h1>Connections</h1>
          <p>The tools and apps each Dot can use.</p>
        </div>
      </div>
      <div className="connections-screen">
        <label className="field-label" htmlFor="connections-dot">
          Dot
        </label>
        <select
          id="connections-dot"
          value={dot.id}
          onChange={(event) => setDotId(event.target.value)}
        >
          {dots.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <ConnectionsSection key={dot.id} dotId={dot.id} />
      </div>
    </main>
  );
}
