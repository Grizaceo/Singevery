// Minimizar a la pastilla tras un rato sin letra sonando, y reabrir solo
// cuando la música vuelve (idleCollapse.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTO_GHOST_KEY,
  AutoGhostTimer,
  readAutoGhostPrefs,
} from '../src/autoGhost';
import {
  IDLE_REOPEN_SUSTAIN_MS,
  idleCollapseEligible,
  idleReopenStep,
  nearestIdleCollapseOption,
} from '../src/idleCollapse';

const base = {
  collapsed: false,
  tangible: false,
  settingsOpen: false,
  welcomeOpen: false,
  manualSearchOpen: false,
  lyricsPlaying: false,
};

describe('elegibilidad para minimizar por inactividad', () => {
  it('corre con el widget abierto y sin letra sonando', () => {
    expect(idleCollapseEligible(base)).toBe(true);
  });

  it('se detiene si hay letra sonando, paneles abiertos, modo tangible o ya es pastilla', () => {
    expect(idleCollapseEligible({ ...base, lyricsPlaying: true })).toBe(false);
    expect(idleCollapseEligible({ ...base, settingsOpen: true })).toBe(false);
    expect(idleCollapseEligible({ ...base, welcomeOpen: true })).toBe(false);
    expect(idleCollapseEligible({ ...base, manualSearchOpen: true })).toBe(false);
    expect(idleCollapseEligible({ ...base, tangible: true })).toBe(false);
    expect(idleCollapseEligible({ ...base, collapsed: true })).toBe(false);
  });
});

describe('temporizador de minimizado (AutoGhostTimer reutilizado)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('dispara tras N minutos sin letra; la música o el usuario reinician la cuenta', () => {
    const onFire = vi.fn();
    const timer = new AutoGhostTimer(onFire);
    const idleMs = 5 * 60_000;
    timer.update({ enabled: true, idleMs, eligible: idleCollapseEligible(base) });

    vi.advanceTimersByTime(4 * 60_000);
    timer.activity(); // el usuario tocó el HUD
    vi.advanceTimersByTime(4 * 60_000);
    expect(onFire).not.toHaveBeenCalled();

    // Vuelve a sonar letra: la cuenta se desarma…
    timer.update({ enabled: true, idleMs, eligible: idleCollapseEligible({ ...base, lyricsPlaying: true }) });
    vi.advanceTimersByTime(10 * 60_000);
    expect(onFire).not.toHaveBeenCalled();

    // …y al terminar, empieza de cero.
    timer.update({ enabled: true, idleMs, eligible: idleCollapseEligible(base) });
    vi.advanceTimersByTime(idleMs - 1);
    expect(onFire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFire).toHaveBeenCalledTimes(1);
  });
});

describe('reapertura tras minimizar por inactividad', () => {
  const s = {
    collapsed: true,
    idleCollapsed: true,
    lyricsPlaying: true,
    openOnRecognize: true,
    now: 1_000,
  };

  it('reabre cuando la letra lleva sonando el tiempo de sostén', () => {
    let step = idleReopenStep({ playingSince: null }, s);
    expect(step.reopen).toBe(false);
    step = idleReopenStep(step.state, { ...s, now: 1_000 + IDLE_REOPEN_SUSTAIN_MS - 1 });
    expect(step.reopen).toBe(false);
    step = idleReopenStep(step.state, { ...s, now: 1_000 + IDLE_REOPEN_SUSTAIN_MS });
    expect(step.reopen).toBe(true);
  });

  it('un sonido suelto (reloj reanudado un instante) no reabre', () => {
    let step = idleReopenStep({ playingSince: null }, s);
    step = idleReopenStep(step.state, { ...s, lyricsPlaying: false, now: 3_000 });
    expect(step.state.playingSince).toBeNull();
    step = idleReopenStep(step.state, { ...s, now: 4_000 });
    step = idleReopenStep(step.state, { ...s, now: 4_000 + IDLE_REOPEN_SUSTAIN_MS - 1 });
    expect(step.reopen).toBe(false);
  });

  it('respeta un minimizado manual y la opción de no abrirse solo', () => {
    const later = { now: 1_000 + 60_000 };
    expect(idleReopenStep({ playingSince: 1_000 }, { ...s, ...later, idleCollapsed: false }).reopen).toBe(false);
    expect(idleReopenStep({ playingSince: 1_000 }, { ...s, ...later, openOnRecognize: false }).reopen).toBe(false);
    expect(idleReopenStep({ playingSince: 1_000 }, { ...s, ...later, collapsed: false }).reopen).toBe(false);
  });
});

describe('preferencias de minimizado', () => {
  const store = new Map<string, string>();
  const original = (globalThis as { localStorage?: Storage }).localStorage;
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });
  afterEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = original;
  });

  it('viene activado a los 5 minutos', () => {
    expect(readAutoGhostPrefs()).toMatchObject({ collapseWhenIdle: true, collapseIdleMinutes: 5 });
  });

  it('ajusta minutos guardados a la opción válida más cercana', () => {
    expect(nearestIdleCollapseOption(7)).toBe(5);
    expect(nearestIdleCollapseOption(60)).toBe(20);
    store.set(AUTO_GHOST_KEY, JSON.stringify({ collapseWhenIdle: false, collapseIdleMinutes: 9 }));
    expect(readAutoGhostPrefs()).toMatchObject({ collapseWhenIdle: false, collapseIdleMinutes: 10 });
  });
});
