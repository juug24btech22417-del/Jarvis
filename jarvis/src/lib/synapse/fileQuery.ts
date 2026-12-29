import fs from "node:fs/promises"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {spawn} from "node:child_process"
import {setTimeout as wait} from "node:timers/promises"
import {getDesktopContext} from "../computer/desktop"
import {resolveFolder} from "./folderNavigation"
import {getWinHelper} from "./winHelper"

export const kinds:Record<string,string[]>={pdf:["pdf"],image:["png","jpg","jpeg","webp"],photo:["jpg","jpeg","png"],text:["txt"],png:["png"],jpg:["jpg"],txt:["txt"]}
type Query={folder:string;kind?:string;period?:string;rank?:string;open?:boolean}
export interface FileObjectiveInput {
 action:"count"|"list"|"group"|"rank"|"find"|"read"|"open"
 folder:string
 kinds:string[]
 periods:string[]
 period?:string
 rankBy?:"time"|"size"|"name"
 order?:"asc"|"desc"
 ordinal?:number
 groupBy?:"type"|"kind"
 open?:boolean
}
const ORD:Record<string,number>={first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8,ninth:9,tenth:10}
export function fileIntent(s:string):Query|FileObjectiveInput|undefined{
 const summary=s.match(/^(?:analy[sz]e|inspect|summari[sz]e|describe|what(?:'s| is) in|show (?:me )?the contents of) (?:the |my )?(.+)$/)
 if(summary&&!/\b(screen|workspace|memory|ram|error|video|code|website|page|system|processes|performance|document|app|settings)\b/.test(summary[1])&&
   /\b(folder|directory|files|desktop|downloads|documents|pictures|videos|music)\b/.test(summary[1]))
   return {folder:/^(?:(?:this|current|these|visible) )?(?:folder|directory|files)$/.test(summary[1])?"":summary[1].replace(/^files in (?:the |my )?/,"")}
 const low=s.toLowerCase().replace(/\s+/g," ")
 // Typing into an open app document and opening an app to act are UI tasks,
 // not filesystem queries.
 if(/^(?:open|launch|start|focus)\s+[a-z][a-z0-9 ._-]{1,40}\s+(?:and|then)\s+(?:type|enter|write|click|press|select|choose|go|draw|play|scroll)\b/.test(low))return
 if(/^(?:type|enter|write)\b/.test(low)&&/\b(?:into|in)\b/.test(low)&&/\b(?:document|notepad|word|window|field|box|app)\b/.test(low))return
 // Creation, editing, playback, diagnosis and research are not filesystem queries.
 if(/\b(?:create|write|draft|make|generate|draw|sketch|illustrate|play|pause|research\w*|install|delete|remove|move|organize|upload|share|send|run|execute|debug|fix)\b/.test(low))return
 const folder=/\bdownloads?\b|\bdownloaded\b/.test(low)?"downloads"
   :/\bmy documents\b|\bdocuments folder\b|\bin documents\b/.test(low)?"documents"
   :/\bdesktop\b/.test(low)?"desktop"
   :/\bpictures folder\b|\bin my pictures\b|\bphotos folder\b/.test(low)?"pictures"
   :/\bvideos folder\b|\bin my videos\b/.test(low)?"videos"
   :/\bmusic folder\b|\bin my music\b/.test(low)?"music"
   :/\b(?:this|current) folder\b|\bin (?:this|the current) (?:folder|directory)\b/.test(low)?""
   :""
 const fileContext=/\b(?:pdfs?|images?|photos?|pictures?|files?|documents?|folders?|director(?:y|ies)|spreadsheets?|archives?|downloads?|downloaded)\b/.test(low)
   ||/\b(?:videos?|movies?)\b/.test(low)&&/\b(?:largest|biggest|smallest|size|files?|folders?|downloads?|downloaded)\b/.test(low)
 if(!fileContext)return
 const hasQueryVerb=/\b(?:how many|count|number of|group|sort|rank|largest|biggest|smallest|newest|oldest|latest|most recently|recently|files?|show|list|open|find|tell|what)\b/.test(low)
 if(!hasQueryVerb)return
 const kindList:string[]=[]
 const addKind=(re:RegExp,k:string)=>{if(re.test(low))kindList.push(k)}
 addKind(/\bpdfs?\b/,"pdf");addKind(/\b(?:images?|photos?|pictures?)\b/,"image");addKind(/\b(?:videos?|movies?)\b/,"video")
 addKind(/\b(?:audio|songs?|music files?)\b/,"audio");addKind(/\bspreadsheets?\b/,"spreadsheet");addKind(/\b(?:archives?|zip files?)\b/,"archive")
 if(/\b(?:documents?|docs?)\b/.test(low)&&!/\b(?:documents?|docs?) folder\b|\bmy documents\b/.test(low))addKind(/\b(?:documents?|docs?)\b/,"document")
 const kindsOut:string[]=[...new Set(kindList.length?kindList:["all"])]
 const periods=[...new Set((low.match(/\b(?:today|yesterday|this week|last week|this month|last month|this year|last year)\b/g)||[]))]
 const groupBy=/\bgroup\b.*\b(?:by\s+)?(?:file\s+)?type\b|\bgroup\b.*\bby\s+kind\b|\bgroup\b/.test(low)?"type" as const:undefined
 const count=/\b(?:how many|count|number of)\b/.test(low)
 const largest=/\b(?:largest|biggest|smallest)\b/.test(low)
 const newest=/\b(?:newest|oldest|latest|most recent(?:ly)?|recently|last modified)\b/.test(low)
 const wantsOpen=/\bopen\b/.test(low)
 const wantsRead=/\b(?:tell me what (?:it|the file|this|that) is about|what (?:it|the file|this|that) is about|summari[sz]e|read (?:it|the file)|explain what (?:it|the file) is about)\b/.test(low)
 let ordinal=1
 const ordWord=low.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/)?.[1]
 if(ordWord)ordinal=ORD[ordWord]
 const ordNum=low.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/)?.[1]
 if(ordNum)ordinal=Number(ordNum)
 else if(/\bsecond most\b/.test(low))ordinal=2
 let action:FileObjectiveInput["action"]="list"
 if(count)action="count"
 else if(groupBy)action="group"
 else if(wantsRead)action="read"
 else if(wantsOpen&&/^(?:open|view)\b/.test(low))action="open"
 else if(largest)action="rank"
 else if(newest)action="find"
 else if(/\b(?:show|list|find|tell)\b/.test(low))action="list"
 const rankBy:FileObjectiveInput["rankBy"]|undefined=largest?"size":newest?"time":undefined
 const order:FileObjectiveInput["order"]|undefined=rankBy?(/\b(?:smallest|oldest)\b/.test(low)?"asc":"desc"):undefined
 if(!folder&&!fileContext)return
 return {action,folder,kinds:kindsOut,periods,period:periods[0],rankBy,order,ordinal,groupBy,open:wantsOpen}
}
export function legacyFileIntent(s:string):Query|undefined{
 const action=s.match(/^(open|find|show|locate|view) (.+)$/)
 if(!action)return
 const terms=action[2].split(" ")
 const kind=terms.find(t=>Object.hasOwn(kinds,t.replace(/s$/,"")))?.replace(/s$/,"")
 if(!kind)return
 const period=s.match(/\b((?:last|this|previous) (?:month|week)|yesterday|today)\b/)?.[1]
 const rank=s.replace(period||"","").match(/\b(oldest|first|largest|biggest|smallest|latest|last|newest|most recent)\b/)?.[1]
 const withoutTime=action[2].replace(period||"","").replace(/\b(?:in|during) (?:the )?(?:(?:latest|last|first|oldest|recent|at|on|in) )*(?=\s|$)/g," ").trim()
 const source=withoutTime.match(/\b(?:from|in|under) (?:my |the )?(.+)$/)?.[1]
 const rest=withoutTime.replace(source?" "+source:"","").replace(new RegExp("\\b"+kind+"s?\\b"),"")
   .replace(/\b(?:a|an|the|file|files|that|which|i|have|my|downloaded|saved|in|at|from|under|on|of|during|most|recent|recently|last|latest|newest|oldest|first|largest|biggest|smallest)\b/g,"").trim()
 if(rest)return
 return {kind,period,rank:rank||(/\brecently\b/.test(s)?"latest":undefined),folder:source||(/\bdownloaded\b/.test(s)?"downloads":""),open:/^(open|view)$/.test(action[1])}
}

function bounds(period?:string){
 const now=new Date(), y=now.getFullYear(),m=now.getMonth(),d=now.getDate()
 if(!period)return [0,Infinity]
 const prev=/last|previous|yesterday/.test(period)?1:0
 if(period.endsWith("month"))return [+new Date(y,m-prev,1),+new Date(y,m+1-prev,1)]
 const week=period.endsWith("week"),n=week?7:1
 const start=d-prev*n-(week?(now.getDay()+6)%7:0)
 return [+new Date(y,m,start),+new Date(y,m,start+n)]
}
export async function queryFiles(q:Query,hwnd:number|undefined,signal:AbortSignal){
 if(!q.folder&&!hwnd){
   const state=await getWinHelper().request<{handles:number[];foreground:number}>("folder_state",{},3000,signal)
   hwnd=state.handles.includes(state.foreground)?state.foreground:state.handles.length===1?state.handles[0]:undefined
 }
 const {location,label}=await resolveFolder(q.folder,hwnd,signal)
 const entries=await fs.readdir(location,{withFileTypes:true})
 if(entries.length>3000)throw Error("Choose a smaller folder with at most 3,000 entries.")
 const files=entries.filter(e=>e.isFile()&&!/^(?:\.|~|desktop\.ini$)|credentials|password|secret|token|\.(?:key|pem)$/i.test(e.name))
 const ext=(s:string)=>path.extname(s).slice(1).toLowerCase()
 const groups=new Map<string,number>()
 for(const e of files){
   const k=ext(e.name)||"no extension"
   groups.set(k,(groups.get(k)||0)+1)
 }
 if(!q.kind){
   const types=[...groups].sort((a,b)=>b[1]-a[1]).slice(0,6).map(([k,n])=>n+" "+k).join(", ")
   return label+" · "+entries.filter(e=>e.isDirectory()).length+" folder"+(entries.filter(e=>e.isDirectory()).length===1?"":"s")+", "+files.length+" file"+(files.length===1?"":"s")+(types?" ("+types+")":"")+". Top-level metadata only. Hidden-name and sensitive-name files excluded."
 }
 const [start,end]=bounds(q.period)
 const matches=files.filter(e=>kinds[q.kind!].includes(ext(e.name)))
 const rows:{name:string;size:number;time:number}[]=[]
 for(let i=0;i<matches.length;i+=24){
   signal.throwIfAborted()
   await Promise.all(matches.slice(i,i+24).map(async e=>{
     const stat=await fs.lstat(path.join(location,e.name))
     if(stat.isFile()&&stat.birthtimeMs>=start&&stat.birthtimeMs<end)rows.push({name:e.name,size:stat.size,time:stat.birthtimeMs})
   }))
 }
 const scope=label+(q.period?" · "+q.period:"")+" · local creation date, not browser history"
 if(!rows.length)throw Error("No matching "+q.kind+" files in "+scope+". Try another date or folder.")
 const score=(row:typeof rows[number])=>/largest|biggest|smallest/.test(q.rank||"")?row.size:row.time
 rows.sort((a,b)=>(score(b)-score(a))*(/oldest|first|smallest/.test(q.rank||"")?-1:1))
 const item=rows[0]
 if(rows.length>1&&(!q.rank||score(rows[1])===score(item)))throw Error("Found "+rows.length+" matches in "+scope+". Specify a date, size or folder to narrow it down.")
 const result=item.name+" · "+new Date(item.time).toLocaleDateString()+" · "+scope
 if(!q.open)return result
 const file=path.join(location,item.name)
 const st=await fs.lstat(file)
 if(!st.isFile()||st.birthtimeMs!==item.time||st.size!==item.size||(await fs.realpath(file)).toLowerCase()!==file.toLowerCase())throw Error("The file changed. Please retry.")
 const edge=path.join(process.env["ProgramFiles(x86)"]||"C:\\Program Files (x86)","Microsoft","Edge","Application","msedge.exe")
 signal.throwIfAborted()
 const child=spawn(edge,[pathToFileURL(file).href],{stdio:"ignore"})
 await new Promise<void>((ok,fail)=>{child.once("error",fail);child.once("spawn",ok)})
 child.unref()
 let background=false
 for(let i=0;i<42;i++){
   await wait(150,undefined,{signal})
   const ctx=await getDesktopContext()
   const edgeWindow=ctx?.windows.find(w=>/^msedge(?:\.exe)?$/i.test(w.process)&&(w.title===item.name||w.title.startsWith(item.name+" - ")))
   if(edgeWindow&&edgeWindow.hwnd===ctx?.foregroundHwnd)return "Edge shows "+result
   background=!!edgeWindow
 }
 if(background)throw Error("Edge shows "+result+" in the background. Select Edge on the taskbar.")
 throw Error("Sent "+result+" to Edge. I couldn't verify the active document. Check the new tab.")
}
