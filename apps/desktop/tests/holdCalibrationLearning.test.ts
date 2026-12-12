// Calibración aprendida de correcciones manuales: si en dos canciones seguidas
// el usuario adelanta la letra y el reconocedor mide el mismo sesgo, se pasa
// a la calibración global para que las siguientes ya empiecen sincronizadas.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: class {},
  app: { getPath: () => '/tmp' },
}));

import { StateStore } from '../electron/core/stateStore';
import { agreedCalibrationDelta, holdBiasFromErrors } from '../electron/core/syncTiming';
import type { LyricsService } from '../electron/services/lyrics/lyricsService';
import type { TimedLyrics, TrackMatch } from '../src/types';

describe('holdBiasFromErrors', () => {
  it('sesgo consistente (caso real Windows + Shazam) → ajuste opuesto a la mediana', () => {
    expect(holdBiasFromErrors([-2721, -2755, -2729, -2720])).toBe(2725);
  });
  it('ignora pocas muestras, muestras dispersas y sesgos pequeños o enormes', () => {
    expect(holdBiasFromErrors([-2700])).toBeNull();
    expect(holdBiasFromErrors([-2700, -500])).toBeNull();
    expect(holdBiasFromErrors([-200, -250])).toBeNull();
    expect(holdBiasFromErrors([-30_000, -30_200])).toBeNull();
  });
});

describe('agreedCalibrationDelta', () => {
  it('dos canciones con el mismo sesgo → promedio', () => {
    expect(agreedCalibrationDelta(2725, 2430)).toBe(2578);
  });
  it('sin canción previa, signos opuestos o muy distintos → null', () => {
    expect(agreedCalibrationDelta(null, 2700)).toBeNull();
    expect(agreedCalibrationDelta(-2700, 2700)).toBeNull();
    expect(agreedCalibrationDelta(500, 4000)).toBeNull();
  });
});

const lyricsFor = (): TimedLyrics => ({
  lines: [
    { start_ms: 0, text: 'uno' },
    { start_ms: 30_000, text: 'dos' },
    { start_ms: 60_000, text: 'tres' },
  ],
  source: 'lrclib',
  synced: true,
});

function matchAt(pos: number, at: number, title: string): TrackMatch {
  return {
    track: { provider: 'shazam', provider_track_id: title, title, artist: 'Artist' },
    confidence: 1,
    position_ms: pos,
    matched_at: at,
  };
}

describe('StateStore — aprende la calibración de las correcciones manuales', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Una canción: el usuario adelanta una línea y el reconocedor mide `biasMs` por detrás. */
  async function songWithManualJump(state: StateStore, title: string, t0: number, biasMs: number) {
    vi.setSystemTime(t0);
    await state.loadLyricsByMetadata(title, 'Artist', 25_000, t0);
    expect(state.seekToLine(1)).toBe(true);
    for (const dt of [5_000, 10_000, 15_000]) {
      const at = t0 + dt;
      vi.setSystemTime(at);
      const shown = state.getDisplayedPosition(at);
      await state.applyMatch(matchAt(Math.round(shown - biasMs), at, title));
    }
  }

  it('confirma con la segunda canción y no mueve la letra en curso', async () => {
    const lyricsService = { getLyrics: vi.fn(async () => lyricsFor()) } as unknown as LyricsService;
    const state = new StateStore(null, undefined, lyricsService);
    const before = state.getCalibrationOffsetMs();

    await songWithManualJump(state, 'Song A', 0, 2_700);
    await songWithManualJump(state, 'Song B', 100_000, 2_500);
    // La primera sola no basta: falta confirmación.
    expect(state.getCalibrationOffsetMs()).toBe(before);

    // Al cambiar a la tercera se cierra el hold de B → se aprende.
    vi.setSystemTime(200_000);
    await state.loadLyricsByMetadata('Song C', 'Artist', 0, 200_000);
    const learned = state.getCalibrationOffsetMs() - before;
    expect(learned).toBeGreaterThan(2_300);
    expect(learned).toBeLessThan(2_900);
  });

  it('"Sincronizar" no enseña nada (el usuario devolvió el mando al reconocedor)', async () => {
    const lyricsService = { getLyrics: vi.fn(async () => lyricsFor()) } as unknown as LyricsService;
    const state = new StateStore(null, undefined, lyricsService);
    const before = state.getCalibrationOffsetMs();
    await songWithManualJump(state, 'Song A', 0, 2_700);
    state.resumeAutoSync(16_000);
    await songWithManualJump(state, 'Song B', 100_000, 2_700);
    state.resumeAutoSync(116_000);
    vi.setSystemTime(200_000);
    await state.loadLyricsByMetadata('Song C', 'Artist', 0, 200_000);
    expect(state.getCalibrationOffsetMs()).toBe(before);
  });
});
