package com.starkindustries.jarvis;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import androidx.core.content.ContextCompat;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.VibrationEffect;
import android.os.Vibrator;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;

/**
 * Foreground service backing JARVIS Relay calls.
 * Supports CallStyle incoming/ongoing notifications, full-screen lock-screen
 * intents (where permitted by Android), ringtone + vibration, audio focus,
 * speaker/earpiece/Bluetooth routing, and missed-call notifications.
 */
public class RelayCallService extends Service {
    public static final String ACTION_INCOMING = "com.starkindustries.jarvis.RELAY_INCOMING";
    public static final String ACTION_ACTIVE = "com.starkindustries.jarvis.RELAY_ACTIVE";
    public static final String ACTION_ACCEPT = "com.starkindustries.jarvis.RELAY_ACCEPT";
    public static final String ACTION_DECLINE = "com.starkindustries.jarvis.RELAY_DECLINE";
    public static final String ACTION_END = "com.starkindustries.jarvis.RELAY_END";
    public static final String ACTION_MISSED = "com.starkindustries.jarvis.RELAY_MISSED";
    public static final String EXTRA_CALL_ID = "callId";
    public static final String EXTRA_REASON = "reason";
    public static final String EXTRA_PRIORITY = "priority";

    private static final String CH_INCOMING = "jarvis_relay_incoming";
    private static final String CH_ACTIVE = "jarvis_relay_active";
    private static final String CH_MISSED = "jarvis_relay_missed";
    private static final int NOTIF_CALL = 7101;
    private static final int NOTIF_MISSED = 7102;

    static volatile boolean active = false;
    static volatile String currentCallId = null;
    static volatile String currentReason = "";
    static volatile String currentState = "idle";

    private Ringtone ringtone;
    private Vibrator vibrator;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private int savedAudioMode = AudioManager.MODE_NORMAL;
    private boolean savedSpeaker = false;

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        createChannels();
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;

        NotificationChannel incoming = new NotificationChannel(
                CH_INCOMING, "JARVIS incoming calls", NotificationManager.IMPORTANCE_HIGH);
        incoming.setDescription("Rings when Jarvis initiates a voice call to this phone");
        incoming.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        incoming.enableVibration(true);
        nm.createNotificationChannel(incoming);

