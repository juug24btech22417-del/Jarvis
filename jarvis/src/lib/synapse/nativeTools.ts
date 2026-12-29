import { getDesktopContext, type DesktopContext } from "@/lib/computer/desktop"
import { getWinHelper } from "./winHelper"
import { getWorldModel } from "./worldModel"
import { isSensitiveWindow,redactSecrets } from "./privacy"
import { stopEpoch } from "./cancellation"
import {resolveFolder} from "./folderNavigation"
import { BRAND_URLS } from "@/lib/jarvis/commandRouting"
import { getPrivacyState } from "./privacy"
import { spawn,execFile } from "node:child_process"
import { setTimeout as wait } from "node:timers/promises"
import path from "node:path"
import fs from "node:fs"
import os from "node:os"
import crypto from "node:crypto"
type Win=DesktopContext["windows"][number]
export interface OcrBox{name:string;x:number;y:number;w:number;h:number}
const native=()=>require('@/lib/os/win32.cjs')
const aliases:Record<string,[string,string,string[]]>={
 'task manager':['Taskmgr.exe','taskmgr',['taskmgr','taskmanager','windows task manager']],
 'device manager':['devmgmt.msc','mmc',['devmgmt','devmgmt.msc','device manager']],
 'system information':['msinfo32.exe','msinfo32',['msinfo','msinfo32','system info','system information']],
 services:['services.msc','mmc',['services.msc','services','service manager']],
 terminal:['wt.exe','windowsterminal|windowsterminalpreview',['windows terminal','wt']],
 calculator:['calc.exe','calculatorapp|calculator|win32calc',['calc','windows calculator']],
 notepad:['notepad.exe','notepad',['windows notepad']],
 paint:['mspaint.exe','mspaint|paint',['ms paint','microsoft paint']],
 explorer:['explorer.exe','explorer',['files','file explorer','windows explorer']],
 settings:['ms-settings:','systemsettings',['windows settings']],
 chrome:['chrome.exe','chrome',['google chrome']],
 edge:['msedge.exe','msedge',['microsoft edge']],
 code:['Code.exe','code',['vs code','visual studio code','vscode']],
 word:['WINWORD.EXE','winword',['microsoft word']],
 excel:['EXCEL.EXE','excel',['microsoft excel']],
 powerpoint:['POWERPNT.EXE','powerpnt',['power point','microsoft powerpoint']],
 opera:['opera.exe','opera',['opera browser']],
 blender:['blender.exe','blender',['blender 3d']],
 'unity hub':['Unity Hub.exe','unity hub',['unityhub']],
 'antigravity ide':['Antigravity IDE.exe','antigravity(?: ide)?',['antigravity']],
 'lm studio':['LM Studio.exe','lm studio',['lmstudio']],
 'android studio':['studio64.exe','studio64',['androidstudio']],
 spotify:['spotify:','spotify',[]],
 clock:['ms-clock:','time|clock|alarms',['alarms']]
}
// Resolve only installed packaged applications, never paths or commands from the model.
const packaged=new Map<string,string>()
const discovered=new Map<string,{id:string;proc:string}>()
let discovery:Promise<void>|undefined,refreshAt=0
const BLOCKED_DISCOVERY=/defender|security|password|terminal|shell|installer|account|cmd\.exe|powershell|pwsh|regedit|wscript|cscript|mshta|\\.bat\b|\\.cmd\b|\\.ps1\b/i
export async function discoverApp(label:string){
 const existing=appName(label)
 if(existing||process.platform!=="win32"||!/^[\p{L}\p{N} ._-]{2,65}$/u.test(label))return existing
 if(!discovery||Date.now()>refreshAt){
   refreshAt=Date.now()+300000
   discovery=new Promise<void>(resolve=>{
     const shell=path.join(process.env.SystemRoot||"C:\\Windows","System32/WindowsPowerShell/v1.0/powershell.exe")
     execFile(shell,["-NoProfile","-NonInteractive","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress"],{windowsHide:true,timeout:4500},(err,out)=>{
       try{
         if(err)return
         const names=new Map<string,{id:string;proc?:string}>()
         for(const item of JSON.parse(out)){
           const key=String(item.Name).trim().toLowerCase()
           const id=String(item.AppID||"")
           if(Object.hasOwn(aliases,key)||BLOCKED_DISCOVERY.test(key)||BLOCKED_DISCOVERY.test(id))continue
           if(/^Microsoft\.[\w.]+_8wekyb3d8bbwe![\w.]+$/i.test(id)){
             names.set(key,names.has(key)?{id:""}:{id})
           }else if(/\\([^\\]+\.exe)$/i.test(id)){
             const proc=id.match(/\\([^\\]+\.exe)$/i)![1].replace(/\.exe$/i,"")
             names.set(key,names.has(key)?{id:""}:{id,proc})
           }
         }
         for(const [key,entry] of names){
           if(!entry.id)continue
           if(entry.proc)discovered.set(key,{id:entry.id,proc:entry.proc})
           else packaged.set(key,entry.id)
         }
       }catch{/* An unavailable registry cannot authorize a launch. */}
       finally{resolve()}
     })
   })
 }
 await discovery
 return appName(label)
}
export function appName(name:string){
 const raw=name.trim().toLowerCase().replace(/^the\s+/,"").replace(/\s+/g," ")
 if(packaged.has(raw)||discovered.has(raw))return raw
 return Object.keys(aliases).find(k=>{
   const [exe,,names]=aliases[k]
   for(const requested of new Set([raw,raw.replace(/\s*\([^)]*\)\s*$/,"").trim()])){
     if(requested===k||requested.replace(/^(windows|microsoft) /,'')===k||names.includes(requested)||(exe.endsWith(".exe")&&exe.toLowerCase()===requested))return true
   }
   return false
 })
}
function match(w:Win,key:string){
 const id=packaged.get(key)
 if(id){
   const base=path.join(process.env.ProgramFiles||"C:\\Program Files","WindowsApps")
   const [family,publisher]=id.split("!")[0].toLowerCase().split("_")
   return native().windowExecutables(w.hwnd).some((exe:string)=>{
     const [pkg]=path.relative(base,exe).toLowerCase().split(path.sep)
     return pkg.startsWith(family+"_")&&pkg.endsWith("_"+publisher)
   })
 }
 const dyn=discovered.get(key)
 if(dyn)return new RegExp('^('+dyn.proc.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+')(\\.exe)?$','i').test(w.process)
 // Chromium's profile picker has no tab strip.
 if(key==="chrome"&&w.title.trim()==="Google Chrome")return false
 // XAML flies out into transient host windows with the same PID as the document.
 if(/^(?:pop-?uphost|tooltip|xaml window|desktopwindowxamlsource)$/i.test(w.title.trim()))return false
 // Shared hosts such as mmc.exe can own several tools; use the window title
 // to tell Device Manager and Services apart.
 if(key==="device manager"&&!/device manager/i.test(w.title||""))return false
 if(key==="services"&&!/\bservices\b/i.test(w.title||""))return false
 return new RegExp('^('+aliases[key][1]+')(\\.exe)?$','i').test(w.process)||
   (/^ApplicationFrameHost$/i.test(w.process)&&w.title.toLowerCase()===key)
}
export function display(){
 const {width,height}=native().primaryPixels()
 if(!(width&&height))throw Error("Windows did not return display dimensions.")
 return width+'×'+height+' physical pixels.'
}
export async function observed(){
 const ctx=await getDesktopContext()
 if(!ctx)throw Error('No accessible desktop. Unlock Windows and try again.')
 const windows=ctx.windows.filter(w=>!(/electron/i.test(w.process)&&/jarvis|electron/i.test(w.title))&&!isSensitiveWindow(w.process,w.title))
 const fg=ctx.windows.find(w=>w.hwnd===ctx.foregroundHwnd)
 if(fg&&isSensitiveWindow(fg.process,fg.title))throw Error('This window is excluded in Jarvis privacy settings.')
 const current=windows.find(w=>w.hwnd===ctx.foregroundHwnd)??windows.find(w=>w.hwnd&&!native().getWindowStateNative(w.hwnd)?.minimized)
 if(!current)throw Error("I can’t identify the foreground window. Bring the app into view.")
 getWorldModel().updateFromContext({...ctx,windows,foregroundTitle:current.title,foregroundProcess:current.process,foregroundHwnd:current.hwnd})
 return current
}
export async function screen(detail:boolean,signal:AbortSignal){
 for(let attempt=0;attempt<2;attempt++){
  const current=await observed(),identity=redactSecrets(current.process+" · "+current.title).slice(0,155)
  if(!detail)return identity
  const r=await getWinHelper().request<{elements?:{name:string;type:string}[]}>("uia_tree",{hwnd:current.hwnd,maxItems:90,maxDepth:10},4500,signal)
  const fresh=await observed()
  if(fresh.hwnd!==current.hwnd||fresh.title!==current.title)continue
  const names=[...new Set(r.elements?.filter(x=>/Text|Header|Heading|Document|ListItem/.test(x.type)).map(x=>x.name.trim()).filter(Boolean))]
  if(!names.length)throw Error(identity+'. No accessible text. Select the relevant text or bring it into view.')
  return identity+'\nVisible text · '+redactSecrets(names.slice(0,10).join(' · ')).slice(0,600)
 }
 throw Error("The foreground changed during inspection. Try once the window is stable.")
}
let installIndex:{at:number;exes:Map<string,string[]>}|undefined
function installedExeIndex(){
 if(installIndex&&Date.now()-installIndex.at<300000)return installIndex.exes
 const exes=new Map<string,string[]>()
 const roots=[process.env.ProgramFiles||'',process.env['ProgramFiles(x86)']||'',process.env.LOCALAPPDATA?path.join(process.env.LOCALAPPDATA,'Programs'):''].filter(Boolean)
 const walk=(dir:string,depth:number)=>{
   if(depth>4)return
   let entries:import('node:fs').Dirent[]=[]
   try{entries=fs.readdirSync(dir,{withFileTypes:true})}catch{return}
   for(const entry of entries){
     const full=path.join(dir,entry.name)
     if(entry.isDirectory()){
       if(/^WindowsApps$|^Common Files$|^node_modules$|^\$Recycle/i.test(entry.name))continue
       walk(full,depth+1)
     }else if(entry.isFile()&&/\.exe$/i.test(entry.name)){
       const k=entry.name.toLowerCase()
       const list=exes.get(k)||[]
       if(list.length<8&&!list.includes(full))list.push(full)
       exes.set(k,list)
     }
   }
 }
 for(const root of roots)walk(root,0)
 installIndex={at:Date.now(),exes}
 return exes
}
function start(key:string,displayPage=false,extra:string[]=[]){
 const id=packaged.get(key)||discovered.get(key)?.id
 if(id){
   const child=spawn(path.join(process.env.SystemRoot||"C:\\Windows","explorer.exe"),["shell:AppsFolder\\"+id],{stdio:"ignore"})
   child.once("error",()=>{});child.unref();return
 }
 const exe=displayPage?'ms-settings:display':aliases[key]?.[0],win=process.env.SystemRoot||'C:\\Windows'
 if(!exe)throw Error("Choose an installed app by its full name.")
 const pf=process.env.ProgramFiles||'',pf86=process.env['ProgramFiles(x86)']||'',local=process.env.LOCALAPPDATA||''
 const candidates=[...(key==="terminal"?[path.join(local,"Microsoft/WindowsApps/wt.exe")]:[]),path.join(win,'System32',exe),path.join(win,exe),
 ...[pf,pf86,local].filter(Boolean).flatMap(root=>['Google/Chrome/Application','Microsoft/Edge/Application','Microsoft VS Code','Programs/Microsoft VS Code','Microsoft Office/root/Office16'].map(p=>path.join(root,p,exe))),
 ...(installedExeIndex().get(exe.toLowerCase())||[])]
 const uri=displayPage||exe.endsWith(':')||key==='paint',file=uri?path.join(win,'explorer.exe'):candidates.find(p=>fs.existsSync(p))
 if(!file)throw Error("Couldn't locate "+key+" in the installed app directories.")
 // .msc consoles (Device Manager, Services) are shell documents, not
 // executables. Open them through Explorer with their default handler.
 const consoleDoc=/^\.msc$/i.test(path.extname(file))
 if(consoleDoc){
   const shell=path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe')
   const child=spawn(shell,[file],{stdio:'ignore',windowsHide:false})
   child.once('error',()=>{});child.unref();return
 }
 // Electron apps hide their accessibility tree unless Chromium accessibility
 // is enabled at launch. This changes observation only, not app content.
 const electronAccessibility=new Set(["code","antigravity ide","lm studio"])
 // Production always uses the user's normal signed-in browser profile and
 // reuses its open instance. A separate profile is allowed only for explicit
 // isolated evaluation runs, never by accidentally inheriting a variable.
 const browserProfile=process.env.JARVIS_BROWSER_PROFILE
 const isolatedEval=process.env.JARVIS_EVAL_ISOLATED_BROWSER==="1"
 const isolatedBrowser=["edge","chrome"].includes(key)&&browserProfile&&isolatedEval?[
   "--user-data-dir="+browserProfile,
   "--remote-debugging-port="+(process.env.JARVIS_CHROME_DEBUG_PORT||9222),
   "--no-first-run","--no-default-browser-check","--disable-sync","--disable-background-networking",
   "--disable-features=msEdgeFirstRunExperience,EdgeSignin,msEdgeSyncPromo",
 ]:[]
 const args=uri?[key==='paint'?'shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App':exe]:key==='task manager'?['/7']:[...isolatedBrowser,...(electronAccessibility.has(key)?["--force-renderer-accessibility"]:[]),...extra]
 // Use the same activation arguments as the Windows System Tools shortcut.
 const child=spawn(file,args,{stdio:'ignore',windowsHide:false})
 child.once('error',()=>{});child.unref()
}
async function requestFocus(hwnd:number,signal:AbortSignal){
 signal.throwIfAborted()
 const ctx=await getDesktopContext()
 const target=ctx?.windows.find(w=>w.hwnd===hwnd) as (Win&{pid?:number})|undefined
 if(!target?.pid||ctx?.foregroundHwnd===hwnd)return
 await getWinHelper().request("focus_window",{hwnd,pid:target.pid,from:ctx?.foregroundHwnd||0,epoch:stopEpoch(),deadline:Date.now()+1500},2400,signal).catch(()=>{})
 signal.throwIfAborted()
}
export async function paintWindow(signal:AbortSignal,existing?:number,opts?:{requireExisting?:boolean}){
 const readWins=async()=>((await getDesktopContext())?.windows||[]).filter(w=>match(w,"paint"))
 let wins=await readWins()
 let targetExisting=existing&&wins.some(w=>w.hwnd===existing)?existing:undefined
 if(opts?.requireExisting&&!existing)throw Error("No Paint drawing window is available.")
 if(existing&&!targetExisting){
   if(opts?.requireExisting)throw Error("The previous Paint window is no longer open.")
   // Context can lag briefly. Poll before deciding the remembered window closed.
   for(let i=0;i<6&&!targetExisting;i++){
     await wait(140,undefined,{signal})
     wins=await readWins()
     if(wins.some(w=>w.hwnd===existing))targetExisting=existing
   }
 }
 signal.throwIfAborted()
 // A still-open Paint window can be reused when its remembered handle changed.
 if(!targetExisting&&!opts?.requireExisting&&wins.length===1)targetExisting=wins[0].hwnd
 if(!targetExisting&&wins.length>1)throw Error("Several Paint windows are open. Select one first.")
 const known=new Set(wins.map(w=>w.hwnd))
 if(!targetExisting){
   const exe=path.join(process.env.LOCALAPPDATA||"","Microsoft/WindowsApps/mspaint.exe")
   if(fs.existsSync(exe)){
     const child=spawn(exe,[],{stdio:"ignore"})
     child.once("error",()=>{});child.unref()
   }else start("paint")
 }
 let detectedAt=-1
 for(let i=0;i<38;i++){
   const ctx=await getDesktopContext()
   const targets=(ctx?.windows||[]).filter(w=>match(w,"paint")&&(targetExisting?w.hwnd===targetExisting:!known.has(w.hwnd)))
   if(targets.length>1)throw Error("Several new Paint windows appeared. Please select one.")
   const target=targets[0]
   if(target?.hwnd&&detectedAt<0)detectedAt=i
   if(target?.hwnd&&ctx?.foregroundHwnd===target.hwnd)return {...target,hwnd:target.hwnd}
   if(target?.hwnd&&(i===detectedAt||i===detectedAt+4)){
     signal.throwIfAborted()
     native().focusExact(target.hwnd)
     await requestFocus(target.hwnd,signal)
   }
   await wait(150,undefined,{signal})
 }
 throw Error(targetExisting?"The previous Paint window is no longer open.":"I couldn't verify a dedicated Paint canvas. Check for a Paint dialog and retry.")
}
export async function openApp(input:string,signal:AbortSignal,focusOnly=false,displayPage=false):Promise<Win&{launched?:boolean}>{
 const key=appName(input)
 if(!key)throw Error('Choose an installed app by its full name.')
 if(key==="explorer")return openFolder("",signal,focusOnly)
 let ctx=await getDesktopContext()
 const wins=ctx?.windows.filter(w=>match(w,key))||[]
 let target=wins.find(w=>w.hwnd===ctx?.foregroundHwnd)??wins[0]
 if(wins.length>1&&target?.hwnd!==ctx?.foregroundHwnd)throw Error('More than one '+key+' window. Bring the intended window forward.')
 signal.throwIfAborted()
 let launched=false
 if(displayPage&&key==='settings'){start(key,true);launched=true}
 else if(target?.hwnd)native().focusExact(target.hwnd)
 else if(!focusOnly){start(key);launched=true}
 else throw Error('No open '+key+' window.')
 for(let n=0;n<72;n++){
   signal.throwIfAborted()
   ctx=await getDesktopContext()
   const active=ctx?.windows.find(w=>w.hwnd===ctx?.foregroundHwnd&&match(w,key))
   if(active?.hwnd&&(!displayPage||n>1))return {...active,launched}
   if((n===2||n===9||n===24)&&target?.hwnd&&key!=="task manager"&&!displayPage)await requestFocus(target.hwnd,signal)
   if(n===16&&wins.length===1&&!displayPage&&ctx?.windows.some(w=>w.hwnd===wins[0].hwnd&&match(w,key))){
     const found=ctx?.windows.find(w=>w.hwnd===wins[0].hwnd&&match(w,key))
     if(found?.hwnd){await requestFocus(found.hwnd,signal);ctx=await getDesktopContext();const active=ctx?.windows.find(w=>w.hwnd===ctx?.foregroundHwnd&&match(w,key));if(active?.hwnd)return {...active,launched}}
     throw Error(key+" is open in the background. Select its taskbar icon to bring it forward.")
   }
   // Task Manager owns a single Windows instance and may reject foreground
   // requests from a lower-integrity process. Ask its launcher to reactivate it.
   if(n===2&&key==='task manager'&&wins.length===1&&ctx?.windows.some(w=>w.hwnd===wins[0].hwnd&&match(w,key))){
     signal.throwIfAborted()
     start(key)
   }
   if(n===2&&displayPage&&target?.hwnd){signal.throwIfAborted();native().focusExact(target.hwnd)}
   if(n===7||n===22||n===44||n===61){
     const found=ctx?.windows.filter(w=>match(w,key))||[]
     if(found.length!==1)continue
     target=found[0]
     if(!wins.length&&key==="task manager"&&n===22){signal.throwIfAborted();start(key)}
     if(target?.hwnd){signal.throwIfAborted();native().focusExact(target.hwnd)}
   }
   await wait(95,undefined,{signal})
 }
 throw Error("I couldn't verify a foreground "+key+" window. Check the taskbar.")
}
export async function explorerAction(action:string,signal:AbortSignal,hwnd?:number){
 const inspect=()=>getWinHelper().request<{handles:number[];foreground:number;previous?:string}>("folder_state",{hwnd},3500,signal)
 const state=await inspect()
 if(!hwnd)hwnd=state.handles.includes(state.foreground)?state.foreground:state.handles.length===1?state.handles[0]:undefined
 if(!hwnd||!state.handles.includes(hwnd))throw Error("Select one Explorer window or ask me to open a folder first.")
 const before=await inspect()
 if(!before.previous)throw Error("Select a single Explorer tab before going back or closing it.")
 signal.throwIfAborted()
 native().focusExact(hwnd)
 if((await getDesktopContext())?.foregroundHwnd!==hwnd)await requestFocus(hwnd,signal)
 await helperAction("explorer_action",{hwnd,action,previous:before.previous},signal)
 for(let i=0;i<16;i++){
   await wait(100,undefined,{signal})
   const after=await inspect()
   if(action==="close"&&!after.handles.includes(hwnd))return undefined
   if(action==="back"&&after.previous&&after.previous!==before.previous)return hwnd
 }
 throw Error(action==="back"?"Explorer stayed in the same location. There may be no previous folder.":"Explorer is still open. Check for an open dialog.")
}

