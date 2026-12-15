package com.starkindustries.jarvis;

import android.content.*;
import android.security.keystore.*;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

// Only persist a service credential while background receiving is enabled.
final class ReceiverStore {
    private static final String KEY = "JarvisReceiverV1";
    private static synchronized SecretKey key() throws Exception {
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if(store.containsAlias(KEY)) return (SecretKey)store.getKey(KEY,null);
        KeyGenerator generator=KeyGenerator.getInstance("AES","AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("jarvis-receiver", Context.MODE_PRIVATE);
    }
    static void save(Context context,String id,JSONObject value) throws Exception {
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        cipher.updateAAD(id.getBytes(StandardCharsets.UTF_8));
        String data=Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP)+"."+
            Base64.encodeToString(cipher.doFinal(value.toString().getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP);
        if(!prefs(context).edit().putString(id,data).commit())throw new IOException();
    }
    static JSONObject read(Context context,String id) throws Exception {
        String data=prefs(context).getString(id,null);
        if(data==null)throw new IOException();
        String[] parts=data.split("\\.");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(parts[0],Base64.NO_WRAP)));
        cipher.updateAAD(id.getBytes(StandardCharsets.UTF_8));
        return new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1],Base64.NO_WRAP)),StandardCharsets.UTF_8));
    }
    static void disable(Context context) {
        prefs(context).edit().clear().putBoolean("asked",true).apply();
        context.stopService(new Intent(context,ContinuityService.class));
    }
    static void start(Context context) {
        androidx.core.content.ContextCompat.startForegroundService(context,new Intent(context,ContinuityService.class));
    }
}
