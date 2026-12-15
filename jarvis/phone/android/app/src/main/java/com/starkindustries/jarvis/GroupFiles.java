package com.starkindustries.jarvis;

import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.*;

// One streamed request per selection. No zip expansion or whole-file buffers.
final class GroupFiles {
    static long length(ContentResolver resolver,Uri uri) throws Exception {
        try(Cursor c=resolver.query(uri,new String[]{OpenableColumns.SIZE},null,null,null)){
            if(c!=null&&c.moveToFirst()&&!c.isNull(0)&&c.getLong(0)>=0)return c.getLong(0);
        }
        try(InputStream input=resolver.openInputStream(uri)){
            byte[] block=new byte[65536];long size=0;int n;
            while((n=input.read(block))!=-1){
                size+=n;
                if(size>268435456L)throw new IOException("Choose smaller files");
            }
            return size;
        }
    }
    static void copyPart(InputStream in,OutputStream out,long size) throws IOException {
        if(size<0||size>268435456L)throw new IOException();
        byte[] buf=new byte[65536];
        while(size>0){
            int n=in.read(buf,0,(int)Math.min(size,buf.length));
            if(n<0)throw new EOFException();
            out.write(buf,0,n);
            size-=n;
        }
    }
    static void upload(HttpURLConnection h,ContentResolver resolver,JSONArray entries,List<Uri> sources) throws Exception {
        byte[] header=entries.toString().getBytes(StandardCharsets.UTF_8);
        long total=4+header.length;
        for(int i=0;i<entries.length();i++)total+=entries.getJSONObject(i).getLong("size");
        if(header.length>1048576 || total>536870912L)throw new IOException();
        h.setRequestMethod("POST");
        h.setDoOutput(true);
        h.setRequestProperty("Content-Type","application/octet-stream");
        h.setFixedLengthStreamingMode(total);
        try(DataOutputStream out=new DataOutputStream(new BufferedOutputStream(h.getOutputStream()))){
            out.writeInt(header.length);
            out.write(header);
            for(int i=0;i<entries.length();i++){
                if(sources.get(i)==null&&entries.getJSONObject(i).optBoolean("dir"))continue;
                try(InputStream in=resolver.openInputStream(sources.get(i))){
                    copyPart(in,out,entries.getJSONObject(i).getLong("size"));
                    if(in.read()!=-1)throw new IOException();
                }
            }
        }
    }

    static void download(Context context,String base,String token,String id,JSONArray entries,long at,boolean background) throws Exception {
        if(Build.VERSION.SDK_INT<29 || entries.length()<2 || entries.length()>35 || !id.matches("[0-9a-f-]{36}"))throw new IOException();
        ContentResolver resolver=context.getContentResolver();
        ArrayList<Uri> pending=new ArrayList<>();
        HttpURLConnection h=ContinuityPlugin.connection(base,"data?id="+id,token);
        try{
            if(h.getResponseCode()!=200)throw new IOException();
            ArrayList<ContentProviderOperation> changes=new ArrayList<>();
            try(InputStream in=new BufferedInputStream(h.getInputStream())){
                for(int i=0;i<entries.length();i++){
                    JSONObject entry=entries.getJSONObject(i);
                    String name=entry.getString("name").replaceAll("[/\\\\\\p{Cntrl}]","_");
                    String ext=name.substring(name.lastIndexOf('.')+1).toLowerCase(Locale.ROOT);
                    String mime=MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                    ContentValues values=new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME,name);
                    values.put(MediaStore.Downloads.MIME_TYPE,mime==null?"application/octet-stream":mime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS+"/Jarvis");
                    values.put(MediaStore.Downloads.IS_PENDING,1);
                    Uri uri=resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values);
                    if(uri==null)throw new IOException();
                    pending.add(uri);
                    try(OutputStream out=resolver.openOutputStream(uri)){copyPart(in,out,entry.getLong("size"));}
                    changes.add(ContentProviderOperation.newUpdate(uri).withValue(MediaStore.Downloads.IS_PENDING,0).withExpectedCount(1).build());
                }
                if(in.read()!=-1)throw new IOException();
            }
            long delay=at-SystemClock.elapsedRealtime();
            if(delay>0)Thread.sleep(Math.min(8000,delay));
            if(Thread.currentThread().isInterrupted() || background&&!ReceiverStore.prefs(context).contains("link"))throw new InterruptedException();
            resolver.applyBatch(MediaStore.AUTHORITY,changes);
        }catch(Exception e){
            for(Uri uri:pending)try{resolver.delete(uri,null,null);}catch(Exception ignored){}
            throw e;
        }finally{h.disconnect();}
    }
}
