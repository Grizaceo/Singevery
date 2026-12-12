import type { DesktopApi } from './types';
import type { ResizeCorner } from './cornerResize';
import './ResizeGrip.css';
import { useT } from './i18n/useT';
import { useWindowResize } from './useWindowResize';

interface Props {
  api: DesktopApi | undefined;
  corner: ResizeCorner;
}

/**
 * Grip visible en una esquina (la opuesta queda anclada). El arrastre lo
 * calcula el main vía useWindowResize (window:resizeBegin/Update/End), igual
 * que el marco invisible de bordes: así funciona con escalado en Windows y en
 * Wayland, donde el main usa las coordenadas del renderer.
 */
export function ResizeGrip({ api, corner }: Props) {
  const t = useT();
  const begin = useWindowResize(api);
  if (!api?.resizeBegin) return null;
  return (
    <div
      className={`resize-grip resize-grip-${corner}`}
      data-corner={corner}
      onPointerDown={(e) => begin(corner, e)}
      title={t('chrome.resizeGrip.title')}
      aria-label={t('chrome.resizeGrip.aria')}
      role="separator"
    >
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
        <path d="M11 4 L4 11 M11 8 L8 11" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
      </svg>
    </div>
  );
}
