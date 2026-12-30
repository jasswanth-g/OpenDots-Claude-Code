import { useState } from 'react';
import type { Dot, State, WorkspaceState } from '../shared/types';
import { WorkspaceDialog } from './WorkspaceDialog';

// Each Dot's name, instructions, model, Space access and permissions. This
// used to open from the "…" beside every Dot in the sidebar.
export function DotSettingsScreen({
  dots,
  initialDotId,
  state,
  workspace,
  mutate,
}: {
  dots: Dot[];
  initialDotId: string;
  state: State;
  workspace: WorkspaceState;
  mutate: (path: string, method: string, body?: unknown) => Promise<boolean>;
}) {
  const [dotId, setDotId] = useState(initialDotId);
  const dot = dots.find((item) => item.id === dotId) ?? dots[0];
  return (
    <main className="main-content">
      <div className="page-heading">
        <div>
          <span className="eyebrow">YOUR WORKSPACE</span>
          <h1>Dot settings</h1>
          <p>Make each Dot yours: its role, model, access and permissions.</p>
        </div>
      </div>
      <div className="connections-screen">
        <label className="field-label" htmlFor="settings-dot">
          Dot
        </label>
        <select
          id="settings-dot"
          value={dot.id}
          onChange={(event) => setDotId(event.target.value)}
        >
          {dots.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <WorkspaceDialog
          inline
          key={dot.id}
          dialog={{ type: 'dot', dot, spaceId: dot.spaceId }}
          state={state}
          workspace={workspace}
          onClose={() => {}}
          mutate={mutate}
        />
      </div>
    </main>
  );
}
