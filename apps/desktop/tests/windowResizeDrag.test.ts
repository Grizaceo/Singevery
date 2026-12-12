import { describe, expect, it, vi } from 'vitest';
import { startWindowResize } from '../src/windowResize';
import { resizeFromEdge, isResizeEdge } from '../electron/services/windowLayout';

class Target extends EventTarget {
  captured = false;
  setPointerCapture() { this.captured = true; }
  hasPointerCapture() { return this.captured; }
  releasePointerCapture() { this.captured = false; }
}
const pointer = (type: string, x: number, y: number, id = 1) =>
  Object.assign(new Event(type), { pointerId: id, screenX: x, screenY: y });
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(beginOk = true) {
  const target = new Target();
  const surface = new EventTarget() as unknown as Window;
  let releaseUpdate: (() => void) | null = null;
  const api = {
    resizeBegin: vi.fn(async () => ({ ok: beginOk })),
    resizeUpdate: vi.fn(() => new Promise<{ ok: boolean }>((r) => { releaseUpdate = () => r({ ok: true }); })),
    resizeEnd: vi.fn(async () => ({ ok: true })),
  };
  const cancel = startWindowResize(api, 'w', { pointerId: 1, screenX: 500, screenY: 300 }, target, surface);
  return { target, surface, api, cancel, release: () => { releaseUpdate?.(); releaseUpdate = null; } };
}

describe('resizeFromEdge', () => {
  const start = { x: 100, y: 100, width: 800, height: 600 };
  it('achica y agranda desde la esquina inferior derecha', () => {
    expect(resizeFromEdge(start, 'se', -200, -150)).toEqual({ x: 100, y: 100, width: 600, height: 450 });
    expect(resizeFromEdge(start, 'se', 50, 40)).toEqual({ x: 100, y: 100, width: 850, height: 640 });
  });
  it('los bordes izquierdo y superior mueven el origen y dejan fijo el borde opuesto', () => {
    expect(resizeFromEdge(start, 'nw', 100, 50)).toEqual({ x: 200, y: 150, width: 700, height: 550 });
    expect(resizeFromEdge(start, 'w', -60, 999)).toEqual({ x: 40, y: 100, width: 860, height: 600 });
  });
  it('respeta el mínimo sin desplazar el borde fijo', () => {
    const r = resizeFromEdge(start, 'w', 10_000, 0);
    expect(r.width).toBe(320);
    expect(r.x + r.width).toBe(start.x + start.width);
  });
  it('mismo delta → mismo resultado (no se acumula entre eventos)', () => {
    expect(resizeFromEdge(start, 'e', -100, 0)).toEqual(resizeFromEdge(start, 'e', -100, 0));
  });
  it('move desplaza sin cambiar el tamaño', () => {
    expect(resizeFromEdge(start, 'move', -30, 45)).toEqual({ x: 70, y: 145, width: 800, height: 600 });
  });
  it('valida bordes', () => {
    expect(isResizeEdge('ne')).toBe(true);
    expect(isResizeEdge('x')).toBe(false);
  });
});

