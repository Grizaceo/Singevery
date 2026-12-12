package com.singevery.lock;

/**
 * Letra de PRUEBA para el prototipo. Son frases inventadas (no de ninguna
 * canción), con tiempos fijos, para comprobar cómo se ve en la pantalla de
 * bloqueo sin depender del reconocimiento de audio.
 */
final class DemoLyrics {
    static final long STEP_MS = 4000;

    static final String[] LINES = {
            "Primera línea de prueba",
            "Ahora cambia la letra en el bloqueo",
            "Cada cuatro segundos sube una línea",
            "La traducción va debajo, si está activada",
            "Y la siguiente se ve antes de cantarla",
            "Fin de la demo",
    };

    static final String[] TRANSLATIONS = {
            "First test line",
            "Now the lyric changes on the lock screen",
            "Every four seconds a new line comes up",
            "The translation goes underneath, if enabled",
            "And the next one shows before you sing it",
            "End of the demo",
    };

    private DemoLyrics() {}
}
