# Letra en la pantalla de bloqueo (Android) — prototipo

Prototipo sin Gradle que muestra la línea actual de la letra, la traducción y
la siguiente en la **pantalla de bloqueo**, mediante una notificación en
primer plano con visibilidad pública. Incluye también un widget de letra.

Estado: **prototipo**. La letra la pone una demo con frases de prueba; el
reconocimiento de audio y la sincronía del escritorio aún no están conectados.

## Probado

Emulador Pixel 7 (Android 15, API 35), imagen `google_apis`, sin Play Store.

| Comprobación | Resultado |
|---|---|
| APK compila y firma (`apksigner verify`) | OK |
| Notificación pública, en primer plano, con línea + traducción + siguiente | OK |
| Notificación visible en la pantalla de bloqueo (con PIN) | OK, ver `docs/prueba-bloqueo.png` |
| Vista expandida con traducción y botón «Detener» | OK |
| «Detener» quita servicio y notificación | OK |
| Widget registrado con `widgetCategory=home_screen|keyguard` | OK (registro) |
| Widget colocado en la pantalla de bloqueo | **No probado**: la imagen de emulador no ofrece esa función |

### Hallazgo importante
La primera versión usaba un canal con importancia `IMPORTANCE_LOW`. La
notificación existía (`vis=PUBLIC`), pero **no aparecía en el bloqueo**.
Con `IMPORTANCE_DEFAULT` (sin sonido ni vibración) sí aparece. Por eso el canal
tiene ahora el ID `lyrics-visible`: la importancia de un canal ya creado no se
puede cambiar desde código.

## Compilar

Necesita `aapt2`, `d8`, `apksigner` y `zipalign` (build-tools 34) y el
`android.jar` de la plataforma 34 dentro del SDK, y el keystore de depuración.

```bash
./build.sh /ruta/al/sdk        # por defecto $ANDROID_HOME
# salida: build/singevery-lockscreen-debug.apk
```

## Probar en el emulador

```bash
EMU=$ANDROID_HOME/emulator/emulator
ADB=$ANDROID_HOME/platform-tools/adb
$EMU -avd <nombre_avd> -no-window -no-audio -no-snapshot-save &
$ADB install -r build/singevery-lockscreen-debug.apk
$ADB shell pm grant com.singevery.lock android.permission.POST_NOTIFICATIONS
$ADB shell am start -n com.singevery.lock/.MainActivity
# Toca «Iniciar demo de letra»; la demo dura ~24 s (6 líneas × 4 s).
# Para verla en el bloqueo: fija un PIN (locksettings set-pin 1234),
# bloquea (input keyevent 26) y despierta (input keyevent 224) a mitad de la demo.
```

## Estructura

- `src/com/singevery/lock/LyricsService.java` — servicio en primer plano; publica la notificación y empuja la línea al widget.
- `src/com/singevery/lock/LyricsWidget.java` — AppWidget de la letra.
- `src/com/singevery/lock/MainActivity.java` — botones de demo y de detener.
- `src/com/singevery/lock/DemoLyrics.java` — frases de prueba (inventadas, no de canciones).
- `res/` y `AndroidManifest.xml` — recursos y declaraciones.
- `build.sh` — compilación sin Gradle.

## Lo que falta para la versión real

1. **Fuente de la letra.** `LyricsService` ya recibe líneas por `ACTION_LINE`
   (`line`, `next`, `translation`). Falta conectarlo al reconocimiento y a la
   sincronía. En Android, el audio del sistema requiere permiso de captura y el
   micrófono un servicio en primer plano de tipo micrófono; hay que validarlo.
2. **Widget en el bloqueo.** Depende del dispositivo y de la versión: Google
   anunció los widgets de bloqueo para AOSP en la versión posterior a Android 16
   QPR1 (no confirmado aquí) y su disponibilidad por fabricante varía. Hay que probarlo en un teléfono real.
3. **Android 16 «Live Updates».** Con `Notification.ProgressStyle` y
   `POST_PROMOTED_NOTIFICATIONS` la letra podría verse como chip de estado.
   No implementado: requiere compilar contra API 36.
4. **Justificación de `specialUse`** para Google Play (el tipo de servicio en primer plano).
5. **Pruebas en un teléfono real.** El emulador no tiene micrófono real ni
   bloqueo con huella/rostro.
