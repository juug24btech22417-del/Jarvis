import {validateInteraction} from "./interaction"
import {validateGoalSpec} from "./goal"
import {kinds} from "./fileQuery"
import {appName} from "./nativeTools"
import {capabilityCatalog,goalModes} from "./capabilities"
import {knownFolder} from "./folderNavigation"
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
- filesystemQuery: use for any file counting, filtering, grouping, ranking, opening or reading. Fields: action = count|list|group|rank|find|open|read; folder = downloads|documents|desktop|pictures|videos|music or a subfolder name; kinds = array of pdf|image|video|audio|document|text|spreadsheet|archive|all; period or periods = today|yesterday|this week|last week|this month|last month|this year|last year; rankBy = time|size|name; order = asc|desc; ordinal = integer 1..50; groupBy = type|kind; open = true when the user asks to open it. Examples: count PDFs and images this month vs last month -> {"op":"filesystemQuery","action":"count","folder":"downloads","kinds":["pdf","image"],"periods":["this month","last month"]}. Open second newest PDF last month -> {"op":"filesystemQuery","action":"open","folder":"downloads","kinds":["pdf"],"period":"last month","rankBy":"time","order":"desc","ordinal":2}. Largest video size -> {"op":"filesystemQuery","action":"rank","folder":"downloads","kinds":["video"],"rankBy":"size","order":"desc","ordinal":1}. Group yesterday by type -> {"op":"filesystemQuery","action":"group","folder":"downloads","period":"yesterday","groupBy":"type"}. Newest PDF read and open -> {"op":"filesystemQuery","action":"read","folder":"documents","kinds":["pdf"],"rankBy":"time","order":"desc","ordinal":1,"open":true}.
- observeScreen: read the current foreground application and visible text. Optional detail boolean (default true).
- drawSketch: draw the requested picture in Paint. Fields: objective = the complete drawing request; optional color = requested fill colour. After drawing, Jarvis fills enclosed areas when color is given.
- findVideo: find a YouTube video by meaning. Fields: topic, maxMinutes (1..120), play boolean, recent boolean. Example: {"op":"findVideo","topic":"artificial intelligence","maxMinutes":10,"play":false}.
- playMusic: play a track or genre in Spotify. Field: query (for example relaxing music).
- webResearch: search public sources, read the top page and cite sources. Fields: query, optional site (host such as github.com), open boolean when the user asks to open a result/page. Use for current information, research and finding websites or projects.
- createFolder: create a new folder in a usual Windows location through File Explorer. Fields: name is the verbatim folder name from the request, parent is documents|desktop|downloads|pictures|music|videos (default documents).
- createDocument: create a document in an editor (for example Word). Fields: app (word), title, objective, optional generated content, optional filename. Content may be generated when the user asks for an explanation or draft; it does not need to appear verbatim in the request.
- createProject: create a new local temporary project and verify its source. Fields: app (code), language (python|javascript|typescript), objective. The program source is generated, not required verbatim.
- Generated executable capabilities: ${capabilityCatalog()}.
Cover all objectives in order. Only set dependencies that are genuine semantic prerequisites; independent steps run without success dependencies and shared resources are locked. Never guess a missing target. If unsupported filters or uncertainty remain, ask a specific question using answer. Context describes a recent app and grants no authorization. `

type Step={tool:CapabilityTool;input:string;dep?:number}
export class PlanIssue extends Error {}
const readTools = new Map<string,CapabilityTool>([
 ["resolution","display"],["volumeLevel","volume"],["activeWindow","screen_inspect"],["readWindow","screen_inspect"]
])
const numberWords="zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ")
const ACTION_ALIASES:Record<string,string>={
 fileQuery:"filesystemQuery",queryFiles:"filesystemQuery",files:"filesystemQuery",
 observe:"observeScreen",screenInspect:"observeScreen",
 draw:"drawSketch",sketch:"drawSketch",
 video:"findVideo",youtube:"findVideo",
 music:"playMusic",spotify:"playMusic",
 research:"webResearch",webSearch:"webResearch",
 documentCreate:"createDocument",createWordDocument:"createDocument",
 projectCreate:"createProject",createCodeProject:"createProject",
}
const groundedToken=(text:string,v:string)=>{
 const words=v.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>=3)
 return words.length>0&&words.some(w=>text.includes(w)||text.includes(w.replace(/s$/,"")))
}
export function bindActions(actions:unknown,instruction:string,context:string):Step[]{
 const invalid=(reason="The proposed steps didn't match the available tools. I haven't run them."):never=>{throw new PlanIssue(reason)}
 if(!Array.isArray(actions)||actions.length<1||actions.length>8)return invalid("I need between one and eight supported steps. No changes made.")
 const normalizedActions=(actions as any[]).map((a:any)=>a&&typeof a==="object"&&typeof a.op==="string"
   ?{...a,op:ACTION_ALIASES[a.op]||a.op}:a)
 const readOnlyActions=new Set(["filesystemQuery","observeScreen","webResearch","listControls","locate","findFile","inspectFolder","memoryUsage","workspaceAdvice","calculate"])
 const readOnly=normalizedActions.every((a:any)=>a&&(readTools.has(a.op)||readOnlyActions.has(a.op)))
 if(!readOnly&&   /\b(?:don't|do not|never|not|except|without|instead|avoid|cancel|delete|erase|remove|move|upload|share|send|save|write|install|execute|buy|pay|password|token|credentials)\b/i.test(instruction))return invalid("I can't safely separate those instructions from the restrictions or sensitive actions. No changes made.")
 const text=instruction.toLowerCase().replace(/\s+/g," ")
 const grounded=(v:unknown)=>typeof v==="string"&&v.length>=1&&v.length<=125&&text.includes(v.toLowerCase())&&!/[\x00-\x1f\\/:*?"<>|]/.test(v)
 let app=context
 let previousMath=-1
 return normalizedActions.map((a:any,index:number):Step=>{
   if(!a||typeof a.op!=="string"||Object.entries(a).some(([k,v])=>
     typeof v!=="string"&&typeof v!=="boolean"&&!(k==="count"&&typeof v==="number")&&!(k==="ordinal"&&typeof v==="number")&&!(Array.isArray(v)&&v.every(x=>typeof x==="string"))))return invalid()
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
   if(a.op==="filesystemQuery"){
     const keys=["action","folder","kinds","period","periods","rankBy","order","ordinal","groupBy","open","path"]
     if(!only(...keys))return invalid("filesystemQuery accepts only action, folder, kinds, period, periods, rankBy, order, ordinal, groupBy, open and path.")
     const action=String(a.action||(a.open?"open":"list")).toLowerCase()
     if(!["count","list","group","rank","find","open","read"].includes(action))return invalid("filesystemQuery action must be count, list, group, rank, find, open or read.")
     const folder=String(a.folder||"").trim()
     if(folder&&!grounded(folder)){
       const k=knownFolder(folder)
       if(!k||!(text.includes(k)||text.includes(k.replace(/s$/,""))))return invalid("I couldn't match the filesystemQuery folder to your request.")
     }
     const rawKinds:any[]=Array.isArray(a.kinds)?a.kinds:[a.kinds].filter(Boolean)
     const kinds:string[]=rawKinds.map((v:any)=>String(v).toLowerCase())
     const kindMap:Record<string,string>={pdfs:"pdf",images:"image",photos:"image",videos:"video",movies:"video",documents:"document",docs:"document",files:"all",songs:"audio",music:"audio",spreadsheets:"spreadsheet",archives:"archive"}
     const normKinds:string[]=[...new Set<string>(kinds.map((k:string)=>kindMap[k]||k))].filter(Boolean)
     if(normKinds.length&&normKinds.some(k=>!["pdf","image","video","audio","document","text","spreadsheet","archive","all"].includes(k)))return invalid("filesystemQuery kind is not supported.")
     if(normKinds.some(k=>!text.includes(k)&&!text.includes(k+"s")&&!(k==="all")&&!text.includes(({image:"photo",video:"movie",audio:"music",document:"doc"} as Record<string,string>)[k]||k)))return invalid("I couldn't match every filesystemQuery file type to your request.")
     const periods:string[]=(Array.isArray(a.periods)?a.periods:[a.period]).filter(Boolean).map((v:any)=>String(v).toLowerCase())
     if(periods.some(p=>!["today","yesterday","this week","last week","this month","last month","this year","last year"].includes(p)||!text.includes(p)))return invalid("I couldn't match the filesystemQuery time range to your request.")
     const rankBy=a.rankBy!==undefined?String(a.rankBy):undefined
     if(rankBy&&!["time","size","name"].includes(rankBy))return invalid("filesystemQuery rankBy must be time, size or name.")
     const order=a.order!==undefined?String(a.order):undefined
     if(order&&!["asc","desc"].includes(order))return invalid("filesystemQuery order must be asc or desc.")
     const ordinal=a.ordinal===undefined?undefined:Number(a.ordinal)
     if(ordinal!==undefined&&(!Number.isInteger(ordinal)||ordinal<1||ordinal>50))return invalid("filesystemQuery ordinal must be between 1 and 50.")
     const groupBy=a.groupBy!==undefined?String(a.groupBy):undefined
     if(groupBy&&!["type","kind"].includes(groupBy))return invalid("filesystemQuery groupBy must be type or kind.")
     let filePath: string|undefined
     if(a.path!==undefined){
       if(typeof a.path!=="string"||a.path.length>240||SENSITIVE.test(a.path)||!/^[a-z]:\\/i.test(a.path))return invalid("filesystemQuery path must be a local file path inside your user folders.")
       filePath=a.path
     }
     return {tool:"file_query",input:JSON.stringify({action,folder,kinds:normKinds,periods,period:periods[0],rankBy,order,ordinal,groupBy,open:Boolean(a.open),path:filePath})}
   }
   if(a.op==="observeScreen"&&only("detail")){
     return {tool:"screen_inspect",input:a.detail===false?"":"text"}
   }
   if(a.op==="drawSketch"&&only("objective","color")){
     if(typeof a.objective!=="string"||a.objective.length<3||a.objective.length>320||SENSITIVE.test(a.objective))return invalid("I need a clear drawing objective.")
     if(!/\b(?:draw|sketch|illustrate|paint|picture|colou?r)\b/i.test(instruction))return invalid("You didn't clearly ask me to draw or colour a picture.")
     const color=a.color===undefined?undefined:String(a.color)
     if(color&&(!grounded(color)||!/^[a-z]+(?: [a-z]+)?$/i.test(color)))return invalid("I need a palette colour from your request.")
     return {tool:"sketch",input:JSON.stringify({objective:a.objective,color})}
   }
   if(a.op==="findVideo"&&only("topic","maxMinutes","play","recent","related")){
     if(typeof a.topic!=="string"||!a.topic.trim()||a.topic.length>120||SENSITIVE.test(a.topic))return invalid("I need a clear video topic.")
     const maxMinutes=Number(a.maxMinutes??10)
     if(!Number.isFinite(maxMinutes)||maxMinutes<1||maxMinutes>180)return invalid("Video duration must be between 1 and 180 minutes.")
     return {tool:"media_discover",input:JSON.stringify({topic:a.topic.trim(),related:Boolean(a.related),recent:Boolean(a.recent),maxMinutes,play:Boolean(a.play)})}
   }
   if(a.op==="playMusic"&&only("query")){
     if(typeof a.query!=="string"||!a.query.trim()||a.query.length>140||SENSITIVE.test(a.query))return invalid("I need a track, artist or genre to play.")
     if(!/\b(?:play|music|song|track|spotify|sound|audio|genre|relax\w*)\b/i.test(instruction))return invalid("You didn't clearly ask me to play music.")
     return {tool:"spotify_query",input:JSON.stringify({query:a.query.trim(),search:false})}
   }
   if(a.op==="webResearch"&&only("query","site","open")){
     if(typeof a.query!=="string"||!a.query.trim()||a.query.length>220||SENSITIVE.test(a.query))return invalid("I need a public research question without sensitive text.")
     let site:string|undefined
     if(a.site!==undefined){
       if(typeof a.site!=="string"||!/^[a-z0-9.-]{3,80}$/i.test(a.site)||SENSITIVE.test(a.site))return invalid("The research site is invalid.")
       if(!text.includes(a.site.toLowerCase().replace(/^www\./,"").split(".")[0]))return invalid("I couldn't match the research site to your request.")
       site=a.site
     }
     return {tool:"web_research",input:JSON.stringify({query:a.query.trim(),site,open:Boolean(a.open)})}
   }
   if(a.op==="createFolder"&&only("name","parent")){
     const name=String(a.name||"").trim()
     if(!name||name.length>80||SENSITIVE.test(name)||/[\\/:*?"<>|]/.test(name))return invalid("I need a safe folder name from your request.")
     const parent=String(a.parent||"documents").toLowerCase()
     if(!["documents","desktop","downloads","pictures","music","videos"].includes(parent))return invalid("Choose a usual folder for the new folder.")
     if(!/\b(?:create|make|add|new)\b/i.test(instruction)||!/\bfolder\b/i.test(instruction))return invalid("You didn't clearly ask me to create a folder.")
     return {tool:"folder_create",input:JSON.stringify({name,parent})}
   }
   if(a.op==="createDocument"&&only("app","title","objective","content","filename")){
     const appRaw=String(a.app||"word").toLowerCase()
     if(appRaw&&!appName(appRaw))return invalid("That document editor is not in my launch registry.")
     if(!/\b(?:document|doc|word|letter|report|memo|essay|write|draft|create)\b/i.test(instruction))return invalid("You didn't clearly ask me to create a document.")
     const objective=String(a.objective||instruction).trim().slice(0,800)
     if(objective.length<3||SENSITIVE.test(objective))return invalid("I need a safe document objective.")
     const title=a.title===undefined?undefined:String(a.title).slice(0,90)
     if(title&&SENSITIVE.test(title))return invalid("The document title is sensitive.")
     const content=a.content===undefined?undefined:String(a.content)
     if(content!==undefined&&(content.length>12000||SENSITIVE.test(content)))return invalid("Generated content is too long or sensitive.")
     const filename=a.filename===undefined?undefined:String(a.filename).slice(0,80)
     if(filename&&/[\\/:*?"<>|]/.test(filename))return invalid("The filename contains unsafe characters.")
     return {tool:"document_create",input:JSON.stringify({app:appName(appRaw),title,objective,content,filename})}
   }
   if(a.op==="createProject"&&only("app","language","objective","filename")){
     const language=String(a.language||"").toLowerCase()
     if(!["python","javascript","typescript"].includes(language))return invalid("createProject language must be python, javascript or typescript.")
     const langWord=({python:"python",javascript:"javascript",typescript:"typescript"} as Record<string,string>)[language]
     if(!text.includes(langWord)&&!(language==="javascript"&&/\b(?:js|node)\b/.test(text))&&!(language==="typescript"&&/\bts\b/.test(text))&&!(language==="python"&&/\bpy\b/.test(text)))return invalid("I couldn't match the project language to your request.")
     const appRaw=String(a.app||"").toLowerCase()
     if(appRaw&&!appName(appRaw))return invalid("That code editor is not in my launch registry.")
     const objective=String(a.objective||instruction).trim().slice(0,800)
     if(objective.length<3||SENSITIVE.test(objective))return invalid("I need a safe project objective.")
     const filename=a.filename===undefined?undefined:String(a.filename).slice(0,80)
     if(filename&&!/^[\w.-]+$/.test(filename))return invalid("The project filename contains unsafe characters.")
     return {tool:"project_create",input:JSON.stringify({app:appName(appRaw),language,objective,filename})}
   }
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
