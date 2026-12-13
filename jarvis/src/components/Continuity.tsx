"use client";
import {useEffect} from "react";
import {useJarvisStore, type Message} from "@/store/jarvis.store";

type Line=Pick<Message,"role"|"content">;
type Panel={open():void;files(parts:string[],query:string,kind?:string):void;dispose():void};
type ClientWindow=Window & {
  mountContinuity?:(options:{phone:false;unlocked:()=>boolean;conversation:()=>Line[];restore:(item:{messages:Line[]})=>void})=>Panel;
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
    loaded??=Promise.all([load("passage.js"),load("bridges.js"),load("continuity.js")]).then(()=>{});
    loaded.then(()=>{
      if(dead|| !w.mountContinuity)return;
      panel=w.mountContinuity({phone:false,unlocked:()=>true,conversation,restore:item=>{
        const store=useJarvisStore.getState();
        item.messages.forEach(line=>store.addMessage(line));
        if(standalone) window.dispatchEvent(new Event("jarvis:restore"));
      }});
      if(waiting)show();
      if(!standalone && conversation().length)cache();
    }).catch(e=>{loaded=undefined;if(waiting&&!dead)window.alert(e.message)});
    return ()=>{dead=true;panel?.dispose();unsubscribe();clearTimeout(timer);window.removeEventListener("jarvis:continuity",open)};
  },[standalone]);
  return null;
}
