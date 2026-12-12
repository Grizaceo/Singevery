package com.singevery.lock;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.widget.RemoteViews;

/**
 * Widget de la letra. Declarado para la pantalla de inicio y para la de bloqueo
 * (widgetCategory="home_screen|keyguard"). Android solo muestra un widget en el
 * bloqueo en dispositivos y versiones que lo soporten; el aviso de la
 * notificación (LyricsService) es el camino que funciona en cualquier equipo.
 */
public class LyricsWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            manager.updateAppWidget(id, views(context, "", ""));
        }
    }

    static void update(Context context, String line, String next) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        ComponentName who = new ComponentName(context, LyricsWidget.class);
        int[] ids = manager.getAppWidgetIds(who);
        for (int id : ids) {
            manager.updateAppWidget(id, views(context, line, next));
        }
    }

    private static RemoteViews views(Context context, String line, String next) {
        RemoteViews rv = new RemoteViews(context.getPackageName(), R.layout.widget_lyrics);
        rv.setTextViewText(R.id.widget_line, line.isEmpty() ? context.getString(R.string.waiting) : line);
        rv.setTextViewText(R.id.widget_next, next);
        return rv;
    }
}
