// Fin de canción: con la letra ya terminada, el primer match de otra canción
// cambia sin histéresis (caso real: Shazam en 429 ~40 s tras el corte entre
// pistas; el corte caducó y la letra anterior quedó pegada).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: class {},
  app: { getPath: () => '/tmp' },
}));

import { StateStore } from '../electron/core/stateStore';
import type { LyricsService } from '../electron/services/lyrics/lyricsService';
import type { TimedLyrics, TrackMatch } from '../src/types';

const LYRICS: TimedLyrics = {
  lines: [
    { start_ms: 0, text: 'uno' },
    { start_ms: 100_000, text: 'dos' },
    { start_ms: 200_000, text: 'última' },
  ],
  source: 'lrclib',
  synced: true,
};

function makeState() {
  const getLyrics = vi.fn(async () => LYRICS);
  const lyricsService = {
    getLyrics,
    describeCachedTrack: () => null,
    getProviderNames: () => ['lrclib'],
  } as unknown as LyricsService;
  return { state: new StateStore(null, undefined, lyricsService), getLyrics };
}

const match = (title: string, at: number, durationMs?: number): TrackMatch => ({
  track: { provider: 'shazam', provider_track_id: title, title, artist: 'Artist', duration_ms: durationMs },
  confidence: 1,
  position_ms: 10_000,
  matched_at: at,
});

describe('StateStore — cambio inmediato con la canción terminada', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('a mitad de canción, un match distinto sigue necesitando dos ciclos', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 50_000, 0);
    vi.setSystemTime(10_000);
    expect(state.isChangeSuspected()).toBe(false);
    expect(await state.applyMatch(match('New Song', 10_000))).toBe(false);
  });

  it('pasada la última línea, el primer match de otra canción cambia ya', async () => {
    const { state, getLyrics } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 190_000, 0);
    vi.setSystemTime(20_000); // posición ~210 s: 10 s después de la última línea
    expect(state.isChangeSuspected()).toBe(true);
    expect(await state.applyMatch(match('New Song', 20_000))).toBe(true);
    expect(getLyrics).toHaveBeenCalledTimes(2);
    const logs = (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join('\n');
    expect(logs).toContain('motivo=fin-de-canción');
  });

  it('con duración conocida: no corta antes de la última línea aunque queden <15 s', async () => {
    const { state } = makeState();
    // La pista dura 205 s; a los 195 s todavía no empezó la última línea (200 s).
    await state.loadLyricsByMetadata('Old Song', 'Artist', 195_000, 0, null, 205_000);
    vi.setSystemTime(0);
    expect(await state.applyMatch(match('New Song', 0))).toBe(false);
    // A los 201 s ya empezó la última y faltan <15 s: cambia.
    vi.setSystemTime(6_000);
    expect(await state.applyMatch(match('Other Song', 6_000))).toBe(true);
  });
});
