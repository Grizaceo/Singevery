// Silencio con el audio del sistema (loopback): solo el silencio DIGITAL de un
// reproductor en pausa debe congelar la letra o contar como corte entre pistas.
//
// QUIET_MUSIC son picos reales medidos cada 50 ms sobre el monitor de
// PipeWire mientras sonaba música a volumen bajo (2026-11-24). Con el umbral
// del micrófono (0.012), esa secuencia congelaba el reloj una y otra vez y la
// letra se atrasaba 5–8 s entre reconocimientos.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOOPBACK_SILENCE_LEVEL,
  SILENCE_LEVEL,
  SyncClock,
} from '../electron/core/syncClock';
import { NULL_CALIBRATION_STORE, NULL_OFFSET_STORE } from '../electron/services/settings';
import {
  createTrackChangeState,
  DEFAULT_TRACK_CHANGE_CONFIG,
  feedTrackChangeFrame,
  trackChangeConfigFor,
  type BoundaryKind,
  type TrackChangeConfig,
} from '../src/audio/trackChange';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }));
afterEach(() => vi.restoreAllMocks());

const STEP_MS = 50;

// prettier-ignore
const QUIET_MUSIC = [
  0.0085, 0.0059, 0.0064, 0.0066, 0.0057, 0.0073, 0.0073, 0.0086, 0.0071, 0.0054, 0.0157, 0.0086,
  0.0066, 0.0041, 0.0027, 0.008, 0.0076, 0.0061, 0.0077, 0.0083, 0.0192, 0.0176, 0.0085, 0.0095,
  0.006, 0.0184, 0.0181, 0.007, 0.029, 0.0532, 0.0753, 0.1336, 0.0278, 0.0915, 0.122, 0.077,
  0.0171, 0.0326, 0.0589, 0.1064, 0.0324, 0.0093, 0.0483, 0.1506, 0.0299, 0.0111, 0.0289, 0.1318,
  0.0974, 0.1055, 0.0754, 0.075, 0.0955, 0.0521, 0.0487, 0.0501, 0.0602, 0.0817, 0.0721, 0.0572,
  0.0247, 0.0185, 0.0074, 0.005, 0.0057, 0.0104, 0.0082, 0.0096, 0.0081, 0.0081, 0.0177, 0.0099,
  0.0088, 0.0072, 0.006, 0.0179, 0.0594, 0.075, 0.0399, 0.1295, 0.1386, 0.0547, 0.0672, 0.0745,
  0.0525, 0.1121, 0.0253, 0.006, 0.0188, 0.038, 0.0551, 0.1075, 0.0969, 0.075, 0.0686, 0.1024,
  0.0354, 0.0376, 0.0279, 0.0395, 0.0566, 0.0312, 0.0096, 0.0054, 0.0099, 0.0145, 0.0117, 0.0126,
  0.0131, 0.0134, 0.0197, 0.0109, 0.0095, 0.0055, 0.0038, 0.0196, 0.0186, 0.0099, 0.0086, 0.0079,
];

/** Pasa la secuencia por el reloj y devuelve cuánto se atrasó la letra (ms). */
function lostMs(source: 'microphone' | 'system', levels: number[]): number {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const clock = new SyncClock(NULL_OFFSET_STORE, NULL_CALIBRATION_STORE);
  clock.setSilenceLevel(source);
  clock.reanchor(10_000, 0);
  let at = 0;
  for (const level of levels) {
    clock.reportAudioLevel(level, at);
    at += STEP_MS;
  }
  // Sin pausas, la posición avanza lo mismo que el reloj de pared.
  return 10_000 + at - clock.getDisplayedPosition(at);
}

describe('pausa por silencio según la fuente', () => {
  it('los umbrales: el loopback solo cuenta el silencio digital', () => {
    expect(LOOPBACK_SILENCE_LEVEL).toBeLessThan(Math.min(...QUIET_MUSIC));
    expect(SILENCE_LEVEL).toBeGreaterThan(LOOPBACK_SILENCE_LEVEL);
  });

  it('música bajita por el audio del sistema no congela la letra', () => {
    expect(lostMs('system', QUIET_MUSIC)).toBe(0);
  });

  it('con el umbral del micrófono la misma música sí la atrasaba (el bug)', () => {
    expect(lostMs('microphone', QUIET_MUSIC)).toBeGreaterThan(500);
  });

  it('un reproductor en pausa (silencio digital) sigue congelando la letra', () => {
    const levels = [...QUIET_MUSIC.slice(0, 20), ...Array(40).fill(0)];
    // 40 frames de 0 = 2 s de pausa: se congela desde que empezó el silencio.
    expect(lostMs('system', levels)).toBeGreaterThan(1_900);
  });

  it('el estado del reloj sigue la fuente que fija el StateStore', () => {
    const clock = new SyncClock(NULL_OFFSET_STORE, NULL_CALIBRATION_STORE);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    clock.setSilenceLevel('system');
    clock.reportAudioLevel(0.005, 0);
    clock.reportAudioLevel(0.005, 500);
    expect(clock.isClockPaused()).toBe(false);
    clock.setSilenceLevel('microphone');
    clock.reportAudioLevel(0.005, 600);
    clock.reportAudioLevel(0.005, 1_100);
    expect(clock.isClockPaused()).toBe(true);
  });
});

/** Pasa una secuencia de niveles por el detector de cortes. */
function boundaries(levels: number[], config: TrackChangeConfig): BoundaryKind[] {
  let state = createTrackChangeState();
  const out: BoundaryKind[] = [];
  let at = 1_000_000;
  for (const level of levels) {
    const r = feedTrackChangeFrame(state, { at, level, bands: [] }, config);
    state = r.state;
    if (r.boundary) out.push(r.boundary);
    at += STEP_MS;
  }
  return out;
}

describe('corte entre pistas según la fuente', () => {
  const system = trackChangeConfigFor('system');

  it('música bajita no emite cortes falsos con el audio del sistema', () => {
    // Tres vueltas a la secuencia: más que el periodo refractario.
    const quiet = [...QUIET_MUSIC, ...QUIET_MUSIC, ...QUIET_MUSIC];
    expect(boundaries(quiet, system)).toEqual([]);
    // Con los umbrales del micrófono la misma música sí los emitía.
    expect(boundaries(quiet, DEFAULT_TRACK_CHANGE_CONFIG).length).toBeGreaterThan(0);
  });

  it('el hueco digital entre dos canciones sigue contando como corte', () => {
    const levels = [...QUIET_MUSIC, ...Array(10).fill(0), ...QUIET_MUSIC];
    expect(boundaries(levels, system)).toEqual(['gap']);
  });

  it('el micrófono conserva sus umbrales de siempre', () => {
    expect(trackChangeConfigFor('microphone')).toBe(DEFAULT_TRACK_CHANGE_CONFIG);
  });
});
