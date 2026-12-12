import type { TrackMatch } from '../../src/types';

export type RecognitionPhase = 'LISTENING' | 'IDENTIFYING' | null;

/** Compensa latencia de grabación + identificación (ms). Valor por defecto de
 *  la calibración global; el ajuste persistido vive en settings.ts. */
export const SYNC_OFFSET_MS = 300;

/**
 * Qué fracción de `sample_offset_ms` se descuenta al anclar un match.
 *
 * La huella enviada a Shazam cubre la ventana [0, samplems] de la grabación, y
 * su `offset` está referido a ALGÚN punto de esa ventana — la API no documenta
 * cuál. Medido contra el comportamiento observado:
 *   - descontando 0 (comportamiento original), la letra se estabilizaba
 *     ADELANTADA → el punto no es el inicio de la ventana;
 *   - descontando la ventana completa, queda ATRASADA → tampoco es el final.
 * Con el punto real acotado entre ambos extremos, el punto medio es la
 * estimación que minimiza el error máximo. El residuo que quede lo absorbe la
 * calibración global (manual o aprendida), que es constante por equipo.
 */
export const SAMPLE_ANCHOR_FRACTION = 0.5;

/**
 * Ancla el timecode del reconocedor al instante del match.
 *
 * La cuenta correcta necesita saber a QUÉ INSTANTE de la grabación se refiere
 * `position_ms` (`sample_offset_ms`). Antes se asumía siempre el inicio de la
 * grabación y se sumaba el elapsed completo:
 *
 *     positionMs = position_ms + (matched_at − recordStartedAt) + calibración
 *
 * Con AudD eso es correcto (`timecode` apunta al inicio del archivo), pero
 * Shazam —el proveedor por defecto— devuelve un offset referido al FINAL de la
 * ventana de audio que cubre la huella (`samplems`, varios segundos dentro del
 * chunk de 6s). Se contaba ese tramo dos veces → cada corrección medía la
 * posición con un sesgo constante HACIA ADELANTE, y como el lazo de corrección
 * empuja la letra hacia lo medido, terminaba estabilizándose adelantada.
 *
 * Ahora se retrocede primero a la posición en `recordStartedAt` y desde ahí se
 * proyecta. `syncOffsetMs` es la calibración global de latencia (por defecto
 * SYNC_OFFSET_MS); se recibe por parámetro para que el StateStore use el valor
 * persistido (P2.8). Función pura.
 */
export function adjustMatchPosition(
  match: TrackMatch,
  recordStartedAt: number,
  syncOffsetMs: number = SYNC_OFFSET_MS,
): { positionMs: number; anchorAt: number } {
  const anchorAt = match.matched_at;
  const elapsed = Math.max(0, anchorAt - recordStartedAt);
  // Posición de la canción en el instante en que empezó la grabación. El
  // offset no puede superar el tiempo transcurrido (no se puede haber grabado
  // más audio del que pasó): acota valores absurdos del proveedor.
  const sampleOffset =
    Math.min(Math.max(0, match.sample_offset_ms ?? 0), elapsed) * SAMPLE_ANCHOR_FRACTION;
  const positionAtRecordStart = Math.max(0, match.position_ms - sampleOffset);
  return {
    positionMs: positionAtRecordStart + elapsed + syncOffsetMs,
    anchorAt,
  };
}

// ============================================================================
// Calibración aprendida de las correcciones manuales.
//
// Cuando el usuario mueve la letra a mano (◀/▶ o rueda) queda en hold y el
// reconocedor sigue midiendo: cada ancla da error = medido − mostrado, y como
// "mostrado" es lo que el usuario eligió, ese error es exactamente el sesgo
// del anclaje en su equipo. Caso real (Windows + Shazam): en todas las
// canciones el usuario adelantaba una línea y luego cada ancla medía
// −2,4…−2,7 s. Si dos canciones seguidas coinciden, el sesgo es del equipo
// (no de una letra mal sincronizada) y se pasa a la calibración global.
// ============================================================================

