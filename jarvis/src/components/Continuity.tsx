"use client";
import {useEffect} from "react";
import {useJarvisStore, type Message} from "@/store/jarvis.store";

type Line=Pick<Message,"role"|"content">;
type Panel={open():void;close():void;files(parts:string[],query:string,kind?:string):void;dispose():void};
type ClientWindow=Window & {
  mountContinuity?:(options:{phone:false;onClose?:()=>void;unlocked:()=>boolean;conversation:()=>Line[];restore:(item:{messages:Line[]})=>void;handEngine:()=>Promise<typeof import("@/hooks/useHandControl")>})=>Panel;
};
let loaded:Promise<void>|undefined;
function load(src:string){
  return new Promise<void>((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="/api/continuity/"+src;
    script.onload=()=>resolve();
    script.onerror=()=>reject(new Error("Continuity unavailable. Restart Jarvis and refresh."));
    document.head.append(script);
  });
}
export default function Continuity({standalone=false}:{standalone?:boolean}){
  useEffect(()=>{
    const w=window as ClientWindow;
    let panel:Panel|undefined,dead=false,waiting=standalone;
    let search:{parts:string[];query:string;kind?:string}|undefined;
    const show=()=>search?panel?.files(search.parts,search.query,search.kind):panel?.open();
    const open=(event:Event)=>{
      waiting=true;
      search=event instanceof CustomEvent && event.detail?.view==="files"?event.detail:undefined;
      show();
    };
    const shortcut=(e:KeyboardEvent)=>{
      if(e.repeat||e.isComposing||e.ctrlKey||e.metaKey||!e.altKey||!e.shiftKey)return;
      if(e.code!=="KeyJ"&&e.key.toLowerCase()!=="j")return;
      e.preventDefault();
      e.stopPropagation();
      open(e);
    };
    window.addEventListener("keydown",shortcut,true);
    window.addEventListener("jarvis:continuity",open);
    const conversation=()=>useJarvisStore.getState().messages.slice(-16).map(({role,content})=>({role,content:content.slice(0,2800)}));
    const cache=()=>{
      const messages=conversation();
      void fetch("/api/continuity/action",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action:"chat",messages})}).catch(()=>{});
    };
    let timer:ReturnType<typeof setTimeout>;
    const unsubscribe=useJarvisStore.subscribe((s,prev)=>{
      if(s.messages===prev.messages || standalone)return;
      clearTimeout(timer);timer=setTimeout(cache,650);
    });
    loaded??=Promise.all([load("folders.js"),load("passage.js"),load("bridges.js"),load("air.js"),load("continuity.js")]).then(()=>{});
    loaded.then(()=>{
      if(dead|| !w.mountContinuity)return;
      panel=w.mountContinuity({phone:false,
        onClose:standalone&&navigator.userAgent.includes("Electron/")?()=>window.close():undefined,
        unlocked:()=>true,conversation,handEngine:()=>import("@/hooks/useHandControl"),restore:item=>{
        const store=useJarvisStore.getState();
        item.messages.forEach(line=>store.addMessage(line));
        if(standalone) window.dispatchEvent(new Event("jarvis:restore"));
      }});
      if(waiting)show();
      const resume=standalone&&/^#resume=([a-f0-9-]{36})$/.exec(location.hash);
      if(resume){
        history.replaceState(null,"",location.pathname);
        void fetch("/api/continuity/data?id="+resume[1]).then(r=>r.json()).then(item=>{
          if(dead||item.kind!=="chat"||!Array.isArray(item.messages))return;
          for(const line of item.messages)useJarvisStore.getState().addMessage(line);
          panel?.close();
          window.dispatchEvent(new Event("jarvis:restore"));
        }).catch(()=>{if(!dead)window.alert("Conversation unavailable. Check the transfer history.")});
      }
      if(!standalone && conversation().length)cache();
    }).catch(e=>{loaded=undefined;if(waiting&&!dead)window.alert(e.message)});
    return ()=>{dead=true;panel?.dispose();unsubscribe();clearTimeout(timer);window.removeEventListener("keydown",shortcut,true);window.removeEventListener("jarvis:continuity",open)};
  },[standalone]);
  return null;
}
