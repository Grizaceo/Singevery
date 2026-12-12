// ============================================================================
// Tipos del dominio — porte de libs/common/types.py a TypeScript.
// Compartidos entre el proceso main de Electron y el renderer React.
//
// Nota: se mantiene snake_case en RenderModel para preservar el contrato
// existente (apps/ui_kiosk/src/types.ts) y la serialización del daemon
// Python original.
// ============================================================================

/** Estado del widget. Refleja el ciclo de vida del reconocimiento. */
export type Status =
  | "IDLE"
  | "LISTENING"
  | "IDENTIFYING"
  | "FETCHING_LYRICS"
  | "DISPLAYING"
  | "NO_LYRICS"
  | "ERROR";

/** Referencia canónica a una canción. Origen de verdad para buscar letras. */
export interface TrackRef {
  provider: string;
  provider_track_id: string;
  title: string;
  artist: string;
  album?: string | null;
  duration_ms?: number | null;
  isrc?: string | null;
}

/** Resultado de reconocer audio. */
export interface TrackMatch {
  track: TrackRef;
  confidence: number; // 0.0 a 1.0
  position_ms: number; // posición estimada dentro de la canción
  matched_at: number; // timestamp local (ms desde epoch) del match
  /**
   * A qué instante DE LA GRABACIÓN se refiere `position_ms`, en ms desde que
   * empezó a grabarse el chunk. Es el punto de referencia sin el cual no se
   * puede anclar el reloj:
   *   - AudD (`timecode`) apunta al inicio del archivo enviado → 0.
   *   - Shazam (`matches[].offset`) apunta al final de la ventana de audio que
   *     cubre la huella enviada → `samplems` de esa huella.
   * Si falta, se asume 0 (inicio de la grabación).
   */
  sample_offset_ms?: number;
}

/** Segmento ruby: texto base + lectura encima (rt) opcional. */
export interface FuriganaSegment {
  base: string;
  rt?: string;
}

/** Palabra con timestamp (Enhanced LRC / A2 — karaoke palabra-por-palabra). */
export interface LyricWord {
  start_ms: number;
  /** Fin de la palabra; se infiere del inicio de la siguiente (o del fin de línea). */
  end_ms?: number | null;
  /** Texto de la palabra, incluyendo el espacio que la separa de la siguiente. */
  text: string;
}

/** Una línea de letra con timestamps en milisegundos. */
export interface LyricLine {
  start_ms: number;
  end_ms?: number | null;
  /** Texto original (kanji/kana, hangul, cirílico, etc). Nunca se destruye. */
  text: string;
  /** Segmentos ruby: lectura encima del texto (furigana JP, pinyin ZH, etc.). */
  furigana?: FuriganaSegment[];
  /** Romanización latina (hepburn JP / pinyin ZH / RR KO / latín sobre cirílico). */
  romaji?: string;
  /** Texto en hiragana (modo kana, solo japonés). */
  kana?: string;
  /** Transcripción IPA de la línea (modo ipa, solo japonés). */
  ipa?: string;
  /** Segmentos ruby con rt en IPA (modo furigana_ipa, solo japonés). */
  furiganaIpa?: FuriganaSegment[];
  /** Traducción al idioma destino configurado por el usuario. */
  translation?: string;
  /**
   * Timestamps por palabra (Enhanced LRC, marcadores <mm:ss.xx> inline).
   * Cuando existe, el resaltado avanza por palabra en vez de por tiempo lineal.
   */
  words?: LyricWord[];
}

/** Letras con timestamps. `synced=false` indica letra plana (sin LRC). */
export interface TimedLyrics {
  lines: LyricLine[];
  source: string; // ej: "lrclib", "musixmatch"
  synced: boolean;
  /** Versión del pipeline de anotaciones (furigana, kana, ruby multi-idioma). */
  annotationsVersion?: number;
  /**
   * Idioma del que salió el IPA anotado: el detectado en alfabeto latino
   * (es/it/fr/de/en) o 'ja' cuando la transcripción vino del kana.
   */
  ipaLang?: 'ja' | 'es' | 'it' | 'fr' | 'de' | 'en';
  /** Idioma destino de las traducciones cacheadas en `lines[].translation`. */
  translationLang?: string;
  /** Procedencia del motor local y versión del prompt; evita reutilizar otra traducción. */
  translationEngineKey?: string;
}