export async function openFolder(folder:string,signal:AbortSignal,focusOnly=false,hwnd?:number):Promise<Win & {folderLabel?:string}>{
 const resolved=folder?await resolveFolder(folder,hwnd,signal):undefined
 signal.throwIfAborted()
 const helper=getWinHelper()
 const inspect=()=>helper.request<{handles:number[];foreground:number;location?:string;previous?:string}>("folder_state",{hwnd,location:resolved?.location},5000,signal)
 signal.throwIfAborted()
 const before=await inspect()
 const target=before.handles?.find(h=>h===before.foreground)||before.handles?.[0]
 signal.throwIfAborted()
 if(resolved&&hwnd&&before.previous&&!before.handles.includes(hwnd)){
   native().focusExact(hwnd)
   if((await getDesktopContext())?.foregroundHwnd!==hwnd)await requestFocus(hwnd,signal)
   signal.throwIfAborted()
   const result=await helper.request<{ok:boolean;error?:string}>("navigate_folder",{
     hwnd,location:resolved.location,previous:before.previous,epoch:stopEpoch(),deadline:Date.now()+2000
   },2800,signal)
   if(!result.ok)throw Error(result.error||"The Explorer location changed. Focus the window and retry.")
 }
 else if(target)native().focusExact(target)
 else if(focusOnly)throw Error("File Explorer isn't open. Ask me to open it first.")
 else if(folder&&(!before.location||!path.isAbsolute(before.location)||!fs.existsSync(before.location)))throw Error("Windows couldn't locate that folder. Check its location in File Explorer.")
 else start("explorer",false,folder?[before.location!]:[])
 for(let n=0;n<25;n++){
   await wait(n?140:40,undefined,{signal})
   const state=await inspect()
   if(state.handles?.includes(state.foreground)){
     const ctx=await getDesktopContext()
     const active=ctx?.windows.find(w=>w.hwnd===state.foreground&&ctx.foregroundHwnd===w.hwnd&&match(w,"explorer"))
     if(active)return {...active,folderLabel:resolved?.label}
   }
   if(n===3&&state.handles?.length===1){signal.throwIfAborted();native().focusExact(state.handles[0])}
   if(n===4&&state.handles?.length)await requestFocus(state.handles[0],signal)
   if(n>=8&&state.handles?.length)throw Error((folder||"File Explorer")+" is open in the background. Select the Explorer window on the taskbar.")
 }
 throw Error("I couldn't confirm "+(folder||"File Explorer")+" in front. Check the Explorer window or select its active tab.")
}

