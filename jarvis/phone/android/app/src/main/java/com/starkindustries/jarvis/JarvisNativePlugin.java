package com.starkindustries.jarvis;

import android.content.Intent;
import android.media.AudioManager;
import android.os.Build;
import android.view.WindowManager;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.Executor;

/**
 * The only native surface the phone app needs: a real biometric prompt, an
 * alarm that beats silent mode, and a screen that stays awake while you drive
 * the laptop. Everything else is HTTP to the broker.
 */
@CapacitorPlugin(name = "JarvisNative")
public class JarvisNativePlugin extends Plugin {

    @PluginMethod
    public void authenticate(PluginCall call) {
        FragmentActivity activity = (FragmentActivity) getActivity();
        if (activity == null) {
            reply(call, false, "no activity");
            return;
        }
        BiometricManager bm = BiometricManager.from(getContext());
        int allowed = BiometricManager.Authenticators.BIOMETRIC_WEAK
                | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
        int can = bm.canAuthenticate(allowed);
        if (can == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE
                || can == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED) {
            // No sensor enrolled → let the web layer use its PIN.
            reply(call, false, "no biometric enrolled");
            return;
        }

        Executor executor = ContextCompat.getMainExecutor(getContext());
        BiometricPrompt prompt = new BiometricPrompt(activity, executor,
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                        reply(call, true, null);
                    }

                    @Override
                    public void onAuthenticationError(int code, @NonNull CharSequence text) {
                        reply(call, false, text.toString());
                    }

                    @Override
                    public void onAuthenticationFailed() {
                        // One bad finger is not an error; the prompt stays open.
                    }
                });

        String title = call.getString("title", "Unlock J.A.R.V.I.S.");
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle("Boss only")
                .setAllowedAuthenticators(allowed)
                .build();

        try {
            prompt.authenticate(info);
        } catch (Exception e) {
            reply(call, false, e.getMessage());
        }
    }

    @PluginMethod
    public void ringStart(PluginCall call) {
        AudioManager am = (AudioManager) getContext().getSystemService(android.content.Context.AUDIO_SERVICE);
        if (am != null) {
            // Alarm stream is the one that still sounds in silent mode.
            int max = am.getStreamMaxVolume(AudioManager.STREAM_ALARM);
            try {
                am.setStreamVolume(AudioManager.STREAM_ALARM, max, 0);
            } catch (SecurityException ignored) {
                // Do-not-disturb policy access not granted; start it anyway.
            }
        }
        Intent intent = new Intent(getContext(), RingService.class)
                .setAction(RingService.ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(intent);
        } else {
            getContext().startService(intent);
        }
        reply(call, true, null);
    }

    @PluginMethod
    public void ringStop(PluginCall call) {
        Intent intent = new Intent(getContext(), RingService.class)
                .setAction(RingService.ACTION_STOP);
        try {
            getContext().startService(intent);
        } catch (Exception ignored) {
            // Service already gone.
        }
        getContext().stopService(new Intent(getContext(), RingService.class));
        reply(call, true, null);
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final boolean on = call.getBoolean("on", true);
        final FragmentActivity activity = getActivity();
        if (activity == null) {
            reply(call, false, "no activity");
            return;
        }
        activity.runOnUiThread(() -> {
            if (on) {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
        reply(call, true, null);
    }

    @PluginMethod
    public void deviceInfo(PluginCall call) {
        JSObject out = new JSObject();
        out.put("model", Build.MODEL);
        out.put("manufacturer", Build.MANUFACTURER);
        out.put("android", Build.VERSION.RELEASE);
        out.put("sdk", Build.VERSION.SDK_INT);
        call.resolve(out);
    }

    private void reply(PluginCall call, boolean ok, String error) {
        JSObject out = new JSObject();
        out.put("ok", ok);
        if (error != null) out.put("error", error);
        call.resolve(out);
    }
}