/** Una línea lista para mostrar: original + ayudas de lectura. */
export interface RenderLine {
  text: string;
  furigana?: FuriganaSegment[];
  romaji?: string;
  kana?: string;
  ipa?: string;
  furiganaIpa?: FuriganaSegment[];
  translation?: string;
  /** Palabras con timestamp (A2). Solo se usa para el resaltado por palabra. */
  words?: LyricWord[];
  /**
   * Timestamps de la línea (ms desde inicio de la canción). Se propagan al
   * renderer para alinear la melodía de referencia (pitch) con cada línea.
   */
  start_ms?: number;
  end_ms?: number | null;
}

/** Modo de lectura elegido por el usuario (estado del renderer, persistido). */
export type ReadingMode = 'original' | 'furigana' | 'romaji' | 'furigana_romaji' | 'kana' | 'ipa' | 'furigana_ipa';

/**
 * Cómo se muestra la traducción (estado del renderer, persistido):
 *   - 'off'   sin traducción.
 *   - 'below' una línea traducida bajo la línea actual (comportamiento previo).
 *   - 'side'  texto paralelo: letra a la izquierda y traducción a la derecha,
 *             ambas columnas iluminándose al mismo ritmo, en todas las líneas
 *             visibles (para asociar tramos con su significado).
 */
export type TranslationView = 'off' | 'below' | 'side';

/**
 * - 'mymemory': sin credenciales, es el que hace que la traducción funcione
 *   recién instalada la app.
 * - 'local': un modelo corriendo en el propio equipo (TranslateGemma y
 *   compañía) a través de un runtime con API compatible con OpenAI.
 * - 'deepl' / 'google': mejor calidad de servicio, requieren clave.
 */
export type TranslationProvider = 'mymemory' | 'local' | 'deepl' | 'google';

export interface TranslationSettings {
  credentialStorage?: 'secure' | 'session';
  provider: TranslationProvider;
  apiKey: string;
  targetLang: string;
  /** Proveedor 'local': URL del runtime (Ollama, LM Studio, llama.cpp…). */
  localEndpoint: string;
  /** Proveedor 'local': nombre del modelo a pedirle al runtime. */
  localModel: string;
}

export interface ReadingSettings {
  pinyinToneType: 'none' | 'symbol';
  /**
   * Norma del español en el modo IPA: 'seseo' (americana, casa = caza = /s/)
   * o 'distincion' (castellana, caza = /θ/). La dicción clásica suele pedir
   * distinción; el repertorio latino, seseo.
   */
  spanishVariant: 'seseo' | 'distincion';
}

export type TextAlignment = 'left' | 'center' | 'right';
export type TextColorMode = 'manual' | 'auto';

/** Idioma de la interfaz. Debe coincidir con `Locale` de src/i18n. */
export type UiLanguage = 'en' | 'es';

export type RecognitionProviderMode = 'auto' | 'shazam' | 'audd';

export interface DisplaySettings {
  /** Opacidad de la letra (0.2–1). */
  opacity: number;
  /** Opacidad de la viñeta/fondo detrás de la letra (0–1; 1 = aspecto actual). */
  backgroundOpacity: number;
  /** Reforzar el contorno del texto cuando el fondo queda muy transparente. */
  legibilityBoost: boolean;
  fontScale: number;
  alignment: TextAlignment;
  mirrorMode: boolean;
  textColor: string;
  textColorMode: TextColorMode;
  /** Color base del handle del overlay (hex #rrggbb). */
  handleColor: string;
  /** Escala del handle (1 = tamaño original). */
  handleScale: number;
  /** Posición horizontal del handle en la ventana (0 = izquierda, 1 = derecha). */
  handlePositionX: number;
  /** Líneas de contexto mostradas arriba y abajo de la actual (1..5). */
  lyricsWindowSize: number;
}

/**
 * Metadatos del IPA activo en la canción actual: qué idioma se transcribió,
 * con qué nombre se muestra, cuánta confianza merece y qué limitaciones
 * tiene. Lo calcula el main a partir de `TimedLyrics.ipaLang`.
 */
export interface IpaInfo {
  lang: string;
  label: string;
  /** Texto ya traducido del main ("exact"/"approximate" en inglés, "exacta"/"aproximada" en español). */
  accuracy: string;
  caveat: string;
}

