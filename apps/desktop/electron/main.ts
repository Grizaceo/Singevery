// ============================================================================
// main.ts — entry point del proceso main de Electron.
//
// Crea la ventana del widget: transparente, sin bordes, siempre encima,
// arrastrable, no aparece en la barra de tareas.
// Arranca el StateStore que emite el RenderModel al renderer por IPC.
//
// Fase 0: solo muestra el estado inicial ("Esperando música...").
// Fases 2-4 enchufarán reconocimiento + letras en StateStore.
// ============================================================================

import { app, BrowserWindow, dialog, ipcMain, shell, session, globalShortcut, screen } from 'electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'path';
import { pathToFileURL } from 'node:url';
import { StateStore } from './core/stateStore';
import { MatchLog, recognitionLogFields } from './core/matchLog';
import { loadDotEnv } from './services/env';
import {
  createPersistentSettings,
  NULL_OFFSET_STORE,
  NULL_CALIBRATION_STORE,
  NULL_DISPLAY_STORE,
  NULL_RECOGNITION_PROVIDER_STORE,
  NULL_TRANSLATION_STORE,
  NULL_READING_STORE,
  NULL_UI_LANGUAGE_STORE,
  type AppSettings,
  type OffsetStore,
  type CalibrationStore,
  type DisplayStore,
  type RecognitionProviderStore,
  type TranslationStore,
  type ReadingStore,
  type UiLanguageStore,
} from './services/settings';
import { RecognitionService } from './services/recognition/recognitionService';
import { FileLyricsCache } from './services/cache/lyricsCache';
import { LyricsService } from './services/lyrics/lyricsService';
import { SmtcReader } from './services/smtc/smtcReader';
import { MprisReader } from './services/mpris/mprisReader';
import { HyprlandWindow, isHyprlandSession, luaString, monitorWorkArea, shellQuote } from './services/linux/hyprland';
import { parseCliCommand, type CliCommand } from './services/cliCommands';
import { sampleSurroundingLuminance } from './services/linux/screenSample';
import { resolveSmtcSidecar } from './services/smtc/smtcPath';
import { WakeWordReader } from './services/wakeword/wakeWordReader';
import { LlmRuntime } from './services/llm/llmRuntime';
import { EmbeddedTranslationStore } from './services/llm/embeddedTranslationStore';
import { resolveLlmServer, resolveLlmModel, DEFAULT_MODEL_URL } from './services/llm/llmPath';
import { downloadModel } from './services/llm/modelDownloader';
import {
  pillBounds,
  expandedBounds,
  resolveInitialWindowBounds,
  isWindowBoundsVisible,
  PILL_WIDTH,
  PILL_HEIGHT,
  resizeExpandedWindow,
  resizeFromEdge,
  isResizeEdge,
  wheelScaleFactor,
  scaleRectAround,
  EXPANDED_MIN_WIDTH,
  EXPANDED_MIN_HEIGHT,
  type ResizeEdge,
  defaultHandleRect,
  handleVisibilityOffset,
  type Rect,
} from './services/windowLayout';
import type { RecognitionPhase } from './core/stateStore';
import { setupContentSecurityPolicy } from './csp';
import { AutoContrastService } from './services/autoContrast';
import { getLogFilePath, initAppLogger, isBrokenPipe, readRecentLog } from './services/appLogger';
import { parseImportedLyrics } from './services/importLyrics';
import {
  resolveDiagnosticsPort,
  startDiagnosticsServer,
  type DiagnosticsServerHandle,
} from './services/diagnostics/diagnosticsServer';
import {
  ReferenceStore,
  buildReferenceFile,
  parseReferenceFile,
  suggestedFileName,
  toMeta,
  type SaveReferenceInput,
} from './services/references/referenceStore';
import {
  MAX_REFERENCE_FILE_BYTES,
  REFERENCE_FILE_EXTENSION,
  type ReferenceMelody,
  type ReferenceMeta,
} from './services/references/referenceTypes';
import { romanizeTimedLyrics } from './services/romanize';
import {
  buildSupportIssueUrl,
  buildSupportTicketFile,
  createSupportTicketId,
  validateSupportTicketDraft,
} from './services/supportTicket';
import type { SupportTicketDraft } from '../src/types';
import { DEFAULT_LOCALE, getLocale, normalizeLocale, setLocale, t } from '../src/i18n';

const isDev = process.env.NODE_ENV === 'development' || !!process.env.VITE_DEV_SERVER_URL;
const devServerUrl = process.env.VITE_DEV_SERVER_URL ?? 'http://localhost:5173';
/** URL exacta de la UI empaquetada (producción): única navegación permitida. */
const appIndexUrl = pathToFileURL(path.join(__dirname, '..', '..', 'dist', 'index.html')).href;

/** S3: destinos externos permitidos para openExternal (https únicamente). */
const ALLOWED_EXTERNAL_HOSTS = new Set(['github.com', 'www.tofugu.com']);

/**
 * S3: abre URLs externas SOLO si son https a destinos permitidos. Cualquier
 * otro protocolo (file:, ms-*, etc.) u host se bloquea: un window.open o un
 * enlace manipulado no debe poder escapar del widget.
 * Rechaza (no resuelve) cuando bloquea: el llamador debe saber que el enlace
 * no se abrió (BAJA 9 del audit Opus).
 */
function openExternalSafe(url: string): Promise<void> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) {
      return shell.openExternal(url);
    }
  } catch {
    /* URL inválida */
  }
  console.warn(`[main] openExternal bloqueado (destino no permitido): ${url}`);
  return Promise.reject(new Error(t('errors.destinationNotAllowed', { url })));
}

/** S2: la ventana solo navega a su propia UI. Comparación exacta, no prefijo
 *  (MEDIA 8 del audit Opus): startsWith('file://') permitía cualquier ruta
 *  local y startsWith(devServerUrl) aceptaba localhost:5173.evil.com. */
function isAllowedNavigation(url: string): boolean {
  try {
    if (isDev) {
      return new URL(url).origin === new URL(devServerUrl).origin;
    }
    return url.split('#')[0].split('?')[0] === appIndexUrl;
  } catch {
    return false;
  }
}

/** BAJA 12: defensa en profundidad — solo el frame principal de la ventana
 *  puede invocar IPC que muta estado o abre URLs. Con sandbox +
 *  contextIsolation no hay camino práctico para un webContents ajeno, pero
 *  si la navegación restringida fallara, esto sigue cerrando la puerta. */
function isTrustedSender(event: Electron.IpcMainInvokeEvent): boolean {
  return !!mainWindow && !mainWindow.isDestroyed() && event.senderFrame === mainWindow.webContents.mainFrame;
}

/** Debe llamarse antes de app.whenReady(). */
function configureElectronRuntime(): void {
  if (process.platform === 'linux') app.setDesktopName(`${LINUX_DESKTOP_NAME}.desktop`);
  if (process.env.ELECTRON_DISABLE_GPU === '1') {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-sandbox');
  }
}

let mainWindow: BrowserWindow | null = null;
let stateStore: StateStore | null = null;
let matchLog: MatchLog | null = null;
let lyricsCache: FileLyricsCache | null = null;
let smtcReader: SmtcReader | null = null;
/** Linux: reproductor del SO vía MPRIS (el papel de SMTC en Windows). */
let mprisReader: MprisReader | null = null;
/**
 * Linux/Hyprland: control de la propia ventana por IPC del compositor. En
 * Wayland Electron no puede posicionarse ni ser "siempre encima" solo; null
 * fuera de Hyprland (el compositor decide y la app sigue funcionando).
 */
let hyprland: HyprlandWindow | null = null;
let wakeWordReader: WakeWordReader | null = null;
let llmRuntime: LlmRuntime | null = null;
let recognitionService: RecognitionService | null = null;
let autoContrast: AutoContrastService | null = null;
let appSettings: AppSettings | null = null;
/** Endpoint HTTP de diagnóstico (solo si SINGEVERY_DEBUG_PORT está puesto). */
let diagnosticsServer: DiagnosticsServerHandle | null = null;
/** Melodías de referencia grabadas por el profesor (solo curva, solo local). */
let referenceStore: ReferenceStore | null = null;
/** Arranque del proceso: base del uptime que reporta /debug. */
const processStartedAt = Date.now();
/** Bounds expandidos guardados al colapsar a pill; se restauran al expandir. */
let savedBounds: Rect | null = null;
let boundsSaveTimer: NodeJS.Timeout | null = null;
/** Época de reconocimiento: se incrementa al detener; invalida identificaciones en vuelo (F2). */
let recognitionEpoch = 0;

/** Tamaño expandido por defecto (coincide con createWindow). */
const EXPANDED_WIDTH = 760;
const SUPPORT_ISSUES_URL = 'https://github.com/Grizaceo/Singevery/issues/new';
const EXPANDED_HEIGHT = 560;
/** Acelerador del atajo SING (expandir + reconocer). */
const SING_ACCELERATOR = 'Ctrl+Alt+S';
/** Fuerza el modo tangible (agarrar el widget sin depender del hover). */
const TANGIBLE_ACCELERATOR = 'Ctrl+Alt+T';
/** Píxeles que se mueve el widget con cada pulsación de flecha. */
const MOVE_STEP_PX = 40;
/**
 * Nombre del .desktop en Linux = app_id de Wayland (la "class" de Hyprland).
 * Fijo para que dev y empaquetado se identifiquen igual (electron-builder
 * instala singevery.desktop; ver electron-builder.yml → linux.executableName).
 */
const LINUX_DESKTOP_NAME = 'singevery';
/** Límite defensivo para documentos de letra abiertos desde disco. */
const MAX_IMPORTED_LYRICS_BYTES = 2 * 1024 * 1024;

/**
 * Modo tangible forzado.
 *
 * Normalmente el widget alterna click-through según el hover del handle. Eso
 * falla cuando hay un juego a pantalla completa: el juego captura el mouse, el
 * overlay nunca recibe el hover y por tanto NUNCA se vuelve agarrable — no hay
 * forma de moverlo si estorba. Este bloqueo se activa por atajo de teclado (no
 * necesita mouse) y mientras esté puesto el widget ignora las peticiones de
 * click-through del renderer: manda el teclado.
 */
let tangibleLock = false;

function collectDiagnostics(includeRecentLog = true): Record<string, unknown> {
  const cache = lyricsCache?.stats() ?? { entries: 0, negatives: 0, bytes: 0 };
  return {
    generatedAt: new Date().toISOString(),
    app: {
      name: app.getName(),
      version: app.getVersion(),
      packaged: app.isPackaged,
    },
    system: {
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
    configuration: {
      recognitionProvider:
        appSettings?.recognitionProviderStore.get() ?? NULL_RECOGNITION_PROVIDER_STORE.get(),
      translationProvider:
        appSettings?.translationStore.get().provider ?? NULL_TRANSLATION_STORE.get().provider,
      reading: appSettings?.readingStore.get() ?? NULL_READING_STORE.get(),
      hasAuddToken: Boolean(process.env.AUDD_API_TOKEN),
      smtcSidecarConfigured: Boolean(process.env.SMTC_SIDECAR),
      mediaSession: process.platform === 'linux' ? 'mpris' : 'smtc',
    },
    cache,
    logFile: includeRecentLog && getLogFilePath() ? path.basename(getLogFilePath()!) : null,
    recentLog: includeRecentLog ? readRecentLog() : null,
  };
}

async function openBundledDocument(filename: string): Promise<{ ok: boolean; error?: string }> {
  const candidates = [
    path.join(path.dirname(app.getPath('exe')), filename),
    path.join(app.getAppPath(), filename),
    path.join(process.cwd(), filename),
  ];
  const documentPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!documentPath) return { ok: false, error: t('errors.documentNotFound', { file: filename }) };
  const error = await shell.openPath(documentPath);
  return error ? { ok: false, error } : { ok: true };
}

