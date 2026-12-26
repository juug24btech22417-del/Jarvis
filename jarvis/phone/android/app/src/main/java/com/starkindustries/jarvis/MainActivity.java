package com.starkindustries.jarvis;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(JarvisNativePlugin.class);
        registerPlugin(VoicePlugin.class);
        registerPlugin(ContinuityPlugin.class);
        registerPlugin(RelayPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override public void onResume() {
        super.onResume();
        // Some Samsung builds skip MY_PACKAGE_REPLACED on in-place updates.
        // Only resume a link the user previously enabled and never disconnected.
        if (!ContinuityService.running && ReceiverStore.prefs(this).contains("link")) {
            try { ReceiverStore.start(this); }
            catch (RuntimeException restricted) {
                android.widget.Toast.makeText(this,
                    "Background receiving paused. Open Handoff → Devices to reconnect.",
                    android.widget.Toast.LENGTH_LONG).show();
            }
        }
    }
}
