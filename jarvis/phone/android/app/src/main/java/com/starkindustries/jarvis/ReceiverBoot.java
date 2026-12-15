package com.starkindustries.jarvis;

import android.content.*;

public class ReceiverBoot extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) &&
            !Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        if (ReceiverStore.prefs(context).contains("link")) {
            try { ReceiverStore.start(context); }
            catch (RuntimeException restricted) { /* Resume on next app launch. */ }
        }
    }
}
