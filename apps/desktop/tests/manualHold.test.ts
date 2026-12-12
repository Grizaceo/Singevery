// Hold manual de sincronía: cuando el usuario mueve la letra a mano
// (seekToLine ◀/▶ o nudgePosition por rueda), ninguna fuente automática
// (reconocimiento, SMTC/MPRIS, energía) puede re-anclar ni corregir hasta
// que pulse "Sincronizar" (resumeAutoSync) o cambie de pista/letra.
// Excepción: si lo que salta es la CANCIÓN (seek/rebobinado en el
// reproductor, confirmado como cualquier seek), el hold se libera solo.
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
    { start_ms: 60_000, text: 'dos' },
  ],
  source: 'lrclib',
  synced: true,
};

function makeState(lyrics: TimedLyrics | null = LYRICS) {
  const getLyrics = vi.fn(async () => lyrics);
  const lyricsService = { getLyrics } as unknown as LyricsService;
  return { state: new StateStore(null, undefined, lyricsService), getLyrics };
}

/** Match de reconocimiento de la pista cargada, con timecode en `pos`. */
function matchAt(pos: number, at: number, title = 'Known Song', artist = 'Artist'): TrackMatch {
  return {
    track: { provider: 'shazam', provider_track_id: 's', title, artist },
    confidence: 1,
    position_ms: pos,
    matched_at: at,
  };
}

