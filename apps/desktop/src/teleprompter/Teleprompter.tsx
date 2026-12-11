import React from 'react';
import type { ReadingMode, RenderModel, TranslationView } from '../types';
import { LineView } from './LineView';
import { InterludeView } from './InterludeView';
import { splitPreviousTiers, splitNextTiers, tierSizes } from './teleprompterHelpers';
import { computeLegibility } from './legibility';
import { useFitScale } from './fitScale';
import { useT } from '../i18n/useT';
import type { MelodyPoint } from '../audio/melody';
import type { PitchResult } from '../audio/pitch';
import '../Teleprompter.css';

interface Props {
  model: RenderModel;
  readingMode: ReadingMode;
  translationView?: TranslationView;
  chromeHidden?: boolean;
  ghost?: boolean;
  /** Melodía de referencia (práctica vocal). null = sin referencia. */
  melody?: MelodyPoint[] | null;
  /** true = monitor de pitch activo (columnas de entonación visibles). */
  pitchActive?: boolean;
  /** Oculta la letra actual para practicar escucha/recuerdo, sin detener el sync. */
  recallHidden?: boolean;
  /** Última nota detectada del micrófono (solo se pinta en la línea actual). */
  livePitch?: PitchResult | null;
  /** Score 0..100 contra la referencia (compartido con el badge de la barra). */
  pitchScore?: number | null;
}

/** ms antes del fin del interludio en que se realza la línea que viene. */
const NEXT_SOON_MS = 3000;

