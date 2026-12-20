import type {Browser,Page} from "playwright"

type Bookmark={id:string;seconds:number;creator:string;topic:string}
type State={browser:Browser;page:Page;topic:string;creator:string;id:string;previous?:Bookmark}
const cache=globalThis as typeof globalThis & {__videoSession?:State}
const watch=(id:string)=>"https://www.youtube.com/watch?v="+id
const channel=(url:string)=>new URL(url,"https://www.youtube.com").pathname

export async function inspectPlayer(page:Page){
 return page.evaluate(()=>{
  const v=document.querySelector("video")
  const creator=document.querySelector<HTMLAnchorElement>("ytd-watch-metadata #owner a[href],#upload-info a[href]")
  return {id:new URL(location.href).searchParams.get("v"),creator:creator?.pathname,time:v?.currentTime,paused:v?.paused,ad:!!document.querySelector(".ad-showing"),captions:document.querySelector(".ytp-subtitles-button")?.getAttribute("aria-pressed")==="true"}
 })
}

export async function discoverVideo(args:{topic:string;recent:boolean;maxMinutes:number;related:boolean;captions:boolean;skip:boolean;play:boolean},signal:AbortSignal){
 const current=cache.__videoSession
 let previous:Bookmark|undefined
 if(args.related){
   if(!current||current.page.isClosed())throw Error("I need an active Jarvis video to identify the creator and save your place.")
   const state=await inspectPlayer(current.page)
   if(state.id!==current.id||!state.creator||state.ad||state.time===undefined)throw Error("The active player changed. Reopen the original video first.")
   previous={id:current.id,seconds:state.time,creator:state.creator,topic:current.topic}
 }
 const topic=previous?.topic||args.topic
 if(!topic||topic.length>100||!/^[\p{L}\p{N} +'-]+$/u.test(topic))throw Error("Which public topic should I search for?")
 const browser=current?.browser.isConnected()?current.browser:await (await import("playwright")).chromium.launch({headless:false,timeout:6000})
 let page:Page|undefined,committed=false
 const cleanup=()=>{if(!committed){void page?.close().catch(()=>{});if(browser!==current?.browser)void browser.close().catch(()=>{})}}
 try{
  signal.throwIfAborted()
  signal.addEventListener("abort",cleanup,{once:true})
  page=await browser.newPage({locale:"en-US",acceptDownloads:false})
  page.setDefaultTimeout(4000)
  const url=new URL("https://www.youtube.com/results")
  url.searchParams.set("search_query",topic)
  if(args.recent)url.searchParams.set("sp","EgIIBA==")
  await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:8500})
  const results=page.locator("ytd-video-renderer")
  await results.first().waitFor({timeout:6500})
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("ytd-video-renderer")).filter(n=>n.querySelector("ytd-channel-name a[href]")&&n.querySelector("#metadata-line")?.textContent?.includes("ago")).length>=3,null,{timeout:2300}).catch(()=>{})
  const items=await results.evaluateAll(nodes=>nodes.slice(0,30).map(node=>{
   const link=node.querySelector<HTMLAnchorElement>("a#video-title")
   return {title:link?.title||link?.textContent||"",href:link?.href||"",creator:node.querySelector<HTMLAnchorElement>("ytd-channel-name a")?.href||"",
     time:(node as HTMLElement).innerText.match(/(?:^|\n)((?:\d+:)?\d+:\d\d)(?=\n|$)/)?.[1]||"",
     date:node.querySelector<HTMLElement>("#metadata-line")?.innerText||""}
  }))
  const terms=topic.toLowerCase().split(/\s+/).filter(x=>x.length>2)
  const matches=items.map(item=>{
    const id=new URL(item.href||url.href).searchParams.get("v")||""
    const seconds=item.time.split(":").reduce((a,v)=>60*a+Number(v),0)
    const date=item.date.match(/(\d+)\s*(minute|hour|day|week|month|year|min|mo|[mhdwy])s?\s+ago/i)
    const days=date?Number(date[1])*({minute:.0007,min:.0007,m:.0007,hour:.042,h:.042,day:1,d:1,week:7,w:7,month:30,mo:30,year:365,y:365} as Record<string,number>)[date[2].toLowerCase()]:Infinity
    const score=terms.filter(t=>(item.title+" "+item.creator).toLowerCase().includes(t.replace(/s$/,""))).length
    return {...item,id,seconds,days,score}
  }).filter(x=>/^[\w-]{11}$/.test(x.id)&&x.id!==previous?.id&&x.creator&&(!previous||channel(x.creator)===previous.creator)&&x.score>=Math.ceil(terms.length/2)&&x.seconds>0&&x.seconds<=args.maxMinutes*60&&(!args.recent||x.days<=30))
  const choice=matches.sort((a,b)=>b.score-a.score||a.days-b.days)[0]
  if(!choice)throw Error("No verified result met the topic, channel, date and duration constraints.")
  signal.throwIfAborted()
  if(!args.play&&!previous)return choice.title+" · "+choice.time+" "+watch(choice.id)
  await page.goto(watch(choice.id),{waitUntil:"domcontentloaded",timeout:8000})
  await page.waitForFunction(()=>document.querySelector("video")?.readyState!>=2&&!document.querySelector(".ad-showing")&&!!document.querySelector("ytd-watch-metadata #owner a[href]"),null,{timeout:7000})
  const initial=await inspectPlayer(page)
  if(initial.id!==choice.id||initial.creator!==channel(choice.creator))throw Error("Player identity did not match the selected item.")
  signal.throwIfAborted()
  if(previous&&current){
    const original=await inspectPlayer(current.page)
    if(original.id!==previous.id||original.ad||original.time===undefined)throw Error("The original video changed.")
    previous.seconds=original.time
    await current.page.locator("video").first().evaluate(v=>(v as HTMLVideoElement).pause())
  }
  if(initial.paused)await page.locator(".ytp-play-button").click()
  await page.waitForFunction(()=>{const v=document.querySelector("video");return v&&!v.paused&&v.currentTime>0},null)
  signal.throwIfAborted()
  cache.__videoSession={browser,page,topic,creator:initial.creator!,id:choice.id,previous}
  committed=true
  if(current&&current.page!==page)await current.page.close().catch(()=>{})
  const result=[choice.title+" · "+choice.time+" · "+choice.date.replace(/\s+/g," ")+" "+watch(choice.id)]
  if(previous)result.push("Resume "+watch(previous.id)+"&t="+Math.floor(previous.seconds)+"s")
  if(args.captions){
    signal.throwIfAborted()
    if(!initial.captions)await page.locator(".ytp-subtitles-button[aria-disabled=false]").first().click({timeout:1800}).catch(()=>{})
    result.push((await inspectPlayer(page)).captions?"Captions enabled.":"Captions unavailable or unverified.")
  }
  if(args.skip){
    signal.throwIfAborted()
    await page.locator("#description-inline-expander #expand").first().click({timeout:700}).catch(()=>{})
    const description=await page.locator("#description-inline-expander").first().innerText({timeout:1200}).catch(()=>"")
    const markers=[...(description||"").matchAll(/(?:^|\n)\s*((?:\d+:)?\d+:\d+)\s*[-–:]?\s*([^\n]+)/g)]
    const end=markers.length>1&&/\bintro(?:duction)?\b/i.test(markers[0][2])?markers[1][1].split(":").reduce((a,v)=>60*a+Number(v),0):0
    if(end>0&&end<choice.seconds){
      await page.locator("video").first().evaluate((v,t)=>{(v as HTMLVideoElement).currentTime=t},end)
      const state=await inspectPlayer(page)
      result.push(state.id===choice.id&&Math.abs((state.time??0)-end)<2?"Intro skipped to "+end+"s.":"Seek unverified.")
    }else result.push("No reliable intro boundary. Left playback unchanged.")
  }
  if(result.some(s=>/unverified|unavailable|No reliable/.test(s)))throw Error(result.join("\n"))
  return result.join("\n")
 }catch(e){
  if((e as Error).name==="TimeoutError")throw Error("YouTube didn't expose the expected results or player. Check connectivity, consent and playback availability.")
  throw e
 }finally{
  signal.removeEventListener("abort",cleanup)
  cleanup()
 }
}