describe('StateStore — hold manual de sincronía', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('tras seekToLine, anclas de reconocimiento discrepantes no mueven la letra', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { state } = makeState();
    await state.loadLyricsByMetadata('Known Song', 'Artist', 10_000, 0);

    expect(state.seekToLine(1)).toBe(true); // salta a la línea de 60 s
    expect(state.getDisplayedPosition(0)).toBe(60_000);
    expect(state.getDiagnostics().sync.manualHold).toBe(true);
    expect(state.getDiagnostics().sync.holdReason).toBe('seekLine');

    // 3 anclas que dicen que la canción sigue donde iba antes del ajuste
    // (10 s + lo transcurrido): ~50 s de error, sin hold serían snap duro.
    // La canción no se movió, así que la letra elegida no se inmuta.
    for (const at of [1_000, 2_000, 3_000]) {
      vi.setSystemTime(at);
      await state.applyMatch(matchAt(10_000 + at, at));
    }
    expect(state.getDisplayedPosition(3_000)).toBeCloseTo(63_000, -2);
    expect(state.getDiagnostics().sync.manualHold).toBe(true);

    const logs = log.mock.calls.flat().join('\n');
    expect(logs).toContain('[manual] hold activado (seekLine)');
    expect(logs).toContain('[sync] hold: error=');
  });

  it('tras nudgePosition, posiciones externas discrepantes no mueven la letra', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Known Song', 'Artist', 10_000, 0);

    state.nudgePosition(20_000); // selección manual: ~30 s
    expect(state.getDisplayedPosition(0)).toBe(30_000);
    expect(state.getDiagnostics().sync.holdReason).toBe('nudge');

    // El reproductor del SO insiste en otra posición: queda como sugerencia.
    state.applyExternalPosition(5_000, true, 1_000);
    state.applyExternalPosition(6_000, true, 2_000);
    expect(state.getDisplayedPosition(2_000)).toBeCloseTo(32_000, -2);
    expect(state.getDiagnostics().sync.manualHold).toBe(true);
  });

  it('resumeAutoSync aplica la última sugerencia proyectada (snap) y pide resync', async () => {
    const { state } = makeState();
    const resync = vi.fn();
    state.setResyncRequester(resync);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 10_000, 0);
    state.nudgePosition(20_000); // selección manual: ~30 s en t=0

    // La fuente externa cree que la canción va por 90 s.
    state.applyExternalPosition(90_000, true, 1_000);
    vi.setSystemTime(3_000);
    state.resumeAutoSync(3_000);

    // Sugerencia proyectada al ahora: 90 s + 2 s = 92 s → snap (>4 s de error).
    expect(state.getDisplayedPosition(3_000)).toBeCloseTo(92_000, -2);
    expect(resync).toHaveBeenCalledTimes(1);
    expect(state.getDiagnostics().sync.manualHold).toBe(false);
  });

  it('un cambio de pista libera el hold y el auto vuelve a mandar', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Known Song', 'Artist', 10_000, 0);
    state.seekToLine(1);
    expect(state.getDiagnostics().sync.manualHold).toBe(true);

    await state.loadLyricsByMetadata('Otra Cancion', 'Otro Artista', 5_000, 1_000);
    expect(state.getDiagnostics().sync.manualHold).toBe(false);

    // Y un ancla discrepante de la pista nueva sí reconcilia la posición
    // (el snap se confirma con la segunda lectura, igual que siempre).
    vi.setSystemTime(2_000);
    await state.applyMatch(matchAt(1_000, 2_000, 'Otra Cancion', 'Otro Artista'));
    vi.setSystemTime(3_000);
    await state.applyMatch(matchAt(1_000, 3_000, 'Otra Cancion', 'Otro Artista'));
    expect(state.getDisplayedPosition(3_000)).toBeCloseTo(1_000, -2);
  });

  it('pausa y reanudación durante el hold no cambian la línea', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Known Song', 'Artist', 10_000, 0);
    state.nudgePosition(20_000); // selección manual: ~30 s

    // El SO pausa → el reloj se congela donde estaba (no salta a los 80 s).
    state.setPlaybackState(false, 1_000);
    vi.setSystemTime(11_000);
    expect(state.isClockPaused()).toBe(true);
    expect(state.getDisplayedPosition(11_000)).toBeCloseTo(31_000, -2);

    // Ni siquiera una posición externa en pausa mueve la letra.
    state.applyExternalPosition(80_000, false, 11_000);
    expect(state.getDisplayedPosition(11_000)).toBeCloseTo(31_000, -2);

    // Al volver a sonar, el reloj reanuda desde donde quedó congelado.
    state.applyExternalPosition(80_000, true, 12_000);
    vi.setSystemTime(13_000);
    expect(state.getDisplayedPosition(13_000)).toBeCloseTo(32_000, -2);
    expect(state.getDiagnostics().sync.manualHold).toBe(true);
  });

  it('el RenderModel expone sync_hold, sync_hold_drift_ms y lyrics_synced', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Known Song', 'Artist', 10_000, 0);
    state.seekToLine(1); // hold en la línea de 60 s
    state.applyExternalPosition(90_000, true, 0); // sugerencia: va por 90 s

    state.start(50);
    vi.setSystemTime(1_000);
    vi.advanceTimersByTime(60); // un par de ticks → emite el modelo
    state.stop();

    const model = state.getLastModel();
    expect(model?.sync_hold).toBe(true);
    // Sugerencia proyectada (91 s) − mostrada (61 s) = 30 s de deriva.
    expect(model?.sync_hold_drift_ms).toBe(30_000);
    expect(model?.lyrics_synced).toBe(true);
  });

  it('lyrics_synced es false cuando la letra cargada es plana', async () => {
    const plain: TimedLyrics = {
      lines: [{ start_ms: 0, text: 'letra plana' }],
      source: 'test',
      synced: false,
    };
    const { state } = makeState(plain);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 0, 0);

    state.start(50);
    vi.advanceTimersByTime(60);
    state.stop();

    expect(state.getLastModel()?.lyrics_synced).toBe(false);
  });

  it('adjustSyncOffset NO activa el hold (es calibración, no selección)', async () => {
    const { state } = makeState();
    await state.loadLyricsByMetadata('Known Song', 'Artist', 10_000, 0);

    state.adjustSyncOffset(500);
    expect(state.getDiagnostics().sync.manualHold).toBe(false);

    // El auto sigue mandando: un ancla discrepante sí reconcilia la posición
    // (el snap se confirma con la segunda lectura, igual que siempre).
    vi.setSystemTime(1_000);
    await state.applyMatch(matchAt(1_000, 1_000));
    vi.setSystemTime(2_000);
    await state.applyMatch(matchAt(1_000, 2_000));
    expect(state.getDisplayedPosition(2_000)).toBeLessThan(10_000);
  });
  // ---- El hold cede ante un seek de la CANCIÓN ------------------------------

  /** Letra con una línea cada 10 s durante 200 s (para seekToLine realista). */
  const LONG: TimedLyrics = {
    lines: Array.from({ length: 20 }, (_, i) => ({ start_ms: i * 10_000, text: `l${i}` })),
    source: 'lrclib',
    synced: true,
  };

  it('rebobinar en el reproductor tras ◀/▶ libera el hold y la letra vuelve (caso real)', async () => {
    // Log real (Where Our Blue Is, 2026-11-26): seek-line 158,9 s → 160,9 s,
    // ancla coherente (error ≈ −2 s, "no se aplica"), rebobinado a ~8 s y dos
    // anclas de −169 s también ignoradas por el hold: la letra quedó en el
    // final hasta que el usuario marcó la canción como incorrecta.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const resync = vi.fn();
    const { state } = makeState(LONG);
    state.setResyncRequester(resync);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 158_900, 0);

    expect(state.seekToLine(1)).toBe(true); // 158,9 s → 160 s
    expect(state.getDisplayedPosition(0)).toBe(160_000);

    // La canción sigue donde iba: el ajuste manual manda.
    vi.setSystemTime(7_000);
    await state.applyMatch(matchAt(165_900, 7_000));
    expect(state.getDiagnostics().sync.manualHold).toBe(true);
    expect(state.getDisplayedPosition(7_000)).toBeCloseTo(167_000, -2);

    // En t=10 s el usuario rebobina a 5 s. Tres anclas coherentes (salto
    // >20 s: sospechoso, exige 3) confirman el seek.
    for (const at of [25_000, 31_000, 37_000]) {
      vi.setSystemTime(at);
      await state.applyMatch(matchAt(5_000 + (at - 10_000), at));
    }
    expect(state.getDiagnostics().sync.manualHold).toBe(false);
    expect(state.getDisplayedPosition(37_000)).toBeCloseTo(32_000, -2);
    // Pidió re-identificar al ver el salto, para confirmarlo antes.
    expect(resync).toHaveBeenCalled();

    const logs = log.mock.calls.flat().join('\n');
    expect(logs).toContain('[sync] hold: posible seek en el reproductor');
    // Con la letra ya terminada (fixture LONG), el rebobinado cae en la regla
    // de repetición del PR (re-ancla sin cuarentena). Cualquiera de las dos
    // vías libera el hold: lo que importa es que la letra vuelva.
    expect(logs).toMatch(/\[manual\] hold liberado \((seek en el reproductor|repetición)\)/);
  });

  it('un ancla aislada que salta durante el hold no lo libera', async () => {
    const { state } = makeState(LONG);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 100_000, 0);
    state.seekToLine(1); // 100 s → 110 s
    expect(state.getDisplayedPosition(0)).toBe(110_000);

    // Un ancla dice 40 s (estribillo confundido); las siguientes vuelven a la
    // línea de tiempo real (100 s + lo transcurrido).
    vi.setSystemTime(5_000);
    await state.applyMatch(matchAt(40_000, 5_000));
    vi.setSystemTime(11_000);
    await state.applyMatch(matchAt(111_000, 11_000));
    vi.setSystemTime(17_000);
    await state.applyMatch(matchAt(117_000, 17_000));

    expect(state.getDiagnostics().sync.manualHold).toBe(true);
    expect(state.getDisplayedPosition(17_000)).toBeCloseTo(127_000, -2);
  });

  it('varios ajustes manuales se acumulan: no se confunden con un seek', async () => {
    const { state } = makeState(LONG);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 50_000, 0);
    state.nudgePosition(5_000);
    state.nudgePosition(5_000);
    state.nudgePosition(5_000); // 50 s → 65 s, en tres pasos
    expect(state.getDisplayedPosition(0)).toBe(65_000);

    // El reconocimiento sigue en la línea de tiempo de antes de los ajustes:
    // error −15 s, que es justo lo que movió el usuario. No es un seek.
    for (const at of [6_000, 12_000, 18_000]) {
      vi.setSystemTime(at);
      await state.applyMatch(matchAt(50_000 + at, at));
    }
    expect(state.getDiagnostics().sync.manualHold).toBe(true);
    expect(state.getDisplayedPosition(18_000)).toBeCloseTo(83_000, -2);
  });

  it('un seek del reproductor por MPRIS durante el hold lo libera', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { state } = makeState(LONG);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 150_000, 0);
    state.nudgePosition(3_000); // 150 s → 153 s

    // MPRIS cada 1 s en la línea de tiempo real: el hold se mantiene.
    for (let at = 1_000; at <= 4_000; at += 1_000) {
      state.applyExternalPosition(150_000 + at, true, at, 'mpris:spotify');
    }
    expect(state.getDiagnostics().sync.manualHold).toBe(true);
    expect(state.getDisplayedPosition(4_000)).toBeCloseTo(157_000, -2);

    // Rebobina a 0: cuarentena de retroceso (2 muestras más) y se aplica.
    for (let at = 5_000; at <= 7_000; at += 1_000) {
      state.applyExternalPosition(at - 5_000, true, at, 'mpris:spotify');
    }
    expect(state.getDiagnostics().sync.manualHold).toBe(false);
    expect(state.getDisplayedPosition(7_000)).toBeCloseTo(2_000, -2);
    expect(log.mock.calls.flat().join('\n')).toContain(
      '[manual] hold liberado (seek en el reproductor)',
    );
  });

  it('pausar y reanudar en el reproductor durante el hold no lo libera', async () => {
    const { state } = makeState(LONG);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 150_000, 0);
    state.nudgePosition(3_000); // 150 s → 153 s
    for (let at = 1_000; at <= 3_000; at += 1_000) {
      state.applyExternalPosition(150_000 + at, true, at, 'mpris:spotify');
    }

    // Pausa de 20 s en 153 s: MPRIS sigue mandando la posición quieta.
    for (let at = 4_000; at <= 24_000; at += 1_000) {
      state.applyExternalPosition(153_000, false, at, 'mpris:spotify');
    }
    expect(state.isClockPaused()).toBe(true);

    // Reanuda: antes la base se proyectaba 20 s de más y esto parecía un
    // retroceso (en hold, un seek que lo liberaba).
    for (let at = 25_000; at <= 28_000; at += 1_000) {
      state.applyExternalPosition(153_000 + (at - 24_500), true, at, 'mpris:spotify');
    }
    expect(state.getDiagnostics().sync.manualHold).toBe(true);
  });

  it('un seek con el reproductor en pausa se detecta al reanudar y libera el hold', async () => {
    const { state } = makeState(LONG);
    await state.loadLyricsByMetadata('Known Song', 'Artist', 150_000, 0);
    state.nudgePosition(3_000); // 150 s → 153 s
    for (let at = 1_000; at <= 3_000; at += 1_000) {
      state.applyExternalPosition(150_000 + at, true, at, 'mpris:spotify');
    }
    // Pausa en 153 s y, en pausa, rebobina a 0.
    state.applyExternalPosition(153_000, false, 4_000, 'mpris:spotify');
    for (let at = 5_000; at <= 10_000; at += 1_000) {
      state.applyExternalPosition(0, false, at, 'mpris:spotify');
    }
    // Reanuda desde 0.
    for (let at = 11_000; at <= 14_000; at += 1_000) {
      state.applyExternalPosition(at - 10_500, true, at, 'mpris:spotify');
    }
    expect(state.getDiagnostics().sync.manualHold).toBe(false);
    expect(state.getDisplayedPosition(14_000)).toBeCloseTo(3_500, -2);
  });
});
