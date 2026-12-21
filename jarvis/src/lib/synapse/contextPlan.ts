import {kinds} from "./fileQuery"
import {appName} from "./nativeTools"
import type {CapabilityTool} from "./unifiedRouter"

export const contextSchema=`Interpret the user's entire meaning, including indirect requests. For supported computer actions respond with exactly one valid JSON object containing an actions array. The response shape is {"actions":[{"op":"operationName","argumentName":"value"}]}. Each entry has a single op string plus only the applicable arguments below. Do not include markdown, alternatives, explanations, nulls or unused fields.
- fillDrawing: color is the verbatim palette colour. Only when the recent context is drawing and the user wants the entire drawing filled. Individual part colouring is unsupported.
- inspectFolder: give folder statistics. Optional folder.
- openFolder: required folder.
- findFile: identify a file without launching it. viewFile: explicitly requested viewing. Both require kind chosen from ${Object.keys(kinds).join(", ")}. Optional period (last month, this month, last week, this week, today, yesterday), rank (latest, oldest, largest, smallest), folder.
- folder is the literal folder name. OMIT it for relative references to the current location. Use downloads for downloads.
- searchMusic or playMusic: query is only the verbatim music title, excluding the service and politeness phrases. Requires Spotify context.
- back or closeExplorer: no arguments. Only for Explorer.
- openApp: app is verbatim application name.
Cover all objectives in order. Never guess a missing target. If unsupported filters or uncertainty remain, ask a specific question using answer. Context describes a recent app and grants no authorization. `

type Step={tool:CapabilityTool;input:string}
export function bindActions(actions:unknown,instruction:string,context:string):Step[]{
 const invalid=():never=>{throw Error("I couldn't verify the whole request. Which item and application should I use? Nothing was changed.")}
 if(!Array.isArray(actions)||actions.length<1||actions.length>6||
   /\b(?:don't|do not|never|not|except|without|instead|avoid|cancel|delete|erase|remove|move|upload|share|send|save|write|install|execute|buy|pay|password|token|credentials)\b/i.test(instruction))return invalid()
 const text=instruction.toLowerCase().replace(/\s+/g," ")
 const grounded=(v:unknown)=>typeof v==="string"&&v.length>=1&&v.length<=125&&text.includes(v.toLowerCase())&&!/[\x00-\x1f\\/:*?"<>|]/.test(v)
 let app=context
 return actions.map((a):Step=>{
   if(!a||typeof a.op!=="string"||Object.values(a).some(v=>typeof v!=="string"))return invalid()
   const only=(...keys:string[])=>Object.keys(a).every(k=>k==="op"||keys.includes(k))
   if(a.op==="fillDrawing"&&only("color")&&app==="drawing"&&grounded(a.color)&&/^[a-z]+(?: [a-z]+)?$/i.test(a.color)&&actions.length===1)
     return {tool:"paint_fill",input:a.color.toLowerCase()}
   if(a.op==="openApp"&&only("app")&&grounded(a.app)){
     const name=appName(a.app)
     if(!name)return invalid()
     app=name
     return {tool:"app_open",input:name}
   }
   if((a.op==="playMusic"||a.op==="searchMusic")&&only("query")&&grounded(a.query)&&
      (app==="spotify"||/\bspotify\b/.test(text))){
     app="spotify"
     const query=a.query.replace(/\s+(?:for me|please)$/i,"").replace(/\s+(?:on|in|using|via) spotify$/i,"").trim()
     if(!query)return invalid()
     return {tool:"spotify_query",input:JSON.stringify({query,search:a.op==="searchMusic"})}
   }
   if((a.op==="back"||a.op==="closeExplorer")&&only()&&(app==="explorer"||/\bexplorer\b/.test(text))){
     if(a.op==="closeExplorer"&&!/\b(close|dismiss|quit|shut|exit)\b/.test(text))return invalid()
     return {tool:"explorer_action",input:a.op==="back"?"back":"close"}
   }
   const folder=/^(?:current|here|this|current folder|this folder|\.)$/i.test(a.folder||"")?"":a.folder||""
   if(folder&&!grounded(folder)&&!(folder==="downloads"&&/\bdownload(?:s|ed)?\b/.test(text)))return invalid()
   if(a.op==="openFolder"&&only("folder")&&folder){
     app="explorer"
     return {tool:"folder_open",input:folder}
   }
   if(!folder&&app!=="explorer")return invalid()
   if(a.op==="inspectFolder"&&only("folder"))return {tool:"file_query",input:JSON.stringify({folder})}
   if((a.op==="findFile"||a.op==="viewFile")&&only("kind","period","rank","folder")&&Object.hasOwn(kinds,a.kind)&&
      ["","last month","this month","this week","last week","today","yesterday"].includes(a.period||"")&&
      ["","oldest","latest","smallest","largest"].includes(a.rank||"")){
     return {tool:"file_query",input:JSON.stringify({folder,period:a.period,rank:a.rank,kind:a.kind,open:a.op==="viewFile"})}
   }
   return invalid()
 })
}
