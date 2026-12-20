import type {Browser} from "playwright"

type Item={name:string;description:string;language:string;stars:number;url:string}
export type Collection={items:Item[];selected?:number;comparison?:string;at:number}
type Intent={action:"search";query:string;count:number}|{action:"open"|"compare"|"describe";index?:number}|{action:"save"}

const ordinals=["first","second","third","fourth","fifth","sixth","seventh","eighth","ninth","tenth"]
const numbers=["one","two","three","four","five","six","seven","eight","nine","ten"]
const indexOf=(s:string)=>ordinals.includes(s)?ordinals.indexOf(s):Number(s.replace(/(st|nd|rd|th)$/,""))-1

// Bind references to ordered results, never to free-form text or model URLs.
export function referenceIntent(text:string,collection?:Collection):Intent|undefined{
 const s=text.toLowerCase().trim().replace(/^(?:please |can you |could you )/,"").replace(/[.?!]+$/,"")
 const q=s.match(/^(?:find|list|search for|show(?: me)?|recommend|look up) (?:the )?(?:(\w+) )?(?:(?:interesting|popular|top|open source|open-source|useful) )*github (?:projects?|repos?|repositories)(?: (?:for|about|on|related to) ([a-z0-9+# .-]{2,64}))?$/)
 if(q&&!/\b(and|then|while|instead|also|but)\b/.test(s)){
   const count=!q[1]||/^(interesting|popular|top|useful)$/.test(q[1])?3:numbers.includes(q[1])?numbers.indexOf(q[1])+1:Number(q[1])
   if(Number.isInteger(count)&&count>0&&count<=10)return {action:"search",count,query:q[2]||""}
 }
 if(!collection)return
 const ref=s.match(/^(open|view|inspect|explain|compare (?:it|this|that|the selected (?:project|repository)) (?:with|to)) (?:the )?(?:result |project |number )?#?(\w+)(?: one| project| repository| result)?$/)
 if(ref){
   const index=indexOf(ref[2])
   if(Number.isInteger(index))return {action:ref[1].startsWith("compare")?"compare":/open|view/.test(ref[1])?"open":"describe",index}
 }
 if(/^(?:explain|describe|summarize|tell me about) (?:how )?(?:it|this|that|the (?:selected )?(?:project|repository|repo))(?: works)?$/.test(s))return {action:"describe"}
 if(/^(?:save|write|keep) (?:that|this|the|my) (?:comparison|report|summary)(?: (?:locally|somewhere(?: i can find (?:it )?later)?|for later))?$/.test(s))return {action:"save"}
}

function plain(value:unknown){
 return String(value??"").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ").replace(/\s+/g," ").trim().slice(0,360)
}
async function github(path:string,signal:AbortSignal){
 const response=await fetch("https://api.github.com/"+path,{signal,cache:"no-store",redirect:"error",headers:{Accept:"application/vnd.github+json"}})
 if(!response.ok)throw Error("GitHub returned "+response.status+". Retry later or narrow the search.")
 return response.json()
}
async function readOverview(item:Item,signal:AbortSignal){
 const doc=await github("repos/"+item.name+"/readme",signal)
 if(doc.encoding!=="base64"||!doc.content||doc.size>1000000)throw Error("No readable project overview. Open the repository to inspect it.")
 const source=Buffer.from(doc.content,"base64").toString("utf8")
   .replace(/<!--[\s\S]*?-->|<[^>]*>|!\[[^\]]*\]\([^)]*\)|\x60{3}[\s\S]*?\x60{3}/g,"")
 const lines=source.replace(/\[([^\]]+)\]\([^)]+\)/g,"$1").split(/\r?\n/)
 const sections=lines.filter(s=>/^## +/.test(s)).map(s=>plain(s.slice(3)))
 const links=source.split(/\r?\n/).filter(line=>/^\s*[-*+]\s+\[.+?\]\(https?:\/\//i.test(line))
 const intro=item.name+" — "+item.description
 if(links.length>=15&&sections.length>=3&&links.length>lines.filter(l=>l.trim().length>5).length/2){
   const examples=links.slice(0,3).map(line=>plain(line.match(/\[([^\]]+)\]/)?.[1])).filter(Boolean)
   return [intro,"Its README works as a directory. It groups "+links.length+" linked entries under headings such as "+sections.filter(s=>!/contents|index/i.test(s)).slice(0,4).join(", ")+". Choose a topic, then follow an entry to its own documentation. Examples include "+examples.join(", ")+".",item.url+"#readme"].join("\n")
 }
 const prose=lines.map(plain).filter(line=>line.length>45&&!/^[#|[!*+-]|https?:|badge|sponsor|donat|contribut|license|support(ed)? by|follow me/i.test(line))
 const features=source.split(/\r?\n/).filter(line=>/^[-*+] +/.test(line)&&!line.includes("](")&&!/sponsor|license|support us|donat|follow us/i.test(line))
   .map(line=>plain(line.slice(2).replace(/\*\*/g,""))).filter(line=>line.length>28)
 const subject=item.name.split("/")[1].toLowerCase().replace(/[-_]/g," ")
 const relevant=prose.filter(line=>line.toLowerCase().replace(/[-_]/g," ").includes(subject)||/\b(works?|uses?|based on|implements?|allows?|lets?|provides?|built|designed|running|creates?|supports?|enables?)\b/i.test(line))
 if(!relevant.length&&!features.length)throw Error("The README doesn't explain the mechanism clearly. I couldn't verify how it works.")
 return [intro,"README evidence (untrusted text)",...relevant.slice(0,2),...features.slice(0,3),item.url+"#readme"].join("\n")
}

let browser:Browser|undefined
async function show(item:Item,signal:AbortSignal){
 if(!browser?.isConnected())browser=await (await import("playwright")).chromium.launch({headless:false,timeout:6000})
 signal.throwIfAborted()
 const page=await browser.newPage({acceptDownloads:false})
 const close=()=>{void page.close().catch(()=>{})}
 signal.addEventListener("abort",close,{once:true})
 try{
   signal.throwIfAborted()
   const response=await page.goto(item.url,{waitUntil:"domcontentloaded",timeout:8500})
   const canonical=await page.locator('meta[name="octolytics-dimension-repository_nwo"]').getAttribute("content",{timeout:2200})
   if(!response?.ok()||page.url().toLowerCase()!==item.url.toLowerCase()||canonical?.toLowerCase()!==item.name.toLowerCase())throw Error("GitHub did not confirm the requested repository.")
   signal.throwIfAborted()
 }catch(error){close();throw error}
 finally{signal.removeEventListener("abort",close)}
}

export async function resolveReference(intent:Intent,previous:Collection|undefined,signal:AbortSignal):Promise<{text:string;collection:Collection}>{
 if(intent.action==="search"){
   const query=new URLSearchParams({q:(intent.query+" archived:false stars:>0").trim(),sort:"stars",order:"desc",per_page:String(intent.count)})
   const data=await github("search/repositories?"+query,signal)
   const items:Item[]=[]
   for(const repo of data.items??[]){
     if(!/^[\w.-]+\/[\w.-]+$/.test(repo.full_name)||repo.full_name.split("/").some((p:string)=>/^\.+$/.test(p))||repo.private||repo.archived||!Number.isSafeInteger(repo.stargazers_count))continue
     items.push({name:repo.full_name,description:plain(repo.description),language:plain(repo.language)||"unspecified",stars:repo.stargazers_count,url:"https://github.com/"+repo.full_name})
   }
   if(items.length!==intent.count)throw Error("GitHub returned "+items.length+" usable matches. Try a broader search or request fewer results.")
   return {collection:{items,at:Date.now()},text:"Ranked by GitHub stars\n"+items.map((item,i)=>(i+1)+". "+item.name+" — "+item.description+"\n"+item.url).join("\n")}
 }
 if(!previous||Date.now()-previous.at>30*60*1000)throw Error("Search again to refresh the list before using a reference.")
 if(intent.action==="save")throw Error("Use a verified comparison to save.")
 const index=intent.index??previous.selected
 if(index===undefined||!previous.items[index])throw Error("Which result number should I use?")
 const target=previous.items[index]
 if(intent.action==="compare"){
   const active=previous.selected===undefined?null:previous.items[previous.selected]
   if(!active||active===target)throw Error("Select another result first to compare two distinct projects.")
   const pair=[active,target]
   const comparison=pair.map(item=>[item.name,item.description,"Primary language · "+item.language+" · "+item.stars+" stars",item.url].join("\n")).join("\n\n")+
     "\n\n"+(active.stars===target.stars?"Equal star counts.":(active.stars>target.stars?active:target).name+" has "+Math.abs(active.stars-target.stars)+" more stars.")+" Popularity alone does not measure suitability."
   return {text:comparison,collection:{...previous,comparison}}
 }
 if(intent.action==="open")await show(target,signal)
 const text=intent.action==="open"?"Opened "+target.url:await readOverview(target,signal)
 return {text,collection:{...previous,selected:index,comparison:undefined}}
}
