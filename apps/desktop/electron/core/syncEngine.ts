// ============================================================================
// SyncEngine — porte fiel de libs/sync/engine.py a TypeScript.
//
// Mantiene la misma lógica: dado un position_ms, encuentra la línea actual y
// devuelve un RenderModel con una ventana de `windowSize` líneas antes/después.
// ============================================================================

import type { IpaInfo, LyricLine, RenderLine, RenderModel, Status, TimedLyrics } from '../../src/types';
import {
  IPA_LANGS,
  ipaLangAccuracy,
  ipaLangCaveat,
  ipaLangLabel,
  type IpaLang,
} from '../services/phonetics';
import { t } from '../../src/i18n';
import { computeLineProgress } from './syncTiming';

export interface RenderConfig {
  /** Número de líneas de contexto antes y después de la línea actual. */
  windowSize: number;
  mirrorMode: boolean;
  fontScale: number;
  opacity: number;
  alignment: 'left' | 'center' | 'right';
}

/** Convierte una línea de letra en línea de render (original + lecturas). */
function toRenderLine(line: LyricLine): RenderLine {
  const out: RenderLine = {
    text: line.text,
  };
  // Solo propiedades presentes: los tests y consumidores dependen de que las
  // claves undefined no aparezcan en el objeto serializado.
  if (line.furigana) out.furigana = line.furigana;
  if (line.romaji) out.romaji = line.romaji;
  if (line.kana) out.kana = line.kana;
  if (line.ipa) out.ipa = line.ipa;
  if (line.furiganaIpa) out.furiganaIpa = line.furiganaIpa;
  if (line.translation) out.translation = line.translation;
  if (line.words) out.words = line.words;
  if (line.start_ms != null) out.start_ms = line.start_ms;
  if (line.end_ms != null) out.end_ms = line.end_ms;
  return out;
}

// ============================================================================
// Anticipación adaptativa (secciones densas / rap)
//
// Con sync por línea, en partes rápidas (ej. el verso de JID en "Enemy") la
// línea "actual" llega tarde para leerla: el ojo necesita la que viene. El
// motor mide la densidad local (gap entre inicios de líneas vecinas) y
// adelanta el reloj efectivo del highlight hasta FAST_MAX_LEAD_MS en las
// partes densas, con tope de FAST_LEAD_GAP_FRACTION del gap para nunca
// saltarse una línea completa. El lead se suaviza contra la POSICIÓN (no el
// reloj de pared, para que sea determinista): parte en 0 al cargar letra o
// tras un seek y se acerca al objetivo a LEAD_SLEW_PER_MS por ms reproducido.
// ============================================================================

/** Gap (ms) desde el cual una sección se considera lenta: lead 0. */
const FAST_SLOW_GAP_MS = 3000;
/** Gap (ms) en el que el lead llega a su máximo. */
const FAST_MIN_GAP_MS = 1000;
/** Anticipación máxima del highlight (ms). */
const FAST_MAX_LEAD_MS = 600;
/** El lead nunca supera esta fracción del gap local (no saltarse líneas). */
const FAST_LEAD_GAP_FRACTION = 0.45;
/** Gaps mayores (silencios/instrumentales) no cuentan para la densidad. */
const FAST_SECTION_BREAK_MS = 8000;
/** Con lead suavizado sobre este umbral se reporta fast_pace al renderer. */
const FAST_FLAG_LEAD_MS = 200;
/** Máximo cambio del lead por ms de posición reproducida. */
const LEAD_SLEW_PER_MS = 0.5;
/** Salto de posición mayor a esto (o retroceso) = seek: el lead se resetea. */
const SEEK_JUMP_MS = 2000;

/**
 * Índice de la última línea que ya empezó en `positionMs` (-1 = todavía no
 * empezó ninguna: intro). Que la línea haya terminado de cantarse no la saca
 * de aquí: eso lo decide lineEndMs + la lógica de interludio.
 */
