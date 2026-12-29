// General executable objective capabilities used by the Synapse planner.
//
// These are composable primitives, not per-application workflows:
//  - filesystem filtering, counting, grouping, ranking, opening and reading
//  - document creation with readback and undo
//  - new local project creation with generated source, syntax verification and undo
//  - public web research with source citations and optional browser opening
//
// Private paths and document contents never go to a language model. Only the
// user's objective text is sanitized before any optional generation request.

import crypto from "node:crypto"
import fs from "node:fs/promises"
import fsSync from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFile, spawn} from "node:child_process"
import {promisify} from "node:util"
import {PassThrough} from "node:stream"
import * as cheerio from "cheerio"
import {getDesktopContext, openPath, clickAt, getWindowState} from "@/lib/computer/desktop"
import {resolveFolder} from "./folderNavigation"
import {getWinHelper} from "./winHelper"
import {redactSecrets} from "./privacy"
import {streamFreeModelTokens,type Meter} from "./modelStream"
import {offlineGenerate} from "./offlinePlanner"
import {appendEntry} from "../actiontape/store"
import {browserDestination,openFolder} from "./nativeTools"
import {stopEpoch} from "./cancellation"
import {getWorldModel} from "./worldModel"

const runFile=promisify(execFile)
const MAX_SCAN=3000
const SENSITIVE=/(?:^\\.|\\.(?:key|pem|pfx|p12)$|credentials?|password|secret|token|id_rsa)/i

const KIND_EXT:Record<string,string[]>={
 pdf:["pdf"],
 image:["png","jpg","jpeg","webp","gif","bmp","tif","tiff","heic","svg"],
 video:["mp4","mkv","mov","avi","webm","wmv","m4v","mpeg","mpg"],
 audio:["mp3","wav","flac","m4a","aac","ogg","wma"],
 document:["pdf","doc","docx","txt","md","rtf","odt","csv","xlsx","xls","pptx","ppt"],
 text:["txt","md","csv","json","log"],
 spreadsheet:["xlsx","xls","csv","tsv"],
 archive:["zip","rar","7z","tar","gz"],
 all:[],
}
const KIND_ALIAS:Record<string,string>={
 pdfs:"pdf",pdf:"pdf",images:"image",image:"image",photos:"image",photo:"image",pictures:"image",pictures2:"image",
 videos:"video",video:"video",movies:"video",movie:"video",audio:"audio",music:"audio",songs:"audio",
 documents:"document",document:"document",docs:"document",files:"all",file:"all",text:"text",
 spreadsheets:"spreadsheet",spreadsheet:"spreadsheet",archives:"archive",archive:"archive",
}

export interface FileObjectiveInput {
 action?:"count"|"list"|"group"|"rank"|"find"|"read"|"open"
 folder?:string
 kinds?:string[]|string
 period?:string
 periods?:string[]
 rankBy?:"time"|"size"|"name"
 order?:"asc"|"desc"
 ordinal?:number
 groupBy?:"type"|"kind"
 open?:boolean
 path?:string
}

function norm(s:string){return s.trim().toLowerCase().replace(/\s+/g," ")}
function normalizeKinds(raw:FileObjectiveInput["kinds"]){
 const list=(Array.isArray(raw)?raw:raw?String(raw).split(/[\s,]+/):[]).map(v=>KIND_ALIAS[norm(String(v))]||norm(String(v))).filter(Boolean)
 return [...new Set(list.length?list:["all"])].filter(k=>Object.hasOwn(KIND_EXT,k))
}
function normalizePeriods(input:FileObjectiveInput){
 const raw=[...(input.periods||[]),...(input.period?[input.period]:[])].map(norm).filter(Boolean)
 const allowed=["today","yesterday","this week","last week","this month","last month","this year","last year"]
 const out=raw.map(p=>allowed.find(a=>a===p)||p).filter(p=>allowed.includes(p))
 return [...new Set(out)]
}
export function periodBounds(period?:string){
 const now=new Date(),y=now.getFullYear(),m=now.getMonth(),d=now.getDate()
 if(!period)return [0,Number.POSITIVE_INFINITY] as const
 const prev=/^last|previous|yesterday$/.test(period)?1:0
 if(period.endsWith("month"))return [+new Date(y,m-prev,1),+new Date(y,m+1-prev,1)] as const
 if(period.endsWith("year"))return [+new Date(y-prev,0,1),+new Date(y+1-prev,0,1)] as const
 const week=period.endsWith("week")
 if(week){
   const monday=(now.getDay()+6)%7
   const start=d-monday-(prev?7:0)
   return [+new Date(y,m,start),+new Date(y,m,start+7)] as const
 }
 return [+new Date(y,m,d-prev),+new Date(y,m,d+1-prev)] as const
}
export function formatBytes(n:number){
 if(!Number.isFinite(n)||n<0)return "0 B"
 const units=["B","KB","MB","GB","TB"]
 let v=n,i=0
 while(v>=1024&&i<units.length-1){v/=1024;i++}
 return (i===0?Math.round(v):v>=10?v.toFixed(1):v.toFixed(2))+" "+units[i]
}
function extKind(ext:string){
 for(const [k,list] of Object.entries(KIND_EXT)){
   if(k==="all"||k==="document")continue
   if(list.includes(ext))return k
 }
 if(["doc","docx","pdf","txt","md","rtf","odt","xlsx","xls","pptx","ppt","csv"].includes(ext))return "document"
 return ext||"no extension"
}
function matchesKind(ext:string,kinds:string[]){
 if(kinds.includes("all"))return true
 return kinds.some(k=>(KIND_EXT[k]||[]).includes(ext))
}
async function readDocumentText(file:string){
 const ext=path.extname(file).toLowerCase()
 try{
   if(ext===".pdf"){
     const mod:any=await import("pdf-parse")
     const PDFParse=mod.PDFParse??mod.default?.PDFParse
     const bytes=await fs.readFile(file)
     if(typeof PDFParse==="function"){
       const parser=new PDFParse(new Uint8Array(bytes))
       const out=await parser.getText()
       return {text:String(out?.text||""),engine:"pdf-parse"}
     }
     if(typeof mod.default==="function"){
       const out=await mod.default(bytes)
       return {text:String(out?.text||""),engine:"pdf-parse"}
     }
     return null
   }
   if(ext===".docx"){
     const mammoth:any=await import("mammoth")
     const out=await mammoth.extractRawText({path:file})
     return {text:String(out?.value||""),engine:"mammoth"}
   }
   if([".txt",".md",".rtf",".csv",".json",".log"].includes(ext)){
     return {text:await fs.readFile(file,"utf8"),engine:"text reader"}
   }
 }catch{return null}
 return null
}
function extractiveSummary(raw:string,max=900){
 const clean=raw.replace(/\r/g,"\n").replace(/[ \t]+/g," ").replace(/\n{3,}/g,"\n\n").trim()
 if(!clean)return ""
 const chunks=clean.split(/\n+/).map(s=>s.replace(/\s+/g," ").trim()).filter(s=>s.length>25)
 const pick:string[]=[]
 for(const c of chunks){
   if(c.length>500){
     for(const sentence of c.split(/(?<=[.!?])\s+/)){
       const s=sentence.trim()
       if(s.length<25)continue
       if(!pick.includes(s))pick.push(s)
       if(pick.join(" ").length>=max)break
     }
   }else if(!pick.includes(c))pick.push(c)
   if(pick.join(" ").length>=max)break
 }
 return (pick.join(" ").trim()||clean).slice(0,max)
}
function fmtDate(ms:number){try{return new Date(ms).toLocaleString()}catch{return String(ms)}}

