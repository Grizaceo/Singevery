import type { DesktopApi } from './types';

/** 'move' = arrastrar la ventana sin cambiar su tamaño (pestañita). */
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move';

type ResizeApi = Pick<DesktopApi, 'resizeBegin' | 'resizeUpdate' | 'resizeEnd'>;

interface CaptureTarget {
  setPointerCapture(id: number): void;
  hasPointerCapture(id: number): boolean;
  releasePointerCapture(id: number): void;
  addEventListener(type: string, cb: () => void): void;
  removeEventListener(type: string, cb: () => void): void;
}

interface PointerLike {
  pointerId: number;
  screenX: number;
  screenY: number;
}

/**
 * Arrastre de redimensionado: el main calcula los bounds a partir de los del
 * inicio (ver window:resizeBegin). El renderer solo avisa "el cursor se movió"
 * y nunca deja más de una actualización en vuelo: si el main tarda, se envía
 * solo la última posición. Devuelve la función que cancela el arrastre.
 */
export function startWindowResize(
  api: ResizeApi,
  edge: ResizeEdge,
  down: PointerLike,
  target: CaptureTarget,
  surface: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
  onPointerMove?: (dx: number, dy: number) => void,
): () => void {
  const { pointerId } = down;
  let ended = false;
  let began: Promise<boolean> | null = null;
  let pumping: Promise<void> | null = null;
  let pending: { x: number; y: number } | null = null;

  const run = async (): Promise<void> => {
    try {
      if (!began || !(await began)) return;
      while (pending) {
        const next = pending;
        pending = null;
        await api.resizeUpdate?.(next.x, next.y);
      }
    } catch {
      /* el main rechazó o la ventana se cerró: ignorar este paso */
    }
  };
  /** Una sola tanda de actualizaciones a la vez; envía siempre la última posición. */
  const pump = (): Promise<void> => {
    if (!pumping) pumping = run().finally(() => { pumping = null; });
    return pumping;
  };

  const onMove = (ev: PointerEvent): void => {
    if (ended || ev.pointerId !== pointerId) return;
    pending = { x: ev.screenX, y: ev.screenY };
    onPointerMove?.(ev.screenX - down.screenX, ev.screenY - down.screenY);
    void pump();
  };

  const finish = (commitLast: PointerLike | null): void => {
    if (ended) return;
    if (commitLast) pending = { x: commitLast.screenX, y: commitLast.screenY };
    else pending = null;
    ended = true;
    surface.removeEventListener('pointermove', onMove as EventListener);
    surface.removeEventListener('pointerup', onUp as EventListener);
    surface.removeEventListener('pointercancel', onCancel);
    surface.removeEventListener('blur', onCancel);
    target.removeEventListener('lostpointercapture', onCancel);
    if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    // Esperar a que salga la última posición antes de cerrar la sesión.
    const drain = async (): Promise<void> => {
      if (began && (await began)) {
        await pumping;
        await pump();
      }
      await api.resizeEnd?.();
    };
    void drain().catch(() => {});
  };

  const onUp = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    finish(ev);
  };
  const onCancel = (): void => finish(null);

  target.setPointerCapture(pointerId);
  surface.addEventListener('pointermove', onMove as EventListener);
  surface.addEventListener('pointerup', onUp as EventListener);
  surface.addEventListener('pointercancel', onCancel);
  surface.addEventListener('blur', onCancel);
  target.addEventListener('lostpointercapture', onCancel);

  began = Promise.resolve(api.resizeBegin?.(edge, down.screenX, down.screenY))
    .then((r) => !!r?.ok)
    .catch(() => false);
  void began.then((ok) => {
    if (!ok) onCancel();
    else void pump();
  });

  return onCancel;
}
