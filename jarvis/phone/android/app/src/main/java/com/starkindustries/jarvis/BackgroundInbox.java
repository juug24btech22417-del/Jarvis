package com.starkindustries.jarvis;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;
import androidx.core.app.NotificationCompat;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

/** Downloads one queued item at a time. Acknowledge only after publication.
 * A lost acknowledgement retries the receipt without saving a second copy. */
final class BackgroundInbox {
    final Context context;
    final String token;
    String base;
    private long cleanup;
    private int errors;
    BackgroundInbox(Context context, JSONObject credentials) throws Exception {
        this.context=context;
        token=credentials.getString("token");
        base=credentials.getString("base");
    }
    private JSONObject json(String path,String receipt) throws Exception {
        HttpURLConnection h=ContinuityPlugin.connection(base,path,token);
        try {
            if(receipt!=null){
                h.setRequestMethod("POST");
                h.setDoOutput(true);
                h.setRequestProperty("Content-Type","application/json");
                try(OutputStream out=h.getOutputStream()){
                    out.write(new JSONObject().put("id",receipt).toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            if(h.getResponseCode()!=200)throw new IOException();
            try(BufferedReader r=new BufferedReader(new InputStreamReader(h.getInputStream(),StandardCharsets.UTF_8))){
                return new JSONObject(r.readLine());
            }
        } finally { h.disconnect(); }
    }
    private void waitForArrival(long at) throws Exception {
        long delay=at-SystemClock.elapsedRealtime();
        if(delay>0)Thread.sleep(Math.min(delay,8000));
        if(!ReceiverStore.prefs(context).contains("link") || Thread.currentThread().isInterrupted())throw new InterruptedException();
    }
    private void download(JSONObject item,long at) throws Exception {
        if(Build.VERSION.SDK_INT<29)throw new IOException();
        ContentResolver resolver=context.getContentResolver();
        HttpURLConnection h=ContinuityPlugin.connection(base,"data?id="+item.getString("id"),token);
        Uri uri=null;
        try{
            if(h.getResponseCode()!=200)throw new IOException();
            String name=item.getString("title").replaceAll("[/\\\\\\p{Cntrl}]","_");
            String ext=name.substring(name.lastIndexOf('.')+1).toLowerCase(Locale.ROOT);
            String mime=MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            ContentValues values=new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME,name);
            values.put(MediaStore.Downloads.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS+"/Jarvis");
            values.put(MediaStore.Downloads.MIME_TYPE,mime==null?"application/octet-stream":mime);
            values.put(MediaStore.Downloads.IS_PENDING,1);
            uri=resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values);
            if(uri==null)throw new IOException();
            long bytes=ContinuityPlugin.copy(h.getInputStream(),resolver.openOutputStream(uri));
            if(bytes!=item.getLong("size"))throw new IOException();
            waitForArrival(at);
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING,0);
            if(resolver.update(uri,values,null,null)!=1)throw new IOException();
            item.put("uri",uri.toString());
            if(mime!=null && ext.matches("txt|pdf|png|jpe?g|webp|gif|heic|m4a|mov|mkv|mp4|webm|mp3|wav|docx|xlsx|pptx"))
                item.put("viewer",mime);
        } catch(Exception e) {
            if(uri!=null)try{resolver.delete(uri,null,null);}catch(Exception ignored){}
            throw e;
        } finally { h.disconnect(); }
    }
    private void notifyArrival(JSONObject item,String error) {
        String id=item.optString("id");
        boolean file=item.has("uri")||item.has("batch");
        Intent open=new Intent().setClassName(context,context.getPackageName()+".WidgetLaunch")
            .putExtra("shortcut",error!=null?"continuity":"inbox:"+id);
        if(error==null && "link".equals(item.optString("kind"))){
            String url=item.optString("text","");
            if(url.startsWith("http://")||url.startsWith("https://")){
                open=new Intent(Intent.ACTION_VIEW,Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
        } else if(file && item.has("viewer")){
            Intent view=new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(item.optString("uri")),item.optString("viewer"))
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            open=Intent.createChooser(view,"Open received file");
        }
        int code=1000+(id.hashCode()&0x3fffffff);
        PendingIntent tap=PendingIntent.getActivity(context,code,open,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationManager nm=context.getSystemService(NotificationManager.class);
        nm.notify(code,new NotificationCompat.Builder(context,"jarvis.inbox.alerts.v2").setSmallIcon(R.drawable.widget_screen)
            .setContentTitle(error!=null?("folder".equals(item.optString("kind"))?"Folder waiting":"Transfer interrupted"):file?"Saved to Downloads → Jarvis":"Received from your laptop")
            .setContentText(error!=null?error:item.optString("title","Tap to open Jarvis"))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE).setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(tap).setAutoCancel(true).build());
    }
    private String prompted="";
    private String lastIncomingCallId="";
    private void checkRelayIncoming() {
        try {
            java.net.URL url = new java.net.URL(base + "/api/relay/incoming-poll");
            if (!("http".equals(url.getProtocol()) || "https".equals(url.getProtocol())) || token == null || token.isEmpty()) return;
            HttpURLConnection h = (HttpURLConnection) url.openConnection();
            h.setInstanceFollowRedirects(false);
            h.setConnectTimeout(4000);
            h.setReadTimeout(4000);
            h.setRequestProperty("Authorization", "Bearer " + token);
            try {
                if (h.getResponseCode() != 200) return;
                try (BufferedReader r = new BufferedReader(new InputStreamReader(h.getInputStream(), StandardCharsets.UTF_8))) {
                    String line = r.readLine();
                    if (line == null) return;
                    JSONObject data = new JSONObject(line);
                    JSONObject incoming = data.optJSONObject("incoming");
                    if (incoming == null) {
                        if (RelayCallService.active && "incoming".equals(RelayCallService.currentState)) {
                            context.startService(new Intent(context, RelayCallService.class)
                                .setAction(RelayCallService.ACTION_MISSED)
                                .putExtra(RelayCallService.EXTRA_REASON, RelayCallService.currentReason));
                        }
                        lastIncomingCallId = "";
                        return;
                    }
                    String callId = incoming.optString("id", "");
                    if (callId.isEmpty() || callId.equals(lastIncomingCallId)) return;
                    lastIncomingCallId = callId;
                    Intent ring = new Intent(context, RelayCallService.class)
                        .setAction(RelayCallService.ACTION_INCOMING)
                        .putExtra(RelayCallService.EXTRA_CALL_ID, callId)
                        .putExtra(RelayCallService.EXTRA_REASON, incoming.optString("reason", "Jarvis wants to talk"))
                        .putExtra(RelayCallService.EXTRA_PRIORITY, incoming.optString("priority", "important"));
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(ring);
                    else context.startService(ring);
                }
            } finally { h.disconnect(); }
        } catch (Exception ignored) {
            // Relay endpoint is optional when older brokers run.
        }
    }
    void poll() {
        JSONObject item=null;
        try {
            SharedPreferences prefs=ReceiverStore.prefs(context);
            if(SystemClock.elapsedRealtime()>=cleanup){
                cleanup=SystemClock.elapsedRealtime()+300000;
                for(String id:prefs.getAll().keySet()) if(id.matches("[0-9a-f-]{36}")){
                    try{if(ReceiverStore.read(context,id).optLong("expires")>System.currentTimeMillis())continue;}
                    catch(Exception expired){}
                    prefs.edit().remove(id).apply();
                }
            }
            base=LaptopDiscovery.resolve(context,base,token,false);
            checkRelayIncoming();
            JSONObject sync=json("sync?background=1&receive=1&folders="+(FolderFiles.destination(context).isEmpty()?"0":"1"),null);
            JSONObject waiting=sync.optJSONObject("waiting");
            if(waiting!=null&&!prompted.equals(waiting.getString("id"))){
                notifyArrival(waiting,"Open Handoff and choose where to save this folder.");
                prompted=waiting.getString("id");
            }
            item=sync.optJSONObject("item");
            if(item==null){errors=0;return;}
            String id=item.getString("id");
            if(!id.matches("[0-9a-f-]{36}"))throw new IOException();
            if(!prefs.contains(id)){
                long passageDelay=item.optBoolean("air")&&item.optBoolean("background")?0:2310;
                long at=SystemClock.elapsedRealtime()+Math.max(0,item.optLong("at")+passageDelay-sync.getLong("now"));
                if("folder".equals(item.optString("kind"))){
                    waitForArrival(at);
                    item.put("savedAs",FolderFiles.download(context,base,token,id,true));
                }else if("batch".equals(item.optString("kind")))GroupFiles.download(context,base,token,id,item.getJSONArray("batch"),at,true);
                else if("file".equals(item.optString("kind")))download(item,at);
                else {
                    item=json("data?id="+id,null);
                    waitForArrival(at);
                }
                item.put("expires",System.currentTimeMillis()+3600000L);
                ReceiverStore.save(context,id,item);
                notifyArrival(item,null);
            }
            json("received",id);
            errors=0;
        } catch(Exception e) {
            if(item!=null && ++errors==2 && !Thread.currentThread().isInterrupted())
                notifyArrival(item,"folder".equals(item.optString("kind"))?"Open Handoff and check your save location and free space.":"Check your connection and free space. Jarvis will retry.");
        }
    }
}
