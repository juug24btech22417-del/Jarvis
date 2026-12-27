package com.starkindustries.jarvis;

import android.content.*;
import android.appwidget.AppWidgetManager;

public class ReceiverBoot extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        boolean boot=Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction());
        boolean updated=Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction());
        if (!boot && !updated) return;
        // Android launchers can retain old RemoteViews and PendingIntents across
        // an APK update. Rebind every existing widget so taps use current code.
        AppWidgetManager manager=AppWidgetManager.getInstance(context);
        refresh(context,manager,RemoteWidget.Voice.class);
        refresh(context,manager,RemoteWidget.Live.class);
        refresh(context,manager,RemoteWidget.Controls.class);
        refresh(context,manager,RemoteWidget.Handoff.class);
        if (ReceiverStore.prefs(context).contains("link")) {
            try { ReceiverStore.start(context); }
            catch (RuntimeException restricted) { /* Resume on next app launch. */ }
        }
    }

    private static void refresh(Context context,AppWidgetManager manager,Class<? extends RemoteWidget> type) {
        int[] ids=manager.getAppWidgetIds(new ComponentName(context,type));
        if(ids.length==0)return;
        try { type.getDeclaredConstructor().newInstance().onUpdate(context,manager,ids); }
        catch(ReflectiveOperationException ignored) { }
    }
}
