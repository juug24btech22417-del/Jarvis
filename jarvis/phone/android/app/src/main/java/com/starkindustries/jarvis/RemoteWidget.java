package com.starkindustries.jarvis;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

public abstract class RemoteWidget extends AppWidgetProvider {
    public static class Voice extends RemoteWidget {}
    public static class Live extends RemoteWidget {}
    public static class Controls extends RemoteWidget {}
    public static class Handoff extends RemoteWidget {}

    private void shortcut(Context context, RemoteViews views, int id, String target) {
        Intent intent = "voice".equals(target)
                ? new Intent(context, QuickVoiceActivity.class)
                : new Intent().setComponent(new ComponentName(context, context.getPackageName() + ".WidgetLaunch"))
                    .putExtra("shortcut", target);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        views.setOnClickPendingIntent(id, PendingIntent.getActivity(context, id, intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
    }

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        if (this instanceof Handoff) {
            RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.widget_handoff);
            shortcut(context, view, R.id.live, "continuity");
            manager.updateAppWidget(ids, view);
            return;
        }
        int layout = this instanceof Voice ? R.layout.widget_voice :
                this instanceof Live ? R.layout.widget_live : R.layout.widget_controls;
        RemoteViews views = new RemoteViews(context.getPackageName(), layout);
        if (!(this instanceof Live)) shortcut(context, views, R.id.speak, "voice");
        if (!(this instanceof Voice)) shortcut(context, views, R.id.live, "view");
        if (this instanceof Controls) {
            shortcut(context, views, R.id.touch, "touch");
            shortcut(context, views, R.id.stats, "sys");
        }
        manager.updateAppWidget(ids, views);
    }
}
