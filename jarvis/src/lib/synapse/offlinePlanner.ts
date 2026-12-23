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

// No ports, no remote models, no tool access. Only the main router can bind and run a proposal.
export async function offlineProposal(text:string,prior:boolean,signal:AbortSignal){
 if(process.platform!=="win32"||text.length>600||redactSecrets(text)!==text||
    ![script,python,weights].every(p=>fs.existsSync(p)))return null
 signal.throwIfAborted()
 if(!runtime.jarvisOfflinePlanner && os.freemem()<6.25*1024**3)return null
 const w=worker()
 if(w.busy)return null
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
   const timeout=setTimeout(cancel,27000)
   w.child.once("close",cancel)
   signal.addEventListener("abort",cancel,{once:true})
   lines.once("line",line=>{
     try{
       const actions=JSON.parse(line).actions
       if(!Array.isArray(actions)||!actions.length||actions.some(a=>!["openApp","locate","listControls","calculate","memoryUsage","workspaceAdvice","resolution","volumeLevel","activeWindow","clickControl","typeText","scrollView"].includes(a?.op)))return end({actions:[]})
       end({actions})
     }catch{cancel()}
   })
   if(signal.aborted)return cancel()
   w.child.stdin.write(JSON.stringify({text,prior})+"\n")
 })
}