function lastStartedIndex(lines: LyricLine[], positionMs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start_ms <= positionMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

// ============================================================================
// Fin cantado de cada línea e interludios instrumentales
//
// El LRC solo dice cuándo EMPIEZA cada línea. Sin un fin, la última frase
// antes de un solo de guitarra se quedaba "cantándose" 15–30 s: el resaltado
// cruzaba la línea a cámara lenta y el verso siguiente no se anunciaba. En la
// caché de este equipo, 231 de 331 letras tienen huecos de más de 10 s
// (mediana 15 s). Ahora:
//   - si el archivo trae la marca de fin (`[mm:ss.xx]` vacío → end_ms), manda;
//   - si no, y el hueco hasta la siguiente es largo, se estima lo que dura
//     cantarla con el ritmo típico de la propia canción;
//   - pasado ese fin, si queda un hueco largo, se muestra un interludio ♪ con
//     el avance hacia la próxima línea.
// ============================================================================

/** Hueco entre inicios (ms) desde el cual se estima el fin de la línea. Por
 *  debajo, la línea dura hasta la siguiente (lo de siempre). */
const LONG_GAP_MS = 10_000;
/** Silencio mínimo (ms) entre el fin de una línea y la siguiente para mostrar
 *  el interludio. Más corto, la línea terminada sigue siendo la actual. */
const INTERLUDE_MIN_MS = 5_000;
/** Duración cantada estimada = ritmo típico × este factor (la frase previa a
 *  un instrumental suele alargar su última sílaba). */
const SUNG_TYPICAL_FACTOR = 1.5;
const SUNG_MIN_MS = 2_500;
const SUNG_MAX_MS = 8_000;
/** Ritmo típico cuando la canción no da datos (todo huecos largos). */
const DEFAULT_TYPICAL_LINE_MS = 3_500;
/** Con palabras (A2), la línea dura al menos hasta su última palabra + esto. */
const LAST_WORD_TAIL_MS = 800;

/** Mediana del hueco entre inicios consecutivos sin contar silencios largos:
 *  lo que tarda en cantarse una línea normal de ESTA canción. */
export function typicalLineMs(lines: LyricLine[]): number {
  const gaps: number[] = [];
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const gap = lines[i + 1].start_ms - lines[i].start_ms;
    if (gap > 0 && gap < FAST_SECTION_BREAK_MS) gaps.push(gap);
  }
  if (gaps.length === 0) return DEFAULT_TYPICAL_LINE_MS;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
}

/**
 * Instante (ms) en que termina de cantarse la línea `index`. Usa end_ms si lo
 * hay; si el hueco hasta la siguiente es corto, el inicio de la siguiente; si
 * es largo (o es la última línea), una estimación con el ritmo típico, que
 * siempre deja al menos INTERLUDE_MIN_MS de interludio. Función pura.
 */
export function lineEndMs(lines: LyricLine[], index: number, typicalMs: number): number {
  const line = lines[index];
  if (line.end_ms != null && line.end_ms > line.start_ms) return line.end_ms;
  const next = lines[index + 1];
  const gap = next ? next.start_ms - line.start_ms : Number.POSITIVE_INFINITY;
  if (gap < LONG_GAP_MS) return next.start_ms;

  let sung = Math.max(SUNG_MIN_MS, Math.min(SUNG_MAX_MS, typicalMs * SUNG_TYPICAL_FACTOR));
  if (next) sung = Math.min(sung, gap - INTERLUDE_MIN_MS);
  // Los tiempos por palabra son datos, no estimación: la línea no termina
  // antes de su última palabra (aunque eso acorte o anule el interludio).
  const words = line.words;
  if (words && words.length > 0) {
    sung = Math.max(sung, words[words.length - 1].start_ms - line.start_ms + LAST_WORD_TAIL_MS);
  }
  if (next) sung = Math.min(sung, gap);
  return line.start_ms + Math.round(sung);
}

/** Margen tras el fin de la última línea durante el cual la canción se
 *  considera todavía sonando (outro instrumental). */
const SONG_TAIL_MS = 20_000;

