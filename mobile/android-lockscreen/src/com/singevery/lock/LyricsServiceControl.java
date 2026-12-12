package com.singevery.lock;

import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** Atajos para mandar órdenes al servicio desde la interfaz. */
final class LyricsServiceControl {
    private LyricsServiceControl() {}

    static void stop(Context context) {
        Intent i = new Intent(context, LyricsService.class).setAction(LyricsService.ACTION_STOP);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(i);
        else context.startService(i);
    }
}