/** Pausa instrumental entre dos líneas (o antes de la primera). */
export interface Interlude {
  /** Avance 0..1 desde que terminó la línea anterior hasta la próxima. */
  progress: number;
  /** ms que faltan para que empiece la próxima línea. */
  remaining_ms: number;
}

/** Estado que el main envía al renderer por IPC ~10 veces por segundo. */
export interface RenderModel {
  previous_lines: RenderLine[];
  current_line: RenderLine;
  next_lines: RenderLine[];

  font_scale: number;
  opacity: number;
  /** Opacidad de la viñeta/fondo (0–1). Ausente en modelos antiguos = 1. */
  background_opacity?: number;
  /** true = halo de contorno extra cuando el fondo es casi invisible. */
  legibility_boost?: boolean;
  alignment: "left" | "center" | "right";
  mirror_mode: boolean;
  /** Color efectivo de la letra (manual o resuelto por auto-contraste). */
  text_color: string;
  /** true = viñeta clara (texto oscuro sobre fondo claro). */
  text_vignette_light?: boolean;

  /** Personalización del handle del overlay (color/tamaño/posición). */
  handle_color?: string;
  handle_scale?: number;
  handle_position_x?: number;

  track_title?: string;
  track_artist?: string;
  status: Status;
  /**
   * Avance fraccional (0..1) dentro de la línea actual, para el resaltado
   * interpolado (karaoke por tiempo). Undefined/0 cuando no aplica (sin
   * letra, IDLE, o duración desconocida). El modo palabra (A2) lo reemplaza
   * por saltos exactos por palabra.
   */
  current_line_progress?: number;
  /**
   * Índice de la palabra activa dentro de current_line.words (A2). -1/undefined
   * si la línea no tiene palabras o ninguna ha empezado todavía.
   */
  current_word_index?: number;
  /** Avance 0..1 dentro de la palabra activa (A2). */
  current_word_progress?: number;
  /**
   * true = sección densa (rap / líneas muy seguidas): el motor está
   * adelantando el highlight y el teleprompter realza la línea siguiente
   * para que se pueda leer con anticipación.
   */
  fast_pace?: boolean;
  /**
   * Pausa instrumental en curso (intro o hueco largo entre versos): no hay
   * línea que cantar, así que current_line va vacía y el teleprompter dibuja
   * un indicador ♪ con el avance hacia la próxima línea (next_lines[0]).
   * Ausente/null = se está cantando una línea.
   */
  interlude?: Interlude | null;
  /**
   * true mientras hay letra sonando de verdad: cargada, con el reloj en marcha
   * y sin haber pasado el final de la canción. Lo usa el renderer para saber
   * cuándo el widget lleva rato sin nada útil que mostrar (minimizar a SING).
   */
  lyrics_playing?: boolean;
  /**
   * Posición actual de la canción en ms (para alinear la melodía de
   * referencia del pitch con los timestamps de las líneas).
   */
  position_ms?: number;
  /**
   * true mientras la posición de la letra la controla el usuario (seek ◀/▶ o
   * rueda): las fuentes automáticas solo observan hasta pulsar "Sincronizar".
   */
  sync_hold?: boolean;
  /**
   * Durante el hold: cuánto se desvía la última sugerencia automática de la
   * posición mostrada (ms, sugerencia proyectada a ahora − mostrada).
   * null/undefined si no hay sugerencia fresca (<30 s).
   */
  sync_hold_drift_ms?: number | null;
  /**
   * false = la letra cargada es plana (sin tiempos por línea): el avance es
   * aproximado. Las entradas viejas de caché sin el campo cuentan como
   * sincronizadas.
   */
  lyrics_synced?: boolean;
  /**
   * Aviso de infraestructura del reconocedor (no de la canción). Hoy solo:
   *   - 'audd_invalid_token' → AudD respondió #900 (credencial inválida) en
   *     esta sesión; conviene revisar AUDD_API_TOKEN en .env o quedarse solo
   *     con Shazam. Nunca incluye el token en sí.
   */
  recognition_warning?: 'audd_invalid_token' | null;
  /** Idioma/exactitud/salvedad del IPA de la canción (null si no hay IPA). */
  ipa_info?: IpaInfo | null;
}