/**
 * Mediana del gap entre inicios de líneas alrededor de `index` (desde la
 * anterior hasta ~3 más adelante: lo que viene pesa más que lo que pasó).
 * null = sin datos útiles (bordes o puros silencios) → tratar como lento.
 */
export function computeLocalGapMs(lines: LyricLine[], index: number): number | null {
  const gaps: number[] = [];
  const from = Math.max(0, index - 1);
  const to = Math.min(lines.length - 2, index + 2);
  for (let i = from; i <= to; i++) {
    const gap = lines[i + 1].start_ms - lines[i].start_ms;
    if (gap > 0 && gap < FAST_SECTION_BREAK_MS) gaps.push(gap);
  }
  if (gaps.length === 0) return null;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
}

/** Lead objetivo (ms) para un gap local dado. */
export function targetLeadMs(gapMs: number | null): number {
  if (gapMs == null || gapMs >= FAST_SLOW_GAP_MS) return 0;
  const norm = Math.min(1, (FAST_SLOW_GAP_MS - gapMs) / (FAST_SLOW_GAP_MS - FAST_MIN_GAP_MS));
  return Math.min(FAST_MAX_LEAD_MS * norm, FAST_LEAD_GAP_FRACTION * gapMs);
}

/** Metadatos del IPA japonés (kana → IPA): aproximado por naturaleza. Se
 *  resuelven con t() en cada consulta porque el idioma de la UI puede cambiar. */
function jaIpaInfo(): IpaInfo {
  return {
    lang: 'ja',
    label: t('ipa.lang.ja'),
    accuracy: t('ipa.accuracy.approx'),
    caveat: t('ipa.caveat.ja'),
  };
}

/**
 * Traduce `TimedLyrics.ipaLang` al bloque `ipa_info` del RenderModel: las
 * lenguas latinas toman etiqueta/exactitud/salvedad de phonetics; el
 * japonés tiene las suyas fijas (su motor no vive en phonetics).
 */
function ipaInfoFor(lang: TimedLyrics['ipaLang']): IpaInfo | null {
  if (!lang) return null;
  if (lang === 'ja') return jaIpaInfo();
  if ((IPA_LANGS as readonly string[]).includes(lang)) {
    const ipaLang = lang as IpaLang;
    return {
      lang: ipaLang,
      label: ipaLangLabel(ipaLang),
      accuracy: ipaLangAccuracy(ipaLang),
      caveat: ipaLangCaveat(ipaLang),
    };
  }
  return null;
}

const NO_LYRICS_MODEL: RenderModel = {
  previous_lines: [],
  current_line: { text: '' },
  next_lines: [],
  status: 'NO_LYRICS',
  font_scale: 1.0,
  opacity: 1.0,
  alignment: 'center',
  mirror_mode: false,
  text_color: '#ffffff',
  text_vignette_light: false,
  ipa_info: null,
};

export class SyncEngine {
  private currentLyrics: TimedLyrics | null = null;
  /** Ritmo típico de la letra cargada (typicalLineMs), calculado al cargarla. */
  private typicalMs = DEFAULT_TYPICAL_LINE_MS;
  /** Lead suavizado actual de la anticipación adaptativa (ms). */
  private smoothedLeadMs = 0;
  /** Última posición vista, para derivar el avance reproducido (suavizado). */
  private lastPositionMs: number | null = null;
  public offsetMs = 0;
  public renderConfig: RenderConfig = {
    windowSize: 2,
    mirrorMode: false,
    fontScale: 1.0,
    opacity: 1.0,
    alignment: 'center',
  };

  setLyrics(lyrics: TimedLyrics | null): void {
    this.currentLyrics = lyrics;
    this.typicalMs = lyrics?.lines?.length ? typicalLineMs(lyrics.lines) : DEFAULT_TYPICAL_LINE_MS;
    this.smoothedLeadMs = 0;
    this.lastPositionMs = null;
  }

  getLyrics(): TimedLyrics | null {
    return this.currentLyrics;
  }

