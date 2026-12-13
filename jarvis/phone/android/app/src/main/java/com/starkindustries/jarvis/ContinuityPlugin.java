package com.starkindustries.jarvis;

import android.Manifest;
import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

@CapacitorPlugin(name="Continuity", permissions={
    @Permission(alias="alerts", strings={Manifest.permission.POST_NOTIFICATIONS}),
    @Permission(alias="camera", strings={Manifest.permission.CAMERA})
})
public class ContinuityPlugin extends Plugin {
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private volatile Uri shared;
    private volatile String displayName;

    @PluginMethod public void camera(PluginCall call){
        if(getPermissionState("camera")==PermissionState.GRANTED)call.resolve();
        else requestPermissionForAlias("camera",call,"cameraResult");
    }
    @PermissionCallback private void cameraResult(PluginCall call){
        if(getPermissionState("camera")==PermissionState.GRANTED)call.resolve();
        else call.reject("Allow camera access in Android settings, then retry.");
    }
    @PluginMethod public void noticeAccess(PluginCall call){
        getActivity().startActivity(new Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
        call.resolve();
    }
    @PluginMethod public void notices(PluginCall call){
        if(NoticeService.active==null){call.reject("Enable Jarvis notification access, then return to this screen.");return;}
        try{call.resolve(NoticeService.active.read(call.getString("app","")));}
        catch(Exception e){call.reject("Reopen notification access in Android settings.");}
    }
    @PluginMethod public void reply(PluginCall call){
        if(NoticeService.active==null){call.reject("Refresh notifications first.");return;}
        getActivity().runOnUiThread(()->{
            try{NoticeService.active.confirm(getActivity(),call);}
            catch(Exception e){call.reject("Notification unavailable. Refresh and try again.");}
        });
    }
    @PluginMethod public void wake(PluginCall call){
        String mac=call.getString("mac","").replace(":","");
        if(!mac.matches("[0-9a-fA-F]{12}")){call.reject("Save a network adapter first.");return;}
        worker.execute(()->{
            try(java.net.DatagramSocket socket=new java.net.DatagramSocket()){
                byte[] packet=new byte[102];
                java.util.Arrays.fill(packet,0,6,(byte)0xff);
                for(int i=6;i<102;i++){int n=(i%6)*2;packet[i]=(byte)Integer.parseInt(mac.substring(n,n+2),16);}
                socket.setBroadcast(true);
                socket.send(new java.net.DatagramPacket(packet,packet.length,java.net.InetAddress.getByName("255.255.255.255"),9));
                call.resolve();
            }catch(Exception e){call.reject("Connect to local Wi-Fi and check Wake-on-LAN support.");}
        });
    }

    @Override protected void handleOnNewIntent(Intent intent) {
        if (!Intent.ACTION_SEND.equals(intent.getAction())) return;
        JSObject data=new JSObject();
        shared=null;
        try {
            Uri uri=intent.getParcelableExtra(Intent.EXTRA_STREAM);
            String text=intent.getStringExtra(Intent.EXTRA_TEXT);
            if (uri!=null && "content".equals(uri.getScheme()) && uri.getAuthority()!=null
                && !uri.getAuthority().endsWith(getContext().getPackageName()+".fileprovider")
                && getContext().checkUriPermission(uri,android.os.Process.myPid(),android.os.Process.myUid(),
                  Intent.FLAG_GRANT_READ_URI_PERMISSION)==android.content.pm.PackageManager.PERMISSION_GRANTED) {
                String name="Shared file";
                try(Cursor c=getContext().getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
                    if(c!=null && c.moveToFirst() && c.getString(0)!=null) name=c.getString(0);
                }
                shared=uri;
                displayName=name;
                data.put("file",name);
            } else if(text!=null) data.put("text",text.substring(0,Math.min(text.length(),48000)));
            else data.put("error",true);
        } catch(Exception ignored) { data.put("error",true); }
        intent.setAction(null);
        notifyListeners("share",data,true);
    }

    @PluginMethod public void clipboard(PluginCall call) {
        getActivity().runOnUiThread(()->{
            try {
                ClipboardManager cm=(ClipboardManager)getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                JSObject result=new JSObject();
                if(call.hasOption("text")) cm.setPrimaryClip(ClipData.newPlainText("Jarvis",call.getString("text")));
                else {
                    ClipData clip=cm.getPrimaryClip();
                    if(clip==null || clip.getItemCount()==0 || clip.getItemAt(0).getText()==null) {
                        call.reject("Copy some text and keep Jarvis in front.");return;
                    }
                    result.put("text",clip.getItemAt(0).getText().toString());
                }
                call.resolve(result);
            } catch(Exception e){call.reject("Allow clipboard access and retry.");}
        });
    }
    @PluginMethod public void openLink(PluginCall call) {
        try {
            Uri uri=Uri.parse(call.getString("url",""));
            if(!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme())) throw new Exception();
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE));
            call.resolve();
        } catch(Exception e){call.reject("Install a browser or copy the link instead.");}
    }

    static HttpURLConnection connection(String base,String path,String token) throws IOException {
        URL url=new URL(base+"/api/continuity/"+path);
        if(!("http".equals(url.getProtocol()) || "https".equals(url.getProtocol())) || token==null || token.isEmpty())
            throw new IOException();
        HttpURLConnection h=(HttpURLConnection)url.openConnection();
        h.setInstanceFollowRedirects(false);
        h.setConnectTimeout(6500);h.setReadTimeout(45000);
        h.setRequestProperty("Authorization","Bearer "+token);
        return h;
    }
    private void copy(InputStream input,OutputStream output) throws IOException {
        try (InputStream in=input; OutputStream out=output) {
            byte[] buffer=new byte[65536];
            int n;long total=0;
            while((n=in.read(buffer))!=-1) {
                total+=n;
                if(total>268435456L) throw new IOException();
                out.write(buffer,0,n);
            }
        }
    }
    @PluginMethod public void upload(PluginCall call) {
        final Uri uri=shared;
        final String name=displayName;
        if(uri==null){call.reject("Share the file to Jarvis again.");return;}
        worker.execute(()->{
            HttpURLConnection h=null;
            try {
                h=connection(call.getString("base"),"file?name="+Uri.encode(name),call.getString("token"));
                h.setRequestMethod("POST");
                h.setChunkedStreamingMode(65536);
                h.setDoOutput(true);
                h.setRequestProperty("Content-Type","application/octet-stream");
                copy(getContext().getContentResolver().openInputStream(uri),h.getOutputStream());
                int status=h.getResponseCode();
                if(status==403){call.reject("Pair this phone again in Phone Remote, then resend.");return;}
                try (BufferedReader reader=new BufferedReader(new InputStreamReader(
                        status==200?h.getInputStream():h.getErrorStream(),java.nio.charset.StandardCharsets.UTF_8))) {
                    org.json.JSONObject data=new org.json.JSONObject(reader.readLine());
                    if(status!=200){call.reject(data.optString("error","Transfer failed. Check Wi-Fi and retry."));return;}
                    JSObject result=new JSObject();
                    result.put("savedAs",data.optString("savedAs"));
                    if(shared==uri) shared=null;
                    call.resolve(result);
                }
            } catch(Exception e){call.reject("Share failed. Check Wi-Fi and choose a file up to 256 MB.");}
            finally {if(h!=null)h.disconnect();}
        });
    }
    @PluginMethod public void download(PluginCall call) {
        if(Build.VERSION.SDK_INT<29){call.reject("Use Android 10 or newer to save to Downloads.");return;}
        worker.execute(()->{
            ContentResolver resolver=getContext().getContentResolver();
            HttpURLConnection h=null;
            Uri uri=null;
            try {
                h=connection(call.getString("base"),"data?id="+Uri.encode(call.getString("id")),call.getString("token"));
                if(h.getResponseCode()!=200) throw new IOException();
                String name=call.getString("name","Shared file");
                String ext=name.substring(name.lastIndexOf('.')+1).toLowerCase(java.util.Locale.ROOT);
                String mime=MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                ContentValues values=new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME,name);
                values.put(MediaStore.Downloads.MIME_TYPE,mime==null?"application/octet-stream":mime);
                values.put(MediaStore.Downloads.IS_PENDING,1);
                uri=resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values);
                if(uri==null) throw new IOException();
                copy(h.getInputStream(),resolver.openOutputStream(uri));
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING,0);
                resolver.update(uri,values,null,null);
                if(call.getBoolean("open",false)&&name.toLowerCase(java.util.Locale.ROOT).matches(".*\\.(docx|xlsx|pptx|heic|m4a|mov|mkv|pdf|mp4|webm|mp3|wav|png|jpe?g)")){
                    Intent view=new Intent(Intent.ACTION_VIEW).setDataAndType(uri,mime==null?"application/octet-stream":mime)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    try{getActivity().startActivity(view);}
                    catch(Exception unavailable){call.reject("Saved in Downloads. Install a compatible viewer to open it.");return;}
                }
                call.resolve();
            } catch(Exception e) {
                if(uri!=null) try {resolver.delete(uri,null,null);} catch(Exception ignored) {}
                call.reject("Couldn’t save to Downloads. Check free space and ask for a fresh transfer.");
            } finally {if(h!=null)h.disconnect();}
        });
    }

    @PluginMethod public void link(PluginCall call) {
        if(!call.getBoolean("enabled",false)) {
            getContext().stopService(new Intent(getContext(),ContinuityService.class));
            call.resolve();return;
        }
        if(Build.VERSION.SDK_INT>=33 && getPermissionState("alerts")!=PermissionState.GRANTED)
            requestPermissionForAlias("alerts",call,"afterPermission");
        else afterPermission(call);
    }
    @PermissionCallback private void afterPermission(PluginCall call) {
        if(Build.VERSION.SDK_INT>=33 && getPermissionState("alerts")!=PermissionState.GRANTED) {
            call.reject("Allow notifications in Android settings to receive background alerts.");return;
        }
        try {
            Intent service=new Intent(getContext(),ContinuityService.class)
                .putExtra("base",call.getString("base")).putExtra("token",call.getString("token"));
            androidx.core.content.ContextCompat.startForegroundService(getContext(),service);
            call.resolve();
        } catch(Exception e){call.reject("Open Jarvis in the foreground and retry.");}
    }
    @PluginMethod public void status(PluginCall call) {
        JSObject out=new JSObject();out.put("running",ContinuityService.running);
        out.put("model",Build.MODEL);call.resolve(out);
    }
    @Override protected void handleOnDestroy(){worker.shutdownNow();}
}
