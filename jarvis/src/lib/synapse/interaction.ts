import {getDesktopContext} from "@/lib/computer/desktop"
import {spawn} from "node:child_process"
import path from "node:path"
import {stopEpoch} from "./cancellation"
import {getPrivacyState,isSensitiveWindow,redactSecrets} from "./privacy"
import {getWinHelper} from "./winHelper"
import {appName,openApp,helperAction,observed,paintWindow} from "./nativeTools"
import {streamFreeModelTokens,type Meter} from "./modelStream"

async function pointAt(hwnd:number,item:{x:number;y:number;w:number;h:number;name:string;type:string},signal:AbortSignal){
 signal.throwIfAborted()
 const identity=Buffer.from(JSON.stringify({name:item.name,type:item.type})).toString("base64")
 await new Promise<void>((resolve,reject)=>{
   const child=spawn("powershell.exe",["-NoProfile","-NonInteractive","-STA","-File",path.join(process.cwd(),"scripts","screen-highlight.ps1"),
     "-X",String(Math.round(item.x)),"-Y",String(Math.round(item.y)),"-W",String(Math.round(item.w)),"-H",String(Math.round(item.h)),
     "-Ms","6000","-TargetWindow",String(hwnd),"-Identity",identity,"-Epoch","e"+stopEpoch()],{windowsHide:true,stdio:["ignore","pipe","ignore"]})
   const kill=()=>{child.kill()}
   const deadline=setTimeout(kill,10500)
   signal.addEventListener("abort",kill,{once:true})
   child.stdout.on("data",chunk=>{if(String(chunk).includes("ANCHOR_READY"))resolve()})
   const finish=()=>{
     clearTimeout(deadline)
     signal.removeEventListener("abort",kill)
     reject(Error("I couldn't anchor the pointer. Keep the control visible and try again."))
   }
   child.once("error",finish)
   child.once("exit",finish)
 })
}