  /**
   * true si `positionMs` cae dentro de la canción: desde la intro hasta un
   * margen tras el fin estimado de la última línea. Fuera de eso (o sin letra)
   * no hay nada que acompañar.
   */
  isWithinSong(positionMs: number): boolean {
    const lines = this.currentLyrics?.lines;
    if (!lines || lines.length === 0) return false;
    const end = lineEndMs(lines, lines.length - 1, this.typicalMs);
    return positionMs >= 0 && positionMs <= end + SONG_TAIL_MS;
  }

  /** Modelo de interludio: la línea `prevIndex` ya terminó (−1 = intro) y la
   *  siguiente empieza en `toMs`. */
  private interludeModel(
    lines: LyricLine[],
    prevIndex: number,
    fromMs: number,
    toMs: number,
    positionMs: number,
    status: Status,
    ipaInfo: IpaInfo | null,
  ): RenderModel {
    const windowSize = this.renderConfig.windowSize;
    const previousLines: RenderLine[] = [];
    for (let i = Math.max(0, prevIndex + 1 - windowSize); i <= prevIndex; i++) {
      previousLines.push(toRenderLine(lines[i]));
    }
    const nextLines: RenderLine[] = [];
    for (let i = prevIndex + 1; i < Math.min(lines.length, prevIndex + 1 + windowSize); i++) {
      nextLines.push(toRenderLine(lines[i]));
    }
    const span = toMs - fromMs;
    const progress = span > 0 ? Math.max(0, Math.min(1, (positionMs - fromMs) / span)) : 1;
    return {
      previous_lines: previousLines,
      current_line: { text: '' },
      next_lines: nextLines,
      font_scale: this.renderConfig.fontScale,
      opacity: this.renderConfig.opacity,
      alignment: this.renderConfig.alignment,
      mirror_mode: this.renderConfig.mirrorMode,
      text_color: '#ffffff',
      text_vignette_light: false,
      status,
      interlude: { progress, remaining_ms: Math.max(0, Math.round(toMs - positionMs)) },
      ipa_info: ipaInfo,
    };
  }