        NotificationChannel ongoing = new NotificationChannel(
                CH_ACTIVE, "JARVIS active call", NotificationManager.IMPORTANCE_LOW);
        ongoing.setDescription("Shows active JARVIS Relay voice calls");
        ongoing.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ongoing);

        NotificationChannel missed = new NotificationChannel(
                CH_MISSED, "JARVIS missed calls", NotificationManager.IMPORTANCE_DEFAULT);
        missed.setDescription("Notifies when you miss a call from Jarvis");
        nm.createNotificationChannel(missed);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) return START_NOT_STICKY;
        String action = intent.getAction();
        String callId = intent.getStringExtra(EXTRA_CALL_ID);
        String reason = intent.getStringExtra(EXTRA_REASON);
        if (reason == null || reason.isEmpty()) reason = "Jarvis wants to talk";

        switch (action) {
            case ACTION_INCOMING:
                currentCallId = callId;
                currentReason = reason;
                currentState = "incoming";
                active = true;
                startCallForeground(buildIncomingNotification(callId, reason), true);
                startRinging();
                RelayPlugin.emitNativeCallEvent("incoming", callId, reason);
                break;

            case ACTION_ACTIVE:
                stopRinging();
                currentCallId = callId != null ? callId : currentCallId;
                currentReason = reason;
                currentState = "connected";
                active = true;
                acquireCallAudioFocus();
                startCallForeground(buildOngoingNotification(currentCallId, reason), false);
                RelayPlugin.emitNativeCallEvent("active", currentCallId, reason);
                break;

            case ACTION_ACCEPT:
                stopRinging();
                currentState = "connected";
                acquireCallAudioFocus();
                Intent open = new Intent(this, MainActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        .putExtra("shortcut", "relay:accept:" + (currentCallId != null ? currentCallId : ""));
                startActivity(open);
                startCallForeground(buildOngoingNotification(currentCallId, currentReason), false);
                RelayPlugin.emitNativeCallEvent("accept", currentCallId, currentReason);
                break;

            case ACTION_DECLINE:
                stopRinging();
                releaseCallAudio();
                String decId = currentCallId;
                resetState();
                RelayPlugin.emitNativeCallEvent("decline", decId, "");
                stopForegroundCompat();
                stopSelf();
                break;

            case ACTION_MISSED:
                stopRinging();
                releaseCallAudio();
                showMissedNotification(reason);
                resetState();
                stopForegroundCompat();
                stopSelf();
                break;

            case ACTION_END:
            default:
                stopRinging();
                releaseCallAudio();
                String endId = currentCallId;
                resetState();
                RelayPlugin.emitNativeCallEvent("ended", endId, "");
                stopForegroundCompat();
                stopSelf();
                break;
        }
        return START_NOT_STICKY;
    }

    private void resetState() {
        active = false;
        currentCallId = null;
        currentReason = "";
        currentState = "idle";
    }

    private void startCallForeground(Notification n, boolean incoming) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (Build.VERSION.SDK_INT >= 34) {
                boolean hasMic = ContextCompat.checkSelfPermission(
                        this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                // Only request FOREGROUND_SERVICE_TYPE_MICROPHONE during an active call
                // when RECORD_AUDIO is granted; Android 14+ throws SecurityException otherwise.
                int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
                        | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
                if (!incoming && hasMic) {
                    type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                try {
                    startForeground(NOTIF_CALL, n, type);
                    return;
                } catch (RuntimeException e) {
                    // Fall back safely without microphone type if background-start rules restrict it.
                    try {
                        startForeground(NOTIF_CALL, n,
                                ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
                                        | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                        return;
                    } catch (RuntimeException ignored) {}
                }
            }
            startForeground(NOTIF_CALL, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIF_CALL, n);
        }
    }

    private int piFlags() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
    }

    private Notification buildIncomingNotification(String callId, String reason) {
        Person jarvis = new Person.Builder().setName("J.A.R.V.I.S.").setImportant(true).build();

        Intent fullIntent = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("shortcut", "relay:incoming:" + (callId != null ? callId : ""));
        PendingIntent fullPi = PendingIntent.getActivity(this, 711, fullIntent, piFlags());

        PendingIntent acceptPi = PendingIntent.getService(
                this, 712,
                new Intent(this, RelayCallService.class).setAction(ACTION_ACCEPT).putExtra(EXTRA_CALL_ID, callId),
                piFlags());
        PendingIntent declinePi = PendingIntent.getService(
                this, 713,
                new Intent(this, RelayCallService.class).setAction(ACTION_DECLINE).putExtra(EXTRA_CALL_ID, callId),
                piFlags());

        NotificationCompat.CallStyle style = NotificationCompat.CallStyle.forIncomingCall(jarvis, declinePi, acceptPi);
        return new NotificationCompat.Builder(this, CH_INCOMING)
                .setSmallIcon(R.drawable.widget_screen)
                .setContentTitle("J.A.R.V.I.S.")
                .setContentText(reason)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setStyle(style)
                .setContentIntent(fullPi)
                .setFullScreenIntent(fullPi, true)
                .build();
    }

    private Notification buildOngoingNotification(String callId, String reason) {
        Person jarvis = new Person.Builder().setName("J.A.R.V.I.S.").setImportant(true).build();

        Intent openIntent = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("shortcut", "relay:active");
        PendingIntent openPi = PendingIntent.getActivity(this, 714, openIntent, piFlags());

        PendingIntent endPi = PendingIntent.getService(
                this, 715,
                new Intent(this, RelayCallService.class).setAction(ACTION_END).putExtra(EXTRA_CALL_ID, callId),
                piFlags());

        NotificationCompat.CallStyle style = NotificationCompat.CallStyle.forOngoingCall(jarvis, endPi);
        return new NotificationCompat.Builder(this, CH_ACTIVE)
                .setSmallIcon(R.drawable.widget_screen)
                .setContentTitle("J.A.R.V.I.S. Relay")
                .setContentText(reason != null && !reason.isEmpty() ? reason : "Connected")
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setUsesChronometer(true)
                .setStyle(style)
                .setContentIntent(openPi)
                .build();
    }

    private void showMissedNotification(String reason) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        Intent callback = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("shortcut", "relay:callback");
        PendingIntent cbPi = PendingIntent.getActivity(this, 716, callback, piFlags());
        Notification n = new NotificationCompat.Builder(this, CH_MISSED)
                .setSmallIcon(R.drawable.widget_screen)
                .setContentTitle("Missed call from Jarvis")
                .setContentText(reason)
                .setAutoCancel(true)
                .setContentIntent(cbPi)
                .addAction(0, "Call back", cbPi)
                .build();
        nm.notify(NOTIF_MISSED, n);
    }

    private void startRinging() {
        if (ringtone != null) return;
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri != null) {
                ringtone = RingtoneManager.getRingtone(this, uri);
                if (ringtone != null) {
                    ringtone.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build());
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) ringtone.setLooping(true);
                    ringtone.play();
                }
            }
        } catch (Exception ignored) {
            // Vibration still runs if ringtone fails.
        }
        vibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
        if (vibrator != null && vibrator.hasVibrator()) {
            long[] pattern = { 0, 700, 450, 700, 1200 };
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            } else {
                vibrator.vibrate(pattern, 0);
            }
        }
    }

    private void stopRinging() {
        if (ringtone != null) {
            try { ringtone.stop(); } catch (Exception ignored) {}
            ringtone = null;
        }
        if (vibrator != null) {
            try { vibrator.cancel(); } catch (Exception ignored) {}
            vibrator = null;
        }
    }

    private void acquireCallAudioFocus() {
        if (audioManager == null) return;
        savedAudioMode = audioManager.getMode();
        savedSpeaker = audioManager.isSpeakerphoneOn();
        // Keep MODE_NORMAL while SpeechRecognizer + TTS share the mic/speaker so
        // Samsung One UI does not mute SpeechRecognizer with ERROR_AUDIO/silence.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build())
                    .build();
            audioManager.requestAudioFocus(focusRequest);
        }
    }

    private void releaseCallAudio() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
            audioManager.abandonAudioFocusRequest(focusRequest);
            focusRequest = null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try { audioManager.clearCommunicationDevice(); } catch (Exception ignored) {}
        }
        try {
            audioManager.setSpeakerphoneOn(savedSpeaker);
            audioManager.setMode(savedAudioMode);
        } catch (SecurityException ignored) {}
    }

    private void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
    }

    @Override
    public void onDestroy() {
        stopRinging();
        releaseCallAudio();
        resetState();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    static boolean isBluetoothAvailable(Context ctx) {
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            for (AudioDeviceInfo info : am.getAvailableCommunicationDevices()) {
                int t = info.getType();
                if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        || t == AudioDeviceInfo.TYPE_BLE_HEADSET
                        || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return true;
            }
            return false;
        }
        return am.isBluetoothScoAvailableOffCall();
    }
}