type Interaction={point?:boolean;hwnd?:number;app:string;label:string;operation:"locate"|"expand"|"select"|"list"}
const norm=(s:string)=>s.toLowerCase().replace(/\.exe$/,"").replace(/[\s._-]/g,"")
export function validateInteraction(query:string,data:Interaction) {
 if(!data||!["expand","locate","select"].includes(data.operation))return false
 if(![data.app,data.label].every(s=>typeof s==="string"&&norm(s).length>=2))return false
 if(!(data.app==="@current"?[data.label]:[data.app,data.label]).every(s=>typeof s==="string"&&s.trim().length>=2&&s.length<=64&&norm(query).includes(norm(s))))return false
 // An app-only request has no separate control to select or expand.
 const appOnly=query.trim().replace(/[.!?]+$/,"").replace(/^(?:(?:hey )?jarvis[, ]+|please |can you |could you )+/i,"").match(/^(?:open|launch|start|focus|switch to|bring up) (?:the )?(.+)$/i)
 if(appOnly&&norm(appOnly[1])===norm(data.app))return false
 if(data.operation!=="locate"&&!/\b(?:activate|open|switch|select|choose|expand|pick|show)\b/i.test(query))return false
 return !/\b(send|submit|buy|purchase|delete|remove|install|transfer|confirm|pay|credentials|close|save|shutdown|execute|run|security|password|share|update|reset|publish)\b/i.test(query)
}
export async function interact(data:Interaction,signal:AbortSignal){
 if(getPrivacyState().screenCapturePaused)throw Error("Screen awareness is paused in settings.")
 const {app,label,operation}=data
 // A relative target stays bound to the observed window even if another copy of the app is open.
 const relative=app==="@current"?await observed():undefined
 if(relative&&data.hwnd&&relative.hwnd!==data.hwnd)throw Error("The active window changed. Bring the intended window back before continuing.")
 const id=appName(app)
 const current=async()=>{
  const ctx=await getDesktopContext()
  const candidates=ctx?.windows.filter(w=>!isSensitiveWindow(w.process,w.title)&&
   [w.process,w.title.split(/\s[-–—]\s/).at(-1)||""].some(s=>norm(s)===norm(app)))||[]
  if(!candidates.length)throw Error("I couldn't see an accessible "+app+" window. Check that it is open and allowed in screen privacy settings.")
  if(candidates.length>1){
    const front=candidates.find(window=>window.hwnd===ctx?.foregroundHwnd)
    if(front)return front
    throw Error("I found multiple "+app+" windows. Bring the one you want to the front and retry.")
  }
  return candidates[0]
 }
 const w=relative??(id?await openApp(id,signal,true):await current())
 if(data.hwnd&&data.hwnd!==w.hwnd)throw Error("The target window changed. No control was activated.")
 signal.throwIfAborted()
 if(isSensitiveWindow(w.process,w.title))throw Error("This window is excluded from screen awareness.")
 if(!id){
  const native=require("@/lib/os/win32.cjs")
  native.focusExact(w.hwnd)
  if(relative&&native.getDesktopContextNative().foregroundHwnd!==w.hwnd){
    await new Promise(resolve=>setTimeout(resolve,100))
    signal.throwIfAborted()
  }
  if((!relative&&(await current()).hwnd!==w.hwnd)||native.getDesktopContextNative().foregroundHwnd!==w.hwnd)throw Error("Focus changed. Try again.")
 }
 // Resolve the control from this window only. Never pass model coordinates or instructions to Windows.
 const assertTarget=async()=>{
   signal.throwIfAborted()
   const ctx=await getDesktopContext()
   const now=ctx?.windows.find(v=>v.hwnd===w.hwnd)
   if(getPrivacyState().screenCapturePaused||!now||ctx?.foregroundHwnd!==w.hwnd||now.process!==w.process||isSensitiveWindow(now.process,now.title))
     throw Error("Focus changed. Bring "+w.process+" forward and retry.")
   signal.throwIfAborted()
 }
 const deadline=Date.now()+1300
 for(;;){
 await assertTarget()
 const result=await getWinHelper().request<{elements?:Array<{type:string;name:string;enabled:boolean;x:number;y:number;w:number;h:number}>}>("uia_tree",{hwnd:w.hwnd,maxItems:350,maxDepth:20,readControls:operation==="locate"||operation==="list"},5700,signal)
 const requested=label.toLowerCase().split(/[^a-z0-9]+/).filter(s=>s&&!["the","button","control","icon","menu","tab","bar"].includes(s))
 const role=label.trim().toLowerCase().match(/\b(button|menu|tab|checkbox|slider|textbox|link)$/)?.[1]
 const types:Record<string,string[]>={button:["Button","SplitButton"],menu:["Menu","MenuItem","MenuBar"],tab:["TabItem","ListItem"],checkbox:["CheckBox"],slider:["Slider"],textbox:["Edit"],link:["Hyperlink"]}
 const visible=result.elements?.filter(e=>e.type!=="Window")||[]
 if(operation==="list"){
   await assertTarget()
   const rows=visible.filter(e=>e.w>0&&e.h>0&&e.name?.trim()&&e.name.length<=64&&
     /^(Button|SplitButton|MenuItem|TabItem|Edit|Slider|CheckBox|RadioButton|ComboBox|Hyperlink)$/.test(e.type)&&
     (!label||label===e.type)&&!isSensitiveWindow(w.process,e.name)&&!/password|credential|passcode|secret|token/i.test(e.name))
   if(!rows.length&&Date.now()<deadline){
     await new Promise(resolve=>setTimeout(resolve,120))
     continue
   }
   const names=[...new Set(rows.map(e=>redactSecrets(e.name.trim())+(e.enabled?"":" (disabled)")))]
   if(!names.length)throw Error("No accessible "+(label||"named")+" controls found in "+w.process+". Try bringing the relevant pane into view.")
   return w.process+" · "+names.length+" visible "+(label||"control")+" labels"+(names.length>24?" (first 24)":"")+": "+names.slice(0,24).join(" · ")
 }
 const elements=visible.filter(e=>e.enabled&&(!role||types[role].includes(e.type))&&
    (operation==="locate"||e.type===(operation==="select"?"TabItem":"MenuItem")))||[]
 let matches=elements.filter(e=>norm(e.name)===norm(label))
 if(!matches.length&&role){
   const bare=norm(label.slice(0,-role.length))
   if(bare)matches=elements.filter(e=>norm(e.name)===bare)
 }
 if(!matches.length&&operation==="locate"&&requested.length){
   matches=elements.filter(e=>requested.every(t=>e.name.toLowerCase().split(/[^a-z0-9]+/).includes(t))&&e.name.length<65)
 }
 await assertTarget()
 if(!matches.length&&Date.now()<deadline){
   await new Promise(resolve=>setTimeout(resolve,140))
   continue
 }
 if(matches.length!==1){
   // Give a grounded alternative without letting an approximate match trigger an action.
   const candidates=(matches.length?matches:visible)
     .filter(e=>/^(Button|MenuItem|TabItem|CheckBox|RadioButton|Slider|ComboBox)$/.test(e.type)&&
       /^[\p{L}\p{N} _-]{2,35}$/u.test(e.name)&&!isSensitiveWindow(w.process,e.name))
     .map(e=>({name:e.name,score:requested.filter(t=>e.name.toLowerCase().includes(t)).length}))
     .sort((a,b)=>b.score-a.score)
   const disabled=role&&visible.find(e=>!e.enabled&&types[role].includes(e.type)&&norm(e.name)===norm(label.slice(0,-role.length)))
   if(disabled)throw Error(disabled.name+" is visible but disabled in "+w.process+".")
   const options=[...new Set(candidates.map(e=>e.name))].slice(0,5)
   throw Error((matches.length?"Several controls match":"No exact accessible match")+" in "+w.process+
     (options.length?". Visible controls include "+options.join(", ")+". Which one?":". Bring the control into view and try again."))
 }
 const item=matches[0]
 if(operation==="locate"&&data.point){
   await pointAt(Number(w.hwnd),item,signal)
   return "Highlighted "+item.name+" in "+w.process+"."
 }
 if(operation==="locate")return item.name+" · "+item.type+" centered at "+Math.round(item.x+item.w/2)+", "+Math.round(item.y+item.h/2)+" in "+w.process+"."
 const r=await helperAction("control",{hwnd:w.hwnd,kind:item.type,name:item.name},signal)
 await assertTarget()
 if(!r.status)throw Error("The control changed before I could verify it. No further input sent.")
 return r.status
 }
}