  getRenderModel(positionMs: number, status: Status = 'DISPLAYING'): RenderModel {
    const lyrics = this.currentLyrics;
    const ipaInfo = ipaInfoFor(lyrics?.ipaLang);
    if (!lyrics || !lyrics.lines || lyrics.lines.length === 0) {
      return {
        ...NO_LYRICS_MODEL,
        mirror_mode: this.renderConfig.mirrorMode,
        font_scale: this.renderConfig.fontScale,
        opacity: this.renderConfig.opacity,
        alignment: this.renderConfig.alignment,
      };
    }

    const lines = lyrics.lines;

    // 0. Anticipación adaptativa: avance reproducido desde el último tick
    //    (negativo o gigante = seek → resetear el lead y re-calentar).
    const elapsedMs =
      this.lastPositionMs == null ? null : positionMs - this.lastPositionMs;
    this.lastPositionMs = positionMs;
    if (elapsedMs == null || elapsedMs < 0 || elapsedMs > SEEK_JUMP_MS) {
      this.smoothedLeadMs = 0;
    }

    // 1. Línea bajo la posición REAL (base para medir densidad local).
    const rawIndex = lastStartedIndex(lines, positionMs);
    const paceIndex = rawIndex !== -1 ? rawIndex : 0;
    const target = targetLeadMs(computeLocalGapMs(lines, paceIndex));
    if (elapsedMs != null && elapsedMs >= 0 && elapsedMs <= SEEK_JUMP_MS) {
      const maxStep = LEAD_SLEW_PER_MS * elapsedMs;
      const delta = target - this.smoothedLeadMs;
      this.smoothedLeadMs += Math.max(-maxStep, Math.min(maxStep, delta));
    }
    const effectiveMs = positionMs + Math.round(this.smoothedLeadMs);
    const fastPace = this.smoothedLeadMs >= FAST_FLAG_LEAD_MS;

    // 2. Línea actual con el reloj efectivo (adelantado en secciones densas).
    const currentIndex = lastStartedIndex(lines, effectiveMs);

    // 3. Intro instrumental: interludio hasta la primera línea, que ya se
    //    muestra como la próxima (antes solo se veía un "..." en el pie).
    if (currentIndex === -1) {
      return this.interludeModel(lines, -1, 0, lines[0].start_ms, effectiveMs, status, ipaInfo);
    }

    // 3b. La línea ya terminó y falta un buen rato para la siguiente: solo,
    //     puente o hueco largo → interludio con la próxima línea anunciada.
    //     Pasado el final de la canción se queda la última línea (completa).
    //     Con letra PLANA los tiempos son un reparto uniforme, no datos: ni
    //     fin estimado ni interludios (fingirían una precisión que no hay).
    const following = lines[currentIndex + 1];
    const timed = lyrics.synced !== false;
    const endMs = timed
      ? lineEndMs(lines, currentIndex, this.typicalMs)
      : (lines[currentIndex].end_ms ?? following?.start_ms);
    if (
      timed &&
      following &&
      endMs != null &&
      effectiveMs >= endMs &&
      following.start_ms - endMs >= INTERLUDE_MIN_MS
    ) {
      return this.interludeModel(
        lines,
        currentIndex,
        endMs,
        following.start_ms,
        effectiveMs,
        status,
        ipaInfo,
      );
    }

    // 4. Extraer la ventana.
    const windowSize = this.renderConfig.windowSize;
    const startPrev = Math.max(0, currentIndex - windowSize);
    const endNext = Math.min(lines.length, currentIndex + 1 + windowSize);

    const previousLines: RenderLine[] = [];
    for (let i = startPrev; i < currentIndex; i++) {
      previousLines.push(toRenderLine(lines[i]));
    }
    const currentLine = toRenderLine(lines[currentIndex]);
    const nextLines: RenderLine[] = [];
    for (let i = currentIndex + 1; i < endNext; i++) {
      nextLines.push(toRenderLine(lines[i]));
    }

    // Progreso interpolado dentro de la línea actual (resaltado por tiempo).
    // Usa el reloj efectivo para que highlight y anticipación sean coherentes.
    // El fin es el CANTADO (lineEndMs): antes de un instrumental el resaltado
    // termina con la frase, no a cámara lenta hasta el verso siguiente.
    const progress = computeLineProgress(lines[currentIndex], effectiveMs, endMs);

    // Modo palabra (A2): si la línea tiene words, calcula la palabra activa y
    // su avance. Reutiliza computeLineProgress por palabra (el fin de cada
    // palabra es el inicio de la siguiente, o el fin de la línea).
    let wordIndex = -1;
    let wordProgress = 0;
    const words = lines[currentIndex].words;
    if (words && words.length > 0) {
      for (let i = 0; i < words.length; i++) {
        if (words[i].start_ms <= effectiveMs) wordIndex = i;
        else break;
      }
      if (wordIndex >= 0) {
        // Fin de la palabra: inicio de la siguiente, o el fin cantado de la
        // línea si es la última.
        const nextWordStart =
          wordIndex + 1 < words.length ? words[wordIndex + 1].start_ms : endMs;
        wordProgress = computeLineProgress(words[wordIndex], effectiveMs, nextWordStart);
      }
    }

    return {
      previous_lines: previousLines,
      current_line: currentLine,
      next_lines: nextLines,
      font_scale: this.renderConfig.fontScale,
      opacity: this.renderConfig.opacity,
      alignment: this.renderConfig.alignment,
      mirror_mode: this.renderConfig.mirrorMode,
      text_color: '#ffffff',
      text_vignette_light: false,
      status,
      current_line_progress: progress,
      current_word_index: wordIndex >= 0 ? wordIndex : undefined,
      current_word_progress: wordProgress > 0 ? wordProgress : undefined,
      fast_pace: fastPace || undefined,
      ipa_info: ipaInfo,
    };
  }
}
