import type {Browser,Page} from "playwright"

type Bookmark={id:string;seconds:number;creator:string;topic:string}
type State={session:string;browser:Browser;page:Page;topic:string;creator:string;id:string;previous?:Bookmark}
const cache=globalThis as typeof globalThis & {__videoSession?:State}
const watch=(id:string)=>"https://www.youtube.com/watch?v="+id
const channel=(url:string)=>new URL(url,"https://www.youtube.com").pathname

export async function inspectPlayer(page:Page){
 return page.evaluate(()=>{
  const v=document.querySelector("video")
  const creator=document.querySelector<HTMLAnchorElement>("ytd-watch-metadata #owner a[href],#upload-info a[href]")
  const u=new URL(location.href)
  const id=u.origin==="https://www.youtube.com"&&u.pathname==="/watch"?u.searchParams.get("v"):null
  const player=document.querySelector("#movie_player") as (Element & {getVideoData?:()=>{video_id?:string}})|null
  return {id:id&&player?.getVideoData?.()?.video_id===id?id:null,creator:creator?.pathname,time:v?.currentTime,paused:v?.paused,ad:!!document.querySelector(".ad-showing"),captions:document.querySelector(".ytp-subtitles-button")?.getAttribute("aria-pressed")==="true"}
 })
}

// Return null only for commands outside the owned player. A changed tab must
// never turn a failed video action into an unrelated global media action.
export async function controlVideo(action:{command:string;target:string;seconds?:number},signal:AbortSignal,session:string){
 const current=cache.__videoSession
 if(["music","spotify"].includes(action.target))return null
 if(!current||current.session!==session||current.page.isClosed()){
   if(action.seconds!==undefined||action.target==="youtube"||action.target==="video")throw Error("Open a video through Jarvis first so I can verify the player.")
   return null
 }
 const {page,id,creator}=current
 if(!action.target)throw Error("Do you mean the Jarvis video or music? Name the target so I can verify it.")
 if(!["play","pause","seek","captions","noCaptions"].includes(action.command))throw Error("I can't verify that navigation. The current video is unchanged.")
 signal.throwIfAborted()
 const before=await inspectPlayer(page)
 if(before.id!==id||before.creator!==creator||before.ad)throw Error("The video changed or an ad is playing. Wait for the original video and retry.")
 signal.throwIfAborted()
 const expected=await page.evaluate(async ({id,action})=>{
   const movie=document.querySelector("#movie_player") as any
   const v=movie?.querySelector("video") as HTMLVideoElement|null
   if(!v||movie.getVideoData?.()?.video_id!==id||movie.classList.contains("ad-showing")||new URL(location.href).searchParams.get("v")!==id) return null
   if(action.command==="seek"){
     const t=v.currentTime+Number(action.seconds)
     if(!Number.isFinite(t)||!Number.isFinite(v.duration)||t<0||t>=v.duration)return null
     v.currentTime=t
     return t
   }
   if(action.command==="pause")v.pause()
   else if(action.command==="play"){if(v.paused)await v.play()}
   else {
     const button=movie.querySelector(".ytp-subtitles-button")
     if(!button||button.getAttribute("aria-disabled")==="true")return null
     if((button.getAttribute("aria-pressed")==="true")!==(action.command==="captions"))button.click()
   }
   return v.currentTime
 },{id,action})
 if(expected===null)throw Error("The player doesn't support that action at this position.")
 const end=Date.now()+2400
 do{
   signal.throwIfAborted()
   const state=await inspectPlayer(page)
   if(state.ad||state.id!==id||state.creator!==creator)break
   const t=state.time
   if(t!==undefined){
     if(action.command==="pause"&&state.paused)return "Video paused at "+Math.floor(t)+"s."
     if(action.command==="play"&&!state.paused&&t>expected)return "Video playing at "+Math.floor(t)+"s."
     if(action.command==="seek"&&Math.abs(t-expected)<2)return "Video position "+Math.round(t)+"s."
     if(action.command==="captions"&&state.captions)return "Captions enabled."
     if(action.command==="noCaptions"&&!state.captions)return "Captions disabled."
   }
   await new Promise(resolve=>setTimeout(resolve,90))
 }while(Date.now()<end)
 throw Error("The player changed or didn't confirm the action. Check the video before retrying.")
}

