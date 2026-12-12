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

  it('repetir la misma canción con la letra terminada re-ancla al inicio con un solo match', async () => {
    const { state, getLyrics } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 240_000, 0);
    vi.setSystemTime(10_000); // ~250 s: la letra ya terminó
    expect(await state.applyMatch(match('Old Song', 10_000))).toBe(false); // misma pista: no recarga
    expect(getLyrics).toHaveBeenCalledTimes(1);
    expect(state.getDisplayedPosition(10_000)).toBeLessThan(20_000);
  });

  it('la repetición suelta el modo manual', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 180_000, 0);
    expect(state.seekToLine(1)).toBe(true); // salta a 200 s, hold manual
    vi.setSystemTime(40_000); // ~240 s
    await state.applyMatch(match('Old Song', 40_000));
    expect(state.getDiagnostics().sync.manualHold).toBe(false);
    expect(state.getDisplayedPosition(40_000)).toBeLessThan(20_000);
  });

  it('a mitad de canción, un retroceso grande sigue en cuarentena', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 150_000, 0);
    vi.setSystemTime(1_000);
    await state.applyMatch(match('Old Song', 1_000));
    expect(state.getDisplayedPosition(1_000)).toBeGreaterThan(140_000);
  });

  it('un silencio corto a mitad de canción no se salta la histéresis', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 50_000, 0);
    state.noteAudioBoundary('gap', 0, 900); // bache de 0,9 s: pausa musical
    expect(await state.applyMatch(match('New Song', 0))).toBe(false);
  });

  it('un silencio largo a mitad de canción sí confirma el cambio a la primera', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 50_000, 0);
    state.noteAudioBoundary('gap', 0, 2_000);
    expect(await state.applyMatch(match('New Song', 0))).toBe(true);
  });

  it('un silencio corto con la canción por terminar sí confirma el cambio', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Old Song', 'Artist', 200_500, 0);
    state.noteAudioBoundary('gap', 0, 400);
    expect(await state.applyMatch(match('New Song', 0))).toBe(true);
  });
});
