package com.starkindustries.jarvis;

import android.Manifest;
import androidx.activity.result.ActivityResult;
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
    private static final class SharedFile {
        final Uri uri;
        final String name;
        SharedFile(Uri uri,String name){this.uri=uri;this.name=name;}
    }
    private final java.util.Map<String,SharedFile> shared=new java.util.concurrent.ConcurrentHashMap<>();
    @Override public void load(){handleOnNewIntent(getActivity().getIntent());}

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
        boolean multiple=Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction());
        if (!multiple && !Intent.ACTION_SEND.equals(intent.getAction())) return;
        JSObject data=new JSObject();
        shared.clear();
        try {
            java.util.ArrayList<Uri> uris=new java.util.ArrayList<>();
            if(multiple){
                java.util.ArrayList<Uri> list=intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if(list!=null)uris.addAll(list);
            } else {
                Uri uri=intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if(uri!=null)uris.add(uri);
            }
            ClipData clip=intent.getClipData();
            if(uris.isEmpty() && clip!=null){
                for(int i=0;i<clip.getItemCount();i++){
                    Uri uri=clip.getItemAt(i).getUri();
                    if(uri!=null)uris.add(uri);
                }
            }
            String text=intent.getStringExtra(Intent.EXTRA_TEXT);
            JSArray files=new JSArray();
            if(uris.size()>35)data.put("error","Select up to 35 files per transfer.");
            else for(Uri uri:uris){
                if(uri==null || !"content".equals(uri.getScheme()) || uri.getAuthority()==null
                    || uri.getAuthority().endsWith(getContext().getPackageName()+".fileprovider")
                    || getContext().checkUriPermission(uri,android.os.Process.myPid(),android.os.Process.myUid(),
                    Intent.FLAG_GRANT_READ_URI_PERMISSION)!=android.content.pm.PackageManager.PERMISSION_GRANTED){
                    data.put("error","Allow read access to each selected file and share again.");
                    break;
                }
                String name="Shared file";
                try(Cursor c=getContext().getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
                    if(c!=null && c.moveToFirst() && c.getString(0)!=null) name=c.getString(0);
                }
                String key=java.util.UUID.randomUUID().toString();
                shared.put(key,new SharedFile(uri,name));
                JSObject file=new JSObject();
                file.put("shareKey",key);file.put("name",name);files.put(file);
            }
            if(data.has("error"))shared.clear();
            else if(files.length()>0)data.put("files",files);
            else if(text!=null)data.put("text",text.substring(0,Math.min(text.length(),48000)));
            else data.put("error","Select a file or text and share again.");
        } catch(Exception ignored) {shared.clear();data.put("error","Couldn’t read the selection. Share it again from My Files.");}
        intent.setAction(null);
        notifyListeners("share",data,true);
    }

    @PluginMethod public void clipboard(PluginCall call) {
        getActivity().runOnUiThread(()->{
            try {
                ClipboardManager cm=(ClipboardManager)getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                JSObject result=new JSObject();
                if(call.hasOption("text")) cm.setPrimaryClip(ClipData.newPlainText("Jarvis",call.getString("text")));
                else if(call.hasOption("image")) {
                    String raw=call.getString("image","");
                    int comma=raw.indexOf(',');
                    if(raw.startsWith("data:") && comma>0) raw=raw.substring(comma+1);
                    byte[] bytes=android.util.Base64.decode(raw,android.util.Base64.DEFAULT);
                    String mime=call.getString("mime","image/png");
                    String ext=mime!=null && mime.contains("jpeg")?".jpg":mime!=null && mime.contains("webp")?".webp":mime!=null && mime.contains("gif")?".gif":".png";
                    java.io.File file=new java.io.File(getContext().getCacheDir(),"jarvis-clipboard"+ext);
                    try(java.io.FileOutputStream out=new java.io.FileOutputStream(file)){out.write(bytes);}
                    Uri uri=androidx.core.content.FileProvider.getUriForFile(getContext(),getContext().getPackageName()+".fileprovider",file);
                    ClipData clip=ClipData.newUri(getContext().getContentResolver(),"Jarvis image",uri);
                    cm.setPrimaryClip(clip);
                }
                else {
                    ClipData clip=cm.getPrimaryClip();
                    if(clip==null || clip.getItemCount()==0) {
                        call.reject("Copy some text or an image and keep Jarvis in front.");return;
                    }
                    ClipData.Item item=clip.getItemAt(0);
                    if(item.getText()!=null) {
                        result.put("text",item.getText().toString());
                    } else if(item.getUri()!=null) {
                        Uri uri=item.getUri();
                        String mime=clip.getDescription().getMimeType(0);
                        if(mime==null) mime=getContext().getContentResolver().getType(uri);
                        if(mime!=null && mime.startsWith("image/")) {
                            try(java.io.InputStream in=getContext().getContentResolver().openInputStream(uri); java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream()) {
                                if(in==null) throw new java.io.IOException();
                                byte[] buffer=new byte[65536]; int n; long total=0;
                                while((n=in.read(buffer))!=-1) {
                                    total+=n; if(total>25000000L) throw new java.io.IOException();
                                    out.write(buffer,0,n);
                                }
                                result.put("image",android.util.Base64.encodeToString(out.toByteArray(),android.util.Base64.NO_WRAP));
                                result.put("mime",mime);
                            }
                        } else {
                            call.reject("Copy some text or an image and keep Jarvis in front.");return;
                        }
                    } else {
                        call.reject("Copy some text or an image and keep Jarvis in front.");return;
                    }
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
    static long copy(InputStream input,OutputStream output) throws IOException {
        try (InputStream in=input; OutputStream out=output) {
            byte[] buffer=new byte[65536];
            int n;long total=0;
            while((n=in.read(buffer))!=-1) {
                total+=n;
                if(total>268435456L) throw new IOException();
                out.write(buffer,0,n);
            }
            return total;
        }
    }
    @PluginMethod public void keyboard(PluginCall call){
        try{
            ReceiverStore.save(getContext(),"keyboard",new org.json.JSONObject()
                .put("base",call.getString("base")).put("token",call.getString("token")));
            getActivity().runOnUiThread(()->{
                try{
                    if(call.getBoolean("settings",false))
                        getActivity().startActivity(new Intent(android.provider.Settings.ACTION_INPUT_METHOD_SETTINGS));
                    else getContext().getSystemService(android.view.inputmethod.InputMethodManager.class).showInputMethodPicker();
                    call.resolve();
                }catch(Exception e){call.reject("Open Settings → General management → Keyboard list and default.");}
            });
        }catch(Exception e){call.reject("Reconnect Jarvis and try again.");}
    }
    private String transferFlags(PluginCall call){
        return call.getBoolean("spatial",false)?"&spatial=1":call.getBoolean("air",false)?"&air=1":"";
    }
    private FolderFiles folder;
    private String folderKey;
    @PluginMethod public void pickFolder(PluginCall call){
        int flags=Intent.FLAG_GRANT_READ_URI_PERMISSION;
        if(call.getBoolean("destination",false))
            flags|=Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION;
        try{startActivityForResult(call,new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(flags),"folderResult");}
        catch(Exception e){call.reject("Enable the Android Files app to choose folders.");}
    }
    @ActivityCallback private void folderResult(PluginCall call,ActivityResult result){
        if(call==null)return;
        JSObject out=new JSObject();
        if(result.getResultCode()!=android.app.Activity.RESULT_OK||result.getData()==null||result.getData().getData()==null){
            out.put("cancelled",true);call.resolve(out);return;
        }
        Uri tree=result.getData().getData();
        worker.execute(()->{
            try{
                if(call.getBoolean("destination",false)){
                    FolderFiles.setDestination(getContext(),tree);
                }else{
                    FolderFiles selected=new FolderFiles(getContext(),tree);
                    folderKey=java.util.UUID.randomUUID().toString();
                    folder=selected;
                    out.put("folder",true);
                    out.put("folderKey",folderKey);
                    out.put("count",selected.count);
                    out.put("size",selected.size);
                    out.put("name",selected.title);
                }
                call.resolve(out);
            }catch(Exception e){
                call.reject(e instanceof IOException&&e.getMessage()!=null?e.getMessage():"Choose a local folder and allow access in Files.");
            }
        });
    }
    @PluginMethod public void uploadFolder(PluginCall call){
        worker.execute(()->{
            if(folder==null||!folderKey.equals(call.getString("folderKey"))){call.reject("Choose the folder again before sending.");return;}
            HttpURLConnection h=null;
            try{
                h=connection(call.getString("base"),"file?tree=1"+transferFlags(call),call.getString("token"));
                GroupFiles.upload(h,getContext().getContentResolver(),folder.entries,folder.sources);
                int code=h.getResponseCode();
                try(BufferedReader reader=new BufferedReader(new InputStreamReader(code==200?h.getInputStream():h.getErrorStream(),java.nio.charset.StandardCharsets.UTF_8))){
                    JSObject data=new JSObject(reader.readLine());
                    if(code!=200){call.reject(data.optString("error","Check the laptop and retry."));return;}
                    folder=null;folderKey=null;
                    call.resolve(data);
                }
            }catch(Exception e){call.reject("Check your connection. If a file changed, select the folder again.");}
            finally{if(h!=null)h.disconnect();}
        });
    }
    @PluginMethod public void downloadFolder(PluginCall call){
        worker.execute(()->{
            try{
                JSObject out=new JSObject();
                out.put("savedAs",FolderFiles.download(getContext(),call.getString("base"),call.getString("token"),call.getString("id"),false));
                call.resolve(out);
            }catch(Exception e){call.reject("Folder couldn't be saved. Check your connection, free space and save location, then retry.");}
        });
    }
    @PluginMethod public void uploadGroup(PluginCall call){
        worker.execute(()->{
            HttpURLConnection h=null;
            try {
                JSArray keys=call.getArray("keys");
                if(keys.length()<2||keys.length()>35)throw new IOException();
                ContentResolver resolver=getContext().getContentResolver();
                java.util.List<Uri> sources=new java.util.ArrayList<>();
                org.json.JSONArray entries=new org.json.JSONArray();
                for(int i=0;i<keys.length();i++){
                    SharedFile f=shared.get(keys.getString(i));
                    if(f==null)throw new IOException();
                    long size=GroupFiles.length(resolver,f.uri);
                    if(size>268435456L)throw new IOException();
                    sources.add(f.uri);
                    entries.put(new org.json.JSONObject().put("name",f.name).put("size",size));
                }
                h=connection(call.getString("base"),"file?bundle=1"+transferFlags(call),call.getString("token"));
                GroupFiles.upload(h,resolver,entries,sources);
                int code=h.getResponseCode();
                try(BufferedReader reader=new BufferedReader(new InputStreamReader(code==200?h.getInputStream():h.getErrorStream(),java.nio.charset.StandardCharsets.UTF_8))){
                    JSObject data=new JSObject(reader.readLine());
                    if(code!=200){call.reject(data.optString("error","Check the laptop and try again."));return;}
                    for(int i=0;i<keys.length();i++)shared.remove(keys.getString(i));
                    call.resolve(data);
                }
            }catch(Exception e){call.reject("Check file access, the connection and the 256 MB per file limit. Then retry the group.");}
            finally{if(h!=null)h.disconnect();}
        });
    }
    @PluginMethod public void downloadGroup(PluginCall call){
        final long at=android.os.SystemClock.elapsedRealtime()+call.getInt("delay",0);
        worker.execute(()->{
            try{
                GroupFiles.download(getContext(),call.getString("base"),call.getString("token"),call.getString("id"),call.getArray("batch"),at,false);
                call.resolve();
            }catch(Exception e){call.reject("Couldn’t save the group. Check free space and your connection, then retry.");}
        });
    }
    @PluginMethod public void upload(PluginCall call) {
        final String key=call.getString("shareKey","");
        final SharedFile file=shared.get(key);
        if(file==null){call.reject("Share the file to Jarvis again.");return;}
        worker.execute(()->{
            HttpURLConnection h=null;
            try {
                h=connection(call.getString("base"),"file?name="+Uri.encode(file.name)+transferFlags(call),call.getString("token"));
                h.setRequestMethod("POST");
                h.setChunkedStreamingMode(65536);
                h.setDoOutput(true);
                h.setRequestProperty("Content-Type","application/octet-stream");
                copy(getContext().getContentResolver().openInputStream(file.uri),h.getOutputStream());
                int status=h.getResponseCode();
                if(status==403){call.reject("Pair this phone again in Phone Remote, then resend.");return;}
                try (BufferedReader reader=new BufferedReader(new InputStreamReader(
                        status==200?h.getInputStream():h.getErrorStream(),java.nio.charset.StandardCharsets.UTF_8))) {
                    org.json.JSONObject data=new org.json.JSONObject(reader.readLine());
                    if(status!=200){call.reject(data.optString("error","Transfer failed. Check Wi-Fi and retry."));return;}
                    JSObject result=new JSObject();
                    result.put("savedAs",data.optString("savedAs"));
                    if(data.has("openError"))result.put("openError",data.optString("openError"));
                    shared.remove(key);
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
                if(call.getBoolean("batch",false))values.put(MediaStore.Downloads.RELATIVE_PATH,
                    android.os.Environment.DIRECTORY_DOWNLOADS+"/Jarvis");
                values.put(MediaStore.Downloads.MIME_TYPE,mime==null?"application/octet-stream":mime);
                values.put(MediaStore.Downloads.IS_PENDING,1);
                uri=resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values);
                if(uri==null) throw new IOException();
                long downloaded=copy(h.getInputStream(),resolver.openOutputStream(uri));
                if(h.getContentLengthLong()>=0 && downloaded!=h.getContentLengthLong())throw new IOException();
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING,0);
                if(resolver.update(uri,values,null,null)!=1)throw new IOException("Could not publish the file");
                if(call.getBoolean("open",false)&&name.toLowerCase(java.util.Locale.ROOT).matches(".*\\.(docx|xlsx|pptx|heic|m4a|mov|mkv|pdf|mp4|webm|mp3|wav|png|jpe?g)")){
                    Intent view=new Intent(Intent.ACTION_VIEW).setDataAndType(uri,mime==null?"application/octet-stream":mime)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    try{getActivity().startActivity(view);}
                    catch(Exception unavailable){call.reject("Saved in Downloads. Install a compatible viewer to open it.");return;}
                }
                JSObject result=new JSObject();
                result.put("uri",uri.toString());
                call.resolve(result);
            } catch(Exception e) {
                if(uri!=null) try {resolver.delete(uri,null,null);} catch(Exception ignored) {}
                call.reject("Couldn’t save to Downloads. Check free space and ask for a fresh transfer.");
            } finally {if(h!=null)h.disconnect();}
        });
    }

    @PluginMethod public void link(PluginCall call) {
        if(!call.getBoolean("enabled",false)) {
            ReceiverStore.disable(getContext());
            call.resolve();return;
        }
        ReceiverStore.prefs(getContext()).edit().putBoolean("asked",true).apply();
        if(Build.VERSION.SDK_INT>=33 && getPermissionState("alerts")!=PermissionState.GRANTED)
            requestPermissionForAlias("alerts",call,"afterPermission");
        else afterPermission(call);
    }
    @PermissionCallback private void afterPermission(PluginCall call) {
        if(Build.VERSION.SDK_INT>=33 && getPermissionState("alerts")!=PermissionState.GRANTED) {
            call.reject("Allow notifications in Android settings to receive background alerts.");return;
        }
        try {
            ReceiverStore.save(getContext(),"link",new org.json.JSONObject()
                .put("base",call.getString("base")).put("token",call.getString("token")));
            ReceiverStore.start(getContext());
            call.resolve();
        } catch(Exception e){call.reject("Open Jarvis in the foreground and retry.");}
    }
    @PluginMethod public void status(PluginCall call) {
        JSObject out=new JSObject();out.put("running",ContinuityService.running);
        out.put("asked",ReceiverStore.prefs(getContext()).getBoolean("asked",false));
        out.put("enabled",ReceiverStore.prefs(getContext()).contains("link"));
        out.put("supported",Build.VERSION.SDK_INT>=29);
        out.put("folderReady",!FolderFiles.destination(getContext()).isEmpty());
        out.put("model",Build.MODEL);call.resolve(out);
    }
    @PluginMethod public void received(PluginCall call) {
        String id=call.getString("id","");
        worker.execute(()->{
            try {
                if(!id.matches("[0-9a-f-]{36}"))throw new IOException();
                org.json.JSONObject item=ReceiverStore.read(getContext(),id);
                if(item.optLong("expires")<System.currentTimeMillis())throw new IOException();
                call.resolve(new JSObject(item.toString()));
            } catch(Exception e){call.reject("Open Handoff history or check Downloads → Jarvis.");}
        });
    }
    @Override protected void handleOnDestroy(){shared.clear();worker.shutdownNow();}
}