function createWindow(): BrowserWindow {
  const windowed = process.env.ESPEJO_WINDOWED === '1'; // EXPERIMENTO 17-sep: overlay también en Linux (antes: forzado windowed)
  const overlay = !windowed;

  const saved = appSettings?.windowBoundsStore.get() ?? null;
  const primary = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays().map((d) => d.bounds);
  const initialBounds = resolveInitialWindowBounds(
    saved,
    displays,
    primary.workArea,
    EXPANDED_WIDTH,
    EXPANDED_HEIGHT,
    isDev,
  );

  if (saved && !isWindowBoundsVisible(saved, displays)) {
    appSettings?.windowBoundsStore.set(null);
    if (isDev) {
      console.warn('[main] windowBounds guardados fuera de pantalla; reseteados:', saved);
    }
  } else if (isDev && saved) {
    console.log('[main] Dev: ignorando windowBounds guardados, centrando en monitor primario');
  }

  if (isDev) {
    console.log(`[main] Ventana en x=${initialBounds.x} y=${initialBounds.y} ${initialBounds.width}x${initialBounds.height}`);
  }
  // Wayland ignora x/y del constructor: Hyprland la coloca al mapearla.
  if (hyprland) targetBounds = initialBounds;

  const win = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: 320,
    minHeight: 200,
    title: 'Singevery',
    frame: overlay ? false : true,
    transparent: overlay,
    backgroundColor: overlay ? '#00000000' : '#0e0e12',
    resizable: !overlay, // overlay usa window:setSize por IPC; windowed permite resize nativo
    alwaysOnTop: overlay,
    skipTaskbar: overlay,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // S2: renderer aislado; el preload solo usa contextBridge/ipcRenderer
    },
  });

  // Nivel de "siempre encima" más alto que el normal: sin esto el widget queda
  // POR DEBAJO de los juegos en pantalla completa sin bordes (el modo habitual
  // hoy). No ayuda con pantalla completa exclusiva, donde el juego se adueña
  // del display y ninguna ventana puede dibujarse encima.
  if (overlay) win.setAlwaysOnTop(true, 'screen-saver');
  appliedSize = { width: initialBounds.width, height: initialBounds.height };

  const showFallback = setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) {
      console.warn('[main] ready-to-show no disparó; forzando show()');
      win.show();
      win.focus();
    }
  }, 3000);

  win.once('ready-to-show', () => {
    clearTimeout(showFallback);
    win.show();
    win.focus();
    if (!hyprland) void ensureHandleVisible('inicio');
  });
  if (!hyprland) {
    // Windows/X11: 'move' llega durante el arrastre; se verifica al asentarse.
    let moveSettle: ReturnType<typeof setTimeout> | null = null;
    win.on('move', () => {
      if (moveSettle) clearTimeout(moveSettle);
      moveSettle = setTimeout(() => void ensureHandleVisible('movimiento'), 400);
    });
  }
  win.once('closed', () => clearTimeout(showFallback));
  if (hyprland) {
    win.once('show', () => void onHyprlandWindowMapped(win));
    // Red de seguridad del arrastre gestionado: perder el foco lo termina.
    win.on('blur', () => void hyprland?.endDrag());
  }

  // Abrir links externos en el navegador, no dentro del widget. S3: solo
  // https a destinos permitidos; file: y protocolos arbitrarios se bloquean.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // openExternalSafe rechaza cuando bloquea (BAJA 9): el rechazo es
    // esperado aquí — el enlace no se abre y el usuario no ve nada.
    void openExternalSafe(url).catch(() => {});
    return { action: 'deny' };
  });

  // S2: la ventana solo navega a su propia UI (dev server en desarrollo,
  // file:// local en producción). Comparación EXACTA, no prefijo (MEDIA 8 del
  // audit Opus): startsWith('file://') permitía cualquier ruta local y
  // startsWith(devServerUrl) aceptaba localhost:5173.evil.com.
  // (will-frame-navigate no existe en los typings de Electron 43; will-navigate
  // cubre la navegación del frame principal, que es la única que puede salir
  // de la UI local.)
  const blockNavigation = (event: { preventDefault(): void }, url: string): void => {
    if (!isAllowedNavigation(url)) {
      console.warn(`[main] Navegación bloqueada: ${url}`);
      event.preventDefault();
    }
  };
  win.webContents.on('will-navigate', blockNavigation);

  if (isDev) {
    win.loadURL(devServerUrl);
    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      console.error(
        `[main] No se pudo cargar ${devServerUrl} (${errorCode}: ${errorDescription}). ` +
          '¿Vite está corriendo? Prueba npm run dev:kill && npm run dev:electron',
      );
    });
    if (process.env.OPEN_DEVTOOLS === '1') {
      win.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
  }

  attachWindowBoundsPersistence(win);

  return win;
}

/** Persiste posición/tamaño expandido (debounced) al mover o redimensionar. */
function attachWindowBoundsPersistence(win: BrowserWindow): void {
  win.on('move', () => scheduleBoundsSave(win));
  win.on('resize', () => scheduleBoundsSave(win));
}

function scheduleBoundsSave(win: BrowserWindow): void {
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    void currentBounds().then((b) => saveWindowBounds(win, b));
  }, 400);
}

function saveWindowBounds(win: BrowserWindow, b: Rect | null): void {
  if (!appSettings || win.isDestroyed() || !b) return;
  if (b.width === PILL_WIDTH && b.height === PILL_HEIGHT) return;
  appSettings.windowBoundsStore.set(b);
}

// ----------------------------------------------------------------------------
// Bounds de la ventana. En Windows (y X11) Electron los conoce y los aplica.
// En Wayland no: getBounds() da x=y=0 y setBounds() solo cambia el tamaño. En
// Hyprland la posición real se lee y se aplica por su IPC; en otro compositor
// Wayland manda el compositor.
// ----------------------------------------------------------------------------

/** Últimos bounds pedidos (Hyprland coloca la ventana ahí al mapearla). */
let targetBounds: Rect | null = null;
/** true cuando Hyprland ya ve la ventana (se puede mover por IPC). */
let windowMapped = false;
/** Serializa colapsar/expandir: cada paso lee los bounds que dejó el anterior. */
let windowOps: Promise<unknown> = Promise.resolve();

function serializeWindowOp<T>(op: () => Promise<T>): Promise<T> {
  const next = windowOps.then(op, op);
  windowOps = next.catch(() => {});
  return next;
}

/** Posición y tamaño reales de la ventana. */
async function currentBounds(): Promise<Rect> {
  if (hyprland) {
    const real = windowMapped ? await hyprland.getBounds() : null;
    if (real) return real;
    if (targetBounds) return targetBounds;
  }
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : { x: 0, y: 0, width: 0, height: 0 };
}

/** Área útil del monitor que contiene `rect` (sin barras del escritorio). */
async function workAreaFor(rect: Rect): Promise<Rect> {
  return (await hyprland?.workAreaFor(rect)) ?? screen.getDisplayMatching(rect).workArea;
}

/** Aplica bounds completos: tamaño por Electron, posición por Hyprland si hace falta. */
async function applyBounds(rect: Rect): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setBounds(rect);
  appliedSize = { width: rect.width, height: rect.height };
  if (!hyprland) return;
  targetBounds = rect;
  if (windowMapped) await hyprland.placeAfterResize(rect);
}

/** Áreas útiles de TODOS los monitores (sin barras del escritorio). */
async function allWorkAreas(): Promise<Rect[]> {
  if (hyprland) {
    const monitors = await hyprland.monitors();
    if (monitors.length > 0) return monitors.map(monitorWorkArea);
  }
  return screen.getAllDisplays().map((d) => d.workArea);
}

let ensuringHandle = false;

/**
 * Garantiza que la pestañita (handle) quede dentro de la pantalla.
 *
 * Es la única vía para agarrar el widget cuando deja pasar los clics: si la
 * ventana queda con su parte de arriba fuera de la pantalla (caso real 17-11
 * en Hyprland: y = −100), el widget se vuelve intangible sin forma de
 * recuperarlo salvo cerrarlo. Se llama tras cambios de tamaño, arrastres,
 * atajos de mover, cambios de monitor, al arrancar y de forma periódica; mueve
 * la ventana lo mínimo para que la pestañita se vea entera (con margen).
 */
async function ensureHandleVisible(reason: string): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed() || ensuringHandle) return;
  if (hyprland && (!windowMapped || hyprland.isDragging)) return;
  ensuringHandle = true;
  try {
    const bounds = await currentBounds();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const handle = handleRect ?? defaultHandleRect(bounds.width);
    const { dx, dy } = handleVisibilityOffset(bounds, handle, await allWorkAreas());
    if (dx === 0 && dy === 0) return;
    const x = Math.round(bounds.x + dx);
    const y = Math.round(bounds.y + dy);
    console.log(`[ventana] pestañita fuera de pantalla (${reason}) → se mueve dx=${dx} dy=${dy} a ${x},${y}`);
    if (hyprland) await hyprland.moveTo(x, y);
    else mainWindow.setPosition(x, y);
    if (!mainWindow.isDestroyed()) scheduleBoundsSave(mainWindow);
  } catch (err) {
    console.warn('[ventana] no se pudo verificar la pestañita:', err);
  } finally {
    ensuringHandle = false;
  }
}

/** Arrastre de redimensionado o movimiento en curso (bordes, esquinas o pestañita). */
interface ResizeSession {
  edge: ResizeEdge;
  start: Rect;
  /** Cursor global al empezar; null donde el main no lo conoce (Wayland). */
  cursor: { x: number; y: number } | null;
  /** screenX/screenY del renderer al empezar y en el último paso (fallback en Wayland). */
  rendererStart: { x: number; y: number };
  rendererLast: { x: number; y: number };
  /** Bounds que tiene la ventana: los del inicio y luego los últimos aplicados. */
  lastApplied: Rect;
}
let resizeSession: ResizeSession | null = null;

/**
 * Último tamaño que la app fijó a la ventana. En Windows con escalado,
 * getBounds() devuelve el tamaño redondeado hacia arriba (1–2 px más) y
 * re-aplicarlo agrandaba la ventana en cada clic rápido de la pestañita.
 * Si lo leído está a ≤2 px de lo fijado, se usa lo fijado.
 */
let appliedSize: { width: number; height: number } | null = null;
const SIZE_ROUNDING_SLACK_PX = 2;

function withStableSize(b: Rect): Rect {
  const a = appliedSize;
  if (
    a &&
    Math.abs(b.width - a.width) <= SIZE_ROUNDING_SLACK_PX &&
    Math.abs(b.height - a.height) <= SIZE_ROUNDING_SLACK_PX
  ) {
    return { ...b, width: a.width, height: a.height };
  }
  return b;
}