describe('startWindowResize', () => {
  it('nunca deja más de una actualización en vuelo y envía la última posición', async () => {
    const { surface, api, release } = setup();
    await flush();
    surface.dispatchEvent(pointer('pointermove', 490, 300));
    await flush();
    expect(api.resizeUpdate).toHaveBeenLastCalledWith(490, 300);
    surface.dispatchEvent(pointer('pointermove', 480, 300));
    surface.dispatchEvent(pointer('pointermove', 470, 300));
    await flush();
    expect(api.resizeUpdate).toHaveBeenCalledTimes(1);
    release(); await flush();
    expect(api.resizeUpdate).toHaveBeenCalledTimes(2);
    expect(api.resizeUpdate).toHaveBeenLastCalledWith(470, 300);
  });
  it('al soltar envía la posición final y cierra la sesión', async () => {
    const { surface, api, target, release } = setup();
    await flush();
    surface.dispatchEvent(pointer('pointerup', 400, 250));
    await flush(); release(); await flush(); await flush();
    expect(api.resizeUpdate).toHaveBeenLastCalledWith(400, 250);
    expect(api.resizeEnd).toHaveBeenCalledTimes(1);
    expect(target.captured).toBe(false);
    surface.dispatchEvent(pointer('pointermove', 100, 100));
    await flush();
    expect(api.resizeUpdate).toHaveBeenCalledTimes(1);
  });
  it.each(['pointercancel', 'blur'])('cancela en %s sin enviar más posiciones', async (type) => {
    const { surface, api, target } = setup();
    await flush();
    surface.dispatchEvent(pointer(type, 0, 0));
    await flush();
    expect(target.captured).toBe(false);
    expect(api.resizeEnd).toHaveBeenCalledTimes(1);
    surface.dispatchEvent(pointer('pointermove', 100, 100));
    expect(api.resizeUpdate).not.toHaveBeenCalled();
  });
  it('si el main rechaza el inicio, libera el puntero', async () => {
    const { surface, api, target } = setup(false);
    await flush(); await flush();
    expect(target.captured).toBe(false);
    surface.dispatchEvent(pointer('pointermove', 100, 100));
    expect(api.resizeUpdate).not.toHaveBeenCalled();
  });
});

describe('rueda con la pestañita agarrada', () => {
  it('wheelScaleFactor: adelante agranda, atrás achica, proporcional y acotado', async () => {
    const { wheelScaleFactor } = await import('../electron/services/windowLayout');
    expect(wheelScaleFactor(-100)).toBeGreaterThan(1);
    expect(wheelScaleFactor(100)).toBeLessThan(1);
    expect(wheelScaleFactor(-200)).toBeGreaterThan(wheelScaleFactor(-100));
    expect(wheelScaleFactor(-100_000)).toBe(1.5);
    expect(wheelScaleFactor(0)).toBe(1);
  });
  it('scaleRectAround mantiene el cursor y el borde superior, y respeta límites', async () => {
    const { scaleRectAround } = await import('../electron/services/windowLayout');
    const r = { x: 100, y: 50, width: 800, height: 600 };
    const big = scaleRectAround(r, 1.1, 500, { width: 1920, height: 1040 });
    expect(big).toEqual({ x: 60, y: 50, width: 880, height: 660 });
    const small = scaleRectAround(r, 0.1, 500, { width: 1920, height: 1040 });
    expect(small.width).toBe(320);
    expect(small.height).toBe(200);
    const capped = scaleRectAround(r, 5, 500, { width: 1920, height: 1040 });
    expect(capped.width).toBe(1920);
    expect(capped.height).toBe(1040);
  });
  it('acumula la rueda, la envía tras la posición y solo en modo mover', async () => {
    const target = new Target();
    const surface = new EventTarget() as unknown as Window;
    const calls: string[] = [];
    const api = {
      resizeBegin: vi.fn(async () => ({ ok: true })),
      resizeUpdate: vi.fn(async (x: number) => { calls.push(`pos:${x}`); return { ok: true }; }),
      resizeEnd: vi.fn(async () => ({ ok: true })),
      dragWheel: vi.fn(async (d: number) => { calls.push(`wheel:${d}`); return { ok: true }; }),
    };
    const used = vi.fn();
    startWindowResize(api, 'move', { pointerId: 1, screenX: 0, screenY: 0 }, target, surface, undefined, used);
    await flush();
    surface.dispatchEvent(pointer('pointermove', 10, 0));
    surface.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY: -100, deltaMode: 0 }));
    surface.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY: -3, deltaMode: 1 }));
    await flush(); await flush();
    expect(calls).toEqual(['pos:10', 'wheel:-199']);
    expect(used).toHaveBeenCalled();

    const target2 = new Target();
    const surface2 = new EventTarget() as unknown as Window;
    startWindowResize(api, 'se', { pointerId: 1, screenX: 0, screenY: 0 }, target2, surface2);
    await flush();
    surface2.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY: -100, deltaMode: 0 }));
    await flush();
    expect(api.dragWheel).toHaveBeenCalledTimes(1);
  });
});
