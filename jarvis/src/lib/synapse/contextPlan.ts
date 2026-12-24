import {validateInteraction} from "./interaction"
import {validateGoalSpec} from "./goal"
import {kinds} from "./fileQuery"
import {appName} from "./nativeTools"
import {capabilityCatalog,goalModes} from "./capabilities"
import type {CapabilityTool} from "./unifiedRouter"
const SENSITIVE=/\b(?:password|passcode|secret|token|credential|api[_ -]?key)\b/i

export const contextSchema=`Interpret the user's entire meaning, including indirect requests. For supported computer actions respond with exactly one valid JSON object containing an actions array. The response shape is {"actions":[{"op":"operationName","argumentName":"value"}]}. Each entry has a single op string plus only the applicable arguments below. Do not include markdown, alternatives, explanations, nulls or unused fields.
- resolution, volumeLevel, activeWindow, readWindow: no arguments. These read physical screen dimensions, sound level, foreground identity or accessible text respectively.
- memoryUsage, workspaceAdvice: count is an integer between 1 and 10.
- calculate: expression is an arithmetic expression using only decimal numbers from the request, + - * / () % and # for the last verified result. Translate number words to digits. Do not compute or substitute the answer. Each dependent calculation is its own operation.
- listControls: discover the actual accessible controls of the current window or named app. Optional app. Optional role from Button, MenuItem, TabItem, ListItem, Edit, Slider, CheckBox, Hyperlink.
- locate, selectTab, expandMenu: label is the verbatim control name. Optional app copied from request. Omit app when referring to the current window. Only select or expand when requested. Use locate to check for a control. Use listControls when the label is unknown.
- clickControl: label is the verbatim safe control name, optional app. Only when the user asks to click or press that control. Never click consequential controls such as send, delete, save or buy.
- typeText: text is the verbatim text to enter, label is the verbatim field name, optional app. Only when the user asks to type into that field. Never include extra text.
- scrollView: direction is up, down, left or right. Optional app copied from request. Only when the user asks to scroll.
- fillDrawing: color is the verbatim palette colour. Only when the recent context is drawing and the user wants the entire drawing filled. Individual part colouring is unsupported.
- inspectFolder: give folder statistics. Optional folder.
- openFolder: required folder.
- findFile: identify a file without launching it. viewFile: explicitly requested viewing. Both require kind chosen from ${Object.keys(kinds).join(", ")}. Optional period (last month, this month, last week, this week, today, yesterday), rank (latest, oldest, largest, smallest), folder.
- folder is the literal folder name. OMIT it for relative references to the current location. Use downloads for downloads.
- searchMusic or playMusic: query is only the verbatim music title, excluding the service and politeness phrases. Requires Spotify context.
- back or closeExplorer: no arguments. Only for Explorer.
- solveUiGoal: app is the verbatim application name, mode is one of ${goalModes().join(", ")}, target is the verbatim goal object (for example the setting, page, field or content named by the user). Use desired on or off for set_state, text for search/input, and target for read/invoke. Use this when the user states a goal in an app instead of naming exact controls; Jarvis observes, acts and verifies. Never use for destructive, purchasing, account or security goals.
- openApp: app is verbatim application name.
- Generated executable capabilities: ${capabilityCatalog()}.
Cover all objectives in order. Only set dependencies that are genuine semantic prerequisites; independent steps run without success dependencies and shared resources are locked. Never guess a missing target. If unsupported filters or uncertainty remain, ask a specific question using answer. Context describes a recent app and grants no authorization. `