/** Fuente de audio para reconocimiento. */
export type AudioSource = 'microphone' | 'system';

export type SupportTicketCategory =
  | 'installation'
  | 'startup'
  | 'recognition'
  | 'lyrics'
  | 'pitch'
  | 'translation'
  | 'other';

/** Datos escritos deliberadamente por la persona que reporta un fallo. */
export interface SupportTicketDraft {
  category: SupportTicketCategory;
  testerAlias: string;
  summary: string;
  actual: string;
  steps: string;
  expected: string;
  includeDiagnostics: boolean;
}

/**
 * Estadísticas agregadas del reconocimiento (loop de mejora). Refleja el
 * contenido de userData/logs/matchlog.jsonl: aciertos por fuente, feedback
 * explícito del usuario y la última entrada registrada.
 */
export interface MatchStats {
  total: number;
  matched: number;
  noMatch: number;
  errors: number;
  correctFeedback: number;
  wrongFeedback: number;
  /** matched / (matched + noMatch + errors); 0 si aún no hay eventos decididos. */
  accuracy: number;
  bySource: Partial<Record<'audd' | 'shazam' | 'smtc' | 'manual', { total: number; matched: number }>>;
  lastEntry: {
    ts: string;
    type: string;
    source: string;
    outcome: string;
    track?: { title: string; artist: string };
  } | null;
}

/** API expuesta por el preload script al renderer. */
// ============================================================================
// Melodías de referencia del profesor (DTOs del lado renderer).
//
// Se declaran aquí y no se importan de electron/ para no cruzar el límite del
// proceso en los tipos. Son estructuralmente idénticos a los del main; si uno
// cambia, tsc rompe en preload.ts, que es exactamente donde debe romper.
// ============================================================================

export type ReferenceInstrumentDto = 'voz' | 'bajo' | 'guitarra' | 'teclado' | 'otro';

/** Curva de tono: arrays PARALELOS de tiempo (ms) y frecuencia (Hz). */
export interface ReferenceCurveDto {
  t: number[];
  f: number[];
}

export interface ReferenceMetaDto {
  id: string;
  trackKey: string;
  title: string;
  artist: string;
  label: string;
  instrument: ReferenceInstrumentDto;
  author?: string;
  createdAt: number;
  startMs: number;
  endMs: number;
  pointCount: number;
  appVersion: string;
}

export interface ReferenceMelodyDto extends ReferenceMetaDto {
  curve: ReferenceCurveDto;
}

export interface SaveReferenceDto {
  trackKey?: string;
  title?: string;
  artist?: string;
  label?: string;
  instrument?: ReferenceInstrumentDto;
  author?: string;
  curve: ReferenceCurveDto;
}

export interface DesktopApi {
  /** Plataforma del proceso main ('linux' | 'win32' | 'darwin') — decide mecanismos de drag/click-through. */
  platform: string;
  onRenderModel: (cb: (model: RenderModel) => void) => () => void;
  onSingCommand: (cb: () => void) => () => void;
  /**
   * El main pide re-identificar YA (sin esperar el ciclo de corrección): el
   * reproductor del SO avisó de un cambio de pista que el arbitraje no pudo
   * confirmar por metadata. Acorta la detección de canción nueva.
   */
  onResyncCommand: (cb: () => void) => () => void;
  /**
   * Modo tangible forzado por atajo global (Ctrl+Alt+T). Existe porque con un
   * juego a pantalla completa el overlay no recibe el hover del mouse y sin
   * esto quedaría inagarrable.
   */
  onTangibleCommand: (cb: (locked: boolean) => void) => () => void;
  loadLyrics: (title: string, artist: string) => Promise<{ ok: boolean; error?: string }>;
  retryLyrics: (title: string, artist: string) => Promise<{ ok: boolean; error?: string }>;
  importLyrics: () => Promise<{
    ok: boolean;
    canceled?: boolean;
    title?: string;
    artist?: string;
    synced?: boolean;
    lineCount?: number;
    error?: string;
  }>;
  setRecognitionPhase: (phase: 'LISTENING' | 'IDENTIFYING' | null) => Promise<{ ok: boolean }>;
  setRecognitionSource: (source: AudioSource | null) => Promise<{ ok: boolean }>;
  identifyAudio: (
    audio: ArrayBuffer,
    mimeType: string,
    recordStartedAt: number,
  ) => Promise<{ ok: boolean; matched: boolean; error?: string }>;
  correctAudio: (
    audio: ArrayBuffer,
    mimeType: string,
    recordStartedAt: number,
  ) => Promise<{
    ok: boolean;
    matched: boolean;
    changed?: boolean;
    /**
     * El fingerprint ya identificó OTRA canción pero la histéresis todavía no
     * la confirmó. El renderer lo usa para encadenar el ciclo siguiente sin
     * pausa: la confirmación llega en ~7s en vez de ~20s.
     */
    suspected?: boolean;
    error?: string;
  }>;
  stopRecognition: () => Promise<{ ok: boolean }>;
  reportLevel: (level: number) => Promise<{ ok: boolean }>;
  /**
   * Corte de pista detectado localmente por el monitor de audio (hueco de
   * silencio o cambio brusco de timbre). Es una señal INDEPENDIENTE del
   * fingerprint y del reproductor del SO: el main la usa para confirmar un
   * cambio de canción sin gastar otro ciclo de histéresis.
   */
  reportTrackBoundary: (kind: 'gap' | 'novelty', gapMs?: number) => Promise<{ ok: boolean }>;