/** Desplazamiento del cursor desde el inicio de la sesión. */
function resizeSessionDelta(s: ResizeSession): { dx: number; dy: number } {
  if (s.cursor) {
    const p = screen.getCursorScreenPoint();
    return { dx: p.x - s.cursor.x, dy: p.y - s.cursor.y };
  }
  return { dx: s.rendererLast.x - s.rendererStart.x, dy: s.rendererLast.y - s.rendererStart.y };
}

/** Aplica los bounds de un paso de la sesión (con el límite de la pestañita al mover). */
async function applyResizeSessionRect(s: ResizeSession, target: Rect): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let rect = target;
  if (s.edge === 'move' && !hyprland) {
    // Límite duro: la pestañita nunca puede quedar fuera de la pantalla.
    const off = handleVisibilityOffset(
      rect,
      handleRect ?? defaultHandleRect(rect.width),
      screen.getAllDisplays().map((d) => d.workArea),
    );
    rect = { ...rect, x: rect.x + off.dx, y: rect.y + off.dy };
  }
  // Sin cambios respecto del inicio (clic sin arrastrar, o el borde topado en
  // el mínimo): no tocar la ventana. Re-aplicar los mismos bounds en Windows
  // con escalado la agrandaba un poco cada vez.
  if (
    rect.x === s.lastApplied.x &&
    rect.y === s.lastApplied.y &&
    rect.width === s.lastApplied.width &&
    rect.height === s.lastApplied.height
  ) {
    return;
  }
  // Linux con resizable:false fija mínimo = máximo al tamaño actual: bajarlo
  // antes de cada cambio (ver resizeExpandedWindow).
  mainWindow.setMinimumSize(EXPANDED_MIN_WIDTH, EXPANDED_MIN_HEIGHT);
  await applyBounds(rect);
  s.lastApplied = rect;
}

/** El main conoce el cursor global en Windows, macOS y X11, no en Wayland. */
function nativeCursorAvailable(): boolean {
  return !(process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland');
}

/** Tras una ráfaga de setSize (arrastre del agarre), verificar una sola vez. */
let resizeSettleTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleHandleCheckAfterResize(): void {
  if (resizeSettleTimer) clearTimeout(resizeSettleTimer);
  resizeSettleTimer = setTimeout(() => {
    resizeSettleTimer = null;
    void ensureHandleVisible('cambio de tamaño');
  }, 300);
}

/** Centra la ventana en el monitor donde está (center() es no-op en Wayland). */
async function centerWindow(): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!hyprland) {
    mainWindow.center();
    return;
  }
  const cur = await currentBounds();
  const wa = await workAreaFor(cur);
  await hyprland.moveTo(wa.x + (wa.width - cur.width) / 2, wa.y + (wa.height - cur.height) / 2);
}

/**
 * Hyprland ya mapeó la ventana: llevarla a su posición (lo que en Windows hace
 * x/y del constructor), darle foco, registrar los atajos (necesitan la
 * dirección de la ventana) y vigilar su posición para persistirla: los
 * arrastres del compositor no emiten 'move' en Electron.
 */
async function onHyprlandWindowMapped(win: BrowserWindow): Promise<void> {
  if (!hyprland || !(await hyprland.waitForWindow()) || win.isDestroyed()) return;
  windowMapped = true;
  if (targetBounds) await hyprland.placeAfterResize(targetBounds);
  await hyprland.focus();
  await registerHyprlandShortcuts();
  await ensureHandleVisible('inicio');

  let last = '';
  const watch = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(watch);
      return;
    }
    void hyprland?.getBounds().then((b) => {
      const key = b ? `${b.x},${b.y},${b.width},${b.height}` : '';
      if (!b || key === last) return;
      last = key;
      saveWindowBounds(win, b);
      // Los arrastres del compositor (Super+arrastre, reglas de ventana) no
      // pasan por la app: si dejaron la pestañita fuera, se corrige aquí.
      void ensureHandleVisible('vigilancia');
    });
  }, 3000);
  watch.unref?.();
}

// ----------------------------------------------------------------------------
// Click-through en Hyprland. En Windows setIgnoreMouseEvents(true, {forward})
// deja pasar los clics y aun así entrega el movimiento, así pasar sobre el asa
// devuelve el control. En Hyprland el paso lo da no_focus (ver
// HyprlandWindow.setPassthrough) y con él no llega ningún evento: el main
// vigila el cursor y quita el paso mientras está sobre el asa. En cuanto el
// renderer ve el hover (mouseenter), pide dejar de ser atravesable y la
// vigilancia se detiene; al salir del asa lo vuelve a pedir.
// ----------------------------------------------------------------------------

/** Rect del asa relativo a la ventana, en px lógicos (lo informa el renderer). */
let handleRect: Rect | null = null;
/** Generación de la vigilancia: cambia al detenerla e invalida ticks en vuelo. */
let clickThroughGen = 0;
let clickThroughWatching = false;
/** Margen alrededor del asa: apuntarle a 56×20 px exactos sería incómodo. */
const HANDLE_HOVER_MARGIN_PX = 8;
const CLICK_THROUGH_POLL_MS = 40;
/** La ventana casi no se mueve mientras es atravesable (solo con los atajos). */
const CLICK_THROUGH_BOUNDS_REFRESH_MS = 1000;

function setHyprlandClickThrough(requested: boolean): void {
  if (!hyprland) return;
  if (!requested) {
    clickThroughGen += 1;
    clickThroughWatching = false;
    void hyprland.setPassthrough(false);
    return;
  }
  if (clickThroughWatching) return;
  clickThroughWatching = true;
  const gen = ++clickThroughGen;
  let bounds: Rect | null = null;
  let boundsAt = 0;
  const tick = async (): Promise<void> => {
    if (!hyprland || gen !== clickThroughGen || !mainWindow || mainWindow.isDestroyed()) return;
    if (!bounds || Date.now() - boundsAt > CLICK_THROUGH_BOUNDS_REFRESH_MS) {
      bounds = (await hyprland.getBounds()) ?? bounds;
      boundsAt = Date.now();
    }
    const cursor = await hyprland.cursorPos();
    if (gen !== clickThroughGen) return;
    const m = HANDLE_HOVER_MARGIN_PX;
    const overHandle =
      bounds != null &&
      cursor != null &&
      handleRect != null &&
      cursor.x >= bounds.x + handleRect.x - m &&
      cursor.x <= bounds.x + handleRect.x + handleRect.width + m &&
      cursor.y >= bounds.y + handleRect.y - m &&
      cursor.y <= bounds.y + handleRect.y + handleRect.height + m;
    await hyprland.setPassthrough(!overHandle);
    if (gen === clickThroughGen) setTimeout(() => void tick(), CLICK_THROUGH_POLL_MS);
  };
  void tick();
}

/** Comando de shell que llega a ESTA instancia (segunda instancia + argv). */
function singeveryCommand(flag: string): string {
  // AppImage: process.execPath vive en un montaje temporal; APPIMAGE es la ruta estable.
  const exe = process.env.APPIMAGE || process.execPath;
  const args = app.isPackaged ? [flag] : [app.getAppPath(), flag];
  return [exe, ...args].map(shellQuote).join(' ');
}

/** 'Ctrl+Alt+S' → 'CTRL + ALT + S' (sintaxis de binds de Hyprland). */
function hyprlandKeys(accelerator: string): string {
  return accelerator
    .split('+')
    .map((part) => part.trim().toUpperCase())
    .join(' + ');
}

/**
 * Atajos globales en Hyprland: los mismos de Windows. SING y tangible pasan
 * por la instancia única (--sing / --tangible); mover la ventana lo hace el
 * compositor directo, sin ida y vuelta por la app.
 */
async function registerHyprlandShortcuts(): Promise<void> {
  const win = hyprland?.windowSelector();
  if (!hyprland || !win) return;
  const exec = (flag: string): string => `hl.dsp.exec_cmd(${luaString(singeveryCommand(flag))})`;
  const move = (dx: number, dy: number): string =>
    `hl.dsp.window.move({ window = ${win}, x = ${dx}, y = ${dy}, relative = true })`;
  await hyprland.registerBinds([
    { keys: hyprlandKeys(SING_ACCELERATOR), description: 'SING', dispatcher: exec('--sing') },
    { keys: hyprlandKeys(TANGIBLE_ACCELERATOR), description: 'modo tangible', dispatcher: exec('--tangible') },
    { keys: 'CTRL + ALT + LEFT', description: 'mover a la izquierda', dispatcher: move(-MOVE_STEP_PX, 0), repeating: true },
    { keys: 'CTRL + ALT + RIGHT', description: 'mover a la derecha', dispatcher: move(MOVE_STEP_PX, 0), repeating: true },
    { keys: 'CTRL + ALT + UP', description: 'mover arriba', dispatcher: move(0, -MOVE_STEP_PX), repeating: true },
    { keys: 'CTRL + ALT + DOWN', description: 'mover abajo', dispatcher: move(0, MOVE_STEP_PX), repeating: true },
  ]);
}

function setupMediaPermissions(): void {
  // S2: solo la ventana principal de la app puede pedir permisos de captura.
  // Un frame ajeno (ventana emergente, contenido inyectado) no recibe nada.
  const isTrustedFrame = (wc: Electron.WebContents | null): boolean => {
    if (!wc || wc.isDestroyed()) return false;
    return mainWindow !== null && !mainWindow.isDestroyed() && wc === mainWindow.webContents;
  };

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    if (!isTrustedFrame(wc)) {
      callback(false);
      return;
    }
    callback(permission === 'media' || (permission as string) === 'display-capture');
  });

  session.defaultSession.setPermissionCheckHandler((wc, permission) => {
    if (!isTrustedFrame(wc)) return false;
    return permission === 'media' || (permission as string) === 'display-capture';
  });
}

function setupSystemAudioCapture(): void {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    // Video = el PROPIO frame del widget (transparente) + audio loopback.
    //
    // Por qué NO pantalla completa: capturar la pantalla hace que Windows
    // notifique la captura y Spotify (contenido protegido) pausa la
    // reproducción al reconocer música.
    //
    // Por qué NO solo audio: el loopback de Electron necesita un track de
    // video activo para enviar audio (comentario original de capture.ts e
    // issue electron #49607). Capturar request.frame (la propia app, que es
    // transparente y no muestra contenido ajeno) da ese track sin capturar
    // nada que dispare protección de contenido.
    if (request.frame) {
      callback({ video: request.frame, audio: 'loopback' });
    } else {
      // Frame no disponible (raro): caer a solo audio; si el loopback llega
      // en silencio, es preferible a no capturar nada.
      callback({ audio: 'loopback' });
    }
  });
}

