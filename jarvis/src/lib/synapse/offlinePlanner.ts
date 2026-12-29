import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process"
import {createInterface} from "node:readline"
import path from "node:path"
import fs from "node:fs"
import os from "node:os"
import {redactSecrets} from "./privacy"

type Worker={child:ChildProcessWithoutNullStreams,busy:boolean,timer?:NodeJS.Timeout}
const runtime=globalThis as typeof globalThis & {jarvisOfflinePlanner?:Worker}
const python=path.join(process.env.LOCALAPPDATA||"","Jarvis/Voice/env/Scripts/python.exe")
const script=path.join(process.cwd(),"scripts/orb-planner.py")
const weights=path.join(os.homedir(),".ollama/models/blobs/sha256-6a0746a1ec1aef3e7ec53868f220ff6e389f6f8ef87a01d77c96807de94ca2aa")

function stop(w:Worker){
 clearTimeout(w.timer)
 if(runtime.jarvisOfflinePlanner===w)delete runtime.jarvisOfflinePlanner
 w.child.kill()
}
function worker(){
 if(runtime.jarvisOfflinePlanner)return runtime.jarvisOfflinePlanner
 const child=spawn(python,["-I","-u",script],{windowsHide:true,env:{
   NODE_ENV:process.env.NODE_ENV,USERPROFILE:os.homedir(),SystemRoot:process.env.SystemRoot,LOCALAPPDATA:process.env.LOCALAPPDATA,
   TEMP:process.env.TEMP,TMP:process.env.TMP,PATH:process.env.PATH
 }})
 const w:Worker={child,busy:false}
 runtime.jarvisOfflinePlanner=w
 child.stderr.resume()
 child.once("close",()=>stop(w))
 child.once("error",()=>stop(w))
 child.stdin.on("error",()=>stop(w))
 return w
}

function ask(payload:unknown,timeoutMs:number,signal:AbortSignal){
 if(process.platform!=="win32"||![script,python,weights].every(p=>fs.existsSync(p)))return Promise.resolve(null)
 signal.throwIfAborted()
 // The local model is memory-mapped, so the OS can page weights in and out.
 // Allow a lower free-memory floor instead of silently disabling the only
 // zero-cost fallback when browsers and the Orb are open.
 if(!runtime.jarvisOfflinePlanner && os.freemem()<0.30*1024**3)return Promise.resolve(null)
 const w=worker()
 if(w.busy)return Promise.resolve(null)
 w.busy=true
 clearTimeout(w.timer)
 return new Promise<unknown>(resolve=>{
   const lines=createInterface({input:w.child.stdout})
   let done=false
   const end=(value:unknown=null)=>{
     if(done)return
     done=true
     lines.close()
     signal.removeEventListener("abort",cancel)
     w.child.off("close",cancel)
     clearTimeout(timeout)
     w.busy=false
     if(!value)stop(w)
     else w.timer=setTimeout(()=>stop(w),90000)
     resolve(value)
   }
   const cancel=()=>end()
   const timeout=setTimeout(cancel,timeoutMs)
   w.child.once("close",cancel)
   signal.addEventListener("abort",cancel,{once:true})
   lines.once("line",line=>{
     try{end(JSON.parse(line))}catch{cancel()}
   })
   if(signal.aborted)return cancel()
   w.child.stdin.write(JSON.stringify(payload)+"\n")
 })
}

// No ports, no remote models, no tool access. Only the main router can bind and run a proposal.
export async function offlineProposal(text:string,prior:boolean,signal:AbortSignal){
 if(text.length>600||redactSecrets(text)!==text)return null
 const response=await ask({text,prior},27000,signal) as {actions?:unknown[]}|null
 if(!response||!Array.isArray(response.actions)||!response.actions.length||response.actions.some(a=>!["openApp","locate","listControls","calculate","memoryUsage","workspaceAdvice","resolution","volumeLevel","activeWindow","clickControl","typeText","scrollView"].includes((a as {op?:string})?.op||"")))return null
 return {actions:response.actions}
}

// Offline bounded generation fallback used only when eligible free remote models are
// rate limited. Same local model, no network, no tools and sanitized objective text.
export async function offlineGenerate(opts:{system:string;user:string;maxTokens?:number;signal:AbortSignal}):Promise<string>{
 const safe=redactSecrets(opts.user)
 if(safe!==opts.user||/([a-z]:\\|\\\\|https?:|password|passcode|api[_ -]?key|secret|@)/i.test(safe)||safe.length>1200)return ""
 const response=await ask({mode:"generate",system:opts.system,user:safe,maxTokens:Math.max(120,Math.min(520,opts.maxTokens??340))},115000,opts.signal) as {text?:string}|null
 const text=typeof response?.text==="string"?response.text.trim():""
 return text.length>1?text:""
}

// One bounded local turn for the iterative computer-use loop when free remote
// models are rate limited or unavailable. Uses the same local model worker and
// privacy filters; the loop still validates and executes every line through
// the existing Synapse safety gate and closed-loop executor.
export async function offlineLoopTurn(opts:{system:string;user:string;signal:AbortSignal}):Promise<string>{
 const safe=redactSecrets(opts.user)
 if(safe!==opts.user||/([a-z]:\\|\\\\|https?:|password|passcode|api[_ -]?key|secret|@)/i.test(safe)||safe.length>1150)return ""
 const response=await ask({mode:"generate",system:opts.system,user:safe,maxTokens:100},80000,opts.signal) as {text?:string}|null
 const text=typeof response?.text==="string"?response.text.trim():""
 return text.length>1?text:""
}
