import fs from "node:fs/promises"
import path from "node:path"
import {getWinHelper} from "./winHelper"

export const folders=["desktop","downloads","documents","pictures","music","videos"]
const norm=(s:string)=>s.trim().toLowerCase().replace(/\s+/g," ")

// Only correct a single edit of a known Windows location, never guess a private folder.
function nearby(a:string,b:string){
 if(a.length<4||Math.abs(a.length-b.length)>1)return false
 if(a.length>b.length)[a,b]=[b,a]
 let i=0
 while(i<a.length&&a[i]===b[i])i++
 if(a.length<b.length)return a.slice(i)===b.slice(i+1)
 return i<a.length&&(a.slice(i+1)===b.slice(i+1)||
   a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2)===b.slice(i+2))
}
export function knownFolder(s:string){
 const name=norm(s).replace(/ (?:files|folder|directory)$/,"")
 if(folders.includes(name))return name
 const matches=folders.filter(f=>nearby(name,f))
 return matches.length===1?matches[0]:undefined
}

const validName=(name:string)=>name.length<=128&&/^[\p{L}\p{N} _'().&-]+$/u.test(name)&&
 !/^[. ]|[. ]$|^(?:appdata|windows|system32|startup|node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)
const inside=(root:string,dir:string)=>{
 const rel=path.relative(root,dir)
 return !rel.startsWith("..")&&!path.isAbsolute(rel)
}
type Roots={roots:Record<string,string>;current?:string}
export async function resolveFolder(request:string,hwnd:number|undefined,signal:AbortSignal){
 const data=await getWinHelper().request<Roots>("folder_roots",{hwnd},4500,signal)
 signal.throwIfAborted()
 const roots=Object.entries(data.roots??{}).filter(([key,dir])=>folders.includes(key)&&typeof dir==="string"&&/^[a-z]:\\/i.test(dir))
 if(!roots.length)throw Error("Windows didn't return local folder locations. Open File Explorer and try again.")
 const query=norm(request).replace(/^["“]|["”]$/g,"")
 const explicit=query.match(/^(.+?) (?:in|on|under|inside) (?:the |my )?([\p{L}]+)$/u)
 const parent=explicit&&knownFolder(explicit[2])
 const name=parent&&explicit?explicit[1]:query
 const key=!parent&&knownFolder(name)
 const known=key&&roots.find(([k])=>k===key)
 if(known)return {location:known[1],label:known[0]}
 if(name&&!validName(name))throw Error("Use a folder name, for example “Go to Project notes on Desktop”.")
 const lookup=async(base:string,child:string)=>{
   if(!validName(child))return
   const dir=path.join(base,child)
   try{
     const st=await fs.lstat(dir)
     if(!st.isDirectory()||st.isSymbolicLink())return
     const actual=await fs.realpath(dir)
     if(actual.toLowerCase()!==dir.toLowerCase())return
     return actual
   }catch{return}
 }
 const selected=parent?roots.filter(([k])=>k===parent):roots
 const current=data.current
 const here=!parent&&current&&roots.some(([,dir])=>inside(dir,current))&&
   (await fs.realpath(current).catch(()=>"")).toLowerCase()===current.toLowerCase()?current:undefined
 if(!query){
   if(here)return {location:here,label:path.basename(here)}
   throw Error("Select a local folder in Explorer or name a folder in Desktop, Documents or Downloads.")
 }
 if(here&&norm(path.basename(here))===name)return {location:here,label:path.basename(here)}
 const candidates=[name,name.replace(/^folder (?:called |named )?| (?:folder|directory|files)$/g,"")]
 for(const child of new Set(candidates)){
   signal.throwIfAborted()
   if(here){
     const sub=await lookup(here,child)
     if(sub)return {location:sub,label:path.basename(sub)}
   }
   const results=await Promise.all(selected.map(async ([root,dir])=>({root,location:await lookup(dir,child)})))
   const matches=results.filter(row=>row.location)
   if(matches.length>1)throw Error("Which folder do you mean? I found matches in "+matches.map(m=>m.root).join(", ")+". Say the name followed by “on Desktop” or another parent folder.")
   const location=matches[0]?.location
   if(location)return {location,label:path.basename(location)}
 }
 throw Error("I couldn't find that folder "+(parent?"in "+parent:"in the current or usual Windows folders")+". Check its spelling, name its parent, or open the parent in Explorer first.")
}
