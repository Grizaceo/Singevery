// ============================================================================
// preload.ts — bridge seguro entre el renderer y el proceso main.
//
// Expone `window.api.onRenderModel(cb)` al renderer. El callback recibe el
// RenderModel cada vez que el StateStore emite una actualización (~10 Hz).
// Devuelve una función para desuscribirse (limpieza en useEffect).
// ============================================================================

import { contextBridge, ipcRenderer } from 'electron';
import type { RenderModel, DesktopApi } from '../src/types';
import type { ReferenceMelody, ReferenceMeta } from './services/references/referenceTypes';
import type { SaveReferenceInput } from './services/references/referenceStore';

const api = {
  platform: process.platform,
  onRenderModel: (cb: (model: RenderModel) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, model: RenderModel): void => {
      cb(model);
    };
    ipcRenderer.on('render:model', listener);
    return () => {
      ipcRenderer.removeListener('render:model', listener);
    };
  },

  onSingCommand: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('command:sing', listener);
    return () => {
      ipcRenderer.removeListener('command:sing', listener);
    };
  },

  onResyncCommand: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('command:resync', listener);
    return () => {
      ipcRenderer.removeListener('command:resync', listener);
    };
  },

  onTangibleCommand: (cb: (locked: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, locked: boolean): void => cb(locked);
    ipcRenderer.on('command:tangible', listener);
    return () => {
      ipcRenderer.removeListener('command:tangible', listener);
    };
  },

  // Window controls
  getWindowBounds: () => ipcRenderer.invoke('window:getBounds'),
  setWindowBounds: (bounds: { x: number; y: number; width: number; height: number }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('window:setBounds', bounds),
  close: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:close'),
  setSize: (width: number, height: number): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:setSize', width, height),
  getSize: (): Promise<{ ok: boolean; width: number; height: number }> => ipcRenderer.invoke('window:getSize'),
  resizeBegin: (edge: string, screenX: number, screenY: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('window:resizeBegin', edge, screenX, screenY),
  resizeUpdate: (screenX: number, screenY: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('window:resizeUpdate', screenX, screenY),
  resizeEnd: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:resizeEnd'),
  dragWheel: (deltaY: number): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:dragWheel', deltaY),
  getPosition: (): Promise<{ ok: boolean; x: number; y: number }> => ipcRenderer.invoke('window:getPosition'),
  setPosition: (x: number, y: number): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:setPosition', x, y),
  getWindowCapabilities: (): Promise<{ ok: boolean; managedDrag: boolean }> =>
    ipcRenderer.invoke('window:capabilities'),
  beginWindowDrag: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:beginDrag'),
  endWindowDrag: (): Promise<{ ok: boolean; moved: boolean }> => ipcRenderer.invoke('window:endDrag'),
  setHandleRect: (rect: { x: number; y: number; width: number; height: number } | null): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('window:setHandleRect', rect),
  setClickThrough: (ignore: boolean): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:setClickThrough', ignore),
  setCollapsed: (collapsed: boolean): Promise<{ ok: boolean; collapsed: boolean }> => ipcRenderer.invoke('window:setCollapsed', collapsed),

  loadLyrics: (title: string, artist: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('lyrics:load', title, artist),
  retryLyrics: (title: string, artist: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('lyrics:retry', title, artist),
  importLyrics: (): Promise<{
    ok: boolean;
    canceled?: boolean;
    title?: string;
    artist?: string;
    synced?: boolean;
    lineCount?: number;
    error?: string;
  }> => ipcRenderer.invoke('lyrics:import'),

  setRecognitionPhase: (phase: 'LISTENING' | 'IDENTIFYING' | null): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('recognition:setPhase', phase),
  setRecognitionSource: (
    source: 'microphone' | 'system' | null,
  ): Promise<{ ok: boolean }> => ipcRenderer.invoke('recognition:setSource', source),

  identifyAudio: (
    audio: ArrayBuffer,
    mimeType: string,
    recordStartedAt: number,
  ): Promise<{ ok: boolean; matched: boolean; error?: string }> =>
    ipcRenderer.invoke('recognition:identify', audio, mimeType, recordStartedAt),

  correctAudio: (
    audio: ArrayBuffer,
    mimeType: string,
    recordStartedAt: number,
  ): Promise<{
    ok: boolean;
    matched: boolean;
    changed?: boolean;
    suspected?: boolean;
    error?: string;
  }> => ipcRenderer.invoke('recognition:correct', audio, mimeType, recordStartedAt),

  stopRecognition: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('recognition:stop'),

  // Corte de pista visto por el monitor local de audio (sin red).
  reportTrackBoundary: (kind: 'gap' | 'novelty', gapMs?: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('recognition:boundary', kind, gapMs),

  // Loop de mejora: feedback del usuario sobre la precisión + estadísticas.
  logMatchFeedback: (correct: boolean): Promise<{ ok: boolean; resynced?: boolean; error?: string }> =>
    ipcRenderer.invoke('matchlog:feedback', correct),
  getMatchStats: (): Promise<{
    ok: boolean;
    stats: import('../src/types').MatchStats | null;
  }> => ipcRenderer.invoke('matchlog:stats'),

  reportLevel: (level: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('recognition:level', level),

  // Caché de letras
  cacheStats: (): Promise<{ ok: boolean; entries: number; negatives: number; bytes: number }> =>
    ipcRenderer.invoke('cache:stats'),
  cacheClear: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('cache:clear'),

  // Sync: seek manual + offset crónico por pista
  nudgeSync: (deltaMs: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('sync:nudge', deltaMs),
  seekLine: (direction: -1 | 1): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('sync:seekLine', direction),
  resumeSync: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('sync:resume'),
  adjustSyncOffset: (deltaMs: number): Promise<{ ok: boolean; offsetMs: number }> =>
    ipcRenderer.invoke('sync:adjustOffset', deltaMs),
  getSyncOffset: (): Promise<{ ok: boolean; offsetMs: number }> =>
    ipcRenderer.invoke('sync:getOffset'),

  // Calibración global de latencia (SYNC_OFFSET_MS persistido, P2.8)
  adjustSyncCalibration: (deltaMs: number): Promise<{ ok: boolean; offsetMs: number }> =>
    ipcRenderer.invoke('sync:adjustCalibration', deltaMs),
  getSyncCalibration: (): Promise<{ ok: boolean; offsetMs: number }> =>
    ipcRenderer.invoke('sync:getCalibration'),
  applyOffsetToAllTracks: (): Promise<{ ok: boolean; calibrationMs: number; offsetMs: number }> =>
    ipcRenderer.invoke('sync:applyOffsetToAll'),

  getDisplaySettings: (): Promise<{ ok: boolean; display: import('../src/types').DisplaySettings }> =>
    ipcRenderer.invoke('settings:getDisplay'),

  setDisplaySettings: (
    partial: Partial<import('../src/types').DisplaySettings>,
  ): Promise<{ ok: boolean; display: import('../src/types').DisplaySettings }> =>
    ipcRenderer.invoke('settings:setDisplay', partial),

  getRecognitionProvider: (): Promise<{ ok: boolean; provider: import('../src/types').RecognitionProviderMode }> =>
    ipcRenderer.invoke('settings:getRecognitionProvider'),

  setRecognitionProvider: (
    provider: import('../src/types').RecognitionProviderMode,
  ): Promise<{ ok: boolean; provider: import('../src/types').RecognitionProviderMode }> =>
    ipcRenderer.invoke('settings:setRecognitionProvider', provider),

  getTranslationSettings: (): Promise<{ ok: boolean; translation: import('../src/types').TranslationSettings }> =>
    ipcRenderer.invoke('settings:getTranslation'),

  setTranslationSettings: (
    partial: Partial<import('../src/types').TranslationSettings>,
  ): Promise<{ ok: boolean; translation: import('../src/types').TranslationSettings }> =>
    ipcRenderer.invoke('settings:setTranslation', partial),

  getReadingSettings: (): Promise<{ ok: boolean; reading: import('../src/types').ReadingSettings }> =>
    ipcRenderer.invoke('settings:getReading'),

  setReadingSettings: (
    partial: Partial<import('../src/types').ReadingSettings>,
  ): Promise<{ ok: boolean; reading: import('../src/types').ReadingSettings }> =>
    ipcRenderer.invoke('settings:setReading', partial),

  getUiLanguage: (): Promise<{ ok: boolean; language: import('../src/types').UiLanguage }> =>
    ipcRenderer.invoke('settings:getUiLanguage'),

  setUiLanguage: (
    language: import('../src/types').UiLanguage,
  ): Promise<{ ok: boolean; language: import('../src/types').UiLanguage }> =>
    ipcRenderer.invoke('settings:setUiLanguage', language),

  onUiLanguageChanged: (cb: (language: import('../src/types').UiLanguage) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, language: import('../src/types').UiLanguage): void => {
      cb(language);
    };
    ipcRenderer.on('settings:uiLanguageChanged', listener);
    return () => {
      ipcRenderer.removeListener('settings:uiLanguageChanged', listener);
    };
  },

  requestTranslation: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('lyrics:translate'),

  exportDiagnostics: (): Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    error?: string;
  }> => ipcRenderer.invoke('diagnostics:export'),
  createSupportTicket: (
    draft: import('../src/types').SupportTicketDraft,
  ): Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    ticketId?: string;
    issueOpened?: boolean;
    warning?: string;
    error?: string;
  }> => ipcRenderer.invoke('support:createTicket', draft),
  exportPracticeCsv: (csv: string): Promise<{
    ok: boolean;
    canceled?: boolean;
    error?: string;
  }> => ipcRenderer.invoke('practice:exportCsv', csv),
  // Melodías de referencia del profesor: solo curva de tono, solo en este PC.
  listReferences: (trackKey?: string): Promise<{ ok: boolean; items: ReferenceMeta[] }> =>
    ipcRenderer.invoke('references:list', trackKey),
  getReferenceForTrack: (
    trackKey: string,
  ): Promise<{ ok: boolean; reference: ReferenceMelody | null }> =>
    ipcRenderer.invoke('references:getForTrack', trackKey),
  saveReference: (
    input: SaveReferenceInput,
  ): Promise<{ ok: boolean; reference?: ReferenceMeta; error?: string }> =>
    ipcRenderer.invoke('references:save', input),
  deleteReference: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('references:delete', id),
  openReferencesFolder: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('references:openFolder'),
  exportReference: (
    id: string,
  ): Promise<{ ok: boolean; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('references:export', id),
  importReference: (): Promise<{
    ok: boolean;
    canceled?: boolean;
    reference?: ReferenceMeta;
    error?: string;
  }> => ipcRenderer.invoke('references:import'),

  openBetaGuide: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('help:openBetaGuide'),
  openPrivacyNotice: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('legal:openPrivacy'),

};

contextBridge.exposeInMainWorld('api', api);

export type { DesktopApi };
export type PreloadApi = typeof api;