function pathsFrom(source:string):number[][]{
 const parsed=JSON.parse(source.trim().replace(/^\x60{3}(?:json)?\s*|\x60{3}$/g,""))
 const values=parsed.parts??parsed.paths??parsed.lines??parsed
 if(!Array.isArray(values)||!values.length||values.length>40)throw Error("Invalid stroke count. The canvas is unchanged.")
 const paths=values.map(v=>{
   if(v?.box){
     if(!Array.isArray(v.box)||v.box.length!==4||v.box.some((p:unknown)=>typeof p!=="number"||!Number.isFinite(p)))throw Error("Invalid shape bounds.")
     const [l,t,r,b]=v.box,cx=(l+r)/2,cy=(t+b)/2
     if(r<=l||b<=t||l<0||t<0||r>100||b>100)throw Error("The shape does not fit the canvas.")
     if(v.shape==="rect")return [l,t,r,t,r,b,l,b,l,t]
     if(v.shape==="ellipse")return Array.from({length:21},(_,i)=>[cx+(r-l)*Math.cos(i*Math.PI/10)/2,cy+(b-t)*Math.sin(i*Math.PI/10)/2]).flat()
     throw Error("Unsupported shape. Nothing drawn.")
   }
   const points=v?.points??v?.path??v
   if(!Array.isArray(points))throw Error("Invalid points. The canvas is unchanged.")
   const pairs=points.map(p=>p&&typeof p==="object"&&!Array.isArray(p)?[p.x,p.y]:p)
   if(pairs.some(p=>Array.isArray(p)&&p.length!==2))throw Error("Invalid point pair.")
   const list=pairs.flat()
   if(list.length%2||list.length<2||list.some(p=>typeof p!=="number"||!Number.isFinite(p)||Math.abs(p)>10000))throw Error("Invalid coordinates. The canvas is unchanged.")
   return list.length===2?[...list,...list]:list
 })
 const all=paths.flat()
 if(all.length>420)throw Error("Too many points. Try a simpler sketch.")
 const x=all.filter((_,i)=>i%2===0),y=all.filter((_,i)=>i%2===1)
 const span=Math.max(Math.max(...x)-Math.min(...x),Math.max(...y)-Math.min(...y))
 if(span<=0)throw Error("The drawing has no extent.")
 const center=[(Math.min(...x)+Math.max(...x))/2,(Math.min(...y)+Math.max(...y))/2]
 return paths.map(line=>line.map((v:number,i:number)=>Math.round(50+88*(v-center[i%2])/span)))
}
export async function sketch(query:string,signal:AbortSignal,meter:Meter[],paintHwnd?:number){
 let source=""
 for await(const part of streamFreeModelTokens({
   user:query,signal,meter,purpose:'geometry',maxTokens:1300,timeoutMs:11500,json:true,
   system:'Design a clear black outline drawing on white. Return valid JSON only. Use a 100 by 100 grid, origin top left, x right and y down. Structure {"parts":[{"name":"outline","points":[[x,y],[x,y],[x,y]]}]}. Replace all coordinates with numbers. Each part is one named continuous stroke. Name and include EVERY requested component separately. For rectangles and ellipses instead use {"name":"detail","shape":"rect","box":[left,top,right,bottom]} or shape "ellipse". Bounds are absolute edges NOT widths. Keep all points in 0..100. For living subjects, prefer a large front-view portrait with a round head, mirrored ears or characteristic features, expressive eyes, muzzle or mouth and species-specific details. Use ellipses for rounded forms. Every feature must overlap or touch its parent. Keep every facial feature inside the head. Use a centered view. Put details inside the outline. Connect adjacent parts with matching coordinates. Close every fillable region by repeating the first point. Separate left and right elements. Use up to 12 parts, 75 points. No code or prose.'
 }))source+=part
 const paths=pathsFrom(source)
 signal.throwIfAborted()
 const w=await paintWindow(signal,paintHwnd)
 if(isSensitiveWindow(w.process,w.title))throw Error("Paint is excluded by privacy settings.")
 const key=crypto.randomUUID()
 const res=await helperAction("sketch",{key,hwnd:w.hwnd,paths,kind:"Button",name:"Pencil"},signal)
 return {text:res.status||"",drawing:{hwnd:w.hwnd,key,at:Date.now()}}
}
