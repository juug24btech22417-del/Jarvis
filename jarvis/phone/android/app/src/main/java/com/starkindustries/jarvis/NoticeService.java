package com.starkindustries.jarvis;

import android.app.*;
import android.content.Intent;
import android.os.Bundle;
import android.service.notification.*;
import com.getcapacitor.*;
import java.util.*;

// No background forwarding or recorded notification history. The visible
// phone panel requests a snapshot for the app the user picked.
public class NoticeService extends NotificationListenerService {
    static volatile NoticeService active;
    private final Map<String,String> keys=new HashMap<>();
    @Override public void onListenerConnected(){active=this;}
    @Override public void onListenerDisconnected(){active=null;keys.clear();}
    @Override public void onDestroy(){if(active==this)active=null;super.onDestroy();}
    private String safe(Object x){
        return x==null?"":x.toString().replaceAll("\\s+"," ").trim();
    }
    private Notification.Action response(Notification n){
        if(n.actions!=null)for(Notification.Action a:n.actions){
            if(a.actionIntent==null||a.getRemoteInputs()==null)continue;
            for(RemoteInput r:a.getRemoteInputs())if(r.getAllowFreeFormInput())return a;
        }
        return null;
    }
    JSObject read(String selected){
        JSObject out=new JSObject();JSArray entries=new JSArray(),apps=new JSArray();
        Set<String> seen=new HashSet<>(),live=new HashSet<>();
        for(StatusBarNotification s:getActiveNotifications()){
            Notification n=s.getNotification();String pkg=s.getPackageName();
            if(pkg.equals(getPackageName())||s.isOngoing()||n.visibility==Notification.VISIBILITY_SECRET||
                (n.flags&Notification.FLAG_GROUP_SUMMARY)!=0)continue;
            if(seen.add(pkg))apps.put(pkg);
            if(!pkg.equals(selected)||entries.length()>=12)continue;
            String title=safe(n.extras.getCharSequence(Notification.EXTRA_TITLE));
            String body=safe(n.extras.getCharSequence(Notification.EXTRA_TEXT));
            if((body.isEmpty()&&title.isEmpty())||(title+" "+body).matches("(?i).*(\\b\\d{4,8}\\b|password|passcode|otp|security code|verification|one.time).*"))continue;
            live.add(s.getKey());
            JSObject entry=new JSObject();
            entry.put("id",keys.computeIfAbsent(s.getKey(),k->UUID.randomUUID().toString()));
            entry.put("app",pkg);entry.put("title",title.substring(0,Math.min(100,title.length())));
            entry.put("body",body.substring(0,Math.min(350,body.length())));entry.put("reply",response(n)!=null);
            entries.put(entry);
        }
        keys.keySet().retainAll(live);
        out.put("apps",apps);out.put("entries",entries);return out;
    }
    void confirm(Activity activity,PluginCall call){
        String text=call.getString("text",""),id=call.getString("id","");
        for(StatusBarNotification s:getActiveNotifications()){
            if(!id.equals(keys.get(s.getKey())))continue;
            Notification n=s.getNotification();
            Notification.Action a=response(n);
            if(a==null||text.trim().isEmpty())break;
            new AlertDialog.Builder(activity).setTitle("Send reply to "+safe(n.extras.getCharSequence(Notification.EXTRA_TITLE))+"?")
              .setMessage(s.getPackageName()+"\n\n"+text)
              .setNegativeButton("Cancel",(d,w)->call.reject("Reply cancelled."))
              .setOnCancelListener(d->call.reject("Reply cancelled."))
              .setPositiveButton("Send",(d,w)->{
                  try{
                      Intent intent=new Intent();Bundle data=new Bundle();
                      for(RemoteInput r:a.getRemoteInputs())if(r.getAllowFreeFormInput())data.putCharSequence(r.getResultKey(),text);
                      RemoteInput.addResultsToIntent(a.getRemoteInputs(),intent,data);
                      a.actionIntent.send(activity,0,intent);call.resolve();
                  }catch(Exception e){call.reject("Reply unavailable. Open the original app.");}
              }).show();
            return;
        }
        call.reject("Notification expired. Refresh and retry.");
    }
}