export async function browserDestination(site:string,preferred:string,signal:AbortSignal,explicitUrl?:string){
 if(getPrivacyState().screenCapturePaused)throw Error("Browser verification needs screen awareness. Resume it in privacy settings.")
 let url:URL|undefined
 if(explicitUrl){
   try{url=new URL(explicitUrl)}catch{throw Error("I couldn't verify that website URL.")}
   const host=url.hostname.toLowerCase()
   if(url.protocol!=="https:"||!host||host==="localhost"||/^127\.|^10\.|^192\.168\.|^0\.|^169\.254\.|\.local$|^\[?::1\]?$/.test(host))throw Error("I can only open public HTTPS pages.")
 }else{
   url=site&&Object.hasOwn(BRAND_URLS,site)?new URL(BRAND_URLS[site]):undefined
   if(site&&url?.protocol!=="https:")throw Error("I couldn't verify that website.")
 }
 const ctx=await getDesktopContext()
 const available=["chrome","edge"].filter(key=>ctx?.windows.some(w=>match(w,key)))
 const app=["chrome","edge"].includes(preferred)?preferred:available.length===1?available[0]:"chrome"
 const inspect=(hwnd:number)=>getWinHelper().request<{tabs:number;newTab:boolean;addressMatches:boolean}>("uia_tree",
   {hwnd,navigation:true,domain:url?.hostname,maxItems:380,maxDepth:17},4800,signal)
 const windows=ctx?.windows.filter(w=>match(w,app))||[]
 let prior:Win|undefined
 if(windows.length>1&&!url)throw Error("Multiple "+app+" windows are open. Choose one browser window before opening a tab.")
 // With an explicit URL, a new tab can open in the active browser window
 // even when a separate Jarvis video window exists. Verification still requires
 // the requested address to appear in a foreground browser window.
 if(windows.length===1)prior=windows[0]
 if(prior&&isSensitiveWindow(prior.process,prior.title))throw Error("The browser is excluded from screen awareness.")
 if(prior&&!prior.hwnd)throw Error("The browser window is unavailable. Bring it forward and retry.")
 let before: {tabs:number}|undefined
 if(!url&&prior?.hwnd){
   const front=await openApp(app,signal,true)
   if(prior.hwnd!==front.hwnd)throw Error("Browser target changed. Please retry.")
   signal.throwIfAborted()
   before=await getWinHelper().request<{tabs:number}>("uia_tree",{hwnd:front.hwnd,navigation:true,addTab:true,maxItems:380,maxDepth:17,epoch:stopEpoch(),deadline:Date.now()+3800},4800,signal)
 }else{
   before=prior?.hwnd?await inspect(prior.hwnd):undefined
   signal.throwIfAborted()
   start(app,false,url?["--new-tab",url.href]:[])
 }
 const until=Date.now()+9000
 let requestedFocus=false
 while(Date.now()<until){
   await wait(140,undefined,{signal})
   const live=await getDesktopContext()
   const liveWins=(live?.windows||[]).filter(w=>w.hwnd&&match(w,app))
   if(!liveWins.length)continue
   // Check the foreground window first. With an explicit URL and more than one
   // browser window, inspect them all: the new tab can open in the active
   // browser window while another browser window still holds foreground.
   const ordered=[...liveWins].sort((a,b)=>Number(Boolean(b.hwnd===live?.foregroundHwnd))-Number(Boolean(a.hwnd===live?.foregroundHwnd)))
   for(const win of ordered){
     if(isSensitiveWindow(win.process,win.title))continue
     let after:{tabs:number;newTab:boolean;addressMatches:boolean}
     try{after=await inspect(win.hwnd!)}catch{continue}
     const added=!prior||win.hwnd!==prior.hwnd||after.tabs>(before?.tabs||0)
     if(added&&(url?after.addressMatches:after.newTab||/^New Tab(?: -|$)/i.test(win.title))){
       if((await getDesktopContext())?.foregroundHwnd!==win.hwnd){
         if(!requestedFocus){
           requestedFocus=true
           signal.throwIfAborted()
           native().focusExact(win.hwnd!)
           await requestFocus(win.hwnd!,signal)
           break
         }
         continue
       }
       return {app,text:url?"Opened "+url.hostname+" in "+app+".":"Opened a new tab in "+app+"."}
     }
   }
 }
 throw Error("I couldn't verify the new tab in "+app+". Check its tab strip before retrying.")
}

