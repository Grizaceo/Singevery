# Letra sincronizada en la pantalla de bloqueo: viabilidad

Fecha de la investigación: 2026-12-12. Lo de Android está probado en un
emulador; lo de iOS es **investigación sin prueba**, porque el simulador de
iOS solo corre en macOS y en este equipo (Linux) no es posible.

## Resumen

| | Android | iOS |
|---|---|---|
| Mostrar la letra con el móvil bloqueado | **Sí, probado** (notificación pública) | Posible con Live Activity, con límites de frecuencia |
| Reconocer la canción con el móvil bloqueado | Por validar (micrófono/captura en servicio en primer plano) | **Débil**: reportes de corte de ShazamKit en segundo plano |
| Sincronía línea a línea | Razonable | **Difícil** por el presupuesto de actualizaciones |
| Probado aquí | Sí, emulador Pixel 7 (Android 15) | No |

**Recomendación:** empezar por Android. En iOS, validar primero en un iPhone real
si el reconocimiento sigue funcionando con la pantalla bloqueada antes de
construir la interfaz.

## Android

- Una notificación de primer plano con `VISIBILITY_PUBLIC` se ve en el bloqueo
  si su canal tiene importancia **DEFAULT o superior**. Con `LOW` no aparece
  (comprobado en el emulador). Ver [prototipo](android-lockscreen/README.md).
- **Widgets de pantalla de bloqueo:** Google anunció en marzo de 2025 que los
  widgets de bloqueo llegarían a AOSP (tablets y móviles) en la versión
  posterior a Android 16 QPR1; no confirmé que ya esté disponible. No encontré API nueva para terceros: un AppWidget con
  `widgetCategory="home_screen|keyguard"` basta, y `not_keyguard` lo excluye.
  No pude confirmar en el emulador que se coloque en el bloqueo.
- **Live Updates (Android 16):** `Notification.ProgressStyle` y el permiso
  `POST_PROMOTED_NOTIFICATIONS` permiten mostrar el estado como chip. Pensado
  para trayectos de principio a fin (viaje, entrega, navegación); usarlo para
  letras podría contrariar la guía de Google, que pide que sea una actividad
  iniciada por el usuario y en curso.

Fuentes:
- [Progress-centric notifications (Android 16)](https://developer.android.com/about/versions/16/features/progress-centric-notifications)
- [Create a progress-centric notification](https://developer.android.com/develop/ui/views/notifications/progress-centric)
- [Live updates](https://developer.android.com/develop/ui/views/notifications/live-update)
- [Widgets on lock screen: FAQ (Android Developers Blog, marzo de 2025)](https://android-developers.googleblog.com/2025/03/widgets-on-lock-screen-faq.html)

## iOS (sin prueba)

- **Live Activity** en la pantalla de bloqueo puede mostrar texto (la línea, la
  traducción, la siguiente). Las actualizaciones tienen un presupuesto por
  dispositivo que iOS mantiene de forma dinámica; Apple no publica un tope
  numérico. Hay reportes de actualizaciones cada 5–15 s desde iOS 18, y los
  usuarios pueden desactivar las actualizaciones frecuentes en Ajustes. Una
  línea de letra dura de 3 a 5 s, así que la sincronía línea a línea no es
  fiable.
- **Reconocimiento en segundo plano:** un foro de desarrolladores reporta que
  `SHManagedSession` de ShazamKit deja de identificar a los ~20 s en segundo
  plano desde iOS 18, cosa que funciona en iOS 17. No confirmado por Apple. No
  encontré si una Live Activity puede actualizarse mientras corre una sesión de
  ShazamKit con audio en segundo plano.
- **Widgets interactivos de bloqueo** (botones con AppIntents) son posibles en
  iOS 17 o posterior para iniciar o detener, sin abrir la app.

Fuentes (foros de Apple, no documentación oficial sobre el presupuesto):
- [Live Activity push updates throttling](https://developer.apple.com/forums/thread/731715)
- [Live Activity Not Updating Frequently for Offline Music App (Lyrics Sync Issue)](https://developer.apple.com/forums/thread/822595)
- [ShazamKit background operation broken on iOS 18](https://developer.apple.com/forums/thread/786901)
- [Live Activity stops updating in background during audio playback](https://developer.apple.com/forums/thread/822999)

## Pendiente

- Confirmar en Apple Developer Documentation la sección «Determine the update frequency».
- Probar un iPhone real: reconocimiento con el bloqueo activo y una Live Activity que avance con la letra.
- Decidir si el widget de iOS muestra solo la línea actual (sin sincronía fina) o si se sincroniza con el audio.
