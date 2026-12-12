import type { DesktopApi } from './types';
import './ResizeGrip.css';
import { useT } from './i18n/useT';
import { useWindowResize } from './useWindowResize';

interface Props {
  api: DesktopApi | undefined;
}

/**
 * Grip visible en la esquina inferior derecha: atajo del borde 'se' del marco
 * de redimensionado. El cálculo lo hace el main (window:resizeBegin/Update).
 */
export function ResizeGrip({ api }: Props) {
  const t = useT();
  const begin = useWindowResize(api);

  if (!api) return null;

  return (
    <div
      className="resize-grip"
      onPointerDown={(e) => begin('se', e)}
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
