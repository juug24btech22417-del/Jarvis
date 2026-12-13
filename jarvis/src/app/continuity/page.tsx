"use client";
import Continuity from "@/components/Continuity";
import CommandBar from "@/components/panels/CommandBar";
import {useJarvisStore} from "@/store/jarvis.store";
export default function ContinuityPage(){
  const messages=useJarvisStore(s=>s.messages);
  return <main className="min-h-screen bg-black p-6 text-white">
    <div className="mx-auto max-w-xl space-y-5">
      <button className="rounded-full bg-white/10 px-5 py-3" onClick={()=>window.dispatchEvent(new Event("jarvis:continuity"))}>Open Continuity</button>
      {messages.map(m=><div key={m.id} className="whitespace-pre-wrap break-words"><small>{m.role==="user"?"You":"Jarvis"}</small><p>{m.content}</p></div>)}
      <CommandBar />
    </div>
    <Continuity standalone/>
  </main>;
}