  // Loop de mejora: feedback del usuario sobre la precisión del
  // reconocimiento + estadísticas agregadas (matchlog.jsonl en userData/logs).
  logMatchFeedback: (correct: boolean) => Promise<{ ok: boolean; resynced?: boolean; error?: string }>;
  getMatchStats: () => Promise<{ ok: boolean; stats: MatchStats | null }>;
  cacheStats: () => Promise<{ ok: boolean; entries: number; negatives: number; bytes: number }>;
  cacheClear: () => Promise<{ ok: boolean }>;

  // Sync: seek manual + offset crónico por pista
  nudgeSync: (deltaMs: number) => Promise<{ ok: boolean }>;
  seekLine: (direction: -1 | 1) => Promise<{ ok: boolean }>;
  /** "Sincronizar": libera la selección manual (hold) y devuelve el mando al auto. */
  resumeSync: () => Promise<{ ok: boolean }>;
  adjustSyncOffset: (deltaMs: number) => Promise<{ ok: boolean; offsetMs: number }>;
  getSyncOffset: () => Promise<{ ok: boolean; offsetMs: number }>;

  // Calibración global de latencia (SYNC_OFFSET_MS persistido, P2.8)
  adjustSyncCalibration: (deltaMs: number) => Promise<{ ok: boolean; offsetMs: number }>;
  getSyncCalibration: () => Promise<{ ok: boolean; offsetMs: number }>;
  /** Promueve el ajuste de la pista actual a la calibración global. */
  applyOffsetToAllTracks: () => Promise<{
    ok: boolean;
    calibrationMs: number;
    offsetMs: number;
  }>;

  // Ajustes de visualización y reconocimiento (persistidos)
  getDisplaySettings: () => Promise<{ ok: boolean; display: DisplaySettings }>;
  setDisplaySettings: (
    partial: Partial<DisplaySettings>,
  ) => Promise<{ ok: boolean; display: DisplaySettings }>;
  getRecognitionProvider: () => Promise<{ ok: boolean; provider: RecognitionProviderMode }>;
  setRecognitionProvider: (
    provider: RecognitionProviderMode,
  ) => Promise<{ ok: boolean; provider: RecognitionProviderMode }>;

  getTranslationSettings: () => Promise<{ ok: boolean; translation: TranslationSettings }>;
  setTranslationSettings: (
    partial: Partial<TranslationSettings>,
  ) => Promise<{ ok: boolean; translation: TranslationSettings }>;

  getReadingSettings: () => Promise<{ ok: boolean; reading: ReadingSettings }>;
  setReadingSettings: (
    partial: Partial<ReadingSettings>,
  ) => Promise<{ ok: boolean; reading: ReadingSettings }>;

  // Idioma de la interfaz (el main lo aplica a sus propios textos y avisa
  // por 'settings:uiLanguageChanged' cuando cambia).
  getUiLanguage: () => Promise<{ ok: boolean; language: UiLanguage }>;
  setUiLanguage: (language: UiLanguage) => Promise<{ ok: boolean; language: UiLanguage }>;
  onUiLanguageChanged: (cb: (language: UiLanguage) => void) => () => void;

