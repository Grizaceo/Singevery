// ============================================================================
// Proveedor LRCLIB.
//
// Camino feliz: GET /api/get con firma exacta (artista+título+álbum+duración)
// → 1 request, sin escanear array, máxima precisión. Si no hay duración o /get
// da 404, cae a GET /api/search y elige el mejor resultado (sincronizado y con
// duración cercana). Devuelve letra CRUDA; el orquestador la normaliza.
// ============================================================================

import type { LyricsProvider, LyricsQuery, RawLyrics } from '../types';
import { titleArtistSimilarity } from '../normalizeQuery';
import { isInExpectedScript } from '../artistLanguage';
import { appFetch } from '../../http';
import { LyricsRateLimitError, retryAfterTime } from '../rateLimit';
import { version } from '../../../../package.json';

const USER_AGENT = `Singevery/${version} (https://github.com/Grizaceo/Singevery)`;
const BASE = 'https://lrclib.net/api';
let retryAt = 0;

async function lrclibFetch(url: string, init: RequestInit): Promise<Response> {
  if (Date.now() < retryAt) throw new LyricsRateLimitError(retryAt);
  const res = await appFetch(url, init);
  if (res.status === 429) {
    retryAt = Math.max(retryAt, retryAfterTime(res.headers?.get('retry-after') ?? null));
    await res.body?.cancel().catch(() => {});
    throw new LyricsRateLimitError(retryAt);
  }
  return res;
}
/** Tolerancia de duración al elegir en /api/search (segundos). */
const DURATION_TOLERANCE_S = 2;

/**
 * Diferencia de duración a partir de la cual la entrada es OTRA VERSIÓN de la
 * canción (extendida, remix, en vivo, radio edit), no esta grabación.
 *
 * Importa porque una letra SINCRONIZADA de otra versión es peor que una plana
 * de la correcta: se muestra con timestamps que no corresponden y la letra
 * corre desfasada toda la canción, sin que nada lo detecte después. Un
 * remaster o una diferencia de fade-out se quedan holgadamente por debajo de
 * 15s; una versión extendida se pasa de largo.
 */
export const VERSION_MISMATCH_S = 15;

/**
 * Bonus por letra en la escritura nativa del artista conocido.
 *
 * Menor que el bonus de sincronizada (+1000) para que una sincronizada
 * válida siga ganando a una plana. Mayor que el peso de similitud (×250) +
 * cercanía de duración (≤100) para que, entre dos versiones con la misma
 * duración (ej. "On The Way" en inglés vs "革命道中 - On The Way"), gane la
 * que está en la escritura del artista.
 */
export const NATIVE_SCRIPT_BONUS = 300;

interface LrcLibEntry {
  id?: number | null;
  trackName?: string | null;
  artistName?: string | null;
  albumName?: string | null;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
  duration?: number | null; // segundos
}

/**
 * ¿La entrada corresponde a OTRA versión de la canción? Solo se puede afirmar
 * cuando ambas duraciones se conocen. Pura (testeable).
 */
export function isOtherVersion(
  entryDurationS: number | null | undefined,
  queryDurationMs: number | null | undefined,
): boolean {
  if (entryDurationS == null || queryDurationMs == null) return false;
  return Math.abs(entryDurationS - queryDurationMs / 1000) > VERSION_MISMATCH_S;
}

/**
 * `otherVersion` degrada la letra a PLANA aunque venga sincronizada.
 *
 * Es la misma canción (la similitud de título/artista ya lo filtró), así que el
 * texto sirve; lo que no sirve son sus timestamps, que son de una grabación de
 * otra duración. Mostrarla sincronizada dejaba la letra corriendo desfasada
 * toda la canción y ningún mecanismo posterior lo corregía — el reloj solo sabe
 * ajustar la POSICIÓN, no cuestionar la letra. En plano el usuario ve el texto
 * correcto y ninguna sincronía mentirosa.
 */
