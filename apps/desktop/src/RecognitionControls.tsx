import { SILENCE_PEAK } from './audio/capture';
import type { RecognitionState } from './useRecognition';
import { useT } from './i18n/useT';
import './RecognitionControls.css';

/** Medidor de nivel: 5 bloques llenados según el pico medido (0..1). */
function LevelMeter({ level }: { level: number }) {
  const t = useT();
  const filled = Math.round(Math.min(1, level * 4) * 5);
  return (
    <span
      className={`level-meter${level < SILENCE_PEAK ? ' silent' : ''}`}
      title={t('reading.rec.inputLevel', { value: Math.round(level * 100) })}
      aria-label={t('reading.rec.inputLevelAria')}
    >
      {'▰'.repeat(filled)}
      {'▱'.repeat(5 - filled)}
    </span>
  );
}

interface RecognitionControlsProps {
  recognition: RecognitionState;
  /** Hay canción en pantalla (model.status === 'DISPLAYING'). */
  hasTrack: boolean;
  /** Abre la búsqueda manual de canción. */
  /** `blank`: sin prellenar (tras "No es esta" la canción actual es la equivocada). */
  onManualSearch: (opts?: { blank?: boolean }) => void;
  /** Aviso de infraestructura del reconocedor (p. ej. token de AudD inválido). */
  recognitionWarning?: 'audd_invalid_token' | null;
}

/**
 * Controles de reconocimiento — presentacionales: el motor vive en el hook
 * useRecognition (una sola instancia en App) y llega por props.
 *
 * La búsqueda manual NO es parte del menú por defecto: aparece solo cuando
 * hay un problema real con el reconocimiento:
 *  - mientras se escucha sin canción en pantalla (la app no la reconoce),
 *    un botón "Buscar" permite forzar la búsqueda por título/artista;
 *  - cuando hay canción mostrada, un botón "No es esta" permite señalar que
 *    el reconocimiento falló (feedback wrong + buscador manual).
 */
export function RecognitionControls({ recognition, hasTrack, onManualSearch, recognitionWarning }: RecognitionControlsProps) {
  const t = useT();
  const { activeSource, hint, error, level, start, stop } = recognition;

  if (!window.api) {
    return null;
  }

  const localDisabled = activeSource !== null;

  const handleWrongTrack = (): void => {
    // Feedback wrong → el main fuerza re-identificación (matchlog).
    void window.api?.logMatchFeedback(false);
    // Y abre la búsqueda manual VACÍA: prellenada con la canción rechazada,
    // un Enter la volvía a cargar (caso real: Zenzenzense rechazada dos veces
    // y recargada las dos).
    onManualSearch({ blank: true });
  };

  return (
    <div className="recognition-controls">
      <button
        type="button"
        className={`chrome-button${activeSource === 'system' ? ' active' : ''}`}
        onClick={() => void start('system')}
        disabled={localDisabled}
        title={t('reading.rec.systemTitle')}
        aria-label={t('reading.rec.systemAria')}
      >
        💻
      </button>
      <button
        type="button"
        className={`chrome-button${activeSource === 'microphone' ? ' active' : ''}`}
        onClick={() => void start('microphone')}
        disabled={localDisabled}
        title={t('reading.rec.micTitle')}
        aria-label={t('reading.rec.micAria')}
      >
        🎤
      </button>
      {activeSource && (
        <button type="button" className="chrome-button stop" onClick={() => void stop()} aria-label={t('reading.rec.stopAria')}>
          ⏹
        </button>
      )}
      {activeSource && <LevelMeter level={level} />}
      {/* La app está escuchando/identificando sin lograr mostrar canción:
          ofrecer la vía manual de inmediato. */}
      {activeSource && !hasTrack && (
        <button
          type="button"
          className="chrome-button search-link"
          onClick={() => onManualSearch()}
          title={t('reading.rec.searchTitle')}
          aria-label={t('reading.search.title')}
        >
          🔍
        </button>
      )}
      {/* Hay canción en pantalla pero puede estar mal identificada:
          el usuario la señala y se abre el buscador manual. */}
      {hasTrack && (
        <button
          type="button"
          className="chrome-button wrong"
          onClick={handleWrongTrack}
          title={t('reading.rec.wrongTitle')}
          aria-label={t('reading.rec.wrongAria')}
        >
          ✗
        </button>
      )}
      {hint && !error && <span className="recognition-hint">{hint}</span>}
      {error && <span className="recognition-error">{error}</span>}
      {recognitionWarning === 'audd_invalid_token' && (
        <span
          className="recognition-warning"
          title={t('reading.rec.auddWarningTitle')}
        >
          {t('reading.rec.auddWarning')}
        </span>
      )}
    </div>
  );
}