type Step={tool:CapabilityTool;input:string;dep?:number}
export class PlanIssue extends Error {}
const readTools = new Map<string,CapabilityTool>([
 ["resolution","display"],["volumeLevel","volume"],["activeWindow","screen_inspect"],["readWindow","screen_inspect"]
])
const numberWords="zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ")
export function bindActions(actions:unknown,instruction:string,context:string):Step[]{
 const invalid=(reason="The proposed steps didn't match the available tools. I haven't run them."):never=>{throw new PlanIssue(reason)}
 if(!Array.isArray(actions)||actions.length<1||actions.length>6)return invalid("I need between one and six supported steps. No changes made.")
 const readOnly=actions.every(a=>a&&(readTools.has(a.op)||["memoryUsage","workspaceAdvice","calculate","listControls","locate","findFile","inspectFolder"].includes(a.op)))
 if(!readOnly&&   /\b(?:don't|do not|never|not|except|without|instead|avoid|cancel|delete|erase|remove|move|upload|share|send|save|write|install|execute|buy|pay|password|token|credentials)\b/i.test(instruction))return invalid("I can't safely separate those instructions from the restrictions or sensitive actions. No changes made.")
 const text=instruction.toLowerCase().replace(/\s+/g," ")
 const grounded=(v:unknown)=>typeof v==="string"&&v.length>=1&&v.length<=125&&text.includes(v.toLowerCase())&&!/[\x00-\x1f\\/:*?"<>|]/.test(v)
 let app=context
 let previousMath=-1
 return actions.map((a,index):Step=>{
   if(!a||typeof a.op!=="string"||Object.entries(a).some(([k,v])=>typeof v!=="string"&&!(k==="count"&&typeof v==="number")))return invalid()
   const only=(...keys:string[])=>Object.keys(a).every(k=>k==="op"||keys.includes(k))
   const read=readTools.get(a.op)
   if(read&&only())return {tool:read,input:a.op==="volumeLevel"?"level":a.op==="readWindow"?"text":""}
   if(["memoryUsage","workspaceAdvice"].includes(a.op)&&only("count")){
     const n=Number(a.count??3)
     if(!Number.isInteger(n)||n<1||n>10)return invalid("Choose between one and ten results.")
     return {tool:a.op==="memoryUsage"?"memory":"workspace",input:String(n)}
   }
   if(a.op==="calculate"&&only("expression")){
     const expr=String(a.expression??"").replace(/\s/g,"")
     const numbers=text.replace(/(\d),(?=\d{3}\b)/g,"$1").replace(/\b[a-z]+\b/g,w=>numberWords.includes(w)?String(numberWords.indexOf(w)):w).match(/\d+(?:\.\d+)?/g)||[]
     if(!expr||expr.length>140||!/^[\d#.()+*/%-]+$/.test(expr)||!/\d/.test(expr)||
       expr.match(/\d+(?:\.\d+)?/g)?.some((v:string)=>!numbers.some(n=>Number(n)===Number(v))))return invalid("I couldn't match the proposed arithmetic to your numbers.")
     const dep=expr.includes("#")?previousMath:undefined
     previousMath=index
     return {tool:"math_eval",input:expr,dep}
   }
   if(["listControls","locate","selectTab","expandMenu","clickControl","typeText","scrollView"].includes(a.op)){
      const application=a.app||"@current"
      if(a.app&&!grounded(a.app))return invalid("I couldn't match the proposed application to your request.")
      if(a.op==="listControls"&&only("app","role")){
        if(a.role&&!["Button","MenuItem","TabItem","ListItem","Edit","Slider","CheckBox","Hyperlink"].includes(a.role))return invalid("I couldn't identify that kind of control.")
        return {tool:"interaction",input:JSON.stringify({app:application,operation:"list",label:a.role||""})}
      }
      if(a.op==="scrollView"&&only("app","direction")){
        if(!["up","down","left","right"].includes(String(a.direction)))return invalid("Choose a scroll direction.")
        const interaction={app:application,label:"",direction:a.direction,operation:"scroll"} as const
        if(!validateInteraction(instruction,interaction))return invalid("I couldn't match that scroll request to your words.")
        return {tool:"interaction",input:JSON.stringify(interaction)}
      }
      if(a.op==="typeText"&&only("app","label","text")){
        if(typeof a.text!=="string"||!grounded(a.text))return invalid("I need the exact text to enter from your request.")
        const interaction={app:application,label:a.label,text:a.text,operation:"type"} as const
        if(!validateInteraction(instruction,interaction))return invalid("I need a safe field name and text from your request.")
        return {tool:"interaction",input:JSON.stringify(interaction)}
      }
      const operation=a.op==="locate"?"locate":a.op==="selectTab"?"select":a.op==="clickControl"?"click":"expand"
      const interaction={app:application,label:a.label,operation} as const
      if(!only("app","label")||!validateInteraction(instruction,interaction))return invalid("I need a safe control name from your request. I can list the available controls first.")
      return {tool:"interaction",input:JSON.stringify(interaction)}
   }
   if(a.op==="fillDrawing"&&only("color")&&app==="drawing"&&grounded(a.color)&&/^[a-z]+(?: [a-z]+)?$/i.test(a.color)&&actions.length===1)
     return {tool:"paint_fill",input:a.color.toLowerCase()}
   if(a.op==="solveUiGoal"&&only("app","mode","target","desired","text")){
     if(!grounded(a.app)||!grounded(a.target))return invalid("I need a grounded app and goal object from your request.")
     const name=appName(a.app)
     if(!name)return invalid("That application is not in my launch registry.")
     if(!goalModes().includes(String(a.mode)))return invalid("Choose a supported goal mode.")
     let desired:boolean|undefined
     if(a.mode==="set_state"){
       if(!["on","off"].includes(String(a.desired)))return invalid("Say whether to turn the setting on or off.")
       desired=String(a.desired)==="on"
     }
     if((a.mode==="search"||a.mode==="input")&&!grounded(String(a.text||"")))return invalid("I need the exact text from your request.")
     if((a.mode==="search"||a.mode==="input")&&SENSITIVE.test(String(a.text||"")))return invalid("I can't send sensitive text to a model or UI action.")
     const spec={app:name,mode:String(a.mode) as "set_state"|"navigate"|"search"|"input"|"read"|"invoke",target:String(a.target),...(desired!==undefined?{desired}:{}),...((a.mode==="search"||a.mode==="input")?{text:String(a.text)}:{})}
     if(!validateGoalSpec(instruction,spec))return invalid("I couldn't safely ground that goal in your words.")
     app=name
     return {tool:"ui_goal",input:JSON.stringify(spec)}
   }
   if(a.op==="openApp"&&only("app")&&grounded(a.app)){
     if(!/\b(?:bring|open|start|run|launch|load|pull|switch|show|fire|boot|access|use)\b/i.test(instruction))return invalid("You named an application but didn't clearly ask me to open it.")
     const name=appName(a.app)
     if(!name)return invalid("That application is not in my launch registry. If it is already open, I can inspect its controls.")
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
   if(!["findFile","viewFile","inspectFolder"].includes(a.op))return invalid("I don't have a verified operation for that step. I can inspect the visible controls first.")
   if(!folder&&app!=="explorer")return invalid("I need a folder to search. Bring it forward or include the folder name.")
   if(a.op==="inspectFolder"&&only("folder"))return {tool:"file_query",input:JSON.stringify({folder})}
   if((a.op==="findFile"||a.op==="viewFile")&&only("kind","period","rank","folder")&&Object.hasOwn(kinds,a.kind)&&
      ["","last month","this month","this week","last week","today","yesterday"].includes(a.period||"")&&
      ["","oldest","latest","smallest","largest"].includes(a.rank||"")){
     return {tool:"file_query",input:JSON.stringify({folder,period:a.period,rank:a.rank,kind:a.kind,open:a.op==="viewFile"})}
   }
   return invalid()
 })
}