/** Mínimo de anclas en hold dentro de una misma canción para que cuente. */
export const HOLD_LEARN_MIN_SAMPLES = 2;
/** Dispersión máxima (máx − mín) de esas anclas: si varían más, es ruido. */
export const HOLD_LEARN_MAX_SPREAD_MS = 1_000;
/** Sesgos menores no valen la pena (los absorbe la corrección normal). */
export const HOLD_LEARN_MIN_ABS_MS = 400;
/** Sesgos mayores no son latencia: probablemente otra canción o un seek. */
export const HOLD_LEARN_MAX_ABS_MS = 8_000;
/** Dos canciones coinciden si sus sesgos difieren menos que esto. */
export const HOLD_LEARN_AGREE_MS = 1_500;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Sesgo de una canción a partir de los errores (medido − mostrado) vistos en
 * hold. Devuelve el ajuste de calibración que lo anula (−mediana) o null si
 * las muestras no son suficientes o consistentes. Pura.
 */
export function holdBiasFromErrors(errors: number[]): number | null {
  const finite = errors.filter((e) => Number.isFinite(e));
  if (finite.length < HOLD_LEARN_MIN_SAMPLES) return null;
  if (Math.max(...finite) - Math.min(...finite) > HOLD_LEARN_MAX_SPREAD_MS) return null;
  const m = median(finite);
  if (Math.abs(m) < HOLD_LEARN_MIN_ABS_MS || Math.abs(m) > HOLD_LEARN_MAX_ABS_MS) return null;
  return Math.round(-m);
}

/**
 * ¿Dos sesgos de canciones distintas coinciden? Devuelve el ajuste a aplicar
 * (su promedio) o null. Mismo signo y diferencia acotada. Pura.
 */
export function agreedCalibrationDelta(previous: number | null, current: number): number | null {
  if (previous == null) return null;
  if (Math.sign(previous) !== Math.sign(current)) return null;
  if (Math.abs(previous - current) > HOLD_LEARN_AGREE_MS) return null;
  return Math.round((previous + current) / 2);
}

/** Proyecta la posición anclada al momento actual (p. ej. tras fetch de letra). */
export function projectAnchoredPosition(
  positionMs: number,
  anchoredAt: number,
  at = Date.now(),
): { positionMs: number; anchorAt: number } {
  return {
    positionMs: positionMs + Math.max(0, at - anchoredAt),
    anchorAt: at,
  };
}

// ============================================================================
// Corrección de deriva (drift) — re-sincronización continua.
//
// Tras el primer match, la posición avanza por reloj de pared y se va
// desviando de la realidad (error del timecode de AudD, etc). Cada nueva
// identificación produce un `error` entre lo que AudD estima "ahora" y lo
// que mostramos "ahora". En vez de saltar, absorbemos una fracción del error
// de forma suave (rampa), salvo que el error sea enorme (seek/cambio brusco),
// en cuyo caso saltamos. Si es minúsculo, lo ignoramos para no temblar.
// ============================================================================

/** Errores por debajo de esto se ignoran (evita jitter por ruido de AudD). */
export const DRIFT_DEADBAND_MS = 150;
/** Errores por encima de esto se tratan como seek/salto → corrección dura. */
export const DRIFT_SNAP_MS = 4000;
/** Fracción del error que se absorbe en cada corrección suave (low-pass). */
export const DRIFT_GAIN = 0.6;
/** Duración de la rampa con la que se aplica una corrección suave. */
export const CORRECTION_RAMP_MS = 1200;

export interface DriftDecision {
  action: 'ignore' | 'correct' | 'snap';
  /** ms a aplicar: para 'correct' es error*gain (rampa); para 'snap' es el error completo. */
  correctionMs: number;
  errorMs: number;
}

/**
 * Decide cómo reconciliar la posición estimada por un nuevo match con la
 * posición que se está mostrando ahora mismo. Función pura (testeable).
 *
 * @param estimatedNowMs posición real estimada por el match, proyectada a "ahora".
 * @param currentNowMs   posición que el widget está mostrando "ahora".
 */
