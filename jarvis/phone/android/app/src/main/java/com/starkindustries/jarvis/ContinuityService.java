package com.starkindustries.jarvis;

import android.app.*;
import android.content.Intent;
import android.os.*;
import androidx.core.app.NotificationCompat;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.util.concurrent.*;

// An explicit, stoppable Wi-Fi link. No clipboard, media, file or message
// contents are read while the app is in the background.
public class ContinuityService extends Service {
    static volatile boolean running;
    private final ScheduledExecutorService worker=Executors.newSingleThreadScheduledExecutor();
    private String last="";
    @Override public IBinder onBind(Intent intent){ return null; }
    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        if(intent==null || "stop".equals(intent.getAction())) {stopSelf();return START_NOT_STICKY;}
        if(running) return START_NOT_STICKY;
        NotificationManager nm=getSystemService(NotificationManager.class);
        if(Build.VERSION.SDK_INT>=26) {
            nm.createNotificationChannel(new NotificationChannel("jarvis.link","Laptop connection",NotificationManager.IMPORTANCE_LOW));
            nm.createNotificationChannel(new NotificationChannel("jarvis.inbox","Handoffs and alerts",NotificationManager.IMPORTANCE_DEFAULT));
        }
        Intent open=new Intent().setClassName(this,getPackageName()+".WidgetLaunch").putExtra("shortcut","continuity");
        int f=PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent show=PendingIntent.getActivity(this,372,open,f);
        PendingIntent stop=PendingIntent.getService(this,373,new Intent(this,ContinuityService.class).setAction("stop"),f);
        startForeground(670,new NotificationCompat.Builder(this,"jarvis.link").setSmallIcon(R.drawable.widget_screen)
            .setContentTitle("Jarvis Continuity").setContentText("Listening for laptop transfers over Wi-Fi")
            .setContentIntent(show).setOngoing(true).addAction(0,"Disconnect",stop).build());
        running=true;
        String base=intent.getStringExtra("base"),token=intent.getStringExtra("token");
        worker.scheduleWithFixedDelay(()->{
            HttpURLConnection h=null;
            try {
                h=ContinuityPlugin.connection(base,"sync?background=1",token);
                if(h.getResponseCode()==403){stopSelf();return;}
                if(h.getResponseCode()!=200)return;
                try (BufferedReader r=new BufferedReader(new InputStreamReader(h.getInputStream()))) {
                    String id=new JSONObject(r.readLine()).optString("latest");
                    if(!id.isEmpty() && !last.equals(id)) {
                        last=id;
                        nm.notify(671,new NotificationCompat.Builder(this,"jarvis.inbox").setSmallIcon(R.drawable.widget_screen)
                            .setContentTitle("Jarvis").setContentText("New activity from your laptop. Tap to pick it up.")
                            .setContentIntent(show).setAutoCancel(true).build());
                    }
                }
            } catch(Exception ignored) { /* A Wi-Fi outage is retried on the next heartbeat. */ }
            finally { if(h!=null)h.disconnect(); }
        },0,8,TimeUnit.SECONDS);
        return START_NOT_STICKY;
    }
    @Override public void onDestroy(){ running=false;worker.shutdownNow();super.onDestroy(); }
}
