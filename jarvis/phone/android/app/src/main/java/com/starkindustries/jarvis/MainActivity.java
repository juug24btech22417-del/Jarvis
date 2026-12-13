package com.starkindustries.jarvis;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(JarvisNativePlugin.class);
        registerPlugin(VoicePlugin.class);
        registerPlugin(ContinuityPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
