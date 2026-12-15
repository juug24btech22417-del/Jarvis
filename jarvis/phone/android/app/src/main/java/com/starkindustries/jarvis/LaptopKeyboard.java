package com.starkindustries.jarvis;

import android.app.KeyguardManager;
import android.graphics.Color;
import android.inputmethodservice.InputMethodService;
import android.os.*;
import android.text.InputType;
import android.util.Base64;
import android.view.*;
import android.view.inputmethod.*;
import android.widget.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.*;
import java.util.UUID;
import java.util.concurrent.*;
import javax.crypto.*;
import javax.crypto.spec.*;
import org.json.*;

// A receive-only input method. It never requests existing text, selection,
// clipboard or surrounding context from an editor.
public final class LaptopKeyboard extends InputMethodService {
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private TextView status;
    private Button connect;
    private volatile String field;
    private boolean eligible(EditorInfo info){
        if(info==null||info.inputType==InputType.TYPE_NULL||getSystemService(KeyguardManager.class).isDeviceLocked())return false;
        int type=info.inputType & InputType.TYPE_MASK_CLASS, v=info.inputType & InputType.TYPE_MASK_VARIATION;
        if(type==InputType.TYPE_CLASS_NUMBER)return v!=InputType.TYPE_NUMBER_VARIATION_PASSWORD;
        return type==InputType.TYPE_CLASS_TEXT&&v!=InputType.TYPE_TEXT_VARIATION_PASSWORD
            &&v!=InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD&&v!=InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD;
    }
    private void idle(String reason){
        field=null;
        if(status==null)return;
        boolean allowed=eligible(getCurrentInputEditorInfo());
        status.setText(allowed?reason:"Use your regular keyboard for this field.");
        connect.setText("Connect");connect.setEnabled(allowed);
    }
    @Override public View onCreateInputView(){
        LinearLayout view=new LinearLayout(this);view.setOrientation(LinearLayout.VERTICAL);
        int pad=Math.round(16*getResources().getDisplayMetrics().density);
        view.setPadding(pad,pad,pad,pad);view.setBackgroundColor(Color.rgb(20,21,24));
        TextView title=new TextView(this);title.setText("JARVIS    /    Universal Keyboard");
        title.setTextColor(Color.WHITE);title.setTextSize(17);view.addView(title);
        status=new TextView(this);status.setTextColor(0xffbcc2cb);status.setTextSize(14);
        status.setPadding(0,pad/2,0,pad/2);view.addView(status);
        LinearLayout row=new LinearLayout(this);
        connect=new Button(this);connect.setAllCaps(false);connect.setOnClickListener(v->{
            if(field!=null)idle("Disconnected. Tap Connect to start again.");
            else if(eligible(getCurrentInputEditorInfo())){
                final String id=UUID.randomUUID().toString();field=id;
                status.setText("Connecting to your laptop…");connect.setText("Disconnect");
                io.execute(()->listen(id));
            }
        });
        Button change=new Button(this);change.setText("Switch keyboard");change.setAllCaps(false);
        change.setOnClickListener(v->{idle("Disconnected");getSystemService(InputMethodManager.class).showInputMethodPicker();});
        for(Button b:new Button[]{connect,change})row.addView(b,new LinearLayout.LayoutParams(0,-2,1));
        view.addView(row);return view;
    }
    @Override public boolean onEvaluateFullscreenMode(){return false;}
    @Override public void onStartInput(EditorInfo info,boolean restart){
        super.onStartInput(info,restart);idle("Tap Connect for this field only.");
    }
    @Override public void onStartInputView(EditorInfo info,boolean restart){
        super.onStartInputView(info,restart);
        if(field==null)idle("Tap Connect for this field only.");
    }
    @Override public void onFinishInputView(boolean finishingInput){idle("Disconnected");super.onFinishInputView(finishingInput);}
    @Override public void onFinishInput(){idle("Disconnected");super.onFinishInput();}
    @Override public void onWindowHidden(){idle("Disconnected");super.onWindowHidden();}
    @Override public void onDestroy(){field=null;io.shutdownNow();super.onDestroy();}
    private JSONObject exchange(String base,String token,String session,String op,String pub)throws Exception{
        HttpURLConnection h=ContinuityPlugin.connection(base,"action",token);
        try{
            h.setRequestMethod("POST");h.setConnectTimeout(2400);h.setReadTimeout(2400);h.setDoOutput(true);
            h.setRequestProperty("Content-Type","application/json");
            JSONObject b=new JSONObject().put("action","keyboardPoll").put("op",op).put("session",session).put("pub",pub);
            try(OutputStream out=h.getOutputStream()){out.write(b.toString().getBytes(StandardCharsets.UTF_8));}
            if(h.getResponseCode()!=200)throw new IOException();
            try(BufferedReader r=new BufferedReader(new InputStreamReader(h.getInputStream(),StandardCharsets.UTF_8))){
                return new JSONObject(r.readLine());
            }
        }finally{h.disconnect();}
    }
    private void listen(String id){
        String base=null,token=null;
        String error="Open Handoff → Universal Keyboard in Jarvis to link your laptop first.";
        try{
            JSONObject link=ReceiverStore.read(this,ReceiverStore.prefs(this).contains("link")?"link":"keyboard");
            token=link.getString("token");
            error="Laptop unavailable. Check Wi-Fi or Tailscale, then reconnect.";
            base=LaptopDiscovery.resolve(this,link.getString("base"),token,false);
            if(!id.equals(field))return;
            KeyPairGenerator generator=KeyPairGenerator.getInstance("EC");
            generator.initialize(new ECGenParameterSpec("secp256r1"));
            KeyPair keys=generator.generateKeyPair();
            JSONObject result=exchange(base,token,id,"connect",Base64.encodeToString(keys.getPublic().getEncoded(),Base64.NO_WRAP));
            KeyAgreement agree=KeyAgreement.getInstance("ECDH");
            agree.init(keys.getPrivate());
            agree.doPhase(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.decode(result.getString("pub"),Base64.DEFAULT))),true);
            SecretKeySpec secret=new SecretKeySpec(MessageDigest.getInstance("SHA-256").digest(agree.generateSecret()),"AES");
            main.post(()->{if(id.equals(field))status.setText("Connected   ·   Alt + Shift + J → Universal Keyboard");});
            int seq=0;
            long last=SystemClock.elapsedRealtime();
            while(id.equals(field)&&SystemClock.elapsedRealtime()-last<120000){
                long start=SystemClock.elapsedRealtime();
                JSONObject answer=exchange(base,token,id,"poll",null);
                JSONArray packets=answer.getJSONArray("keys");
                if(packets.length()>0&&SystemClock.elapsedRealtime()-start>1250)throw new IOException();
                for(int i=0;i<packets.length();i++){
                    JSONObject packet=packets.getJSONObject(i);
                    if(packet.getInt("seq")!=++seq)throw new IOException();
                    byte[] raw=Base64.decode(packet.getString("data"),Base64.NO_WRAP);
                    Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
                    cipher.init(Cipher.DECRYPT_MODE,secret,new GCMParameterSpec(128,raw,0,12));
                    cipher.updateAAD((id+":"+seq).getBytes(StandardCharsets.UTF_8));
                    JSONObject input=new JSONObject(new String(cipher.doFinal(raw,12,raw.length-12),StandardCharsets.UTF_8));
                    final long received=SystemClock.elapsedRealtime();last=received;
                    main.post(()->apply(id,input,received));
                }
            }
            error="Paused after two minutes. Tap Connect to continue.";
        }catch(Exception ignored){
        }finally{
            final String reason=error;
            main.post(()->{if(id.equals(field))idle(reason);});
            if(base!=null)try{exchange(base,token,id,"stop",null);}catch(Exception ignored){}
        }
    }
    private void apply(String id,JSONObject input,long received){
        if(!id.equals(field))return;
        EditorInfo info=getCurrentInputEditorInfo();
        InputConnection editor=getCurrentInputConnection();
        if(SystemClock.elapsedRealtime()-received>650||!eligible(info)||editor==null||!isInputViewShown()){
            idle("Input paused. Check the field and reconnect.");return;
        }
        switch(input.optString("key")){
            case "text":
                String text=input.optString("text");
                if((info.inputType & InputType.TYPE_TEXT_FLAG_MULTI_LINE)==0)text=text.replace('\n',' ').replace('\r',' ');
                editor.commitText(text,1);break;
            case "line":
                if((info.inputType & InputType.TYPE_TEXT_FLAG_MULTI_LINE)!=0)editor.commitText("\n",1);
                else status.setText("Use your phone to submit this field.");break;
            case "back":sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL);break;
            case "delete":sendDownUpKeyEvents(KeyEvent.KEYCODE_FORWARD_DEL);break;
            case "left":sendDownUpKeyEvents(KeyEvent.KEYCODE_DPAD_LEFT);break;
            case "right":sendDownUpKeyEvents(KeyEvent.KEYCODE_DPAD_RIGHT);break;
        }
    }
}