export function computeDrift(estimatedNowMs: number, currentNowMs: number): DriftDecision {
  const errorMs = estimatedNowMs - currentNowMs;
  const abs = Math.abs(errorMs);
  if (abs < DRIFT_DEADBAND_MS) return { action: 'ignore', correctionMs: 0, errorMs };
  if (abs > DRIFT_SNAP_MS) return { action: 'snap', correctionMs: errorMs, errorMs };
  return { action: 'correct', correctionMs: errorMs * DRIFT_GAIN, errorMs };
}

/**
 * Valor de la corrección suave en curso en el instante `now`: ramplea
 * linealmente de 0 a `targetMs` durante `rampMs`. Función pura (testeable).
 */
export function rampedCorrection(
  targetMs: number,
  startedAt: number,
  now: number,
  rampMs = CORRECTION_RAMP_MS,
): number {
  if (targetMs === 0 || rampMs <= 0) return targetMs;
  const t = Math.max(0, Math.min(1, (now - startedAt) / rampMs));
  return targetMs * t;
}

/**
 * Progreso fraccional (0..1) de la línea actual en `positionMs`. Avanza
 * linealmente desde start_ms hasta end_ms; si falta end_ms se usa el inicio
 * de la siguiente línea (nextStartMs). Antes de start → 0; a partir de end → 1.
 * Si no se puede inferir la duración (última línea sin end_ms ni siguiente),
 * devuelve 0 (sin resaltado) — la precisión por palabra (A2/P2.7) cubre ese
 * caso. Función pura (testeable).
 */
export function computeLineProgress(
  line: { start_ms: number; end_ms?: number | null },
  positionMs: number,
  nextStartMs?: number,
): number {
  const start = line.start_ms;
  const end = line.end_ms ?? nextStartMs;
  if (end == null || end <= start) return 0;
  if (positionMs <= start) return 0;
  if (positionMs >= end) return 1;
  return (positionMs - start) / (end - start);
}

/** Clave canónica de pista para persistir el offset crónico. */
export function normalizeTrackKey(artist: string, title: string): string {
  const norm = (s: string): string => s.toLowerCase().trim().replace(/\s+/g, ' ');
  return `${norm(artist)}::${norm(title)}`;
}

// ============================================================================
// Períodos de repetición de la letra — para la cuarentena de snaps.
//
// Canciones con secciones repetidas (estribillo cada ~72 s) producen anclas de
// reconocimiento "coherentes" pero desplazadas justo un período: el
// reconocedor crea que la canción está una repetición más adelante. Un snap
// así no es un seek real y no debe mover el reloj. Estas funciones puras
// detectan los períodos para que applyCorrection exija más corroboración.
// ============================================================================

/** Normaliza el texto de una línea para comparar repeticiones: minúsculas,
 *  sin puntuación ni espacios extra. Devuelve '' si no queda nada útil. */
function normalizeLyricTextForRepeat(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Períodos (ms) en que la letra se repite a sí misma. Para cada texto
 * normalizado que aparece en ≥2 líneas (≥8 caracteres tras normalizar) se
 * toman las diferencias de start_ms entre apariciones consecutivas, se
 * redondean a 0,1 s y se conservan las que se repiten ≥2 veces (un estribillo
 * de varias líneas aporta el mismo período una vez por línea). Ordenados de
 * menor a mayor. Función pura (testeable).
 */
export function repeatPeriodsMs(lines: { text: string; start_ms: number }[]): number[] {
  const timesByText = new Map<string, number[]>();
  for (const line of lines) {
    const norm = normalizeLyricTextForRepeat(line.text);
    if (norm.length < 8) continue;
    const times = timesByText.get(norm);
    if (times) times.push(line.start_ms);
    else timesByText.set(norm, [line.start_ms]);
  }
  const counts = new Map<number, number>();
  for (const times of timesByText.values()) {
    if (times.length < 2) continue;
    const sorted = [...times].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      const period = Math.round((sorted[i] - sorted[i - 1]) / 100) * 100;
      if (period <= 0) continue;
      counts.set(period, (counts.get(period) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .map(([period]) => period)
    .sort((a, b) => a - b);
}
