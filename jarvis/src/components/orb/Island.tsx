"use client";
import {useEffect,useState,useRef,type MutableRefObject,type PointerEventHandler} from "react";
import {Square,ArrowDownLeft,ArrowUpRight,Keyboard,Smartphone,SkipForward,Play,Pause,Layers,Mic,Music2,ChevronRight,LoaderCircle} from "lucide-react";
import {useJarvisStore,type GhostWorker} from "@/store/jarvis.store";
import {useAudioReactivity} from "@/hooks/useAudioReactivity";
import OrbCore,{type Gaze} from "./OrbCore";
import Glass from "./Glass";
import "./island.css";

export type IslandData={
  now:number;
  side:string;
  devices:{name:string;online:boolean;keyboard:boolean}[];
  latest?:{id:string;kind:string;spatial?:string;count?:number;from:string;at:number;pending?:boolean};
};
type Props={
  listening:boolean;transcript:string;onListen:()=>void;
  wrap:MutableRefObject<HTMLDivElement|null>;
  gaze:MutableRefObject<Gaze>;
  onPress:PointerEventHandler<HTMLDivElement>;
  ingest:boolean;
  devour:"idle"|"locked"|"digest"|"swallow";
  shot:string|null;
  worker?:GhostWorker;
  toast:string|null;
  panel:boolean;
};
export default function Island({listening,transcript,onListen,wrap,gaze,onPress,ingest,devour,shot,worker,toast,panel}:Props){
  const state=useJarvisStore(s=>s.state);
  const audio=useAudioReactivity();
  const [data,setData]=useState<IslandData|null>(null);
  const [hover,setHover]=useState(false);
  const [music,setMusic]=useState(false);
  const [track,setTrack]=useState<{name:string;artist:string;cover?:string}|null>(null);
  const [error,setError]=useState("");
  const [media,setMedia]=useState<boolean|null>(null);
  const wave=useRef<HTMLSpanElement>(null);
  const leave=useRef<number>(0);
  const notice=useRef<number>(0);
  useEffect(()=>{
    let timer=0,disposed=false;
    const sync=async()=>{
      if(!document.hidden&&window.jarvisOrb?.island){
        const value=await window.jarvisOrb.island("sync").catch(()=>null);
        if(disposed)return;
        setData(value&&"devices" in value?value:null);
      }
      if(!disposed)timer=window.setTimeout(sync,950);
    };
    void sync();
    const beat=setInterval(()=>{
      setMusic(audio.current.musicPlaying);
      const v=Math.min(1,Math.max(useJarvisStore.getState().voiceLevel,audio.current.level)||0);
      wave.current?.style.setProperty("--gain",String(v));
    },70);
    return ()=>{disposed=true;clearInterval(beat);clearTimeout(timer);clearTimeout(leave.current);clearTimeout(notice.current)};
  },[audio]);
  useEffect(()=>{
    if(!music){setTrack(null);return}
    let disposed=false,timer=0;
    const update=async()=>{
      try{
        if(document.hidden)return;
        const r=await fetch("/api/spotify",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action:"currentTrack"}),signal:AbortSignal.timeout(4500)});
        const data=await r.json(),item=data.track?.item,cover=item?.album?.images?.at(-1)?.url;
        if(!disposed)setTrack(data.track?.is_playing&&item?.name?{
          name:item.name,artist:item.artists?.[0]?.name||"Spotify",
          cover:typeof cover==="string"&&cover.startsWith("https://i.scdn.co/")?cover:undefined
        }:null);
      }catch{if(!disposed)setTrack(null)}
      finally{if(!disposed)timer=window.setTimeout(update,16000)}
    };
    void update();return ()=>{disposed=true;clearTimeout(timer)};
  },[music]);
  const play=async(mode:"media"|"open",key:string)=>{
    const result=await window.jarvisOrb?.island?.(mode,key).catch(()=>null);
    if(!result){setError("Start the laptop service");clearTimeout(notice.current);notice.current=window.setTimeout(()=>setError(""),3500)}
  };
  const online=data?.devices.filter(d=>d.online)||[];
  const keyboard=data?.devices.find(d=>d.keyboard);
  const item=data?.latest;
  const transfer=item&&(!item.at||item.at+3550>(data?.now||0))?item:null;
  const voice=["listening","speaking","thinking","booting"].includes(state);
  const expanded=!!(["executing","multitasking","awaiting_approval","recovering"].includes(state)||listening||hover||transfer||keyboard||voice||toast||worker||ingest||error||music||panel);
  const controls=hover&&!panel&&!ingest&&!listening&&!voice&&!worker&&!transfer&&!error&&state==="idle";
  const detail=controls&&(media??music);
  const title=listening?(transcript.startsWith("Starting")?"Connecting":transcript.startsWith("Say")?"Wake word":"Listening"):state==="executing"?"Working":state==="multitasking"?"Multitasking":state==="awaiting_approval"?"Approval needed":error||(ingest?"Release to absorb":state==="listening"?"Listening":state==="speaking"?"Speaking":state==="thinking"?"Thinking":state==="booting"?"Starting":
    transfer?(transfer.spatial?"Spatial Drop":transfer.from==="phone"?"Incoming":"Sending"):
    keyboard?"Keyboard linked":worker?.title||toast||(music?track?.name||"Now playing":"Jarvis"));
  const label=state==="booting"?"Jarvis":listening?transcript:error?"Check Jarvis on this laptop":transfer?
    (!transfer.at?"Queued for phone":(transfer.count?transfer.count+" files":transfer.kind)+" · "+(transfer.from==="phone"?"From phone":"To phone")):
    keyboard?keyboard.name:worker?Math.round(worker.progress)+"% · "+worker.step:music&&track?track.artist:(!data?"Desktop assistant":online.length===1?online[0].name:online.length?online.length+" devices online":"Phone offline");
  const showCover=!!(music&&track?.cover&&!voice&&!transfer&&!worker&&!keyboard&&!ingest&&!toast&&!error);
  const Icon=transfer?(transfer.from==="phone"?ArrowDownLeft:ArrowUpRight):keyboard?Keyboard:state==="thinking"?LoaderCircle:ChevronRight;
  const action=(key:string,label:string,icon:React.ReactNode,fn:()=>void)=>
    <button key={key} type="button" title={label} aria-label={label} onPointerDown={e=>e.stopPropagation()} onClick={fn}>{icon}</button>;
  return <div className="island-space">
    <div ref={wrap} data-orb-hit data-orb-state={state} data-wide={expanded} data-controls={controls}
      data-wave={!!(voice||music||listening)} data-mic={listening} className="jarvis-island" onPointerDown={onPress}
      onPointerEnter={()=>{clearTimeout(leave.current);setHover(true)}}
      onPointerLeave={()=>{leave.current=window.setTimeout(()=>{setHover(false);setMedia(null)},240)}}
      onContextMenu={e=>{e.preventDefault();window.jarvisOrb?.menu()}}>
      <div className="island-shell"><i className="island-shine"/></div>
      <div aria-hidden className="island-orbit"><i/><i/></div>
      <div className="island-glass" title="Click to talk · Drag to move · Drop to absorb">
        {devour!=="idle"||ingest?<OrbCore gazeRef={gaze} isIngesting={ingest} devour={devour==="locked"?"idle":devour} devourImage={shot}/>:<Glass gaze={gaze} active={expanded}/>}
      </div>
      {showCover&&<span aria-hidden className="island-art" style={{backgroundImage:`url("${track?.cover}")`}}/>}
      <div className="island-readout" title={String(title)+" · "+String(label)} aria-hidden={!expanded||controls}>
        <div className="island-title" key={state} aria-live="polite">{title}</div>
        <div className="island-label">{listening&&label==="Listening…"?"Speak now":label}</div>
      </div>
      <button className="island-mic" onPointerDown={e=>e.stopPropagation()} onClick={onListen} aria-label={listening?"Stop listening":"Speak to Jarvis"} title={listening?"Stop listening":"Speak to Jarvis · local speech"}>{listening?<Square/>:<Mic/>}</button>
      {expanded&&<div className="island-tail">
        {controls?<div key={detail?"playback":"actions"} className="island-actions">
          {detail?<>
            {action("back","Device controls",<Layers/>,()=>setMedia(false))}
            {action("pause","Play or pause",music?<Pause/>:<Play/>,()=>void play("media","play-pause"))}
            {action("next","Next track",<SkipForward/>,()=>void play("media","next"))}
          </>:<>
            {action("drop","Spatial Drop",<Smartphone/>,()=>void play("open","spatial"))}
            {action("type","Universal Keyboard",<Keyboard/>,()=>void play("open","keyboard"))}
            {action("music","Media controls",<Music2/>,()=>setMedia(true))}
          </>}
        </div>:listening||voice||music?<span ref={wave} className="island-wave">{Array.from({length:11},(_,i)=><i key={i} style={{animationDelay:(-.19*i)+"s",height:(6+14*Math.sin(Math.PI*i/10))+"px"}}/>)}</span>:null}
      </div>}
      {worker&&!transfer&&<div className="island-work"><i style={{width:Math.max(0,Math.min(100,worker.progress))+"%"}}/></div>}
      {transfer&&<div className="island-progress" key={transfer.id}/>}
    </div>
  </div>;
}
