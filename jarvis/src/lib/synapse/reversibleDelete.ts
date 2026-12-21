import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import {resolveFolder} from "./folderNavigation"
import {getWinHelper} from "./winHelper"
import {isEmergencyStopped,stopEpoch} from "./cancellation"
import {evaluateActionSafety} from "./safety"
import type {SynapseAction} from "./contracts"
import {appendEntry} from "../actiontape/store"
import {getResourceLocks} from "./orchestrator"

export type Removal={file:string;stamp:string;binding:string;epoch:string;at:number;session:string}
async function identity(file:string){
 const s=await fs.lstat(file,{bigint:true})
 if(!s.isFile()||s.nlink!==1n||s.size>64000000n||(await fs.realpath(file)).toLowerCase()!==file.toLowerCase())
   throw Error("Choose a regular local file up to 64 MB. Links and folders are excluded.")
 return [s.dev,s.ino,s.birthtimeNs,s.mtimeNs,s.size].join("-")
}
function proposal(file:string,stamp:string,session:string):SynapseAction{
 const id=crypto.randomUUID()
 return {action_id:id,task_id:id,session_id:session,plan_revision:1,action_type:"file_delete",target:file,
   arguments:{stamp},dependencies:[],risk_level:"high",required_resources:["filesystem"],timeout:8000,retry_policy:{maxAttempts:1,backoffMs:0}}
}
export async function previewRemoval(input:string,session:string,hwnd:number|undefined,signal:AbortSignal){
 const staged=input.match(/ \[staged ([a-z]:\\[^\r\n]+)\]$/i)
 if(staged)input=input.slice(0,-staged[0].length)
 const request=input.match(/^(?:please |can you |could you )*(?:delete|trash|remove) (?:the |my )?(?:file )?["“]?([\p{L}\d _().-]+\.[a-z0-9]{1,9})["”]?(?: (?:from|in|on) (?:my |the )?(.+?))?[!?]?$/iu)
 if(!request||/^[. ]|[. ]$|password|credential|secret|\.env\b|\.(?:pem|key|exe|dll|sys|lnk|bat|cmd|ps1)$|\b(?:and|then|also|except|not|all)\b/i.test(request[1]))
   throw Error("Name one regular file including its extension and folder. I won’t guess which item to delete.")
 const [,name,parent]=request
 if(!parent&&!hwnd){
   const state=await getWinHelper().request<{handles:number[]}>("folder_state",{},3500,signal)
   if(state.handles.length===1)hwnd=state.handles[0]
 }
 const dir=await resolveFolder(parent||"",hwnd,signal)
 const file=path.join(dir.location,name)
 if(staged&&path.resolve(staged[1]).toLowerCase()!==file.toLowerCase())throw Error("The staged location differs. Select its parent in Explorer and name the exact file.")
 const stamp=await identity(file)
 const check=evaluateActionSafety(proposal(file,stamp,session))
 if(check.verdict!=="confirm")throw Error(check.reason)
 return {file,stamp,session,binding:check.approvalBinding,epoch:stopEpoch(),at:Date.now()}
}
export async function removeConfirmed(p:Removal,signal:AbortSignal){
 const release=await getResourceLocks().acquire(["filesystem"],crypto.randomUUID(),signal)
 try{
   const stamp=await identity(p.file)
   const decision=evaluateActionSafety(proposal(p.file,stamp,p.session),{approvedBinding:p.binding})
   if(stamp!==p.stamp||decision.verdict!=="allow")throw Error("That file changed. Request deletion again to review the new target.")
   const local=process.env.LOCALAPPDATA
   if(!local)throw Error("No local recovery folder. File kept.")
   const dir=path.join(local,"Jarvis","Recovery",crypto.randomUUID())
   await fs.mkdir(dir,{recursive:true})
   if((await fs.realpath(dir)).toLowerCase()!==dir.toLowerCase())throw Error("Recovery folder is linked. File kept.")
   const name=path.basename(p.file),backupPath=path.join(dir,name)
   signal.throwIfAborted()
   if(Date.now()-p.at>90000||isEmergencyStopped()||stopEpoch()!==p.epoch)throw Error("Confirmation expired. File kept.")
   await fs.rename(p.file,backupPath)
   try{
     if(await identity(backupPath)!==stamp)throw Error()
     const saved=await appendEntry({kind:"file_delete",label:"Deleted "+name,target:p.file,source:"orb",
       undo:{executor:"fs_restore_backup",payload:{backupPath,originalPath:p.file,stamp}}})
     if(!saved)throw Error()
   }catch{
     try{await fs.link(backupPath,p.file);await fs.unlink(backupPath)}
     catch{throw Error("Undo storage failed. Recovery copy retained at "+backupPath)}
     throw Error("Undo storage failed. The original was restored.")
   }
   return "Deleted "+name+". Use Undo to restore it."
 }finally{release()}
}
