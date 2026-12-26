package com.starkindustries.jarvis;

import android.Manifest;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;

@CapacitorPlugin(name = "JarvisVoice", permissions = {
    @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO })
})
public class VoicePlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private PluginCall pending;
    private SpeechRecognizer recognizer;
    private final Runnable timeout = () -> finish(null, "timeout");

    @PluginMethod
    public void listen(PluginCall call) {
        main.post(() -> {
            if (pending != null) {
                call.reject("busy");
                return;
            }
            pending = call;
            if (getPermissionState("mic") != PermissionState.GRANTED) {
                requestPermissionForAlias("mic", call, "permissionResult");
            } else {
                begin(call);
            }
        });
    }

    @PermissionCallback
    private void permissionResult(PluginCall call) {
        main.post(() -> {
            if (call != pending) return;
            if (getPermissionState("mic") == PermissionState.GRANTED) begin(call);
            else finish(null, "permission");
        });
    }

    private void begin(PluginCall call) {
        try {
            if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                finish(null, "unavailable");
                return;
            }
            recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) { update("listening", null); }
                @Override public void onBeginningOfSpeech() { update("speaking", null); }
                private long lastLevel;
                @Override public void onRmsChanged(float rms) {
                    long now = android.os.SystemClock.elapsedRealtime();
                    if (pending != call || now - lastLevel < 65 || Float.isNaN(rms) || Float.isInfinite(rms)) return;
                    lastLevel = now;
                    JSObject data = new JSObject();
                    data.put("level", Math.min(1f, Math.max(0f, (rms + 2f) / 12f)));
                    notifyListeners("level", data);
                }
                @Override public void onBufferReceived(byte[] data) {}
                @Override public void onEndOfSpeech() { update("processing", null); }
                @Override public void onEvent(int event, Bundle params) {}
                @Override public void onPartialResults(Bundle data) { update("speaking", first(data)); }
                @Override public void onResults(Bundle data) {
                    if (call != pending) return;
                    String text = first(data);
                    finish(text, text == null ? "silent" : null);
                }
                @Override public void onError(int code) {
                    if (call != pending) return;
                    switch (code) {
                        case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: finish(null, "permission"); break;
                        case SpeechRecognizer.ERROR_NO_MATCH:
                        case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: finish(null, "silent"); break;
                        case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: finish(null, "busy"); break;
                        case SpeechRecognizer.ERROR_AUDIO: finish(null, "audio"); break;
                        case SpeechRecognizer.ERROR_NETWORK:
                        case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: finish(null, "network"); break;
                        case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
                        case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE: finish(null, "language"); break;
                        default: finish(null, "service");
                    }
                }
                private void update(String state, String text) {
                    if (pending != call) return;
                    JSObject data = new JSObject();
                    data.put("state", state);
                    if (text != null) data.put("text", text);
                    notifyListeners("progress", data);
                }
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN")
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            main.postDelayed(timeout, 30000);
            recognizer.startListening(intent);
        } catch (SecurityException ex) {
            finish(null, "permission");
        } catch (RuntimeException ex) {
            finish(null, "service");
        }
    }

    private static String first(Bundle data) {
        ArrayList<String> words = data == null ? null : data.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (words == null || words.isEmpty() || words.get(0).trim().isEmpty()) return null;
        return words.get(0).trim();
    }

    private void finish(String text, String error) {
        PluginCall call = pending;
        if (call == null) return;
        pending = null;
        main.removeCallbacks(timeout);
        if (recognizer != null) {
            recognizer.destroy();
            recognizer = null;
        }
        if (error != null) call.reject(error);
        else {
            JSObject data = new JSObject();
            data.put("text", text);
            call.resolve(data);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            if (recognizer != null && !call.getBoolean("cancel", false)) {
                recognizer.stopListening();
                main.removeCallbacks(timeout);
                main.postDelayed(timeout, 5000);
            } else finish(null, "cancel");
            call.resolve();
        });
    }

    @Override protected void handleOnStop() {
        // Keep listening when a Relay call is active in the background or screen off.
        if (!RelayCallService.active) finish(null, "cancel");
    }
    @Override protected void handleOnDestroy() { finish(null, "cancel"); }
}
