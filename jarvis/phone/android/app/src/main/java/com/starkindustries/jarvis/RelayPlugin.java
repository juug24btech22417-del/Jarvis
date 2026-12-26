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
    private volatile String activeEngine = "default";
    private volatile String selectedVoiceName = "";
    private volatile float defaultRate = 1.0f;
    private volatile float defaultPitch = 0.96f;
    private volatile String currentUtteranceId = null;
    private android.content.BroadcastReceiver btReceiver;

    @Override
    public void load() {
        instance = this;
        initTts(null);
        registerBluetoothAutoRoute();
    }

    private void registerBluetoothAutoRoute() {
        try {
            btReceiver = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent intent) {
                    if (!RelayCallService.active) return;
                    if (android.bluetooth.BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED.equals(intent.getAction())) {
                        int st = intent.getIntExtra(android.bluetooth.BluetoothProfile.EXTRA_STATE, -1);
                        JSObject ev = new JSObject();
                        ev.put("event", st == android.bluetooth.BluetoothProfile.STATE_CONNECTED ? "bt_connected" : "bt_disconnected");
                        notifyListeners("callEvent", ev);
                        if (st == android.bluetooth.BluetoothProfile.STATE_CONNECTED && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                            if (am != null) {
                                for (AudioDeviceInfo dev : am.getAvailableCommunicationDevices()) {
                                    if (dev.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                                            || dev.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                                        try { am.setCommunicationDevice(dev); } catch (Exception ignored) {}
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            };
            android.content.IntentFilter filter = new android.content.IntentFilter(
                    android.bluetooth.BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                getContext().registerReceiver(btReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                getContext().registerReceiver(btReceiver, filter);
            }
        } catch (Exception ignored) {}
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

    private boolean hasPackage(String pkg) {
        try {
            getContext().getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void initTts(String requestedEngine) {
        try {
            if (tts != null) {
                try { tts.shutdown(); } catch (Exception ignored) {}
                tts = null;
            }
            ttsReady = false;
            String engine = requestedEngine;
            if (engine == null || engine.isEmpty()) {
                // Prefer Google Speech Services over Samsung SMT because Samsung S24 ships
                // only a female en-GB pack by default, while Google provides natural British male voices.
                engine = hasPackage("com.google.android.tts") ? "com.google.android.tts" : null;
            }
            final String chosenEngine = engine != null ? engine : "default";
            TextToSpeech.OnInitListener listener = status -> {
                if (status != TextToSpeech.SUCCESS) {
                    if (!"default".equals(chosenEngine)) {
                        initTts("default");
                    } else {
                        ttsReady = false;
                    }
                    return;
                }
                activeEngine = chosenEngine;
                ttsReady = true;
                try {
                    Locale uk = Locale.UK;
                    int r = tts.setLanguage(uk);
                    if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.setLanguage(Locale.ENGLISH);
                    }
                    applyBestVoice(selectedVoiceName);
                    tts.setSpeechRate(defaultRate);
                    tts.setPitch(defaultPitch);
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {
                            JSObject ev = new JSObject();
                            ev.put("state", "start");
                            ev.put("id", id);
                            ev.put("at", System.currentTimeMillis());
                            notifyListeners("tts", ev);
                        }
                        @Override public void onDone(String id) {
                            if (id != null && id.equals(currentUtteranceId)) currentUtteranceId = null;
                            JSObject ev = new JSObject();
                            ev.put("state", "done");
                            ev.put("id", id);
                            ev.put("at", System.currentTimeMillis());
                            notifyListeners("tts", ev);
                        }
                        @Override public void onError(String id) {
                            if (id != null && id.equals(currentUtteranceId)) currentUtteranceId = null;
                            JSObject ev = new JSObject();
                            ev.put("state", "error");
                            ev.put("id", id);
                            ev.put("at", System.currentTimeMillis());
                            notifyListeners("tts", ev);
                        }
                    });
                } catch (Exception ignored) {}
            };
            tts = "default".equals(chosenEngine)
                    ? new TextToSpeech(getContext().getApplicationContext(), listener)
                    : new TextToSpeech(getContext().getApplicationContext(), listener, chosenEngine);
        } catch (Exception ignored) {
            ttsReady = false;
        }
    }

    private void applyBestVoice(String preferredName) {
        if (tts == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        java.util.Set<android.speech.tts.Voice> voices = tts.getVoices();
        if (voices == null || voices.isEmpty()) return;

        if (preferredName != null && !preferredName.isEmpty()) {
            for (android.speech.tts.Voice v : voices) {
                if (preferredName.equals(v.getName())) {
                    tts.setVoice(v);
                    return;
                }
            }
        }
        // Score English voices: strongly prefer Google British male local high-quality voices.
        android.speech.tts.Voice best = null;
        int bestScore = -100;
        for (android.speech.tts.Voice v : voices) {
            Locale loc = v.getLocale();
            if (loc == null || !"en".equalsIgnoreCase(loc.getLanguage())) continue;
            String n = v.getName().toLowerCase(Locale.ROOT);
            int score = 0;
            if ("GB".equalsIgnoreCase(loc.getCountry())) score += 40;
            else if ("IN".equalsIgnoreCase(loc.getCountry())) score += 18;
            else if ("US".equalsIgnoreCase(loc.getCountry())) score += 12;
            if (n.contains("gbd") || n.contains("rjs") || n.contains("gbb") || n.contains("male") || n.contains("-m")) score += 35;
            if (n.contains("female") || n.contains("gba") || n.contains("gbc") || n.contains("f00")) score -= 25;
            if (!v.isNetworkConnectionRequired()) score += 20;
            score += v.getQuality() / 20;
            if (score > bestScore) {
                bestScore = score;
                best = v;
            }
        }
        if (best != null) {
            tts.setVoice(best);
            selectedVoiceName = best.getName();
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
        out.put("ttsEngine", activeEngine);
        out.put("selectedVoice", selectedVoiceName);
        out.put("callActive", RelayCallService.active);
        out.put("callState", RelayCallService.currentState);
        call.resolve(out);
    }

    @PluginMethod
    public void listVoices(PluginCall call) {
        com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
        if (ttsReady && tts != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP && tts.getVoices() != null) {
            for (android.speech.tts.Voice v : tts.getVoices()) {
                Locale loc = v.getLocale();
                if (loc == null || !"en".equalsIgnoreCase(loc.getLanguage())) continue;
                JSObject obj = new JSObject();
                obj.put("name", v.getName());
                obj.put("locale", loc.toLanguageTag());
                obj.put("offline", !v.isNetworkConnectionRequired());
                obj.put("quality", v.getQuality());
                obj.put("engine", activeEngine);
                arr.put(obj);
            }
        }
        JSObject out = new JSObject();
        out.put("engine", activeEngine);
        out.put("selected", selectedVoiceName);
        out.put("voices", arr);
        call.resolve(out);
    }

    @PluginMethod
    public void setVoiceConfig(PluginCall call) {
        if (call.hasOption("rate")) {
            defaultRate = (float) Math.max(0.7, Math.min(1.4, call.getDouble("rate", (double) defaultRate)));
        }
        if (call.hasOption("pitch")) {
            defaultPitch = (float) Math.max(0.75, Math.min(1.25, call.getDouble("pitch", (double) defaultPitch)));
        }
        if (call.hasOption("voice")) {
            selectedVoiceName = call.getString("voice", "");
        }
        if (ttsReady && tts != null) {
            tts.setSpeechRate(defaultRate);
            tts.setPitch(defaultPitch);
            if (selectedVoiceName != null && !selectedVoiceName.isEmpty()) {
                applyBestVoice(selectedVoiceName);
            }
        }
        call.resolve(new JSObject().put("ok", true).put("engine", activeEngine).put("voice", selectedVoiceName));
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "").trim();
        float rate = (float) Math.max(0.7, Math.min(1.4, call.getDouble("rate", (double) defaultRate)));
        float pitch = (float) Math.max(0.75, Math.min(1.25, call.getDouble("pitch", (double) defaultPitch)));
        boolean flush = call.getBoolean("flush", false);
        if (!ttsReady || tts == null || text.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("reason", "tts_unavailable"));
            return;
        }
        String id = UUID.randomUUID().toString();
        currentUtteranceId = id;
        tts.setSpeechRate(rate);
        tts.setPitch(pitch);
        Bundle params = new Bundle();
        params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, id);
        int queue = flush ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
        int res = tts.speak(text, queue, params, id);
        call.resolve(new JSObject().put("ok", res == TextToSpeech.SUCCESS).put("id", id).put("engine", activeEngine));
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        stopTtsNow();
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void saveSecureToken(PluginCall call) {
        String token = call.getString("token", "");
        boolean ok = SecureTokenStore.save(getContext(), token);
        call.resolve(new JSObject().put("ok", ok));
    }

    @PluginMethod
    public void getSecureToken(PluginCall call) {
        String token = SecureTokenStore.read(getContext());
        call.resolve(new JSObject().put("token", token));
    }

    @PluginMethod
    public void clearSecureToken(PluginCall call) {
        boolean ok = SecureTokenStore.clear(getContext());
        call.resolve(new JSObject().put("ok", ok));
    }

    private void stopTtsNow() {
        currentUtteranceId = null;
        if (tts != null) {
            try { tts.stop(); } catch (Exception ignored) {}
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (btReceiver != null) {
            try { getContext().unregisterReceiver(btReceiver); } catch (Exception ignored) {}
            btReceiver = null;
        }
        stopTtsNow();
        if (tts != null) {
            try { tts.shutdown(); } catch (Exception ignored) {}
            tts = null;
        }
        if (instance == this) instance = null;
    }
}
