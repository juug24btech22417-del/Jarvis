package com.starkindustries.jarvis;

import android.content.Context;
import android.content.Intent;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.telephony.TelephonyManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Locale;
import java.util.UUID;

/**
 * Capacitor plugin exposing JARVIS Relay native calling controls,
 * speaker/earpiece/Bluetooth audio routing, cellular conflict checks,
 * and offline British English TTS with instant barge-in cancellation.
 */
@CapacitorPlugin(name = "JarvisRelay")
public class RelayPlugin extends Plugin {
    private static volatile RelayPlugin instance;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile String currentUtteranceId = null;

    @Override
    public void load() {
        instance = this;
        initTts();
    }

    static void emitNativeCallEvent(String event, String callId, String reason) {
        RelayPlugin p = instance;
        if (p == null) return;
        JSObject data = new JSObject();
        data.put("event", event);
        data.put("callId", callId != null ? callId : "");
        data.put("reason", reason != null ? reason : "");
        p.notifyListeners("callEvent", data, true);
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(getContext().getApplicationContext(), status -> {
                if (status != TextToSpeech.SUCCESS) {
                    ttsReady = false;
                    return;
                }
                ttsReady = true;
                try {
                    Locale uk = Locale.UK;
                    int r = tts.setLanguage(uk);
                    if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.setLanguage(Locale.ENGLISH);
                    }
                    // Prefer an installed British male offline voice when available.
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP && tts.getVoices() != null) {
                        for (android.speech.tts.Voice v : tts.getVoices()) {
                            String name = v.getName().toLowerCase(Locale.ROOT);
                            if (v.getLocale().getCountry().equalsIgnoreCase("GB")
                                    && (name.contains("male") || name.contains("gbd") || name.contains("rjs"))) {
                                tts.setVoice(v);
                                break;
                            }
                        }
                    }
                    tts.setSpeechRate(1.0f);
                    tts.setPitch(0.95f);
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {
                            JSObject ev = new JSObject();
                            ev.put("state", "start");
                            ev.put("id", id);
                            notifyListeners("tts", ev);
                        }
                        @Override public void onDone(String id) {
                            if (id != null && id.equals(currentUtteranceId)) currentUtteranceId = null;
                            JSObject ev = new JSObject();
                            ev.put("state", "done");
                            ev.put("id", id);
                            notifyListeners("tts", ev);
                        }
                        @Override public void onError(String id) {
                            if (id != null && id.equals(currentUtteranceId)) currentUtteranceId = null;
                            JSObject ev = new JSObject();
                            ev.put("state", "error");
                            ev.put("id", id);
                            notifyListeners("tts", ev);
                        }
                    });
                } catch (Exception ignored) {}
            });
        } catch (Exception ignored) {
            ttsReady = false;
        }
    }

    @PluginMethod
    public void startIncoming(PluginCall call) {
        Intent i = new Intent(getContext(), RelayCallService.class)
                .setAction(RelayCallService.ACTION_INCOMING)
                .putExtra(RelayCallService.EXTRA_CALL_ID, call.getString("callId", ""))
                .putExtra(RelayCallService.EXTRA_REASON, call.getString("reason", "Jarvis wants to talk"))
                .putExtra(RelayCallService.EXTRA_PRIORITY, call.getString("priority", "important"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) getContext().startForegroundService(i);
        else getContext().startService(i);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void setActive(PluginCall call) {
        Intent i = new Intent(getContext(), RelayCallService.class)
                .setAction(RelayCallService.ACTION_ACTIVE)
                .putExtra(RelayCallService.EXTRA_CALL_ID, call.getString("callId", ""))
                .putExtra(RelayCallService.EXTRA_REASON, call.getString("reason", "Connected"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) getContext().startForegroundService(i);
        else getContext().startService(i);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void endCall(PluginCall call) {
        stopTtsNow();
        Intent i = new Intent(getContext(), RelayCallService.class)
                .setAction(call.getBoolean("missed", false)
                        ? RelayCallService.ACTION_MISSED
                        : RelayCallService.ACTION_END)
                .putExtra(RelayCallService.EXTRA_REASON, call.getString("reason", ""));
        try { getContext().startService(i); } catch (Exception ignored) {}
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void setAudioRoute(PluginCall call) {
        String route = call.getString("route", "earpiece");
        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (am == null) { call.reject("AudioManager unavailable"); return; }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                int target = "speaker".equals(route)
                        ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                        : "bluetooth".equals(route)
                        ? AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE;
                boolean found = false;
                for (AudioDeviceInfo dev : am.getAvailableCommunicationDevices()) {
                    if (dev.getType() == target
                            || ("bluetooth".equals(route) && dev.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                        found = am.setCommunicationDevice(dev);
                        break;
                    }
                }
                if (!found && "speaker".equals(route)) am.setSpeakerphoneOn(true);
            } else {
                am.setSpeakerphoneOn("speaker".equals(route));
                if ("bluetooth".equals(route)) am.startBluetoothSco();
                else am.stopBluetoothSco();
            }
            call.resolve(new JSObject().put("ok", true).put("route", route));
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void setMute(PluginCall call) {
        boolean muted = call.getBoolean("muted", false);
        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (am != null) {
            try { am.setMicrophoneMute(muted); } catch (Exception ignored) {}
        }
        call.resolve(new JSObject().put("ok", true).put("muted", muted));
    }

    @PluginMethod
    public void audioState(PluginCall call) {
        boolean cellularBusy = false;
        try {
            TelephonyManager tm = (TelephonyManager) getContext().getSystemService(Context.TELEPHONY_SERVICE);
            if (tm != null && tm.getCallState() != TelephonyManager.CALL_STATE_IDLE) {
                cellularBusy = true;
            }
        } catch (SecurityException ignored) {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (am != null && am.getMode() == AudioManager.MODE_IN_CALL) cellularBusy = true;
        }
        JSObject out = new JSObject();
        out.put("bluetoothAvailable", RelayCallService.isBluetoothAvailable(getContext()));
        out.put("cellularBusy", cellularBusy);
        out.put("ttsReady", ttsReady);
        out.put("callActive", RelayCallService.active);
        out.put("callState", RelayCallService.currentState);
        call.resolve(out);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "").trim();
        float rate = (float) Math.max(0.7, Math.min(1.4, call.getDouble("rate", 1.0)));
        boolean flush = call.getBoolean("flush", false);
        if (!ttsReady || tts == null || text.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("reason", "tts_unavailable"));
            return;
        }
        String id = UUID.randomUUID().toString();
        currentUtteranceId = id;
        tts.setSpeechRate(rate);
        Bundle params = new Bundle();
        params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, id);
        int queue = flush ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
        int res = tts.speak(text, queue, params, id);
        call.resolve(new JSObject().put("ok", res == TextToSpeech.SUCCESS).put("id", id));
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        stopTtsNow();
        call.resolve(new JSObject().put("ok", true));
    }

    private void stopTtsNow() {
        currentUtteranceId = null;
        if (tts != null) {
            try { tts.stop(); } catch (Exception ignored) {}
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopTtsNow();
        if (tts != null) {
            try { tts.shutdown(); } catch (Exception ignored) {}
            tts = null;
        }
        if (instance == this) instance = null;
    }
}