function registerIpcHandlers(): void {
  // Window controls
  ipcMain.handle('window:close', (): { ok: boolean } => {
    mainWindow?.close();
    return { ok: true };
  });

  ipcMain.handle(
    'window:setSize',
    (_event, width: number, height: number): { ok: boolean } => {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
      const ok = resizeExpandedWindow(mainWindow, width, height);
      if (ok) {
        const [w, h] = mainWindow.getSize();
        appliedSize = { width: w, height: h };
        scheduleHandleCheckAfterResize();
      }
      return { ok };
    },
  );

  // Read after pending moves/resizes, so the next drag starts from committed bounds.
  ipcMain.handle('window:getBounds', (event) => serializeWindowOp(async () => {
    if (!isTrustedSender(event) || !mainWindow || mainWindow.isDestroyed()) return { ok: false, x: 0, y: 0, width: 0, height: 0 };
    return { ok: true, ...await currentBounds() };
  }));

  ipcMain.handle('window:setBounds', (event, rect: Rect) => serializeWindowOp(async () => {
    if (!isTrustedSender(event) || !mainWindow || mainWindow.isDestroyed()) return { ok: false };
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every((n) => typeof n === 'number' && Number.isFinite(n))) return { ok: false };
    mainWindow.setMinimumSize(320, 200);
    await applyBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(320, Math.round(rect.width)), height: Math.max(200, Math.round(rect.height)) });
    scheduleHandleCheckAfterResize();
    return { ok: true };
  }));
  // Redimensionado desde cualquier borde/esquina. El main guarda los bounds y
  // el cursor del inicio y calcula cada paso a partir de ellos con la posición
  // real del cursor (screen.getCursorScreenPoint), sin depender de getSize ni
  // de e.screenX del renderer: en Windows con escalado esos valores no cuadran
  // y la ventana solo crecía. En Wayland el main no conoce el cursor global:
  // ahí se usan las coordenadas que manda el renderer.
  ipcMain.handle(
    'window:resizeBegin',
    async (event, edge: unknown, screenX: number, screenY: number): Promise<{ ok: boolean }> => {
      if (!isTrustedSender(event) || !mainWindow || mainWindow.isDestroyed() || !isResizeEdge(edge)) {
        return { ok: false };
      }
      const start = withStableSize(await currentBounds());
      if (start.width <= 0 || start.height <= 0) return { ok: false };
      resizeSession = {
        edge,
        start,
        cursor: nativeCursorAvailable() ? screen.getCursorScreenPoint() : null,
        rendererStart: { x: Number(screenX) || 0, y: Number(screenY) || 0 },
        rendererLast: { x: Number(screenX) || 0, y: Number(screenY) || 0 },
        lastApplied: start,
      };
      return { ok: true };
    },
  );

  ipcMain.handle(
    'window:resizeUpdate',
    async (event, screenX: number, screenY: number): Promise<{ ok: boolean }> => {
      const s = resizeSession;
      if (!isTrustedSender(event) || !s || !mainWindow || mainWindow.isDestroyed()) return { ok: false };
      if (Number.isFinite(screenX) && Number.isFinite(screenY)) s.rendererLast = { x: screenX, y: screenY };
      const { dx, dy } = resizeSessionDelta(s);
      await applyResizeSessionRect(s, resizeFromEdge(s.start, s.edge, dx, dy));
      return { ok: true };
    },
  );

  // Rueda del mouse con la pestañita agarrada: escala la ventana en
  // proporción al scroll (adelante agranda, atrás achica). Se reescribe el
  // inicio de la sesión con el tamaño nuevo para que el arrastre siga desde ahí.
  ipcMain.handle('window:dragWheel', async (event, deltaY: number): Promise<{ ok: boolean }> => {
    const s = resizeSession;
    if (!isTrustedSender(event) || !mainWindow || mainWindow.isDestroyed()) return { ok: false };
    // Hyprland: el arrastre es gestionado por el main (beginDrag), no hay sesión
    // de redimensionado. La rueda escala la ventana y el arrastre sigue desde ahí.
    if (!s && hyprland?.isDragging) {
      const factor = wheelScaleFactor(Number(deltaY));
      if (factor === 1) return { ok: true };
      const cur = await currentBounds();
      const cursor = await hyprland.cursorPos();
      if (!cursor) return { ok: false };
      const workArea = await workAreaFor(cur);
      const scaled = scaleRectAround(cur, factor, cursor.x, workArea);
      if (scaled.width === cur.width && scaled.height === cur.height) return { ok: true };
      await applyBounds(scaled);
      hyprland.rebaseDrag({ x: scaled.x, y: scaled.y }, cursor);
      scheduleBoundsSave(mainWindow);
      return { ok: true };
    }
    if (!s || s.edge !== 'move') return { ok: false };
    const factor = wheelScaleFactor(Number(deltaY));
    if (factor === 1) return { ok: true };
    const { dx, dy } = resizeSessionDelta(s);
    const current = resizeFromEdge(s.start, 'move', dx, dy);
    const anchorX = s.cursor ? screen.getCursorScreenPoint().x : current.x + current.width / 2;
    const workArea = await workAreaFor(current);
    const scaled = scaleRectAround(current, factor, anchorX, workArea);
    s.start = { ...scaled, x: scaled.x - dx, y: scaled.y - dy };
    await applyResizeSessionRect(s, scaled);
    return { ok: true };
  });

  ipcMain.handle('window:resizeEnd', (event): { ok: boolean } => {
    if (!isTrustedSender(event)) return { ok: false };
    const had = resizeSession != null;
    resizeSession = null;
    if (had && mainWindow && !mainWindow.isDestroyed()) {
      scheduleBoundsSave(mainWindow);
      scheduleHandleCheckAfterResize();
    }
    return { ok: true };
  });

  ipcMain.handle('window:getSize', (): { ok: boolean; width: number; height: number } => {
    if (mainWindow) {
      const [width, height] = mainWindow.getSize();
      return { ok: true, width, height };
    }
    return { ok: false, width: 0, height: 0 };
  });

  ipcMain.handle('window:getPosition', async (): Promise<{ ok: boolean; x: number; y: number }> => {
    if (mainWindow) {
      const { x, y } = await currentBounds();
      return { ok: true, x, y };
    }
    return { ok: false, x: 0, y: 0 };
  });

  ipcMain.handle(
    'window:setPosition',
    (_event, x: number, y: number): { ok: boolean } => {
      if (mainWindow) {
        if (hyprland) void hyprland.moveTo(x, y);
        else {
          // Límite duro durante el arrastre del renderer (Windows/X11): la
          // ventana no puede ir a un sitio donde la pestañita deje de verse.
          const { width: w, height: h } = withStableSize(mainWindow.getBounds());
          const target = { x: Math.round(x), y: Math.round(y), width: w, height: h };
          const { dx, dy } = handleVisibilityOffset(
            target,
            handleRect ?? defaultHandleRect(w),
            screen.getAllDisplays().map((d) => d.workArea),
          );
          // setBounds con el tamaño explícito: setPosition en Windows con
          // escalado agranda la ventana un poco en cada llamada.
          mainWindow.setBounds({ ...target, x: target.x + dx, y: target.y + dy });
        }
      }
      return { ok: true };
    },
  );

  // Arrastre del handle gestionado por el main (Linux + Hyprland): ver
  // HyprlandWindow.beginDrag. En Windows el renderer usa su propio loop.
  ipcMain.handle('window:capabilities', (): { ok: boolean; managedDrag: boolean } => ({
    ok: true,
    managedDrag: hyprland != null,
  }));

  ipcMain.handle('window:beginDrag', async (event): Promise<{ ok: boolean }> => {
    if (!isTrustedSender(event) || !hyprland) return { ok: false };
    return { ok: await hyprland.beginDrag() };
  });

  ipcMain.handle('window:endDrag', async (event): Promise<{ ok: boolean; moved: boolean }> => {
    if (!isTrustedSender(event) || !hyprland) return { ok: false, moved: false };
    const moved = await hyprland.endDrag();
    if (moved && mainWindow) scheduleBoundsSave(mainWindow);
    await ensureHandleVisible('arrastre');
    return { ok: true, moved };
  });

  // Click-through: mientras se muestra la letra, el widget puede volverse
  // "intangible" para que los clics pasen a la app de detrás (un juego, etc.).
  // forward:true mantiene los eventos de movimiento llegando al renderer, así
  // el handle puede detectar el hover y reactivar la interacción.
  ipcMain.handle(
    'window:setClickThrough',
    (_event, ignore: boolean): { ok: boolean } => {
      if (mainWindow) {
        // Con el modo tangible forzado por teclado, el renderer no puede
        // volver a hacer el widget intangible (si no, sobre un juego a
        // pantalla completa quedaría inagarrable otra vez).
        if (tangibleLock) {
          mainWindow.setIgnoreMouseEvents(false);
        } else if (ignore) {
          mainWindow.setIgnoreMouseEvents(true, { forward: true });
        } else {
          mainWindow.setIgnoreMouseEvents(false);
        }
        // Wayland: lo anterior es no-op; en Hyprland el paso lo da no_focus.
        setHyprlandClickThrough(!tangibleLock && ignore);
      }
      return { ok: true };
    },
  );

  // Dónde está el asa dentro de la ventana: en Hyprland, mientras el widget
  // deja pasar los clics, pasar el cursor sobre ella le devuelve la entrada.
  ipcMain.handle(
    'window:setHandleRect',
    (event, rect: { x: number; y: number; width: number; height: number } | null): { ok: boolean } => {
      if (!isTrustedSender(event)) return { ok: false };
      const valid =
        rect != null && [rect.x, rect.y, rect.width, rect.height].every((n) => typeof n === 'number' && Number.isFinite(n));
      handleRect = valid ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
      return { ok: true };
    },
  );

  // Modo widget: colapsar la ventana a la viñeta (pill) centrada arriba, o
  // restaurar los bounds expandidos guardados. El renderer es la fuente de
  // verdad del estado `collapsed` y lo comunica por IPC.
  ipcMain.handle(
    'window:setCollapsed',
    (_event, collapsed: boolean): Promise<{ ok: boolean; collapsed: boolean }> =>
      serializeWindowOp(async () => {
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, collapsed };
        if (collapsed) {
          const cur = await currentBounds();
          // Solo guardamos si no es ya la pill (evita pisar con bounds pill).
          if (cur.width !== PILL_WIDTH || cur.height !== PILL_HEIGHT) {
            savedBounds = cur;
          }
          const workArea = await workAreaFor(cur);
          mainWindow.setMinimumSize(PILL_WIDTH, PILL_HEIGHT);
          await applyBounds(pillBounds(workArea));
          mainWindow.setAlwaysOnTop(true, 'screen-saver');
        } else {
          mainWindow.setMinimumSize(320, 200);
          if (savedBounds) {
            const restore = savedBounds;
            savedBounds = null;
            await applyBounds(restore);
          } else {
            const wa = await workAreaFor(await currentBounds());
            await applyBounds(expandedBounds(wa, EXPANDED_WIDTH, EXPANDED_HEIGHT));
          }
        }
        return { ok: true, collapsed };
      }),
  );

  ipcMain.handle(
    'lyrics:load',
    async (_event, title: string, artist: string): Promise<{ ok: boolean; error?: string }> => {
      if (!stateStore) {
        return { ok: false, error: t('errors.stateStoreNotInitialized') };
      }
      try {
        await stateStore.loadLyricsByMetadata(title, artist);
        matchLog?.log({ type: 'load', source: 'manual', outcome: 'loaded', track: { title, artist } });
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : t('common.unknownError');
        matchLog?.log({ type: 'load', source: 'manual', outcome: 'error', track: { title, artist }, error: message });
        return { ok: false, error: message };
      }
    },
  );

  ipcMain.handle(
    'lyrics:retry',
    async (_event, title: string, artist: string): Promise<{ ok: boolean; error?: string }> => {
      if (!stateStore) {
        return { ok: false, error: t('errors.stateStoreNotInitialized') };
      }
      try {
        // retrySearch limpia la caché (incluida la negativa) y preserva la
        // posición/pausa actuales (antes el retry manual reiniciaba a 0:00).
        await stateStore.retrySearch(title, artist);
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : t('common.unknownError');
        return { ok: false, error: message };
      }
    },
  );

  ipcMain.handle(
    'lyrics:import',
    async (): Promise<{
      ok: boolean;
      canceled?: boolean;
      title?: string;
      artist?: string;
      synced?: boolean;
      lineCount?: number;
      error?: string;
    }> => {
      if (!stateStore || !mainWindow) {
        return { ok: false, error: t('errors.windowNotReady') };
      }

      try {
        const selection = await dialog.showOpenDialog(mainWindow, {
          title: t('dialogs.importLyrics'),
          properties: ['openFile'],
          filters: [
            { name: t('dialogs.lyricsFiles'), extensions: ['lrc', 'txt'] },
            { name: t('dialogs.allFiles'), extensions: ['*'] },
          ],
        });
        if (selection.canceled || selection.filePaths.length === 0) {
          return { ok: false, canceled: true };
        }

        const filePath = selection.filePaths[0];
        const stats = await fs.promises.stat(filePath);
        if (!stats.isFile()) return { ok: false, error: t('errors.notAFile') };
        if (stats.size > MAX_IMPORTED_LYRICS_BYTES) {
          return { ok: false, error: t('errors.fileTooLarge') };
        }

        const content = await fs.promises.readFile(filePath, 'utf8');
        const imported = parseImportedLyrics(content, path.basename(filePath));
        const annotatedLyrics = await romanizeTimedLyrics(imported.lyrics);
        stateStore.setImportedLyrics(annotatedLyrics, imported.title, imported.artist);
        return {
          ok: true,
          title: imported.title,
          artist: imported.artist,
          synced: imported.lyrics.synced,
          lineCount: imported.lyrics.lines.length,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : t('errors.importLyricsFailed');
        console.warn('lyrics:import failed', message);
        return { ok: false, error: message };
      }
    },
  );

  ipcMain.handle(
    'recognition:setPhase',
    (_event, phase: RecognitionPhase): { ok: boolean } => {
      stateStore?.setRecognitionPhase(phase);
      return { ok: true };
    },
  );

  // -------------------------------------------------------------------------
  // Melodías de referencia del profesor.
  //
  // Todo local: se guarda la CURVA DE TONO, nunca el audio, bajo userData.
  // Compartir con el alumno = exportar un archivo que el profesor manda por
  // donde quiera. Ninguno de estos handlers abre una conexión de red.
  // -------------------------------------------------------------------------

  ipcMain.handle(
    'references:list',
    (_event, trackKey?: string): { ok: boolean; items: ReferenceMeta[] } => {
      return { ok: true, items: referenceStore?.list(trackKey) ?? [] };
    },
  );

  ipcMain.handle(
    'references:getForTrack',
    (_event, trackKey: string): { ok: boolean; reference: ReferenceMelody | null } => {
      if (!referenceStore || typeof trackKey !== 'string' || !trackKey) {
        return { ok: true, reference: null };
      }
      return { ok: true, reference: referenceStore.getForTrack(trackKey) };
    },
  );

  ipcMain.handle(
    'references:save',
    (
      event,
      input: SaveReferenceInput,
    ): { ok: boolean; reference?: ReferenceMeta; error?: string } => {
      if (!isTrustedSender(event)) return { ok: false, error: t('errors.unauthorizedOrigin') };
      if (!referenceStore) return { ok: false, error: t('errors.storeUnavailable') };
      try {
        const saved = referenceStore.save({ ...input, appVersion: app.getVersion() });
        return { ok: true, reference: toMeta(saved) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : t('errors.saveFailed') };
      }
    },
  );

  ipcMain.handle('references:delete', (event, id: string): { ok: boolean } => {
    if (!isTrustedSender(event)) return { ok: false };
    return { ok: referenceStore?.remove(id) ?? false };
  });

  // Abre en el explorador la carpeta donde se guardan las melodías de
  // referencia (profesor + karaoke automático). Todo local, sin red.
  ipcMain.handle('references:openFolder', async (event): Promise<{ ok: boolean; error?: string }> => {
    if (!isTrustedSender(event)) return { ok: false, error: t('errors.unauthorizedOrigin') };
    if (!referenceStore) return { ok: false, error: t('errors.storeUnavailable') };
    try {
      const dir = referenceStore.directory();
      await fs.promises.mkdir(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return err ? { ok: false, error: err } : { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : t('errors.openFolderFailed') };
    }
  });

  ipcMain.handle(
    'references:export',
    async (event, id: string): Promise<{ ok: boolean; canceled?: boolean; error?: string }> => {
      if (!isTrustedSender(event)) return { ok: false, error: t('errors.unauthorizedOrigin') };
      if (!referenceStore) return { ok: false, error: t('errors.storeUnavailable') };
      const reference = referenceStore.get(id);
      if (!reference) return { ok: false, error: t('errors.referenceGone') };
      try {
        const options = {
          title: t('dialogs.exportReference'),
          defaultPath: suggestedFileName(reference),
          filters: [{ name: t('dialogs.referenceFilter'), extensions: [REFERENCE_FILE_EXTENSION] }],
        };
        const result = mainWindow
          ? await dialog.showSaveDialog(mainWindow, options)
          : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) return { ok: false, canceled: true };
        fs.writeFileSync(result.filePath, buildReferenceFile(reference), 'utf8');
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : t('errors.exportFailed') };
      }
    },
  );

  ipcMain.handle(
    'references:import',
    async (): Promise<{
      ok: boolean;
      canceled?: boolean;
      reference?: ReferenceMeta;
      error?: string;
    }> => {
      if (!referenceStore) return { ok: false, error: t('errors.storeUnavailable') };
      try {
        const options = {
          title: t('dialogs.importReference'),
          properties: ['openFile' as const],
          filters: [{ name: t('dialogs.referenceFilter'), extensions: [REFERENCE_FILE_EXTENSION] }],
        };
        const selection = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        if (selection.canceled || selection.filePaths.length === 0) {
          return { ok: false, canceled: true };
        }

        const filePath = selection.filePaths[0];
        // El archivo viene de fuera (WhatsApp, pendrive): se acota el tamaño
        // ANTES de leerlo y parseReferenceFile valida todo lo demás.
        const size = fs.statSync(filePath).size;
        if (size > MAX_REFERENCE_FILE_BYTES) {
          return { ok: false, error: t('errors.referenceTooLarge') };
        }
        const parsed = parseReferenceFile(fs.readFileSync(filePath, 'utf8'));
        return { ok: true, reference: toMeta(referenceStore.save(parsed)) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : t('errors.importFailed') };
      }
    },
  );

  ipcMain.handle(
    'practice:exportCsv',
    async (_event, csv: string): Promise<{ ok: boolean; canceled?: boolean; error?: string }> => {
      if (typeof csv !== 'string' || Buffer.byteLength(csv, 'utf8') > 1024 * 1024) {
        return { ok: false, error: t('errors.practiceInvalid') };
      }
      try {
        const options = {
          title: t('dialogs.exportPractice'),
          defaultPath: `singevery-repaso-${new Date().toISOString().slice(0, 10)}.csv`,
          filters: [{ name: t('dialogs.csvFile'), extensions: ['csv'] }],
        };
        const result = mainWindow
          ? await dialog.showSaveDialog(mainWindow, options)
          : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) return { ok: false, canceled: true };
        await fs.promises.writeFile(result.filePath, csv, 'utf8');
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : t('errors.exportPracticeFailed');
        console.warn('practice:exportCsv failed', message);
        return { ok: false, error: message };
      }
    },
  );

  // Fuente de reconocimiento activa. En modo micrófono el audio es externo al
  // PC → SMTC suprimido por completo. En modo system, AudD manda en la
  // identidad de la pista y SMTC solo colabora si su sesión coincide
  // (arbitraje anti-loop de YouTube). null devuelve el mando a SMTC.
  ipcMain.handle(
    'recognition:setSource',
    (event, source: 'microphone' | 'system' | null): { ok: boolean } => {
      if (!isTrustedSender(event)) return { ok: false };
      stateStore?.setRecognitionSource(source);
      return { ok: true };
    },
  );

  ipcMain.handle(
    'recognition:identify',
    async (
      event,
      audio: ArrayBuffer,
      mimeType: string,
      recordStartedAt: number,
    ): Promise<{ ok: boolean; matched: boolean; error?: string }> => {
      if (!isTrustedSender(event)) {
        return { ok: false, matched: false, error: t('errors.unauthorizedOrigin') };
      }
      if (!stateStore) {
        return { ok: false, matched: false, error: t('errors.stateStoreNotInitialized') };
      }

      try {
        const epoch = recognitionEpoch;
        stateStore.setRecognitionPhase('IDENTIFYING');
        const startedAt = Date.now();
        const match = await recognitionService!.identify(Buffer.from(audio), mimeType);
        // F2: si se detuvo el reconocimiento mientras identificaba, descartar
        // el resultado: un match tardío no debe recargar letras ni cambiar
        // estado después de pulsar detener.
        if (epoch !== recognitionEpoch) {
          return { ok: false, matched: false, error: t('errors.recognitionStopped') };
        }
        const durationMs = Date.now() - startedAt;
        if (!match) {
          stateStore.setRecognitionPhase('LISTENING');
          matchLog?.log({ type: 'identify', ...recognitionLogFields(match, recordStartedAt, appSettings?.recognitionProviderStore.get() ?? 'auto'), outcome: 'no_match', durationMs });
          return { ok: true, matched: false };
        }
        matchLog?.log({
          type: 'identify',
          ...recognitionLogFields(match, recordStartedAt, appSettings?.recognitionProviderStore.get() ?? 'auto'),
          outcome: 'matched',
          durationMs,
          confidence: match.confidence,
          track: { title: match.track.title, artist: match.track.artist },
        });

        // applyMatch deja el estado en DISPLAYING/NO_LYRICS por su cuenta. NO
        // re-forzamos 'LISTENING' aquí: taparía la letra recién cargada (el
        // seguimiento continuo ya no llama a stopRecognition para limpiarlo).
        await stateStore.applyMatch(match, recordStartedAt);
        // F2: re-comprobar la época DESPUÉS del await. applyMatch es la parte
        // más lenta (fetch de letras por red): si el usuario pulsó detener
        // mientras cargaba, deshacer lo que dejó puesto y no propagar el
        // match tardío (un stop no debe terminar pintando letras).
        if (epoch !== recognitionEpoch) {
          stateStore.clearRecognition();
          return { ok: false, matched: false, error: t('errors.recognitionStopped') };
        }
        return { ok: true, matched: true };
      } catch (err) {
        stateStore.setRecognitionPhase(null);
        const message = err instanceof Error ? err.message : t('common.unknownError');
        return { ok: false, matched: false, error: message };
      }
    },
  );

  // Corrección silenciosa de deriva: re-identifica sin tocar el overlay de
  // estado (la letra sigue visible). Si la canción cambió, recarga la letra.
  ipcMain.handle(
    'recognition:correct',
    async (
      event,
      audio: ArrayBuffer,
      mimeType: string,
      recordStartedAt: number,
    ): Promise<{
      ok: boolean;
      matched: boolean;
      changed?: boolean;
      suspected?: boolean;
      error?: string;
    }> => {
      if (!isTrustedSender(event)) {
        return { ok: false, matched: false, error: t('errors.unauthorizedOrigin') };
      }
      if (!stateStore) {
        return { ok: false, matched: false, error: t('errors.stateStoreNotInitialized') };
      }
      try {
        const epoch = recognitionEpoch;
        const startedAt = Date.now();
        const match = await recognitionService!.identify(Buffer.from(audio), mimeType);
        // F2: mismo descarte que en identify — detener invalida la corrección
        // en vuelo.
        if (epoch !== recognitionEpoch) {
          return { ok: false, matched: false, error: t('errors.recognitionStopped') };
        }
        const durationMs = Date.now() - startedAt;
        if (!match) {
          matchLog?.log({ type: 'correct', ...recognitionLogFields(match, recordStartedAt, appSettings?.recognitionProviderStore.get() ?? 'auto'), outcome: 'no_match', durationMs });
          return { ok: true, matched: false, suspected: stateStore.isChangeSuspected() };
        }
        const changed = await stateStore.applyMatch(match, recordStartedAt);
        // F2: re-comprobar la época tras el await (applyMatch incluye el fetch
        // de letras por red). Si se detuvo mientras cargaba, deshacer y no
        // propagar el match tardío.
        if (epoch !== recognitionEpoch) {
          stateStore.clearRecognition();
          return { ok: false, matched: false, error: t('errors.recognitionStopped') };
        }
        // El mismo chunk sirve para medir el desfase de la letra por energía
        // vocal: ya está grabado y ya se sabe a qué posición corresponde.
        // No aplica nada salvo que SINGEVERY_ENERGY_SYNC esté encendido.
        if (!changed) {
          try {
            stateStore.reportAudioWindow(audio, recordStartedAt);
          } catch (err) {
            console.warn('[energía] la correlación falló (se ignora):', err);
          }
        }
        matchLog?.log({
          type: 'correct',
          ...recognitionLogFields(match, recordStartedAt, appSettings?.recognitionProviderStore.get() ?? 'auto'),
          outcome: 'matched',
          changed,
          durationMs,
          confidence: match.confidence,
          track: { title: match.track.title, artist: match.track.artist },
        });
        // `suspected` = el fingerprint vio otra canción y la histéresis aún no
        // la confirma. El renderer encadena el ciclo siguiente sin pausa para
        // cerrar la confirmación en ~7s en vez de ~20s.
        return { ok: true, matched: true, changed, suspected: stateStore.isChangeSuspected() };
      } catch (err) {
        const message = err instanceof Error ? err.message : t('common.unknownError');
        matchLog?.log({ type: 'correct', ...recognitionLogFields(null, recordStartedAt, appSettings?.recognitionProviderStore.get() ?? 'auto'), outcome: 'error', error: message });
        return { ok: false, matched: false, error: message };
      }
    },
  );

  // Corte de pista detectado localmente por el monitor de audio del renderer
  // (hueco de silencio entre canciones o cambio brusco de timbre). Señal
  // independiente del fingerprint y del reproductor del SO: sirve para
  // confirmar un cambio de canción sin gastar otro ciclo de histéresis.
  ipcMain.handle(
    'recognition:boundary',
    (event, kind: 'gap' | 'novelty', gapMs?: number): { ok: boolean } => {
      if (!isTrustedSender(event)) return { ok: false };
      if (kind !== 'gap' && kind !== 'novelty') return { ok: false };
      const gap = typeof gapMs === 'number' && Number.isFinite(gapMs) && gapMs >= 0 ? gapMs : undefined;
      stateStore?.noteAudioBoundary(kind, Date.now(), gap);
      return { ok: true };
    },
  );

  ipcMain.handle('recognition:stop', (event): { ok: boolean } => {
    if (!isTrustedSender(event)) return { ok: false };
    recognitionEpoch += 1; // F2: invalida cualquier identificación en vuelo.
    stateStore?.clearRecognition();
    return { ok: true };
  });

  // Feedback del usuario sobre la identificación (loop de mejora). 'wrong'
  // dispara una re-identificación inmediata del audio en curso (recalibra sin
  // tocar la letra); el evento queda en la bitácora para el análisis offline.
  ipcMain.handle(
    'matchlog:feedback',
    async (_event, correct: boolean): Promise<{ ok: boolean; resynced?: boolean; error?: string }> => {
      if (!matchLog || !stateStore || !mainWindow || mainWindow.isDestroyed()) {
        return { ok: false, error: t('errors.windowNotReady') };
      }
      const model = stateStore.getLastModel();
      matchLog.log({
        type: 'feedback',
        source: 'unknown',
        outcome: correct ? 'correct' : 'wrong',
        track: model ? { title: model.track_title ?? 'desconocida', artist: model.track_artist ?? 'desconocido' } : undefined,
      });
      if (!correct) {
        // "No es esta" ahora tiene efecto: la clave queda vetada (los próximos
        // matches con ella se ignoran), se retira la letra y, si el
        // reproductor reportó hace poco OTRA canción, se carga como segunda
        // opinión. Después se fuerza la re-identificación como siempre.
        try {
          await stateStore.rejectCurrentTrack();
        } catch (err) {
          console.warn('[identidad] rejectCurrentTrack falló:', err);
        }
        mainWindow.webContents.send('command:resync');
        return { ok: true, resynced: true };
      }
      return { ok: true };
    },
  );

  // Estadísticas agregadas de aciertos para la sección de Precisión.
  ipcMain.handle('matchlog:stats', (): { ok: boolean; stats: import('./core/matchLog').MatchStats | null } => {
    return { ok: true, stats: matchLog?.getStats() ?? null };
  });

  // Nivel de audio capturado (0..1): alimenta la pausa del reloj por silencio.
  ipcMain.handle('recognition:level', (event, level: number): { ok: boolean } => {
    if (!isTrustedSender(event)) return { ok: false };
    stateStore?.reportAudioLevel(level);
    return { ok: true };
  });

  // Caché de letras: estadísticas y limpieza (para un futuro panel de settings).
  ipcMain.handle('cache:stats', (): { ok: boolean; entries: number; negatives: number; bytes: number } => {
    const s = lyricsCache?.stats() ?? { entries: 0, negatives: 0, bytes: 0 };
    return { ok: true, ...s };
  });

  ipcMain.handle('cache:clear', (): { ok: boolean } => {
    lyricsCache?.clear();
    return { ok: true };
  });

  // Sync: seek manual + offset crónico
  ipcMain.handle('sync:nudge', (_event, deltaMs: number): { ok: boolean } => {
    stateStore?.nudgePosition(deltaMs);
    return { ok: true };
  });

  ipcMain.handle('sync:seekLine', (_event, direction: -1 | 1): { ok: boolean } => {
    stateStore?.seekToLine(direction);
    return { ok: true };
  });

  // "Sincronizar": libera el hold manual (seek ◀/▶ o rueda) y devuelve el
  // mando a las fuentes automáticas, aplicando la última sugerencia fresca.
  ipcMain.handle('sync:resume', (event): { ok: boolean } => {
    if (!isTrustedSender(event)) return { ok: false };
    stateStore?.resumeAutoSync();
    return { ok: true };
  });

  ipcMain.handle('sync:adjustOffset', (_event, deltaMs: number): { ok: boolean; offsetMs: number } => {
    if (stateStore) {
      stateStore.adjustSyncOffset(deltaMs);
      return { ok: true, offsetMs: stateStore.getSyncOffsetMs() };
    }
    return { ok: false, offsetMs: 0 };
  });

  ipcMain.handle('sync:getOffset', (): { ok: boolean; offsetMs: number } => {
    return { ok: true, offsetMs: stateStore?.getSyncOffsetMs() ?? 0 };
  });

  // Calibración global de latencia (SYNC_OFFSET_MS persistido, P2.8).
  ipcMain.handle('sync:adjustCalibration', (_event, deltaMs: number): { ok: boolean; offsetMs: number } => {
    if (!stateStore) return { ok: false, offsetMs: 0 };
    stateStore.adjustCalibrationOffset(deltaMs);
    return { ok: true, offsetMs: stateStore.getCalibrationOffsetMs() };
  });

  ipcMain.handle('sync:getCalibration', (): { ok: boolean; offsetMs: number } => {
    return { ok: true, offsetMs: stateStore?.getCalibrationOffsetMs() ?? 0 };
  });

  // "Este desfase pasa en todas las canciones": mueve el ajuste de la pista
  // actual a la calibración global, para que las próximas ya nazcan bien.
  ipcMain.handle(
    'sync:applyOffsetToAll',
    (): { ok: boolean; calibrationMs: number; offsetMs: number } => {
      if (!stateStore) return { ok: false, calibrationMs: 0, offsetMs: 0 };
      const calibrationMs = stateStore.applyOffsetToAllTracks();
      return { ok: true, calibrationMs, offsetMs: stateStore.getSyncOffsetMs() };
    },
  );

  ipcMain.handle('settings:getDisplay', (): { ok: boolean; display: ReturnType<DisplayStore['get']> } => {
    const display = appSettings?.displayStore.get() ?? NULL_DISPLAY_STORE.get();
    return { ok: true, display };
  });

  ipcMain.handle(
    'settings:setDisplay',
    (_event, partial: Partial<ReturnType<DisplayStore['get']>>): { ok: boolean; display: ReturnType<DisplayStore['get']> } => {
      if (!appSettings) return { ok: false, display: NULL_DISPLAY_STORE.get() };
      appSettings.displayStore.set(partial);
      stateStore?.applyDisplaySettings();
      autoContrast?.sync();
      return { ok: true, display: appSettings.displayStore.get() };
    },
  );

  ipcMain.handle('settings:getRecognitionProvider', (): { ok: boolean; provider: ReturnType<RecognitionProviderStore['get']> } => {
    const provider = appSettings?.recognitionProviderStore.get() ?? NULL_RECOGNITION_PROVIDER_STORE.get();
    return { ok: true, provider };
  });

  ipcMain.handle(
    'settings:setRecognitionProvider',
    (_event, provider: ReturnType<RecognitionProviderStore['get']>): { ok: boolean; provider: ReturnType<RecognitionProviderStore['get']> } => {
      if (!appSettings) return { ok: false, provider: NULL_RECOGNITION_PROVIDER_STORE.get() };
      appSettings.recognitionProviderStore.set(provider);
      return { ok: true, provider: appSettings.recognitionProviderStore.get() };
    },
  );

  ipcMain.handle('settings:getTranslation', (): { ok: boolean; translation: ReturnType<TranslationStore['get']> } => {
    const translation = appSettings?.translationStore.get() ?? NULL_TRANSLATION_STORE.get();
    return { ok: true, translation };
  });

  ipcMain.handle(
    'settings:setTranslation',
    (_event, partial: Partial<ReturnType<TranslationStore['get']>>): { ok: boolean; translation: ReturnType<TranslationStore['get']> } => {
      if (!appSettings) return { ok: false, translation: NULL_TRANSLATION_STORE.get() };
      appSettings.translationStore.set(partial);
      return { ok: true, translation: appSettings.translationStore.get() };
    },
  );

  ipcMain.handle('settings:getReading', (): { ok: boolean; reading: ReturnType<ReadingStore['get']> } => {
    const reading = appSettings?.readingStore.get() ?? NULL_READING_STORE.get();
    return { ok: true, reading };
  });

  ipcMain.handle(
    'settings:setReading',
    (_event, partial: Partial<ReturnType<ReadingStore['get']>>): { ok: boolean; reading: ReturnType<ReadingStore['get']> } => {
      if (!appSettings) return { ok: false, reading: NULL_READING_STORE.get() };
      appSettings.readingStore.set(partial);
      stateStore?.applyReadingSettings();
      return { ok: true, reading: appSettings.readingStore.get() };
    },
  );

  ipcMain.handle('settings:getUiLanguage', (): { ok: boolean; language: ReturnType<UiLanguageStore['get']> } => {
    const language = appSettings?.uiLanguageStore.get() ?? NULL_UI_LANGUAGE_STORE.get();
    return { ok: true, language };
  });

  ipcMain.handle(
    'settings:setUiLanguage',
    (event, language: unknown): { ok: boolean; language: ReturnType<UiLanguageStore['get']> } => {
      if (!isTrustedSender(event)) return { ok: false, language: getLocale() };
      const locale = normalizeLocale(language);
      appSettings?.uiLanguageStore.set(locale);
      // El main también muestra textos (errores IPC, diálogos, RenderModel):
      // aplicar el idioma aquí los traduce sin reiniciar la app.
      setLocale(locale);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('settings:uiLanguageChanged', locale);
      }
      return { ok: true, language: locale };
    },
  );

  ipcMain.handle('lyrics:translate', async (): Promise<{ ok: boolean; error?: string }> => {
    if (!stateStore) return { ok: false, error: t('errors.appNotInitialized') };
    return stateStore.requestTranslation();
  });

  ipcMain.handle(
    'diagnostics:export',
    async (): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }> => {
      const options = {
        title: t('dialogs.exportDiagnostics'),
        defaultPath: `Singevery-diagnostico-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: t('dialogs.diagnosticsJson'), extensions: ['json'] }],
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };

      const report = collectDiagnostics();
      try {
        fs.writeFileSync(result.filePath, JSON.stringify(report, null, 2), 'utf8');
        return { ok: true, path: result.filePath };
      } catch (err) {
        console.error('[diagnostics ERROR] No se pudo exportar:', err);
        return {
          ok: false,
          error: err instanceof Error ? err.message : t('errors.saveDiagnosticsFailed'),
        };
      }
    },
  );

  ipcMain.handle(
    'support:createTicket',
    async (
      event,
      input: SupportTicketDraft,
    ): Promise<{
      ok: boolean;
      canceled?: boolean;
      path?: string;
      ticketId?: string;
      issueOpened?: boolean;
      warning?: string;
      error?: string;
    }> => {
      if (!isTrustedSender(event)) {
        return { ok: false, error: t('errors.unauthorizedOrigin') };
      }
      const validation = validateSupportTicketDraft(input);
      if (!validation.ok) return { ok: false, error: validation.error };

      const draft = validation.value;
      const now = new Date();
      const ticketId = createSupportTicketId(now);
      const filename = `Singevery-ticket-${ticketId}.json`;
      const options = {
        title: t('dialogs.saveTicket'),
        defaultPath: filename,
        filters: [{ name: t('dialogs.ticketJson'), extensions: ['json'] }],
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };

      const diagnostics = draft.includeDiagnostics ? collectDiagnostics() : null;
      const ticket = buildSupportTicketFile(draft, ticketId, now.toISOString(), diagnostics);
      try {
        await fs.promises.writeFile(result.filePath, JSON.stringify(ticket, null, 2), 'utf8');
      } catch (err) {
        console.error('[support ERROR] No se pudo guardar el ticket:', err);
        return {
          ok: false,
          error: err instanceof Error ? err.message : t('errors.saveTicketFailed'),
        };
      }

      const platformLabel = `${process.platform} ${process.arch} ${os.release()}`;
      const issueUrl = buildSupportIssueUrl(
        SUPPORT_ISSUES_URL,
        draft,
        ticketId,
        app.getVersion(),
        platformLabel,
      );
      let issueOpened = false;
      let warning: string | undefined;
      try {
        await openExternalSafe(issueUrl);
        issueOpened = true;
      } catch (err) {
        warning = err instanceof Error ? err.message : t('errors.supportPortalFailed');
        console.warn('[support] Ticket guardado, pero no se pudo abrir el portal:', warning);
      }
      shell.showItemInFolder(result.filePath);
      return { ok: true, path: result.filePath, ticketId, issueOpened, warning };
    },
  );

  ipcMain.handle('help:openBetaGuide', async (): Promise<{ ok: boolean; error?: string }> =>
    openBundledDocument('GUIA_BETA_PROFESORES.md'),
  );

  ipcMain.handle(
    'legal:openPrivacy',
    async (): Promise<{ ok: boolean; error?: string }> => {
      return openBundledDocument('PRIVACIDAD_Y_DATOS.md');
    },
  );

  // --- Runtime LLM embebido (traducción IA local) ---
  // La UI de Ajustes consulta el estado, arranca/para el runtime y dispara la
  // descarga del modelo bajo demanda. El progreso de descarga viaja por
  // 'llm:downloadProgress' (evento main → renderer).

  ipcMain.handle('llm:getStatus', (): { ok: boolean; status: ReturnType<LlmRuntime['getStatus']> } => {
    if (!llmRuntime) {
      return {
        ok: true,
        status: { state: 'disabled', binPath: '', modelPath: '', error: '', endpoint: '' },
      };
    }
    return { ok: true, status: llmRuntime.getStatus() };
  });

  ipcMain.handle('llm:start', (): { ok: boolean; status: ReturnType<LlmRuntime['getStatus']> } => {
    if (!llmRuntime) return { ok: false, status: { state: 'disabled', binPath: '', modelPath: '', error: '', endpoint: '' } };
    llmRuntime.start();
    return { ok: true, status: llmRuntime.getStatus() };
  });

  ipcMain.handle('llm:stop', (): { ok: boolean; status: ReturnType<LlmRuntime['getStatus']> } => {
    if (!llmRuntime) return { ok: false, status: { state: 'disabled', binPath: '', modelPath: '', error: '', endpoint: '' } };
    llmRuntime.stop();
    return { ok: true, status: llmRuntime.getStatus() };
  });

  ipcMain.handle(
    'llm:downloadModel',
    async (event): Promise<{ ok: boolean; error?: string; filePath?: string }> => {
      if (!llmRuntime) return { ok: false, error: t('errors.runtimeUnavailable') };
      const modelPath = llmRuntime.getStatus().modelPath;
      if (!modelPath) return { ok: false, error: t('errors.modelPathUnavailable') };
      const url = process.env.LLM_MODEL_URL?.trim() || DEFAULT_MODEL_URL;
      try {
        const result = await downloadModel(url, modelPath, (p) => {
          event.sender.send('llm:downloadProgress', {
            received: p.received,
            total: p.total,
            resumedFrom: p.resumedFrom,
          });
        });
        if (!result.ok) return { ok: false, error: result.error ?? t('errors.downloadFailed') };
        // Modelo listo: arrancar el runtime automáticamente.
        llmRuntime.start();
        return { ok: true, filePath: result.filePath };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : t('errors.downloadFailed') };
      }
    },
  );

  ipcMain.handle(
    'llm:getModelInfo',
    (): { ok: boolean; url: string; filename: string } => {
      const filename = llmRuntime?.getStatus().modelPath.split(/[\\/]/).pop() ?? '';
      return { ok: true, url: process.env.LLM_MODEL_URL?.trim() || DEFAULT_MODEL_URL, filename };
    },
  );

}

async function bootstrap(): Promise<void> {
  initAppLogger(path.join(app.getPath('userData'), 'logs'), app.getVersion());
  loadDotEnv();
  setupContentSecurityPolicy(session.defaultSession);
  setupMediaPermissions();
  setupSystemAudioCapture();
  // Bitácora de aciertos del reconocimiento (loop de mejora). Nunca lanza:
  // si el disco falla, la app sigue funcionando sin log.
  try {
    matchLog = new MatchLog(path.join(app.getPath('userData'), 'logs'));
  } catch (err) {
    console.error('[matchlog ERROR] No se pudo inicializar la bitácora:', err);
    matchLog = null;
  }

  let offsetStore: OffsetStore = NULL_OFFSET_STORE;
  let calibrationStore: CalibrationStore = NULL_CALIBRATION_STORE;
  let displayStore: DisplayStore = NULL_DISPLAY_STORE;
  try {
    appSettings = createPersistentSettings();
    offsetStore = appSettings.offsetStore;
    calibrationStore = appSettings.calibrationStore;
    displayStore = appSettings.displayStore;
    recognitionService = new RecognitionService({
      getProviderMode: () => appSettings!.recognitionProviderStore.get(),
    });
  } catch (err) {
    console.error('[settings ERROR] No se pudo inicializar el ajuste persistente:', err);
    recognitionService = new RecognitionService({
      getProviderMode: () => NULL_RECOGNITION_PROVIDER_STORE.get(),
    });
  }

  // Hyprland: la regla del overlay (flotante, fijada, sin borde) tiene que
  // existir ANTES de crear la ventana para que nazca así. Es el único await
  // antes de createWindow: el resto del arranque sigue siendo síncrono, así
  // que los handlers IPC quedan registrados antes de que el renderer hable.
  if (isHyprlandSession()) {
    const candidate = new HyprlandWindow(LINUX_DESKTOP_NAME);
    hyprland = (await candidate.init()) ? candidate : null;
  }

  // El idioma de la UI se aplica ANTES de crear la ventana: los textos del
  // main (RenderModel, errores IPC, diálogos) ya nacen en el idioma elegido.
  setLocale(appSettings?.uiLanguageStore.get() ?? DEFAULT_LOCALE);

  mainWindow = createWindow();
  // Un monitor que se desconecta o cambia de resolución puede dejar la
  // pestañita fuera de la pantalla: volver a verificarla.
  screen.on('display-removed', () => void ensureHandleVisible('monitor desconectado'));
  screen.on('display-metrics-changed', () => void ensureHandleVisible('monitor cambió'));

  // Melodías de referencia del profesor. Si falla, la app funciona igual: la
  // referencia automática (extraída de la propia canción) sigue disponible.
  try {
    referenceStore = new ReferenceStore(path.join(app.getPath('userData'), 'references'));
  } catch (err) {
    console.error('[referencias ERROR] No se pudo inicializar el almacén:', err);
    referenceStore = null;
  }

  // Caché local de letras (cache-first): acelera re-escuchas y evita re-romanizar.
  // Si falla, LyricsService sigue funcionando sin caché (NULL_LYRICS_CACHE).
  let lyricsService: LyricsService;
  try {
    lyricsCache = new FileLyricsCache(path.join(app.getPath('userData'), 'cache'));
    lyricsService = new LyricsService(lyricsCache);
  } catch (err) {
    console.error('[cache ERROR] No se pudo inicializar la caché de letras:', err);
    lyricsService = new LyricsService();
  }

  stateStore = new StateStore(
    mainWindow,
    offsetStore,
    lyricsService,
    calibrationStore,
    displayStore,
    // El store envuelto redirige la traducción local al runtime embebido
    // cuando está ready (sin tocar el core). Si el runtime no existe o no
    // está listo, delega al store persistente tal cual.
    new EmbeddedTranslationStore(
      appSettings?.translationStore ?? NULL_TRANSLATION_STORE,
      () => llmRuntime,
    ),
    appSettings?.readingStore ?? NULL_READING_STORE,
  );
  stateStore.applyReadingSettings();
  // Corrección de sincronía por energía vocal: mide siempre (queda en /debug),
  // corrige solo si se enciende a propósito. Ver docs/DIAGNOSTICO.md.
  stateStore.setEnergySyncEnabled(process.env.SINGEVERY_ENERGY_SYNC === '1');
  // Cambio de pista detectado por el SO pero no confirmable por metadata:
  // pedirle al renderer que re-identifique por audio de inmediato.
  stateStore.setResyncRequester(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('command:resync');
    }
  });
  stateStore.start(100); // 10 Hz

  // Endpoint de diagnóstico: APAGADO salvo que SINGEVERY_DEBUG_PORT esté
  // puesto (entorno o .env junto al ejecutable). Ver diagnosticsServer.ts.
  const debugPort = resolveDiagnosticsPort();
  if (debugPort != null) {
    const serviceForDebug = lyricsService;
    void startDiagnosticsServer(
      {
        appName: app.getName(),
        appVersion: app.getVersion(),
        startedAt: processStartedAt,
        getState: () => stateStore!.getDiagnostics(),
        getCachedTrack: (key) => serviceForDebug.describeCachedTrack(key),
        getProviderNames: () => serviceForDebug.getProviderNames(),
        getRecentAttempts: (limit) => matchLog?.recent(limit) ?? [],
      },
      debugPort,
    ).then((handle) => {
      diagnosticsServer = handle;
    });
  }

  if (appSettings) {
    // Wayland: desktopCapturer abriría el selector de pantalla del portal en
    // cada muestra; se mide con grim alrededor de la ventana (screenSample.ts).
    const waylandSampler =
      process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'
        ? async (): Promise<number> => {
            const bounds = await currentBounds();
            return sampleSurroundingLuminance(bounds, screen.getDisplayMatching(bounds).bounds);
          }
        : undefined;
    autoContrast = new AutoContrastService(
      () => mainWindow,
      appSettings.displayStore,
      stateStore,
      waylandSampler,
    );
    autoContrast.sync();
  }

  registerIpcHandlers();
  registerGlobalShortcuts();

  // Capa b: reproductor del SO como reloj maestro. AudD/Shazam siguen como
  // fallback. Windows: sidecar SMTC (ruta: 1. SMTC_SIDECAR explícita;
  // 2. autodetección native/smtc/dist). Linux: MPRIS por D-Bus, mismos eventos.
  if (process.platform === 'linux') {
    mprisReader = new MprisReader(stateStore);
    mprisReader.start();
  } else {
    const smtcExe = resolveSmtcSidecar(process.env.SMTC_SIDECAR, smtcSidecarRoots());
    smtcReader = new SmtcReader(stateStore, smtcExe);
    smtcReader.start();
  }

  // Runtime LLM embebido (llama.cpp server): traducción IA local sin que el
  // usuario configure Ollama/LM Studio. No-op si no hay binario o modelo;
  // el proveedor 'local' manual sigue funcionando como hoy.
  const llmBin = resolveLlmServer(process.env.LLM_SERVER_BIN, llmServerRoots());
  const llmModel = resolveLlmModel(process.env.LLM_MODEL_PATH, app.getPath('userData'));
  llmRuntime = new LlmRuntime(llmBin, llmModel, (status) => {
    if (status.state === 'ready') {
      console.log(`[llm] runtime listo en ${status.endpoint}`);
    } else if (status.state === 'error') {
      console.warn(`[llm] ${status.error}`);
    }
  });
  // Arranque automático solo si ya hay modelo en disco (la descarga es
  // explícita vía IPC; no se descargan 1,13 GB sin que el usuario lo pida).
  if (llmRuntime.canStart()) {
    llmRuntime.start();
  }

  // Palabra wake opt-in (P3.9): si WAKEWORD_SIDECAR apunta a un ejecutable que
  // existe, lo lanza y dispara command:sing al detectar la palabra. Sin esa
  // env, es no-op (SING queda vía hotkey y pill).
  const wakeExe = process.env.WAKEWORD_SIDECAR?.trim() ?? '';
  wakeWordReader = new WakeWordReader(() => triggerSing(), wakeExe);
  wakeWordReader.start();
}

/**
 * Dispara el comando SING: emite 'command:sing' al renderer (que expande la
 * pill e inicia el reconocimiento) y trae la ventana al frente. Lo usan el
 * atajo global Ctrl+Alt+S y la palabra wake (sidecar opt-in).
 */
function triggerSing(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.webContents.send('command:sing');
  mainWindow.focus();
  void hyprland?.focus();
}

/**
 * Activa/desactiva el modo tangible forzado. Se maneja en el proceso main (y
 * no en el renderer) para que funcione aunque el overlay no esté recibiendo
 * eventos de mouse, que es justo el caso con un juego en primer plano.
 */
function setTangibleLock(next: boolean): void {
  tangibleLock = next;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (next) {
    mainWindow.setIgnoreMouseEvents(false);
    setHyprlandClickThrough(false);
    // 'screen-saver' es el nivel más alto: gana a las ventanas en pantalla
    // completa sin bordes (el modo por defecto de casi todos los juegos).
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
    if (!mainWindow.isVisible()) mainWindow.show();
    // Sin foco, el clic se lo queda el juego que está debajo.
    mainWindow.focus();
    // Hyprland no enfoca ventanas no_focus: primero quitar el paso de clics.
    void hyprland?.setPassthrough(false).then(() => hyprland?.focus());
  }
  mainWindow.webContents.send('command:tangible', next);
}

/** Mueve el widget con el teclado (no depende del mouse ni del hover). */
function nudgeWindow(dx: number, dy: number): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (hyprland) {
    void hyprland.moveBy(dx, dy).then(() => ensureHandleVisible('atajo de mover'));
    return;
  }
  const [x, y] = mainWindow.getPosition();
  mainWindow.setPosition(x + dx, y + dy);
  void ensureHandleVisible('atajo de mover');
}

/** Ejecuta un comando recibido por línea de comandos (ver cliCommands.ts). */
function runCliCommand(command: CliCommand): void {
  switch (command.type) {
    case 'sing':
      triggerSing();
      break;
    case 'tangible':
      setTangibleLock(!tangibleLock);
      break;
    case 'move':
      nudgeWindow(command.dx, command.dy);
      break;
  }
}

/** Relanzar la app sin comando: traer el widget a la vista. */
function revealWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  void centerWindow();
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.focus();
  void hyprland?.focus();
}

/**
 * Atajos globales. Cada registro puede fallar si otra app ya se quedó con el
 * acelerador; se avisa por consola y el resto sigue funcionando.
 */
function registerGlobalShortcuts(): void {
  const shortcuts: Array<[string, () => void]> = [
    [SING_ACCELERATOR, () => triggerSing()],
    [TANGIBLE_ACCELERATOR, () => setTangibleLock(!tangibleLock)],
    ['Ctrl+Alt+Left', () => nudgeWindow(-MOVE_STEP_PX, 0)],
    ['Ctrl+Alt+Right', () => nudgeWindow(MOVE_STEP_PX, 0)],
    ['Ctrl+Alt+Up', () => nudgeWindow(0, -MOVE_STEP_PX)],
    ['Ctrl+Alt+Down', () => nudgeWindow(0, MOVE_STEP_PX)],
  ];

  for (const [accelerator, handler] of shortcuts) {
    try {
      if (!globalShortcut.register(accelerator, handler)) {
        console.warn(`[main] no se pudo registrar el atajo ${accelerator} (quizá ya esté en uso).`);
      }
    } catch (err) {
      console.warn(`[main] error registrando ${accelerator}:`, err);
    }
  }
}

/**
 * Raíces candidatas donde buscar native/smtc/dist/espejo-smtc.exe.
 * Cubre dev (repo root desde __dirname y cwd) y empaquetado (resources).
 */
function smtcSidecarRoots(): string[] {
  // __dirname en dev compilado = dist-electron/electron → repo root = ../../../../
  const fromDirname = path.join(__dirname, '..', '..', '..', '..');
  return [
    process.cwd(),
    app.getAppPath(),
    fromDirname,
    // Recursos empaquetados (extraResources copia native/smtc/dist al root).
    process.resourcesPath,
  ].filter((r): r is string => typeof r === 'string' && r.length > 0);
}

/**
 * Raíces candidatas donde buscar native/llm/llama-server.exe.
 * Misma lógica que smtcSidecarRoots: dev (repo root) y empaquetado (resources).
 */
function llmServerRoots(): string[] {
  const fromDirname = path.join(__dirname, '..', '..', '..', '..');
  return [
    process.cwd(),
    app.getAppPath(),
    fromDirname,
    process.resourcesPath,
  ].filter((r): r is string => typeof r === 'string' && r.length > 0);
}

// Solo una instancia en producción. En dev omitimos el lock (reinicios tras
// Ctrl+C) salvo en Linux: ahí los atajos globales llegan como una segunda
// instancia con --sing/--tangible (cliCommands.ts) y necesitan el lock para
// encontrar a la que corre. Chromium libera solo el lock de un proceso muerto.
const useInstanceLock = !isDev || process.platform === 'linux';
const gotLock = useInstanceLock ? app.requestSingleInstanceLock() : true;
if (!gotLock) {
  console.error(
    '[main] Singevery ya está en ejecución. Cierra la otra ventana o ejecuta: npm run dev:kill',
  );
  app.quit();
} else {
  configureElectronRuntime();

  if (useInstanceLock) {
    app.on('second-instance', (_event, argv) => {
      const command = parseCliCommand(argv, MOVE_STEP_PX);
      if (command) runCliCommand(command);
      else revealWindow();
    });
  }

  process.on('uncaughtException', (err) => {
    // Pipe de consola cerrado: el logger ya dejó de escribir en consola;
    // registrarlo aquí solo alimentaría el bucle EPIPE (ver appLogger).
    if (isBrokenPipe(err)) return;
    console.error('[main ERROR] uncaughtException:', err);
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[main ERROR] unhandledRejection:', reason);
  });

  app.on('render-process-gone', (_event, details) => {
    console.error('[main ERROR] render-process-gone:', details);
  });

  app.on('child-process-gone', (_event, details) => {
    console.error('[main ERROR] child-process-gone:', details);
  });

  app.whenReady().then(bootstrap).catch((err) => {
    console.error('[main ERROR] bootstrap failed:', err);
  });

  app.on('window-all-closed', () => {
    hyprland?.dispose();
    smtcReader?.stop();
    mprisReader?.stop();
    wakeWordReader?.stop();
    llmRuntime?.stop();
    autoContrast?.dispose();
    void diagnosticsServer?.close();
    diagnosticsServer = null;
    stateStore?.stop();
    lyricsCache?.flush(); // escribe el índice pendiente (persist debounced)
    globalShortcut.unregisterAll();
    app.quit();
    // Garantía anti-zombie: si quit() no completa (IO nativa colgada), forzar
    // la salida. El flush de lyricsCache ya corrió síncronamente arriba.
    setTimeout(() => app.exit(0), 1500).unref?.();
  });

  app.on('before-quit', () => {
    hyprland?.dispose();
    smtcReader?.stop();
    mprisReader?.stop();
    wakeWordReader?.stop();
    llmRuntime?.stop();
    void diagnosticsServer?.close();
    diagnosticsServer = null;
    stateStore?.stop();
    lyricsCache?.flush();
    globalShortcut.unregisterAll();
  });
}
