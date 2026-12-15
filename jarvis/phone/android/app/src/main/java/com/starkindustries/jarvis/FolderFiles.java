package com.starkindustries.jarvis;

import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.webkit.MimeTypeMap;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.*;

// Only directory trees explicitly granted through Android's system picker.
// A transfer is a bounded manifest followed by each regular file in order.
final class FolderFiles {
    static final String DEST="folderDestination";
    private static final int MAX=4096,HEADER=1048576;
    private static final long LIMIT=536870912L;
    final JSONArray entries=new JSONArray();
    final ArrayList<Uri> sources=new ArrayList<>();
    private final Set<String> visited=new HashSet<>();
    private final ContentResolver resolver;
    String title;
    long size;
    int count;
    static Uri root(Uri tree){
        return DocumentsContract.buildDocumentUriUsingTree(tree,DocumentsContract.getTreeDocumentId(tree));
    }
    static String name(ContentResolver resolver,Uri uri)throws IOException{
        try(Cursor c=resolver.query(uri,new String[]{Document.COLUMN_DISPLAY_NAME},null,null,null)){
            if(c==null||!c.moveToFirst()||c.isNull(0))throw new IOException();
            return c.getString(0);
        }
    }
    static String destination(Context context){
        return context.getSharedPreferences("jarvis-folders",Context.MODE_PRIVATE).getString(DEST,"");
    }
    static void setDestination(Context context,Uri tree){
        ContentResolver r=context.getContentResolver();
        int flags=Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        String previous=destination(context);
        r.takePersistableUriPermission(tree,flags);
        context.getSharedPreferences("jarvis-folders",Context.MODE_PRIVATE).edit().putString(DEST,tree.toString()).apply();
        if(!previous.isEmpty()&&!previous.equals(tree.toString())){
            try{r.releasePersistableUriPermission(Uri.parse(previous),flags);}catch(Exception ignored){}
        }
    }
    FolderFiles(Context context,Uri tree)throws Exception{
        resolver=context.getContentResolver();
        title=name(resolver,root(tree));
        visit(root(tree),title,true,1);
        if(entries.toString().getBytes(StandardCharsets.UTF_8).length>HEADER)throw new IOException("Shorten the file paths or choose a subfolder.");
    }
    private void visit(Uri uri,String path,boolean dir,int depth)throws Exception{
        if(depth>40||entries.length()>=MAX||path.length()>800)throw new IOException("Choose a smaller folder with shorter paths.");
        if(!visited.add(DocumentsContract.getDocumentId(uri)))throw new IOException("This folder contains a shortcut loop.");
        long n=dir?0:GroupFiles.length(resolver,uri);
        size+=n;
        if(n<0||n>268435456L||size>LIMIT)throw new IOException("Choose up to 512 MB in total and 256 MB per file.");
        entries.put(new JSONObject().put("name",path).put("dir",dir).put("size",n));
        sources.add(dir?null:uri);
        if(!dir){count++;return;}
        Uri children=DocumentsContract.buildChildDocumentsUriUsingTree(uri,DocumentsContract.getDocumentId(uri));
        String[] cols={Document.COLUMN_DOCUMENT_ID,Document.COLUMN_DISPLAY_NAME,Document.COLUMN_MIME_TYPE};
        try(Cursor c=resolver.query(children,cols,null,null,null)){
            if(c==null||c.getExtras().getBoolean(DocumentsContract.EXTRA_LOADING,false))throw new IOException("Wait for the folder to finish loading and retry.");
            while(c.moveToNext()){
                String part=c.getString(1);
                if(part==null||part.contains("/")||part.contains("\\"))throw new IOException("Invalid file name. Rename it and retry.");
                visit(DocumentsContract.buildDocumentUriUsingTree(uri,c.getString(0)),path+"/"+part,
                    Document.MIME_TYPE_DIR.equals(c.getString(2)),depth+1);
            }
        }
    }
    private static String mime(String name){
        String ext=name.substring(name.lastIndexOf('.')+1).toLowerCase(Locale.ROOT);
        String type=MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return type==null?"application/octet-stream":type;
    }
    static synchronized String download(Context context,String base,String token,String id,boolean background)throws Exception{
        if(!id.matches("[0-9a-f-]{36}"))throw new IOException();
        String dest=destination(context);
        if(dest.isEmpty())throw new IOException("Choose a destination folder in Handoff.");
        ContentResolver r=context.getContentResolver();
        Uri parent=root(Uri.parse(dest)),created=null;
        HttpURLConnection h=ContinuityPlugin.connection(base,"data?tree=1&id="+id,token);
        try{
            if(h.getResponseCode()!=200)throw new IOException("Transfer unavailable. Resend from the laptop.");
            try(DataInputStream in=new DataInputStream(new BufferedInputStream(h.getInputStream()))){
                int length=in.readInt();
                if(length<1||length>HEADER)throw new IOException();
                byte[] header=new byte[length];in.readFully(header);
                JSONArray list=new JSONArray(new String(header,StandardCharsets.UTF_8));
                if(list.length()<1||list.length()>MAX)throw new IOException();
                Map<String,Uri> dirs=new HashMap<>();
                Set<String> seen=new HashSet<>();
                long total=4L+length;
                for(int i=0;i<list.length();i++){
                    if(Thread.currentThread().isInterrupted()||background&&!ReceiverStore.prefs(context).contains("link"))throw new InterruptedIOException();
                    JSONObject entry=list.getJSONObject(i);
                    String path=entry.getString("name");
                    int cut=path.lastIndexOf('/');
                    boolean dir=entry.getBoolean("dir");
                    long n=entry.getLong("size");
                    String part=path.substring(cut+1);
                    if(!seen.add(path.toUpperCase(Locale.ROOT))||part.isEmpty()||part.equals(".")||part.equals("..")||
                       part.indexOf('\\')>=0||part.indexOf(0)>=0||path.length()>800||n<0||n>268435456L||
                       (total+=n)>LIMIT||(dir&&n!=0)||(i==0?(!dir||cut>=0):cut<1))throw new IOException();
                    Uri folder=i==0?parent:dirs.get(path.substring(0,cut));
                    if(folder==null)throw new IOException();
                    Uri child=DocumentsContract.createDocument(r,folder,dir?Document.MIME_TYPE_DIR:mime(part),part);
                    if(child==null)throw new IOException("This location cannot create files. Choose a different destination.");
                    if(i==0)created=child;
                    if(dir)dirs.put(path,child);
                    else try(OutputStream out=r.openOutputStream(child,"w")){
                        if(out==null)throw new IOException();
                        GroupFiles.copyPart(in,out,n);
                    }
                }
                if(in.read()!=-1)throw new IOException();
                return name(r,created);
            }
        }catch(Exception e){
            if(created!=null)try{DocumentsContract.deleteDocument(r,created);}catch(Exception ignored){}
            throw e;
        }finally{h.disconnect();}
    }
}