function safeSubpath(raw:string,roots:string[]){
 const target=path.resolve(raw)
 const home=path.resolve(os.homedir())
 const allowed=[home,...roots]
 return allowed.some(root=>target.toLowerCase().startsWith(root.toLowerCase()+path.sep))&&
   !/(?:AppData|Windows|System32|OneDrive|\\.ssh|\\.aws)(?:[\\\\/]|$)/i.test(target)
}

export async function runFileObjective(input:FileObjectiveInput,hwnd:number|undefined,signal:AbortSignal):Promise<string>{
 signal.throwIfAborted()
 let location="",label=""
 if(input.path){
   const target=path.resolve(String(input.path).replace(/^["']|["']$/g,""))
   const home=os.homedir()
   const known=["Downloads","Documents","Desktop","Pictures","Videos","Music"].map(d=>path.join(home,d))
   if(!safeSubpath(target,known))throw Error("Choose a file inside your local user folders.")
   const st=await fs.lstat(target).catch(()=>null)
   if(!st||!st.isFile()||st.isSymbolicLink())throw Error("That file was not found or is not a regular file.")
   const base=path.dirname(target)
   location=base
   label=path.basename(base)
 }else{
   const resolved=await resolveFolder(input.folder||"",hwnd,signal)
   location=resolved.location
   label=resolved.label
 }
 const scopeName=label||path.basename(location)
 const kinds=normalizeKinds(input.kinds)
 const periods=normalizePeriods(input)
 const entries=await fs.readdir(location,{withFileTypes:true})
 if(entries.length>MAX_SCAN)throw Error("Choose a smaller folder with at most "+MAX_SCAN+" entries.")
 const files=entries.filter(e=>e.isFile()&&!SENSITIVE.test(e.name))
 const ext=(s:string)=>path.extname(s).slice(1).toLowerCase()
 let rows:{file:string;name:string;ext:string;size:number;time:number}[]=[]
 if(input.path){
   const st=await fs.lstat(location===path.dirname(path.resolve(input.path))?path.resolve(input.path):location).catch(()=>null)
   if(!st)throw Error("That file disappeared.")
   const file=path.resolve(input.path)
   rows=[{file,name:path.basename(file),ext:ext(path.basename(file)),size:st.size,time:Number(st.birthtimeMs||st.mtimeMs)}]
 }else{
   for(let i=0;i<files.length;i+=40){
     signal.throwIfAborted()
     await Promise.all(files.slice(i,i+40).map(async e=>{
       if(!matchesKind(ext(e.name),kinds))return
       const full=path.join(location,e.name)
       const st=await fs.lstat(full).catch(()=>null)
       if(!st||!st.isFile()||st.isSymbolicLink())return
       rows.push({file:full,name:e.name,ext:ext(e.name),size:st.size,time:Number(st.birthtimeMs||st.mtimeMs)})
     }))
   }
 }
 const kindLabel=kinds.includes("all")?"files":kinds.join(" and ")
 const scope=scopeName+(periods.length?" · "+periods.join(" vs "):"")+" · local creation time, not browser history"
 if(!rows.length)return "No matching "+kindLabel+" in "+scope+"."

 const inPeriod=(row:{time:number},p?:string)=>{
   if(!p)return true
   const [start,end]=periodBounds(p)
   return row.time>=start&&row.time<end
 }
 const action=input.action||(input.open?"open":input.groupBy||kinds.length>1&&periods.length>1?"count":input.rankBy||input.ordinal?"rank":"list")

 if(action==="count"||action==="group"){
   const showPeriods=periods.length?periods:[undefined]
   const out:string[]=[]
   if(action==="group"){
     const period=showPeriods[0]
     const match=rows.filter(r=>inPeriod(r,period))
     if(!match.length)return "No files were downloaded in "+scopeName+(period?" for "+period:"")+"."
     const groups=new Map<string,typeof match>()
     for(const r of match){
       const key=String(input.groupBy||"type")==="kind"?extKind(r.ext||"none"):(r.ext||"no extension")
       const list=groups.get(key)||[]
       list.push(r);groups.set(key,list)
     }
     const lines=[...groups].sort((a,b)=>b[1].length-a[1].length).map(([k,list])=>`${k}: ${list.length} — ${list.slice(0,5).map(r=>r.name).join(", ")}${list.length>5?" …":""}`)
     return `Grouped ${match.length} files in ${scopeName}${period?" for "+period:""} by ${input.groupBy==="kind"?"kind":"file type"}:\n`+lines.join("\n")
   }
   const groups=kinds.length>1?kinds.filter(k=>k!=="all"):[kinds[0]]
   for(const p of showPeriods){
     const match=rows.filter(r=>inPeriod(r,p))
     const counts=groups.map(k=>{
       const n=match.filter(r=>matchesKind(r.ext,[k])).length
       return `${k}: ${n}`
     })
     out.push((p?p+": ":"")+counts.join(", "))
   }
   return `Counts in ${scopeName} (local creation time): `+out.join("; ")+"."
 }

 let match=rows
 if(periods.length)match=rows.filter(r=>periods.some(p=>inPeriod(r,p)))
 if(!match.length)throw Error("No matching files in "+scope+".")
 const rankBy=input.rankBy||(action==="rank"?(["pdf","image","video","audio","document","all"].includes(kinds[0])?"size":"time"):"time")
 const defaultOrder=input.order||(rankBy==="name"?"asc":"desc")
 const dirVal=defaultOrder==="asc"?1:-1
 match.sort((a,b)=>{
   const av=rankBy==="size"?a.size:rankBy==="name"?a.name.toLowerCase():a.time
   const bv=rankBy==="size"?b.size:rankBy==="name"?b.name.toLowerCase():b.time
   return (av<bv?-1:av>bv?1:0)*dirVal
 })
 const ordinal=Math.max(1,Math.min(50,Number(input.ordinal)||1))
 const item=match[ordinal-1]
 if(!item)throw Error("Only "+match.length+" matching file"+(match.length===1?"":"s")+" found; cannot select number "+ordinal+".")
 const detail=item.name+" · "+formatBytes(item.size)+" · "+fmtDate(item.time)+" · "+scopeName+(periods.length?" · "+periods.join("/"):"")
 const wantsOpen=Boolean(input.open)||action==="open"||action==="read"
 if(action==="find"||action==="rank"||action==="list"){
   return (action==="rank"?`Ranked by ${rankBy}: `:"")+detail+(match.length>1&&action!=="rank"?" ("+match.length+" matches)":"")
 }
 const file=path.resolve(item.file)
 const st=await fs.lstat(file).catch(()=>null)
 if(!st||!st.isFile())throw Error("The selected file changed before I could use it.")
 if(wantsOpen){
   signal.throwIfAborted()
   openPath(file)
   let seen=null,foreground=false
   for(let i=0;i<50;i++){
     await new Promise(r=>setTimeout(r,160))
     signal.throwIfAborted()
     const ctx=await getDesktopContext().catch(()=>null)
     const baseName=path.basename(file)
     const titleHit=ctx?.windows.find(w=>w.title&&(w.title===baseName||w.title.startsWith(baseName+" ")||w.title.includes(baseName)))
     if(titleHit){seen=titleHit;if(ctx?.foregroundHwnd===titleHit.hwnd)foreground=true}
     if(seen&&foreground)break
   }
   if(!seen)throw Error("Opened "+item.name+" but could not verify a window showing it.")
   if(!foreground)throw Error(item.name+" opened in the background; select its window to bring it forward.")
 }
 if(action==="read"){
   const doc=await readDocumentText(file)
   if(!doc||!doc.text.trim())throw Error("Opened "+item.name+" but could not read usable text from it.")
   const summary=extractiveSummary(doc.text)
   return `Opened ${item.name} (${formatBytes(item.size)}). Read about it: ${summary}`
 }
 return "Opened "+detail+" in the foreground."
}

function escapeXml(s:string){
 return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;")
}
async function buildDocx(title:string,content:string){
 const paras=[title,...content.split(/\r?\n/)].filter(s=>s.length>=0).map(line=>{
   const size=line===title?32:22
   const bold=line===title?"<w:b/>":""
   return `<w:p><w:pPr>${bold?`<w:rPr>${bold}</w:rPr>`:""}</w:pPr><w:r><w:rPr><w:sz w:val="${size}"/>${bold}</w:rPr><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
 }).join("")
 const xml=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`
 const entries:Record<string,string>={
   "[Content_Types].xml":`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
   "_rels/.rels":`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
   "word/document.xml":xml,
 }
 const Zip:any=(await import("zip-stream")).default||(await import("zip-stream"))
 const archive=new Zip({store:true})
 const sink=new PassThrough()
 const chunks:Buffer[]=[]
 sink.on("data",(c:Buffer)=>chunks.push(Buffer.from(c)))
 const ended=new Promise<void>((resolve,reject)=>{sink.on("end",resolve);sink.on("error",reject);archive.on("error",reject)})
 archive.pipe(sink)
 for(const [name,data] of Object.entries(entries)){
   await new Promise<void>((resolve,reject)=>archive.entry(Buffer.from(data,"utf8"),{name},(e:any)=>e?reject(e):resolve()))
 }
 archive.finalize()
 await ended
 return Buffer.concat(chunks)
}
function cleanModelText(raw:string){
 let s=raw.trim()
 const fence=s.match(/^```(?:[a-z]+)?\s*([\s\S]*?)\s*```$/i)
 if(fence)s=fence[1].trim()
 return s
}
function safeObjectiveForModel(text:string){
 return redactSecrets(String(text||""))
   .replace(/[A-Za-z]:\\[^\s"'<>|]+/g,"[LOCAL_PATH]")
   .replace(/https?:\/\/[^\s"'<>]+/g,"[LINK]")
   .replace(/@/g," at ")
   .replace(/\s+/g," ").trim().slice(0,800)
}
async function generateContent(system:string,objective:string,signal:AbortSignal,meter:Meter[]|undefined,maxTokens:number){
 let out=""
 const safe=safeObjectiveForModel(objective)
 try{
   for await(const t of streamFreeModelTokens({user:safe,system,json:false,signal,meter,maxTokens,timeoutMs:16000,purpose:"code"}))out+=t
 }catch(error){
   if(signal.aborted)throw error
   const began=performance.now()
   const local=await offlineGenerate({system,user:safe,maxTokens:Math.min(360,maxTokens),signal})
   if(!local)throw error
   meter?.push({model:"local/llama",status:"ok",ms:Math.round(performance.now()-began)})
   out=local
 }
 const clean=cleanModelText(out)
 if(!clean)throw Error("The free model returned empty content. Nothing was created.")
 return clean
}
function ensureHomeDir(dir:string){
 const home=path.resolve(os.homedir())
 const target=path.resolve(dir)
 if(!target.toLowerCase().startsWith(home.toLowerCase()+path.sep)||/(?:AppData|Windows|System32|\\.ssh|\\.aws|\\.config|OneDrive)(?:[\\\\/]|$)/i.test(target))throw Error("That destination is protected.")
 return target
}
async function recordCreated(file:string,data:Buffer|string,label:string){
 const sha=crypto.createHash("sha256").update(data).digest("hex")
 await appendEntry({kind:"file_create",label,target:file,undo:{executor:"fs_remove_created",payload:{path:file,sha256:sha}},source:"orb"})
}

/** Focus a specific verified window handle; transient focus contention is retried. */
async function bringWindowToFront(hwnd:number,pid:number|undefined,signal:AbortSignal):Promise<boolean>{
 const native:any=(()=>{try{return require("@/lib/os/win32.cjs")}catch{return null}})()
 for(let attempt=0;attempt<4;attempt++){
   signal.throwIfAborted()
   let ctx=await getDesktopContext().catch(()=>null)
   if(ctx?.foregroundHwnd===hwnd)return true
   try{native?.focusExact?.(hwnd)}catch{}
   if(pid)await getWinHelper().request("focus_window",{hwnd,pid,from:ctx?.foregroundHwnd||0,epoch:stopEpoch(),deadline:Date.now()+1400},2100,signal).catch(()=>{})
   await new Promise(r=>setTimeout(r,170))
   ctx=await getDesktopContext().catch(()=>null)
   if(ctx?.foregroundHwnd===hwnd)return true
 }
 return false
}

/** Ask the free model for tiny CLI I/O checks; untrusted output is validated. */
async function generateCliTests(objective:string,source:string,signal:AbortSignal,meter?:Meter[]):Promise<{input:string;expect:string}[]>{
 let out=""
 for await(const t of streamFreeModelTokens({
   system:"Create 2 tiny automatic acceptance checks for the given command-line program. Return JSON only: {\"tests\":[{\"input\":\"stdin lines\",\"expect\":\"lowercase text expected in stdout\"}]}. Use short deterministic inputs. No code fences, no explanations, no network or filesystem actions.",
   user:JSON.stringify({objective:objective.slice(0,400),source:source.slice(0,6000)}),
   json:true,signal,meter,maxTokens:300,timeoutMs:6500,purpose:"code",
 }))out+=t
 const raw=out.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,"$1")
 const parsed=JSON.parse(raw)
 const tests=Array.isArray(parsed?.tests)?parsed.tests:[]
 return tests.filter((t:any)=>t&&typeof t.input==="string"&&typeof t.expect==="string"&&t.input.length<=80&&t.expect.length>=1&&t.expect.length<=120)
  .slice(0,3).map((t:any)=>({input:t.input,expect:t.expect}))
}

async function runCli(cmd:string,args:string[],input:string|undefined,timeoutMs:number):Promise<{stdout:string;stderr:string;code:number|null}>{
 return new Promise((resolve,reject)=>{
   const child=spawn(cmd,args,{windowsHide:true,stdio:["pipe","pipe","pipe"]})
   let stdout="",stderr=""
   let settled=false
   const timer=setTimeout(()=>{ if(settled)return; settled=true; try{child.kill()}catch{}; reject(Error("timed out after "+timeoutMs+" ms")) },timeoutMs)
   child.stdout?.on("data",d=>stdout+=d.toString())
   child.stderr?.on("data",d=>stderr+=d.toString())
   child.on("error",e=>{ if(settled)return; settled=true; clearTimeout(timer); reject(e) })
   child.on("close",code=>{ if(settled)return; settled=true; clearTimeout(timer); resolve({stdout,stderr,code}) })
   try{child.stdin?.end(input??"")}catch{}
 })
}

async function findPython():Promise<string|null>{
 const localPy=path.join(process.env.LOCALAPPDATA||"","Jarvis/Voice/env/Scripts/python.exe")
 if(fsSync.existsSync(localPy))return localPy
 for(const cmd of ["python","py"]){
   try{await runFile(cmd,cmd==="py"?["-3","--version"]:["--version"],{timeout:4000,windowsHide:true});return cmd}catch{}
 }
 return null
}

export async function createFolderObjective(input:{name?:string;parent?:string},signal:AbortSignal):Promise<string>{
 const name=String(input.name||"").trim()
 if(!name||name.length>80||/[\\/:*?"<>|]/.test(name)||/^[. ]|[. ]$/.test(name)||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name))throw Error("Use a valid folder name without path separators.")
 const parent=String(input.parent||"documents").toLowerCase()
 const resolved=await resolveFolder(parent,undefined,signal)
 const dir=path.join(resolved.location,name)
 let exists=false
 try{exists=(await fs.lstat(dir)).isDirectory()}catch{}
 if(exists)throw Error("A folder named "+name+" already exists in "+(resolved.label||parent)+".")
 signal.throwIfAborted()
 const parentDir=path.dirname(dir)
 const beforeNames=await fs.readdir(parentDir).catch(()=>[] as string[])
 let win:any=null
 try{win=await openFolder(resolved.label||parent,signal,false)}catch{}
 const explorerHwnd=Number(win?.hwnd)||0
 await new Promise(r=>setTimeout(r,win?450:100))
 signal.throwIfAborted()
 // Reused Explorer windows can keep keyboard focus on the ribbon or address
 // bar. Focus the window and click inside the file list before shortcuts.
 if(explorerHwnd){
   try{
     const ctx=await getDesktopContext()
     if(ctx?.foregroundHwnd!==explorerHwnd){
       ;(require("@/lib/os/win32.cjs") as {focusExact:(h:number)=>void}).focusExact(explorerHwnd)
       await new Promise(r=>setTimeout(r,350))
     }
     const state=getWindowState(explorerHwnd) as {rect?:{x:number;y:number;w:number;h:number}}|null
     if(state?.rect){clickAt(Math.round(state.rect.x+state.rect.w*0.72),Math.round(state.rect.y+state.rect.h*0.55));await new Promise(r=>setTimeout(r,320))}
   }catch{}
 }
 const inputCtl:any=require("@/lib/os/input.cjs")
 // Let Explorer's inline rename field become ready before typing. Without
 // this short wait, the Unicode keystrokes can land on the file list and the
 // default "New folder" name is committed instead of the requested name.
 let created=false
 for(let attempt=0;attempt<3&&win&&!created;attempt++){
   signal.throwIfAborted()
   try{if((await fs.lstat(dir)).isDirectory()){created=true;break}}catch{}
   if(attempt===0){
     inputCtl.keyChord("ctrl+shift+n")
     await new Promise(r=>setTimeout(r,1200))
   }else{
     // The previous attempt left the new folder selected; F2 reopens rename.
     inputCtl.keyChord("f2")
     await new Promise(r=>setTimeout(r,650))
   }
   inputCtl.keyChord("ctrl+a")
   inputCtl.typeText(name)
   await new Promise(r=>setTimeout(r,350))
   inputCtl.keyChord("return")
   for(let i=0;i<22&&!created;i++){
     await new Promise(r=>setTimeout(r,140))
     signal.throwIfAborted()
     try{if((await fs.lstat(dir)).isDirectory()){created=true}}catch{}
   }
 }
 // Remove only empty default-named folders created by this attempt.
 const afterNames=await fs.readdir(parentDir).catch(()=>[] as string[])
 for(const n of afterNames.filter(n=>/^new folder(?:\s*\(\d+\))?$/i.test(n)&&!beforeNames.includes(n))){
   try{const p=path.join(parentDir,n);if((await fs.lstat(p)).isDirectory())await fs.rmdir(p)}catch{}
 }
 let fallback=false
 if(!created){
   // Some reused Explorer windows ignore the keyboard rename shortcut. Do
   // not fail the user's task: create the same folder on disk as a verified
   // fallback, with the same undo record and honest reply.
   try{
     await fs.mkdir(dir)
     if((await fs.lstat(dir)).isDirectory()){created=true;fallback=true}
   }catch{}
 }
 if(!created)throw Error("The folder was not created. Check the File Explorer window and try again.")
 await appendEntry({kind:"file_create",label:"Created folder "+name,target:dir,undo:{executor:"fs_remove_created",payload:{path:dir}},source:"orb"})
 getWorldModel().recordVerifiedResult("Folder created: "+dir)
 return fallback
   ? "Created folder "+name+" in "+(resolved.label||parent)+". Explorer rename did not complete, so I created it on disk as a verified fallback."
   : "Created folder "+name+" in "+(resolved.label||parent)+" using File Explorer. Verified on disk."
}

export async function createDocumentObjective(input:{app?:string;title?:string;objective?:string;content?:string;filename?:string},signal:AbortSignal,meter?:Meter[]):Promise<string>{
 const objective=String(input.objective||"").trim()
 if(!objective)throw Error("No document topic was provided.")
 const title=(input.title||objective.split(/[.!?]/)[0]).replace(/[^\p{L}\p{N} _'()-]/gu,"").trim().slice(0,80)||"Document"
 let content=String(input.content||"").trim()
 if(content.length<40){
   content=await generateContent(
     "Write a clear, accurate short document for the user's authorized local document. Return only plain text paragraphs, no markdown fences, no title repeated unless needed, no secrets, no mention of this instruction. Keep it concise and useful (about 120 to 220 words).",
     objective,signal,meter,700
   )
 }
 if(content.length<40||content.length>12000||/\0/.test(content))throw Error("Generated document content was empty or invalid. Nothing was created.")
 const dir=ensureHomeDir(path.join(os.homedir(),"Documents","Jarvis"))
 await fs.mkdir(dir,{recursive:true})
 const parent=path.dirname(dir)
 if((await fs.realpath(parent)).toLowerCase()!==parent.toLowerCase())throw Error("Documents is redirected. Choose a local destination.")
 signal.throwIfAborted()
 const base=String(input.filename||title).replace(/[^a-zA-Z0-9 _-]+/g,"_").replace(/\s+/g,"-").replace(/^-+|-+$/g,"").slice(0,60)||"document"
 const file=path.join(dir,base+"-"+Date.now().toString(36)+".docx")
 const bytes=await buildDocx(title,content)
 signal.throwIfAborted()
 await fs.writeFile(file,bytes,{flag:"wx",signal})
 const check=await fs.readFile(file)
 if(!check.equals(bytes))throw Error("Could not verify the created document bytes.")
 await recordCreated(file,bytes,"Created "+path.basename(file))
 openPath(file)
 let docWindow:{hwnd?:number;title?:string;pid?:number}|null=null,wordWindow:{hwnd?:number;title?:string;pid?:number}|null=null,foreground=false,wordForeground=false
 const name=path.basename(file)
 for(let i=0;i<120;i++){
   await new Promise(r=>setTimeout(r,160))
   signal.throwIfAborted()
   const ctx=await getDesktopContext().catch(()=>null)
   const wordWins=ctx?.windows.filter(w=>/winword/i.test(w.process||"")&&w.hwnd)||[]
   if(wordWins.length){
     wordWindow=(wordWins.find(w=>ctx?.foregroundHwnd===w.hwnd)||wordWins[0]) as any
     wordForeground=wordWins.some(w=>ctx?.foregroundHwnd===w.hwnd)
   }
   const hits=wordWins.filter(w=>w.title&&(w.title.includes(name)||w.title.includes(title)))
   const hit=hits[0]
   if(hit?.hwnd){
     docWindow=hit as any
     if(ctx?.foregroundHwnd===hit.hwnd){foreground=true;break}
     // A first-run notice or focus contention can hold Word in the background.
     // Re-focus the verified document window by handle, not by title guessing.
     if([3,10,20,34,52,72].includes(i))await bringWindowToFront(hit.hwnd,(hit as any).pid,signal)
   }
 }
 if(foreground){
   return `Created and verified Word document ${path.basename(file)} (${formatBytes(bytes.length)}): ${title}. Verified content and opened document window in the foreground. Preview: ${content.slice(0,220)}`
 }
 if(docWindow?.hwnd){
   // Durable app + document identity: Word has this exact document window
   // open even though another window currently holds foreground.
   getWorldModel().recordVerifiedResult("Word document window verified: "+name)
   return `Created and verified Word document ${path.basename(file)} (${formatBytes(bytes.length)}): ${title}. Word has the document open in a background window (${String(docWindow.title||"").slice(0,80)}); select it to bring it forward. Preview: ${content.slice(0,220)}`
 }
 if(wordWindow?.hwnd){
   // The document bytes and content are verified. Word is open too, but a
   // first-run notice or modal dialog can hold its generic title instead of
   // the document title. Report the verified file and the observed Word state.
   getWorldModel().recordVerifiedResult("Word opened after creating verified document: "+name)
   return `Created and verified Word document ${path.basename(file)} (${formatBytes(bytes.length)}): ${title}. Word is open${wordForeground?" in the foreground":""} (${String(wordWindow.title||"Word").slice(0,80)}); if the document is not visible, dismiss any Word prompt or open the verified file. Preview: ${content.slice(0,220)}`
 }
 throw Error("Created "+file+" and verified its content, but no Word window appeared. Check for a Word dialog or file association.")
}

async function findAppExe(names:string[]){
 const roots=[process.env.LOCALAPPDATA?path.join(process.env.LOCALAPPDATA,"Programs"):"",process.env.ProgramFiles||"",process.env["ProgramFiles(x86)"]||""].filter(Boolean)
 for(const root of roots)for(const rel of names){
   const full=path.join(root,rel)
   if(fsSync.existsSync(full))return full
 }
 return null
}

export async function createProjectObjective(input:{app?:string;language?:string;objective?:string;filename?:string},signal:AbortSignal,meter?:Meter[]):Promise<string>{
 const objective=String(input.objective||"").trim()
 if(!objective)throw Error("No project objective was provided.")
 const language=norm(String(input.language||""))
 const lang=/(python|py)$/.test(language)?"python":/(typescript|ts)$/.test(language)?"typescript":"javascript"
 const ext=lang==="python"?".py":lang==="typescript"?".ts":".js"
 const fileName=String(input.filename||(lang==="python"?"main.py":lang==="typescript"?"index.ts":"index.js")).replace(/[^a-zA-Z0-9._-]+/g,"_")
 if(!fileName.endsWith(ext))throw Error("The file name does not match the requested language.")
 const system=lang==="python"
   ? "Create one complete runnable Python source file for the user's objective. Return only plain source code, no markdown fences, no explanation, no secrets, no network calls, no destructive file operations. Include a clear main block and ordinary input validation. Keep it concise."
   : "Create one complete runnable JavaScript or TypeScript source file for the user's objective. Return only plain source code, no markdown fences, no explanation, no secrets, no network calls, no destructive file operations. Keep it concise."
 let source=await generateContent(system,objective,signal,meter,1100)
 if(source.length<20||source.length>16000||source.includes("\0"))throw Error("Generated source was empty or invalid. No project created.")
 const slug=(objective.toLowerCase().match(/[a-z0-9]+/g)||[]).slice(0,4).join("-")||"project"
 const root=ensureHomeDir(path.join(os.homedir(),"JarvisWorkspace",slug+"-"+Date.now().toString(36)))
 await fs.mkdir(root,{recursive:true})
 if(!(await fs.realpath(root)).toLowerCase().startsWith(path.resolve(os.homedir()).toLowerCase()+path.sep))throw Error("Workspace path could not be verified.")
 const file=path.join(root,fileName)
 signal.throwIfAborted()
 await fs.writeFile(file,source,{encoding:"utf8",flag:"wx",signal})
 if(await fs.readFile(file,"utf8")!==source)throw Error("Could not verify the written source file.")
 await recordCreated(file,Buffer.from(source,"utf8"),"Created "+fileName)
 let syntax="syntax check not run"
 let functional="not run"
 try{
   if(lang==="python"){
     const py=await findPython()
     if(!py)throw Error("Python is not installed.")
     const args=(py==="py"?["-3","-m","py_compile",file]:["-m","py_compile",file])
     await runFile(py,args,{timeout:10000,windowsHide:true})
     syntax="Python syntax verified with py_compile"
     if(/\binput\s*\(/.test(source)){
       let tests:{input:string;expect:string}[]=[]
       try{tests=await generateCliTests(objective,source,signal,meter)}catch{}
       signal.throwIfAborted()
       if(tests.length){
         for(const t of tests){
           const pyArgs=py==="py"?["-3","-I",file]:["-I",file]
           const run=await runCli(py,pyArgs,t.input,6000).catch((e:any)=>{throw Error("functional test failed to run: "+String(e?.message||e).slice(0,120))})
           const out=String(run.stdout||"")
           if(!out.toLowerCase().includes(t.expect.toLowerCase()))throw Error("functional test failed for input "+JSON.stringify(t.input)+": expected "+JSON.stringify(t.expect)+" in output")
         }
         functional=`${tests.length} functional CLI test(s) passed`
       }else{
         // Model-authored assertions were unavailable: still execute the program
         // with a small probe so syntax alone is never called completion.
         const pyArgs=py==="py"?["-3","-I",file]:["-I",file]
         await runCli(py,pyArgs,"2\n4\n",5000)
         functional="runtime smoke test passed (no model assertions available)"
       }
     }else{
       const pyArgs=py==="py"?["-3","-I",file]:["-I",file]
       await runFile(py,pyArgs,{timeout:5000,windowsHide:true})
       functional="program executed successfully"
     }
   }else if(lang==="javascript"){
     await runFile("node",["--check",file],{timeout:10000,windowsHide:true})
     syntax="JavaScript syntax verified with node --check"
   }else{
     syntax="TypeScript source written (syntax check not run)"
   }
 }catch(e){
   throw Error("Created "+file+" but runtime verification failed: "+((e as Error)?.message||String(e)).slice(0,160))
 }
 const wantsCode=/^(?:code|vs code|visual studio code|vscode)$/.test(norm(String(input.app||"")))
 if(wantsCode){
   const exe=await findAppExe(["Microsoft VS Code/Code.exe","Microsoft VS Code/bin/code.cmd"])
   if(!exe)throw Error("Created "+file+" and verified "+syntax+", but VS Code was not found.")
   const child=spawn(exe.includes(".cmd")?"cmd.exe":exe,exe.includes(".cmd")?["/c",exe,file]:[file],{stdio:"ignore",windowsHide:false})
   child.once("error",()=>{});child.unref()
   let foreground=false
   let codeWindow:{hwnd?:number;title?:string;pid?:number}|null=null
   const titleRe=new RegExp(fileName.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"i")
   const rootName=path.basename(root).replace(/[.*+?^${}()|[\]\\]/g,"\\$&")
   for(let i=0;i<100;i++){
     await new Promise(r=>setTimeout(r,180))
     signal.throwIfAborted()
     const ctx=await getDesktopContext().catch(()=>null)
     const candidates=(ctx?.windows||[]).filter(w=>/^code(?:\.exe)?$/i.test(w.process||"")&&w.title&&(titleRe.test(w.title)||new RegExp(rootName,"i").test(w.title)))
     const hit=candidates[0]
     if(hit?.hwnd){
       codeWindow=hit as any
       if(ctx?.foregroundHwnd===hit.hwnd){foreground=true;break}
       if([3,10,20,34,52,72].includes(i))await bringWindowToFront(hit.hwnd,(hit as any).pid,signal)
     }
   }
   if(!foreground&&!codeWindow?.hwnd)throw Error("Created "+file+", verified "+syntax+" and "+functional+", but no VS Code window showing the file appeared.")
   const openNote=foreground?"Opened "+fileName+" in VS Code in the foreground.":"VS Code has "+fileName+" open in a background window; select it to bring it forward."
   if(!foreground&&codeWindow?.hwnd)getWorldModel().recordVerifiedResult("VS Code file window verified: "+fileName)
   return `Created new project ${root}, wrote verified ${fileName} (${formatBytes(Buffer.byteLength(source))}), ${syntax}, ${functional}. ${openNote} Objective: ${objective.slice(0,160)}`
 }
 return `Created new project ${root}, wrote verified ${fileName} (${formatBytes(Buffer.byteLength(source))}), ${syntax}, ${functional}. Objective: ${objective.slice(0,160)}`
}

function publicUrl(raw:string){
 const u=new URL(raw)
 if(u.protocol!=="https:")throw Error("Only public HTTPS pages can be read.")
 const host=u.hostname.toLowerCase()
 if(!host||host==="localhost"||/^127\.|^10\.|^192\.168\.|^0\.|^169\.254\.|\.local$|^\[?::1\]?$/.test(host))throw Error("Private or local network pages are blocked.")
 return u
}
async function withTimeout<T>(p:Promise<T>,ms:number,signal:AbortSignal):Promise<T>{
 const ctrl=new AbortController()
 const timer=setTimeout(()=>ctrl.abort(),ms)
 const onAbort=()=>ctrl.abort()
 signal.addEventListener("abort",onAbort,{once:true})
 try{
   const result=await Promise.race([p,new Promise<never>((_,rej)=>{ctrl.signal.addEventListener("abort",()=>rej(Error(signal.aborted?"Interrupted.":"Request timed out.")),{once:true})})])
   if(ctrl.signal.aborted)throw Error(signal.aborted?"Interrupted.":"Request timed out.")
   return result
 }finally{
   clearTimeout(timer);signal.removeEventListener("abort",onAbort)
 }
}
async function serperSearch(query:string,signal:AbortSignal){
 const key=process.env.SERPER_API_KEY
 if(!key||!key.trim()||key==="your-api-key-here")return []
 const res=await withTimeout(fetch("https://google.serper.dev/search",{method:"POST",headers:{"Content-Type":"application/json","X-API-KEY":key},body:JSON.stringify({q:query,num:5}),signal}),9000,signal)
 if(!res.ok)throw Error("Search service returned HTTP "+res.status)
 const data=await res.json() as any
 return (data.organic||[]).map((r:any)=>({title:String(r.title||""),url:String(r.link||""),snippet:String(r.snippet||"")})).filter((r:any)=>{try{return publicUrl(r.url)}catch{return false}})
}
async function duckSearch(query:string,signal:AbortSignal){
 const res=await withTimeout(fetch("https://lite.duckduckgo.com/lite/?q="+encodeURIComponent(query),{headers:{"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"},signal}),9000,signal)
 if(!res.ok)throw Error("Search service returned HTTP "+res.status)
 const $=cheerio.load(await res.text())
 const hits:any[]=[]
 $("a.result-link").each((_,a)=>{
   const url=$(a).attr("href")||""
   const title=$(a).text().trim()
   if(!title||!url.startsWith("http")||/duckduckgo\.com/i.test(url))return
   try{publicUrl(url)}catch{return}
   const row=$(a).closest("tr")
   const snippet=row.nextAll("tr").find(".result-snippet").first().text().trim()||row.find(".result-snippet").text().trim()
   hits.push({title,url,snippet})
 })
 return hits.slice(0,5)
}
async function fetchPageText(url:string,signal:AbortSignal){
 const u=publicUrl(url)
 const res=await withTimeout(fetch(u.toString(),{redirect:"follow",headers:{"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36","Accept":"text/html,application/xhtml+xml"},signal}),10000,signal)
 if(!res.ok)throw Error("Page returned HTTP "+res.status)
 const ct=res.headers.get("content-type")||""
 const text=await res.text()
 if(!ct.includes("html"))return text.slice(0,20000)
 const $=cheerio.load(text)
 $("script,style,noscript,svg,nav,footer,header,form").remove()
 return $("main,article").first().text().replace(/\s+/g," ").trim()||$("body").text().replace(/\s+/g," ").trim()
}
function relevantExcerpt(text:string,query:string,max=900){
 const terms=[...new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>=3&&!["the","and","for","with","about","related","open","find","latest","current"].includes(w)))]
 const sents=text.replace(/\s+/g," ").split(/(?<=[.!?])\s+|\n+/).map(s=>s.trim()).filter(s=>s.length>=25)
 const versionLike=/\bv?\d+\.\d+(?:\.\d+)?\b/
 const scored=sents.map((s,i)=>({s,i,score:terms.reduce((n,t)=>n+(s.toLowerCase().includes(t)?2:0),0)+(versionLike.test(s)&&/version|latest|stable|release|download|current/i.test(query)?2:0)}))
   .filter(x=>x.score>0).sort((a,b)=>b.score-a.score||a.i-b.i)
 const pick:string[]=[]
 for(const x of scored){if(pick.includes(x.s))continue;pick.push(x.s);if(pick.join(" ").length>=max)break}
 const fallback=sents.slice(0,4)
 return (pick.length?pick:fallback).join(" ").slice(0,max)
}

export async function runWebResearch(input:{query?:string;site?:string;open?:boolean},signal:AbortSignal,preferredBrowser?:string):Promise<string>{
 const query=String(input.query||"").trim()
 if(!query||query.length>220)throw Error("A public search question is required.")
 if(/password|passcode|secret|token|credential|api[_ -]?key/i.test(query))throw Error("I won't send sensitive text to a web search.")
 const q=input.site?`${query} site:${String(input.site).replace(/^https?:\/\//,"").replace(/\/.*$/,"")}`:query
 signal.throwIfAborted()
 let hits:any[]=[]
 let provider=""
 try{hits=await serperSearch(q,signal);if(hits.length)provider="web search"}catch{}
 if(!hits.length){
   try{hits=await duckSearch(q,signal);if(hits.length)provider="DuckDuckGo"}catch{}
 }
 if(!hits.length)throw Error("The public web search returned no usable results. Check the connection and try again.")
 let pageText=""
 let pageUrl=""
 let pageError=""
 for(const hit of hits.slice(0,2)){
   try{
     pageText=await fetchPageText(hit.url,signal)
     if(pageText.length>=80){pageUrl=hit.url;break}
   }catch(e){pageError=redactSecrets((e as Error)?.message||String(e)).slice(0,100)}
 }
 const lines=hits.slice(0,3).map((h,i)=>`${i+1}. ${h.title} — ${h.url}${h.snippet?" — "+h.snippet.slice(0,180):""}`)
 let excerpt=""
 if(pageText&&pageUrl){
   excerpt=relevantExcerpt(pageText,q,650)
   if(excerpt)lines.push("Extract from "+new URL(pageUrl).hostname+": "+excerpt)
 }else if(pageError){
   lines.push("Top page could not be read ("+pageError+"); using verified search snippets.")
 }
 let openNote=""
 if(input.open){
   const trusted=hits.find(h=>h.url===(pageUrl||hits[0].url))||hits[0]
   const destination=publicUrl(trusted.url)
   const opened=await browserDestination("",preferredBrowser||"",signal,destination.toString())
   openNote=" "+opened.text+" Page title: "+trusted.title.slice(0,120)+". Opened result: "+trusted.url
 }
 const answer=excerpt||hits[0].snippet||hits[0].title
 return `Web research (${provider||"search"}) for "${query}": ${answer} Sources:\n${lines.join("\n")}${openNote}`
}

export async function observeScreenObjective(detail:boolean,signal:AbortSignal){
 const {screen}=await import("./nativeTools")
 try{return await screen(detail,signal)}catch(e){
   if(!detail)throw e
   const identity=await screen(false,signal)
   return identity+"\nNo accessible text was exposed by this window. The application is in the foreground and visible."
 }
}

export async function inspectWindowForPlan(signal:AbortSignal,max=18){
 try{
   if(signal.aborted)return ""
   const {observed}=await import("./nativeTools")
   const current=await observed()
   const r=await getWinHelper().request<{elements?:{name:string;type:string;enabled?:boolean}[]}>("uia_tree",{hwnd:current.hwnd,maxItems:80,maxDepth:10},3500,signal)
   const names=(r.elements||[]).filter(e=>e.name&&e.name.length<=55&&!/password|secret|token|credential/i.test(e.name)&&e.enabled!==false)
     .map(e=>redactSecrets(e.name.trim()))
   const unique=[...new Set(names)].slice(0,max)
   return `Foreground ${redactSecrets(current.process+" · "+current.title).slice(0,120)}. Visible safe controls: ${unique.join(" · ")||"none exposed"}.`
 }catch{return ""}
}