  requestTranslation: () => Promise<{ ok: boolean; error?: string }>;
  exportDiagnostics: () => Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    error?: string;
  }>;
  createSupportTicket: (draft: SupportTicketDraft) => Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    ticketId?: string;
    issueOpened?: boolean;
    warning?: string;
    error?: string;
  }>;
  exportPracticeCsv: (csv: string) => Promise<{
    ok: boolean;
    canceled?: boolean;
    error?: string;
  }>;
  // --- Melodías de referencia del profesor -----------------------------
  // La curva de tono queda SOLO en este PC. Compartirla con el alumno es
  // exportar un archivo; la app nunca la sube a ninguna parte.
  listReferences: (trackKey?: string) => Promise<{ ok: boolean; items: ReferenceMetaDto[] }>;
  getReferenceForTrack: (
    trackKey: string,
  ) => Promise<{ ok: boolean; reference: ReferenceMelodyDto | null }>;
  saveReference: (input: SaveReferenceDto) => Promise<{
    ok: boolean;
    reference?: ReferenceMetaDto;
    error?: string;
  }>;
  deleteReference: (id: string) => Promise<{ ok: boolean }>;
  /** Abre en el explorador la carpeta local de referencias (profesor + karaoke). */
  openReferencesFolder: () => Promise<{ ok: boolean; error?: string }>;
  exportReference: (id: string) => Promise<{ ok: boolean; canceled?: boolean; error?: string }>;
  importReference: () => Promise<{
    ok: boolean;
    canceled?: boolean;
    reference?: ReferenceMetaDto;
    error?: string;
  }>;

  openBetaGuide: () => Promise<{ ok: boolean; error?: string }>;
  openPrivacyNotice: () => Promise<{ ok: boolean; error?: string }>;

  // Window controls
  close: () => Promise<{ ok: boolean }>;
  setSize: (width: number, height: number) => Promise<{ ok: boolean }>;
  getSize: () => Promise<{ ok: boolean; width: number; height: number }>;
  getWindowBounds: () => Promise<{ ok: boolean; x: number; y: number; width: number; height: number }>;
  setWindowBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<{ ok: boolean }>;
  /**
   * Redimensionado desde un borde/esquina ('n','s','e','w','ne','nw','se','sw').
   * El main calcula los bounds desde los del inicio con el cursor real; las
   * coordenadas del renderer solo se usan donde el main no ve el cursor (Wayland).
   */
  resizeBegin?: (edge: string, screenX: number, screenY: number) => Promise<{ ok: boolean }>;
  resizeUpdate?: (screenX: number, screenY: number) => Promise<{ ok: boolean }>;
  resizeEnd?: () => Promise<{ ok: boolean }>;
  /** Rueda con la pestañita agarrada: escala la ventana (deltaY < 0 agranda). */
  dragWheel?: (deltaY: number) => Promise<{ ok: boolean }>;
  getPosition: () => Promise<{ ok: boolean; x: number; y: number }>;
  setPosition: (x: number, y: number) => Promise<{ ok: boolean }>;
  /**
   * `managedDrag`: el main sabe arrastrar la ventana siguiendo al cursor
   * (Linux + Hyprland). Sin eso, en Wayland el handle usa el arrastre del
   * compositor (-webkit-app-region) y Windows su loop con setPosition.
   */
  getWindowCapabilities?: () => Promise<{ ok: boolean; managedDrag: boolean }>;
  beginWindowDrag?: () => Promise<{ ok: boolean }>;
  endWindowDrag?: () => Promise<{ ok: boolean; moved: boolean }>;
  /**
   * Linux/Hyprland: posición del asa dentro de la ventana. Mientras el widget
   * deja pasar los clics no recibe eventos del mouse; el main vigila el cursor
   * y le devuelve la entrada cuando pasa sobre el asa (en Windows lo resuelve
   * setIgnoreMouseEvents con forward).
   */
  setHandleRect?: (rect: { x: number; y: number; width: number; height: number } | null) => Promise<{ ok: boolean }>;
  setClickThrough: (ignore: boolean) => Promise<{ ok: boolean }>;
  setCollapsed: (collapsed: boolean) => Promise<{ ok: boolean; collapsed: boolean }>;
}