// La prop `ghost` queda en la interfaz por compatibilidad (App la pasa), pero
// hoy el efecto fantasma se maneja fuera del teleprompter.
export const Teleprompter = React.memo(function Teleprompter({
  model,
  readingMode,
  translationView = 'off',
  chromeHidden = false,
  melody = null,
  pitchActive = false,
  recallHidden = false,
  livePitch = null,
  pitchScore = null,
}: Props) {
  const t = useT();
  // Transparencia separada: la letra ya no arrastra a la viñeta. Los valores
  // concretos (pisos de legibilidad, boost de contorno) salen de legibility.ts.
  const legibility = computeLegibility({
    textOpacity: model.opacity,
    backgroundOpacity: model.background_opacity ?? 1,
    boost: model.legibility_boost ?? true,
  });

  const containerStyle: React.CSSProperties = {
    transform: model.mirror_mode ? 'scaleX(-1)' : 'none',
    textAlign: model.alignment,
    transition: 'opacity 0.4s ease, color 0.4s ease',
    ['--lyrics-color' as string]: model.text_color ?? '#ffffff',
    ['--lyrics-current-opacity' as string]: legibility.currentLineOpacity,
    ['--lyrics-context-opacity' as string]: legibility.contextOpacity,
    ['--lyrics-bg-alpha' as string]: legibility.backgroundAlpha,
  };

  // Las barras de control (.chrome-bar) viven fuera de este contenedor, así
  // que la variable del fondo se replica en :root para que también las alcance.
  React.useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--lyrics-bg-alpha', String(legibility.backgroundAlpha));
    return () => {
      root.style.removeProperty('--lyrics-bg-alpha');
    };
  }, [legibility.backgroundAlpha]);

  const vignetteClass = model.text_vignette_light ? ' vignette-light' : '';
  const boostClass = legibility.boostActive ? ' legibility-boost' : '';

  const fastPace = Boolean(model.fast_pace);
  // Cuanto más contexto pida el usuario, más chico el texto: si no, con 5
  // líneas por lado la letra se sale de la ventana.
  const contextLines = model.previous_lines.length + model.next_lines.length;
  // Auto-ajuste al tamaño real de la ventana (ver fitScale.ts).
  const containerRef = React.useRef<HTMLDivElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const fit = useFitScale(
    containerRef,
    panelRef,
    [model.track_title, model.track_artist, readingMode, translationView, contextLines, model.font_scale].join('|'),
  );
  const sizes = tierSizes(model.font_scale * fit, fastPace, contextLines);
  // El ajuste también lo usan elementos fuera del contenedor (la insignia de
  // "Sincronizar"): se replica en :root como --hud-fit.
  React.useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--hud-fit', String(fit));
    return () => {
      root.style.removeProperty('--hud-fit');
    };
  }, [fit]);

  const isIdle = model.status === 'IDLE';
  const prevTiers = splitPreviousTiers(model.previous_lines);
  const nextTiers = splitNextTiers(model.next_lines);
  const sideBySide = translationView === 'side';
  const interlude = model.interlude ?? null;
  // Últimos segundos del interludio: la línea que viene se realza para que el
  // ojo ya esté sobre ella cuando entre (igual que en las secciones densas).
  const nextSoon = interlude != null && interlude.remaining_ms <= NEXT_SOON_MS;
  // Clave de la línea actual: al cambiar, React monta un nodo nuevo y la
  // animación de entrada (CSS .lyrics-current-enter) corre una vez.
  const currentKey = interlude
    ? `interlude-${model.next_lines[0]?.start_ms ?? 'end'}`
    : `line-${model.current_line.start_ms ?? model.current_line.text}`;

  return (
    <div
      ref={containerRef}
      className={`teleprompter-container${vignetteClass}${boostClass}`}
      style={{ ...containerStyle, ['--fit' as string]: fit }}
    >
      {/* El título/artista ya no flota aquí: vive en la barra superior
          (ChromeTopBar) como elemento central del flex, para que no pueda
          solaparse con los controles. */}
      {!isIdle && (
        <div className="lyrics-panel" ref={panelRef}>
          <div
            className={`lyrics-display${sideBySide ? ' lyrics-side' : ''}${
              model.status !== 'DISPLAYING' ? ' is-status' : ''
            }`}
          >
            {sideBySide && (
              <div className="lyrics-side-header" aria-hidden="true">
                <span>{t('teleprompter.sideBySide.lyrics')}</span>
                <span>{t('teleprompter.sideBySide.translation')}</span>
              </div>
            )}

            <div className="lyrics-far" style={{ fontSize: sizes.far }}>
              {prevTiers.far.map((line, i) => (
                <LineView
                  key={`prev-far-${i}`}
                  line={line}
                  mode={readingMode}
                  tier="far"
                  translationView={translationView}
                  melody={melody}
                  pitchActive={pitchActive}
                />
              ))}
            </div>

            <div className="lyrics-adjacent" style={{ fontSize: sizes.prevAdjacent }}>
              {prevTiers.adjacent.map((line, i) => (
                <LineView
                  key={`prev-adj-${i}`}
                  line={line}
                  mode={readingMode}
                  tier="adjacent"
                  translationView={translationView}
                  melody={melody}
                  pitchActive={pitchActive}
                />
              ))}
            </div>

            <div className="lyrics-current" style={{ fontSize: sizes.current }}>
              <div key={currentKey} className="lyrics-current-enter">
                {interlude ? (
                  <InterludeView progress={interlude.progress} />
                ) : (
                  <LineView
                    line={model.current_line}
                    mode={readingMode}
                    tier="current"
                    progress={model.current_line_progress}
                    wordIndex={model.current_word_index}
                    wordProgress={model.current_word_progress}
                    translationView={translationView}
                    melody={melody}
                    pitchActive={pitchActive}
                    concealed={recallHidden}
                    livePitch={livePitch}
                    pitchScore={pitchScore}
                  />
                )}
              </div>
            </div>

            <div
              className={`lyrics-adjacent${fastPace || nextSoon ? ' lyrics-next-fast' : ''}`}
              style={{ fontSize: sizes.nextAdjacent }}
            >
              {nextTiers.adjacent.map((line, i) => (
                <LineView
                  key={`next-adj-${i}`}
                  line={line}
                  mode={readingMode}
                  tier="adjacent"
                  translationView={translationView}
                  melody={melody}
                  pitchActive={pitchActive}
                />
              ))}
            </div>

            <div className="lyrics-far" style={{ fontSize: sizes.far }}>
              {nextTiers.far.map((line, i) => (
                <LineView
                  key={`next-far-${i}`}
                  line={line}
                  mode={readingMode}
                  tier="far"
                  translationView={translationView}
                  melody={melody}
                  pitchActive={pitchActive}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {isIdle && (
        <div className={`idle-footer${chromeHidden ? ' is-hidden' : ''}`}>{model.current_line.text}</div>
      )}
    </div>
  );
});
