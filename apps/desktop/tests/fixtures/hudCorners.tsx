import { createRoot } from 'react-dom/client';
import { ResizeGrip } from '../../src/ResizeGrip';
import { WidgetHandle } from '../../src/WidgetHandle';
import { RESIZE_CORNERS } from '../../src/cornerResize';
import type { DesktopApi } from '../../src/types';
import '../../src/index.css';
import '../../src/App.css';
import '../../src/ChromeBars.css';

// Synthetic IPC boundary only: real React controls, CSS and pointer events.
const state = { bounds: { x: 100, y: 50, width: 800, height: 600 }, writes: [] as unknown[] };
Object.assign(window, { hudFixture: state });
const api = {
  platform: 'win32',
  getWindowBounds: async () => ({ ok: true, ...state.bounds }),
  setWindowBounds: async (bounds: typeof state.bounds) => { state.bounds = bounds; state.writes.push(bounds); return { ok: true }; },
  setHandleRect: async () => ({ ok: true }),
} as unknown as DesktopApi;
createRoot(document.getElementById('root')!).render(<>
  <WidgetHandle api={api} ghost={false} onToggleGhost={() => {}} onReveal={() => {}} onHoverChange={() => {}} />
  <div className="app-chrome">{RESIZE_CORNERS.map(corner => <ResizeGrip key={corner} api={api} corner={corner} />)}</div>
</>);
