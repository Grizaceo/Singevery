import type { DesktopApi } from './types';

/** 'move' = arrastrar la ventana sin cambiar su tamaño (pestañita). */
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move';

type ResizeApi = Pick<DesktopApi, 'resizeBegin' | 'resizeUpdate' | 'resizeEnd' | 'dragWheel'>;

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
  onWheelUsed?: () => void,
): () => void {
  const { pointerId } = down;
  let ended = false;
  let began: Promise<boolean> | null = null;
  let pumping: Promise<void> | null = null;
  let pending: { x: number; y: number } | null = null;
  /** Scroll acumulado (px) aún no enviado; solo al mover con la pestañita. */
  let wheelAcc = 0;

  const run = async (): Promise<void> => {
    try {
      if (!began || !(await began)) return;
      while (pending || wheelAcc) {
        // Posición primero: la escala se calcula alrededor del cursor actual.
        if (pending) {
          const next = pending;
          pending = null;
          await api.resizeUpdate?.(next.x, next.y);
        }
        if (wheelAcc) {
          const deltaY = wheelAcc;
          wheelAcc = 0;
          await api.dragWheel?.(deltaY);
        }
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

  const onWheel = (ev: WheelEvent): void => {
    if (ended) return;
    ev.preventDefault();
    // Normalizar a píxeles: ratones con deltaMode de líneas o páginas.
    const scale = ev.deltaMode === 1 ? 33 : ev.deltaMode === 2 ? 400 : 1;
    wheelAcc += ev.deltaY * scale;
    onWheelUsed?.();
    void pump();
  };
  const wheelEnabled = edge === 'move' && !!api.dragWheel;

  const finish = (commitLast: PointerLike | null): void => {
    if (ended) return;
    if (commitLast) pending = { x: commitLast.screenX, y: commitLast.screenY };
    else {
      pending = null;
      wheelAcc = 0;
    }
    ended = true;
    surface.removeEventListener('pointermove', onMove as EventListener);
    surface.removeEventListener('pointerup', onUp as EventListener);
    surface.removeEventListener('pointercancel', onCancel);
    surface.removeEventListener('blur', onCancel);
    if (wheelEnabled) surface.removeEventListener('wheel', onWheel as EventListener);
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
  // passive:false para poder cancelar el scroll de la página mientras se escala.
  if (wheelEnabled) surface.addEventListener('wheel', onWheel as EventListener, { passive: false });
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
