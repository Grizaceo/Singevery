import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { DesktopApi } from './types';
import { startWindowResize, type ResizeEdge } from './windowResize';

/** Hook común: arrastre de redimensionado desde un borde (lo usan el marco y el grip). */
export function useWindowResize(api: DesktopApi | undefined) {
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);
  return useCallback(
    (edge: ResizeEdge, e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || !api?.resizeBegin || !api.resizeUpdate || !api.resizeEnd) return;
      e.preventDefault();
      e.stopPropagation();
      cancelRef.current?.();
      cancelRef.current = startWindowResize(api, edge, e, e.currentTarget);
    },
    [api],
  );
}