export async function discoverVideo(args:{topic:string;recent:boolean;maxMinutes:number;related:boolean;captions:boolean;skip:boolean;play:boolean},signal:AbortSignal,session:string){
 const current=cache.__videoSession
 if(current&&!current.page.isClosed()&&current.session!==session)throw Error("A different session owns the video window. Close it before starting another.")
 let stage="loading search results"
 let previous:Bookmark|undefined
 if(args.related){
   if(!current||current.page.isClosed())throw Error("I need an active Jarvis video to identify the creator and save your place.")
   const state=await inspectPlayer(current.page)
   if(state.id!==current.id||!state.creator||state.ad||state.time===undefined)throw Error("The active player changed. Reopen the original video first.")
   previous={id:current.id,seconds:state.time,creator:state.creator,topic:current.topic}
 }
 const topic=previous?.topic||args.topic
 if(!topic||topic.length>100||!/^[\p{L}\p{N} +'-]+$/u.test(topic))throw Error("Which public topic should I search for?")
 const browser=current?.browser.isConnected()?current.browser:await (await import("playwright")).chromium.launch({headless:false,timeout:8000})
 let page:Page|undefined,committed=false
 const cleanup=()=>{if(!committed){void page?.close().catch(()=>{});if(browser!==current?.browser)void browser.close().catch(()=>{})}}
 try{
  signal.throwIfAborted()
  signal.addEventListener("abort",cleanup,{once:true})
  page=await browser.newPage({locale:"en-US",acceptDownloads:false})
  signal.throwIfAborted()
  page.setDefaultTimeout(4000)
  const url=new URL("https://www.youtube.com/results")
  url.searchParams.set("search_query",topic)
  if(args.recent)url.searchParams.set("sp","EgIIBA==")
  const response=await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:14000})
  signal.throwIfAborted()
  if(!response?.ok())throw Error("YouTube search failed ("+response?.status()+"). Check your connection and try again.")
  stage="reading video metadata"
  // Renderers outside the viewport often have no duration badge. Prefer the
  // public search response embedded in the page and fall back to visible text.
  await page.waitForFunction(()=>!!(window as any).ytInitialData?.contents||!!document.querySelector("ytd-video-renderer a#video-title"),null,{timeout:9000})
  const items=await page.evaluate(()=>{
    const sections=(window as any).ytInitialData?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents
    const result:Array<{title:string;href:string;creator:string;time:string;date:string}>=[]
    for(const group of sections??[])for(const entry of group.itemSectionRenderer?.contents??[]){
      const v=entry.videoRenderer
      const by=v?.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint
      const creator=by?.canonicalBaseUrl
      const time=v?.lengthText?.simpleText
      if(v?.videoId&&creator&&time)result.push({title:v.title?.runs?.[0]?.text??"",href:"https://www.youtube.com/watch?v="+v.videoId,creator,time,date:v.publishedTimeText?.simpleText??""})
    }
    if(result.length)return result
    return Array.from(document.querySelectorAll("ytd-video-renderer")).slice(0,30).map(node=>{
   const link=node.querySelector<HTMLAnchorElement>("a#video-title")
   return {title:link?.title||link?.textContent||"",href:link?.href||"",creator:node.querySelector<HTMLAnchorElement>("ytd-channel-name a")?.href||"",
     time:(node as HTMLElement).innerText.match(/(?:^|\n)((?:\d+:)?\d+:\d\d)(?=\n|$)/)?.[1]||"",
     date:node.querySelector<HTMLElement>("#metadata-line")?.innerText||""}
    })
  })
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
  if(!args.play&&!previous){
    // "Open YouTube and find..." must leave a real YouTube page visible, not
    // only return a title and link. Open the watch page and verify identity.
    stage="opening the selected YouTube page"
    await page.goto(watch(choice.id),{waitUntil:"domcontentloaded",timeout:14000})
    await page.waitForFunction(()=>!!document.querySelector("video")&&!!document.querySelector("ytd-watch-metadata #owner a[href]"),null,{timeout:16000})
    await page.bringToFront().catch(()=>{})
    const shown=await inspectPlayer(page)
    const visible=await page.evaluate(()=>({url:location.href,title:document.title,hasPlayer:!!document.querySelector("video"),hidden:document.visibilityState==="hidden"}))
    if(shown.id!==choice.id||shown.creator!==channel(choice.creator)||!visible.hasPlayer||!/^https:\/\/www\.youtube\.com\/watch/.test(visible.url))throw Error("The selected YouTube page was not verified as visible.")
    signal.throwIfAborted()
    cache.__videoSession={session,browser,page,topic,creator:choice.creator,id:choice.id}
    committed=true
    return choice.title+" · "+choice.time+" · "+choice.date.replace(/\s+/g," ")+" "+watch(choice.id)+"\nOpened and verified the visible YouTube page: "+visible.url+(visible.hidden?" (browser reports background visibility)":"")
  }
  stage="opening the selected video"
  await page.goto(watch(choice.id),{waitUntil:"domcontentloaded",timeout:14000})
  stage="waiting for the selected video to load"
  await page.waitForFunction(()=>document.querySelector("video")?.readyState!>=2&&!document.querySelector(".ad-showing")&&!!document.querySelector("ytd-watch-metadata #owner a[href]"),null,{timeout:26000})
  const initial=await inspectPlayer(page)
  if(initial.id!==choice.id||initial.creator!==channel(choice.creator))throw Error("Player identity did not match the selected item.")
  signal.throwIfAborted()
  stage="checking playback"
  if(initial.paused)await page.locator(".ytp-play-button").click()
  await page.waitForFunction(()=>{const v=document.querySelector("video");return v&&!v.paused&&v.currentTime>0},null,{timeout:8000})
  const playing=await inspectPlayer(page)
  if(playing.id!==choice.id||playing.ad||playing.paused||playing.creator!==initial.creator)throw Error("Playback changed. No follow-up controls were sent.")
  signal.throwIfAborted()
  if(previous&&current){
    const original=await inspectPlayer(current.page)
    if(original.id!==previous.id||original.ad||original.time===undefined)throw Error("The original video changed.")
    previous.seconds=original.time
    await current.page.locator("video").first().evaluate(v=>(v as HTMLVideoElement).pause())
  }
  signal.throwIfAborted()
  cache.__videoSession={session,browser,page,topic,creator:initial.creator!,id:choice.id,previous}
  committed=true
  if(current&&!current.page.isClosed()){
    const old=await inspectPlayer(current.page).catch(()=>null)
    if(old?.id===current.id&&!old.ad)await current.page.close().catch(()=>{})
  }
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
  signal.throwIfAborted()
  if((e as Error).name==="TimeoutError"){
    const ad=await page?.locator(".ad-showing").count().catch(()=>0)
    if(ad)throw Error("An ad was still playing. I couldn't verify the video. Try again when playback is available.")
    throw Error("YouTube timed out while "+stage+". Check connectivity, playback restrictions or consent and retry.")
  }
  throw e
 }finally{
  signal.removeEventListener("abort",cleanup)
  cleanup()
 }
}
