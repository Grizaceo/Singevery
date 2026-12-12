import type { DesktopApi } from './types';
import type { ResizeEdge } from './windowResize';
import { useWindowResize } from './useWindowResize';
import './ResizeFrame.css';

interface Props {
  api: DesktopApi | undefined;
}

const EDGES: ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/**
 * Zonas invisibles en los 4 bordes y las 4 esquinas del overlay: desde
 * cualquiera se puede agrandar o achicar la ventana (frameless + transparente
 * no tiene bordes nativos que agarrar).
 */
export function ResizeFrame({ api }: Props) {
  const begin = useWindowResize(api);
  if (!api?.resizeBegin) return null;
  return (
    <div className="resize-frame" aria-hidden="true">
      {EDGES.map((edge) => (
        <div
          key={edge}
          className={`resize-zone resize-zone-${edge}`}
          onPointerDown={(e) => begin(edge, e)}
        />
      ))}
    </div>
  );
}
