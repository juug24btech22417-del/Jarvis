package com.starkindustries.jarvis;

import android.app.*;
import android.content.Intent;
import android.os.*;
import androidx.core.app.NotificationCompat;
import java.util.concurrent.*;

public class ContinuityService extends Service {
    static volatile boolean running;
    private final ScheduledExecutorService worker=Executors.newSingleThreadScheduledExecutor();
    @Override public IBinder onBind(Intent intent){ return null; }
    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        if(intent!=null && "stop".equals(intent.getAction())){
            ReceiverStore.disable(this);
            return START_NOT_STICKY;
        }
        if(!ReceiverStore.prefs(this).contains("link")){stopSelf();return START_NOT_STICKY;}
        if(running) return START_STICKY;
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
            .setContentTitle("Jarvis Continuity").setContentText("Receiving over Wi-Fi or your private VPN")
            .setContentIntent(show).setOngoing(true).addAction(0,"Disconnect",stop).build());
        running=true;
        try {
            BackgroundInbox inbox=new BackgroundInbox(this,ReceiverStore.read(this,"link"));
            worker.scheduleWithFixedDelay(inbox::poll,0,5,TimeUnit.SECONDS);
            return START_STICKY;
        } catch(Exception e) {
            ReceiverStore.disable(this);
            return START_NOT_STICKY;
        }
    }
    @Override public void onDestroy(){ running=false;worker.shutdownNow();super.onDestroy(); }
}
