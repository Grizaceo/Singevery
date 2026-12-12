# Letra en la pantalla de bloqueo (iOS) — Live Activity

> **Estado: NO COMPILADO y NO PROBADO.** El código se escribió en Linux, sin
> Xcode ni simulador. Nada de esto se ha visto funcionar. La prueba en el
> simulador espera a que el Mac esté disponible (ver `../PENDIENTES_MAC.md`).

Prototipo de una Live Activity que muestra la línea actual, su traducción y la
siguiente en la pantalla de bloqueo y en la Dynamic Island, con la misma letra
de demo que el prototipo de Android.

## Archivos

- `Shared/LyricsActivityAttributes.swift` — atributos y estado (va en la app y en la extensión).
- `App/LyricsDemoController.swift` — inicia la actividad y empuja una línea cada 4 s.
- `App/SingeveryLockApp.swift` — pantalla con «Iniciar demo» y «Detener».
- `Widget/LyricsLiveActivity.swift` — vista del bloqueo y de la Dynamic Island.
- `Widget/LyricsWidgetBundle.swift` — punto de entrada de la extensión.

## Armar el proyecto en Xcode (en el Mac)

1. Xcode → **File → New → Project → iOS App**. Nombre `SingeveryLock`, interfaz SwiftUI, iOS 16.2 o superior.
2. **File → New → Target → Widget Extension**. Nombre `LyricsWidget`, marca **Include Live Activity** y desmarca *Include Configuration App Intent* si aparece.
3. En el `Info.plist` de la **app**, agrega `NSSupportsLiveActivities` = `YES`.
4. Copia los archivos al proyecto: `Shared/*` a **los dos targets** (en el inspector marca ambos en *Target Membership*); `App/*` solo al target de la app; `Widget/*` solo al target de la extensión. Si Xcode genera su propio `@main` en la extensión, bórralo para dejar solo `LyricsWidgetBundle`.
5. Ejecuta en un simulador de iPhone con Dynamic Island (iPhone 15 Pro o similar).

## Cómo probarlo cuando el Mac esté listo

1. Toca **Iniciar demo de letra**. Debe aparecer la Live Activity.
2. Bloquea el simulador con **Hardware → Lock** (⌘L) o `xcrun simctl ui booted ...`.
3. Comprueba que la letra se ve en el bloqueo y que avanza cada 4 s.
4. Captura con `xcrun simctl io booted screenshot ...` y compara con la prueba de Android.

## Limitaciones conocidas (lo que hay que medir)

- **Presupuesto de actualizaciones.** iOS limita cuántas veces una Live Activity
  se actualiza. Hay reportes de 5–15 s por actualización desde iOS 18, y la demo
  empuja cada 4 s. Puede que iOS retrase o descarte actualizaciones: hay que
  medirlo y, si pasa, espaciar las líneas.
- **Solo en primer plano o con audio activo.** Las actualizaciones salen de la
  app. En segundo plano sin audio, iOS corta el proceso y la letra se queda.
- **Reconocimiento de la canción no incluido.** ShazamKit en segundo plano tiene
  reportes de corte a los ~20 s desde iOS 18 (ver `../VIABILIDAD_PANTALLA_BLOQUEO.md`).
  Este prototipo no identifica nada: la letra la pone la demo.
- **Simulador ≠ iPhone real.** El simulador no tiene micrófono real ni el mismo
  comportamiento de energía. La prueba definitiva es en un iPhone.

## Pendiente de código

- Conectar `LyricsDemoController` a la sincronía del escritorio o al reconocimiento.
- Decidir `pushType` si en el futuro las actualizaciones vienen de un servidor (push de Live Activity).
