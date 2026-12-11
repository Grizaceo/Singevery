// ============================================================================
// idleCollapse.ts — minimizar a la pastilla (SING) cuando no hay nada que
// acompañar.
//
// Si durante un rato no suena ninguna canción con letra (no se reconoce nada,
// el reproductor está en pausa o la canción terminó) y nadie toca el HUD, el
// widget ya no está aportando: se encoge a la pastilla del símbolo de música.
// El reconocimiento sigue escuchando; cuando vuelve a sonar letra, el widget
// se reabre solo (en modo fantasma, como la apertura automática) si el usuario
// tiene activado "abrirse solo al reconocer".
//
// Lógica pura y testeable: App.tsx la conecta con el temporizador genérico de
// inactividad (AutoGhostTimer) y con el RenderModel (`lyrics_playing`).
// ============================================================================

/** Opciones de espera (minutos) que ofrece Ajustes. */
export const IDLE_COLLAPSE_OPTIONS_MIN = [2, 5, 10, 20] as const;

export const DEFAULT_IDLE_COLLAPSE_MIN = 5;

/** Opción válida más cercana (para prefs guardadas a mano o de otra versión). */
export function nearestIdleCollapseOption(minutes: number): number {
  let best: number = IDLE_COLLAPSE_OPTIONS_MIN[0];
  for (const option of IDLE_COLLAPSE_OPTIONS_MIN) {
    if (Math.abs(minutes - option) < Math.abs(minutes - best)) best = option;
  }
  return best;
}

/**
 * La cuenta atrás solo corre con el widget abierto, sin paneles ni modo
 * tangible (el usuario lo está usando) y sin letra sonando. El modo fantasma
 * NO la detiene: un widget intangible sin nada que mostrar también estorba.
 */
export function idleCollapseEligible(s: {
  collapsed: boolean;
  tangible: boolean;
  settingsOpen: boolean;
  welcomeOpen: boolean;
  manualSearchOpen: boolean;
  lyricsPlaying: boolean;
}): boolean {
  return !(
    s.collapsed ||
    s.tangible ||
    s.settingsOpen ||
    s.welcomeOpen ||
    s.manualSearchOpen ||
    s.lyricsPlaying
  );
}

/** Letra sonando de forma sostenida antes de reabrir: un aviso del sistema o
 *  un sonido suelto reanuda el reloj un instante y no debe abrir el widget. */
export const IDLE_REOPEN_SUSTAIN_MS = 5_000;

export interface IdleReopenState {
  /** Desde cuándo hay letra sonando sin interrupción (null = no suena). */
  playingSince: number | null;
}

/**
 * Decide si un widget minimizado POR INACTIVIDAD debe reabrirse. Solo aplica a
 * esa minimización: si el usuario lo minimizó a mano, manda su decisión (la
 * apertura por canción nueva sigue su propia regla, autoOpenAction).
 * Devuelve el estado nuevo y si hay que reabrir. Función pura.
 */
export function idleReopenStep(
  state: IdleReopenState,
  s: {
    collapsed: boolean;
    idleCollapsed: boolean;
    lyricsPlaying: boolean;
    openOnRecognize: boolean;
    now: number;
  },
  sustainMs = IDLE_REOPEN_SUSTAIN_MS,
): { state: IdleReopenState; reopen: boolean } {
  if (!s.collapsed || !s.idleCollapsed || !s.lyricsPlaying) {
    return { state: { playingSince: null }, reopen: false };
  }
  const playingSince = state.playingSince ?? s.now;
  const reopen = s.openOnRecognize && s.now - playingSince >= sustainMs;
  return { state: { playingSince }, reopen };
}
