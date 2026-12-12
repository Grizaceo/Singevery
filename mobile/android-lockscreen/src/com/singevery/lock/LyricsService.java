package com.singevery.lock;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import java.util.ArrayList;
import java.util.List;

/**
 * Servicio en primer plano que muestra la línea actual de la letra en una
 * notificación PÚBLICA (visible en la pantalla de bloqueo) y en el widget.
 *
 * Entrada: ACTION_LINE con la línea actual, la siguiente y la traducción.
 * En la app real esas líneas las manda el motor de sincronía; aquí las manda
 * la demo (DemoLyrics) con sus propios tiempos.
 */
public class LyricsService extends Service {
    static final String ACTION_START = "com.singevery.lock.START";
    static final String ACTION_STOP = "com.singevery.lock.STOP";
    static final String ACTION_LINE = "com.singevery.lock.LINE";
    static final String EXTRA_LINE = "line";
    static final String EXTRA_NEXT = "next";
    static final String EXTRA_TRANSLATION = "translation";
    static final String EXTRA_DEMO = "demo";

    // ID nuevo a propósito: la importancia de un canal ya creado no se puede
    // cambiar por código. El canal "lyrics" de la primera versión era LOW y el
    // bloqueo no mostraba esas notificaciones.
    private static final String CHANNEL_ID = "lyrics-visible";
    private static final int NOTIF_ID = 42;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<Runnable> scheduled = new ArrayList<>();
    private boolean foreground;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            stopLyrics();
            return START_NOT_STICKY;
        }
        if (ACTION_LINE.equals(action) && intent != null) {
            showLine(
                    intent.getStringExtra(EXTRA_LINE),
                    intent.getStringExtra(EXTRA_NEXT),
                    intent.getStringExtra(EXTRA_TRANSLATION));
            return START_NOT_STICKY;
        }
        // ACTION_START (o arranque sin acción).
        startForegroundNow(getString(R.string.waiting));
        if (intent != null && intent.getBooleanExtra(EXTRA_DEMO, false)) {
            startDemo();
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        cancelScheduled();
        super.onDestroy();
    }

    private void startForegroundNow(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // DEFAULT (no LOW): las notificaciones silenciosas de baja importancia
            // no se muestran en la pantalla de bloqueo. Sin sonido ni vibración.
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, getString(R.string.channel_name), NotificationManager.IMPORTANCE_DEFAULT);
            channel.setSound(null, null);
            channel.enableVibration(false);
            // Lo que importa para la pantalla de bloqueo: el canal debe dejar
            // que el contenido se vea sin desbloquear (ver VISIBILITY_PUBLIC abajo).
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
        Notification notification = buildNotification(text, "", "");
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, notification, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIF_ID, notification);
        }
        foreground = true;
    }

    private void showLine(String line, String next, String translation) {
        if (!foreground) startForegroundNow(getString(R.string.waiting));
        String safeLine = line == null ? "" : line;
        String safeNext = next == null ? "" : next;
        String safeTranslation = translation == null ? "" : translation;
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.notify(NOTIF_ID, buildNotification(safeLine, safeNext, safeTranslation));
        LyricsWidget.update(this, safeLine, safeNext);
    }

    private Notification buildNotification(String line, String next, String translation) {
        StringBuilder big = new StringBuilder(line);
        if (!translation.isEmpty()) big.append('\n').append(translation);
        if (!next.isEmpty()) big.append("\n\n").append(next);

        PendingIntent open = PendingIntent.getActivity(
                this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(
                this, 1, new Intent(this, LyricsService.class).setAction(ACTION_STOP),
                PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(line.isEmpty() ? getString(R.string.waiting) : line)
                .setContentText(next)
                .setStyle(new Notification.BigTextStyle().bigText(big))
                .setContentIntent(open)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, getString(R.string.stop), stop);
        return b.build();
    }

    private void startDemo() {
        cancelScheduled();
        long at = 0;
        for (int i = 0; i < DemoLyrics.LINES.length; i++) {
            final String line = DemoLyrics.LINES[i];
            final String translation = DemoLyrics.TRANSLATIONS[i];
            final String next = i + 1 < DemoLyrics.LINES.length ? DemoLyrics.LINES[i + 1] : "";
            Runnable r = () -> showLine(line, next, translation);
            scheduled.add(r);
            handler.postDelayed(r, at);
            at += DemoLyrics.STEP_MS;
        }
    }

    private void cancelScheduled() {
        for (Runnable r : scheduled) handler.removeCallbacks(r);
        scheduled.clear();
    }

    private void stopLyrics() {
        cancelScheduled();
        if (foreground) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            foreground = false;
        }
        LyricsWidget.update(this, "", "");
        stopSelf();
    }

    static void start(Context context, boolean demo) {
        Intent i = new Intent(context, LyricsService.class).setAction(ACTION_START);
        i.putExtra(EXTRA_DEMO, demo);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(i);
        else context.startService(i);
    }
}
