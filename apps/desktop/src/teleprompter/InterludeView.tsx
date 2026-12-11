import React from 'react';
import { useT } from '../i18n/useT';
import { interludeDotFills } from './teleprompterHelpers';

/**
 * Pausa instrumental (intro, solo, puente): en el lugar de la línea actual,
 * tres puntos que se van llenando hasta que entra el verso siguiente, que ya
 * se ve debajo. Avisa sin texto que la letra no se perdió: simplemente no hay
 * nada que cantar todavía.
 */
export const InterludeView = React.memo(function InterludeView({ progress }: { progress: number }) {
  const t = useT();
  const fills = interludeDotFills(progress);
  return (
    <p className="line-main interlude" role="status" aria-label={t('teleprompter.interlude')}>
      {fills.map((fill, i) => (
        <span
          key={i}
          className={`interlude-dot${fill > 0 && fill < 1 ? ' is-filling' : ''}`}
          style={{ ['--fill' as string]: fill }}
        />
      ))}
    </p>
  );
});
