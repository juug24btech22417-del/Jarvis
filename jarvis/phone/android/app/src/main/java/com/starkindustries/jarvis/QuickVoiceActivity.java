package com.starkindustries.jarvis;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;

// A separate, transparent window keeps the launcher underneath. Share the
// app's local origin, permission and speech plugin without opening its task.
public class QuickVoiceActivity extends BridgeActivity {
    @Override public void onCreate(Bundle state) {
        config = new CapConfig.Builder(this).setAndroidScheme("http")
                .setStartPath("/widget.html").setAllowMixedContent(true).create();
        registerPlugin(JarvisNativePlugin.class);
        registerPlugin(VoicePlugin.class);
        super.onCreate(state);
        if (state != null || bridge == null) {
            finish();
            return;
        }
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        bridge.getWebView().setBackgroundColor(Color.TRANSPARENT);
    }

    @Override public void onStop() {
        super.onStop();
        if (!isFinishing()) finish();
    }
}