function toRaw(entry: LrcLibEntry, otherVersion = false): RawLyrics | null {
  if (entry.instrumental) return null;
  // Metadatos de la entrada para el log de diagnóstico (id, álbum, duración).
  const meta = {
    id: entry.id ?? undefined,
    album: entry.albumName ?? null,
    durationS: entry.duration ?? null,
  };
  if (!otherVersion && entry.syncedLyrics && entry.syncedLyrics.trim()) {
    return { source: 'lrclib', synced: true, lrc: entry.syncedLyrics, meta };
  }
  if (entry.plainLyrics && entry.plainLyrics.trim()) {
    return { source: 'lrclib', synced: false, plain: entry.plainLyrics, meta };
  }
  // Otra versión y solo hay LRC: se sirve el texto sin sus timestamps.
  if (entry.syncedLyrics && entry.syncedLyrics.trim()) {
    return {
      source: 'lrclib',
      synced: false,
      plain: stripLrcTimestamps(entry.syncedLyrics),
      meta,
    };
  }
  return null;
}

/** Quita los `[mm:ss.xx]` de un LRC para poder servirlo como texto plano. */
export function stripLrcTimestamps(lrc: string): string {
  return lrc
    .split('\n')
    .map((line) => line.replace(/\[[0-9]{1,3}:[0-9]{2}(?:[.:][0-9]{1,3})?\]/g, '').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

async function tryGet(query: LyricsQuery, signal?: AbortSignal): Promise<RawLyrics | null> {
  if (query.durationMs == null) return null; // /api/get exige duración
  const params = new URLSearchParams({
    artist_name: query.artist,
    track_name: query.title,
    album_name: query.album ?? '',
    duration: String(Math.round(query.durationMs / 1000)),
  });
  const res = await lrclibFetch(`${BASE}/get?${params}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal,
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB /get HTTP ${res.status}`);
  const entry = (await res.json()) as LrcLibEntry;
  // /api/get busca por duración exacta, así que normalmente calza; se comprueba
  // igual porque la firma incluye álbum y LRCLIB puede responder con holgura.
  return toRaw(entry, isOtherVersion(entry.duration, query.durationMs));
}

async function trySearch(query: LyricsQuery, signal?: AbortSignal): Promise<RawLyrics | null> {
  const params = new URLSearchParams({
    track_name: query.title,
    artist_name: query.artist,
  });
  const res = await lrclibFetch(`${BASE}/search?${params}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal,
  });
  if (!res.ok) throw new Error(`LRCLIB /search HTTP ${res.status}`);
  const results = (await res.json()) as LrcLibEntry[];
  if (!Array.isArray(results) || results.length === 0) return null;
  return pickBest(results, query);
}

async function tryGeneralSearch(query: LyricsQuery, signal?: AbortSignal): Promise<RawLyrics | null> {
  const params = new URLSearchParams({
    q: `${query.artist} ${query.title}`.trim(),
  });
  const res = await lrclibFetch(`${BASE}/search?${params}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal,
  });
  if (!res.ok) throw new Error(`LRCLIB /search?q HTTP ${res.status}`);
  const results = (await res.json()) as LrcLibEntry[];
  if (!Array.isArray(results) || results.length === 0) return null;
  return pickBest(results, query);
}

/** Elige el mejor candidato: sincronizado primero, luego duración más cercana. */
export function pickBest(results: LrcLibEntry[], query: LyricsQuery): RawLyrics | null {
  const usable = results.filter((e) => !e.instrumental && (e.syncedLyrics || e.plainLyrics));
  if (usable.length === 0) return null;

  const wantS = query.durationMs != null ? query.durationMs / 1000 : null;
  const score = (e: LrcLibEntry): number => {
    const similarity = titleArtistSimilarity(query, {
      title: e.trackName ?? '',
      artist: e.artistName ?? '',
    });
    if (similarity <= 0) return Number.NEGATIVE_INFINITY;

    let s = 0;
    // El bonus de "sincronizada" solo cuenta si sus timestamps sirven para ESTA
    // grabación. Sin esta condición, una letra sincronizada de otra versión
    // (+1000) aplastaba a la plana correcta aunque su duración se fuera por
    // minutos: era el camino por el que una extendida terminaba con la letra
    // de la versión de álbum, corriendo desfasada de principio a fin.
    if (!isOtherVersion(e.duration, query.durationMs) && e.syncedLyrics && e.syncedLyrics.trim()) {
      s += 1000;
    }
    // Preferencia de escritura nativa (solo artistas conocidos): desempata
    // versiones del mismo tema en distinto idioma que /api/get no distingue.
    if (isInExpectedScript(query.artist, e.syncedLyrics || e.plainLyrics || '') === true) {
      s += NATIVE_SCRIPT_BONUS;
    }
    s += similarity * 250;
    if (wantS != null && e.duration != null) {
      const diff = Math.abs(e.duration - wantS);
      if (diff <= DURATION_TOLERANCE_S) s += 100 - diff; // premia cercanía
      else s -= diff; // penaliza lejanía
    }
    return s;
  };

  const ranked = usable
    .map((entry) => ({ entry, score: score(entry) }))
    .filter((item) => Number.isFinite(item.score));
  if (ranked.length === 0) {
    // Fallback cross-script: LRCLIB guarda muchas pistas JP/KO/ZH con
    // título/artista en su alfabeto original, y la query llega en romaji (o
    // al revés) → similitud de texto 0. Una duración casi exacta identifica
    // la pista con la misma confianza que usa /api/get.
    if (wantS != null) {
      const byDuration = usable
        .filter((e) => e.duration != null && Math.abs(e.duration - wantS) <= DURATION_TOLERANCE_S)
        .sort((a, b) => {
          const syncedDelta =
            Number(Boolean(b.syncedLyrics?.trim())) - Number(Boolean(a.syncedLyrics?.trim()));
          if (syncedDelta !== 0) return syncedDelta;
          return Math.abs((a.duration ?? 0) - wantS) - Math.abs((b.duration ?? 0) - wantS);
        });
      if (byDuration[0]) return toRaw(byDuration[0]);
    }
    return null;
  }
  const best = ranked.reduce((a, b) => (b.score > a.score ? b : a)).entry;
  return toRaw(best, isOtherVersion(best.duration, query.durationMs));
}

/** Texto crudo de una letra ya elegida, para evaluar su escritura. */
function rawText(raw: RawLyrics): string {
  return raw.lrc ?? raw.plain ?? '';
}

/**
 * Busca una versión SINCRONIZADA cuando /api/get devolvió una plana.
 *
 * Caso real: la firma exacta (artista+título+álbum+duración) puede calzar una
 * entrada que solo tiene plainLyrics mientras la MISMA canción sin álbum (o en
 * los resultados de búsqueda) sí tiene LRC. Se prueban en orden y se queda la
 * primera válida:
 *   a) /api/get con album_name vacío (solo si la consulta traía álbum);
 *   b) /api/search por campos;
 *   c) /api/search?q general.
 *
 * Una alternativa es válida si es sincronizada y NO cambia de idioma: cuando
 * la plana exacta ya está en la escritura esperada del artista conocido
 * (isInExpectedScript === true), la alternativa no puede estar en otra
 * escritura (=== false). Ante cualquier error se devuelve null y el caller se
 * queda con la plana exacta: una plana correcta nunca se pierde por un fallo
 * en la búsqueda alternativa.
 */
/**
 * ¿`raw` sirve para reemplazar a la plana `base`? Tiene que ser sincronizada y
 * no cambiar de idioma: si la plana ya está en la escritura esperada del
 * artista conocido, la alternativa no puede estar en otra.
 */
function syncedUpgradeValidator(
  query: LyricsQuery,
  base: RawLyrics | null,
): (raw: RawLyrics | null) => raw is RawLyrics {
  const baseScript = base != null ? isInExpectedScript(query.artist, rawText(base)) : null;
  return (raw: RawLyrics | null): raw is RawLyrics => {
    if (raw == null || !raw.synced) return false;
    return !(baseScript === true && isInExpectedScript(query.artist, rawText(raw)) === false);
  };
}

async function findSyncedAlternative(
  query: LyricsQuery,
  signal?: AbortSignal,
  exact: RawLyrics | null = null,
): Promise<RawLyrics | null> {
  const isValid = syncedUpgradeValidator(query, exact);
  try {
    if (query.album) {
      const noAlbum = await tryGet({ ...query, album: null }, signal);
      if (isValid(noAlbum)) return noAlbum;
    }
    const searched = await trySearch(query, signal);
    if (isValid(searched)) return searched;
    const general = await tryGeneralSearch(query, signal);
    if (isValid(general)) return general;
    return null;
  } catch {
    return null;
  }
}

/**
 * Busca una versión de la letra en la escritura nativa del artista cuando la
 * firma exacta devolvió OTRA versión de idioma (mismo título romanizado y
 * misma duración). Devuelve null ante cualquier fallo: la letra exacta ya
 * encontrada nunca debe perderse por un problema en la búsqueda alternativa.
 */
async function findNativeScriptAlternative(
  query: LyricsQuery,
  signal?: AbortSignal,
): Promise<RawLyrics | null> {
  try {
    const isNative = (raw: RawLyrics | null): raw is RawLyrics =>
      raw != null && isInExpectedScript(query.artist, rawText(raw)) === true;
    const searched = await trySearch(query, signal);
    if (isNative(searched)) return searched;
    const general = await tryGeneralSearch(query, signal);
    if (isNative(general)) return general;
    return null;
  } catch {
    return null;
  }
}

export const lrclibProvider: LyricsProvider = {
  name: 'lrclib',
  async lookup(query, signal) {
    const exact = await tryGet(query, signal);
    if (exact) {
      // La firma exacta puede devolver solo la versión PLANA aunque exista una
      // sincronizada compatible (LRCLIB a veces no tiene LRC para la entrada
      // con álbum). Se intenta el upgrade antes de conformarse con la plana.
      if (!exact.synced) {
        const synced = await findSyncedAlternative(query, signal, exact);
        if (synced) return synced;
      }
      // La firma exacta calza, pero puede ser OTRA versión de idioma de la misma
      // canción (mismo título romanizado y misma duración). Solo para artistas
      // conocidos y solo si la letra exacta NO está en su escritura, se busca una
      // alternativa; si no aparece o la búsqueda falla, se queda la exacta.
      if (isInExpectedScript(query.artist, rawText(exact)) !== false) return exact;
      const native = await findNativeScriptAlternative(query, signal);
      return native && (native.synced || !exact.synced) ? native : exact;
    }
    const searched = await trySearch(query, signal);
    if (searched == null) return tryGeneralSearch(query, signal);
    if (searched.synced) return searched;
    // La búsqueda por campos solo trajo una PLANA: la general (q=) también
    // encuentra entradas con el título en otra escritura, que la búsqueda por
    // campos no devuelve. Caso real: sin duración (no hay /get), "Q&A
    // Recital!" de Haruka Tomatsu solo calzaba una plana subida a la versión
    // "(Instrumental)", mientras "Q&A リサイタル！" estaba sincronizada.
    // Ante cualquier fallo se queda la plana.
    const isValid = syncedUpgradeValidator(query, searched);
    try {
      const general = await tryGeneralSearch(query, signal);
      if (isValid(general)) return general;
    } catch {
      // la plana ya encontrada sigue siendo la mejor respuesta
    }
    return searched;
  },
};