export async function helperAction(op:string,params:Record<string,unknown>,signal:AbortSignal){
 signal.throwIfAborted()
 const helper=getWinHelper()
 const budget=op==="sketch"?18500:7300
 const result=await helper.request<{ok:boolean;error?:string;value?:string;status?:string}>(op,{...params,epoch:stopEpoch(),deadline:Date.now()+budget},budget+300,signal)
 if(!result.ok)throw Error(result.error||'Windows could not verify this operation.')
 return result
}
// Local OCR of a window's visible text in screen coordinates. Zero network,
// zero cost. Used only when accessibility exposes nothing useful (custom-drawn
// apps, tree/list views, XAML islands) so the agent can still read and click.
export async function ocrWindowElements(hwnd:number,signal:AbortSignal):Promise<{elements:OcrBox[];width:number;height:number}|null>{
 try{
   const helper=getWinHelper()
   const cap=await helper.request<{ok?:boolean;png?:string;x?:number;y?:number;width?:number;height?:number}>("capture",{hwnd:Number(hwnd)||0},4500,signal)
   if(!cap?.ok||!cap.png||!cap.width||!cap.height)return null
   const file=path.join(os.tmpdir(),"jarvis-ocr-"+crypto.randomUUID()+".png")
   try{
     await fs.promises.writeFile(file,Buffer.from(cap.png,"base64"))
     const res=await helper.request<{ok?:boolean;elements?:OcrBox[]}>("ocr",{path:file},5500,signal)
     if(!res?.ok||!res.elements?.length)return null
     const ox=Number(cap.x||0),oy=Number(cap.y||0)
     const elements=res.elements
       .filter(e=>e?.name&&e.name.trim().length>0&&e.name.length<=90&&e.w>=4&&e.h>=6&&!/password|passcode|secret|token|credential/i.test(e.name))
       .map(e=>({name:e.name.trim(),x:Math.round(ox+e.x),y:Math.round(oy+e.y),w:Math.round(e.w),h:Math.round(e.h)}))
     return {elements,width:Number(cap.width),height:Number(cap.height)}
   }finally{await fs.promises.unlink(file).catch(()=>{})}
 }catch{return null}
}

export function volume(input:string){
 const device=require('@/lib/os/volume.cjs')
 const old=device.readLevel()
 if(input==='level')return 'Volume is '+old+'%.'
 if(['mute','unmute'].includes(input)){
   const muted=input==='mute'
   if(device.readMute()!==muted)device.setMute(muted)
   if(device.readMute()!==muted)throw Error('Windows did not confirm mute state.')
   return muted?'Muted.':'Unmuted.'
 }
 const level=input==='up'?old+6:input==='down'?old-6:Number(input)
 if(!Number.isFinite(level))throw Error("Specify the volume as a percentage.")
 const requested=Math.round(Math.max(0,Math.min(level,100)))
 device.setMasterVolume(requested)
 const actual=device.readLevel()
 if(Math.abs(actual-requested)>1)throw Error('Volume readback was '+actual+'%.')
 return 'Volume is '+actual+'%.'
}
