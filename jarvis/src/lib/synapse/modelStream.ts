
import { recordModelOutcome,recordOutboundRequest } from './cortex'
import { freeSku,zeroCostClient } from './freePolicy'
import { redactSecrets } from './privacy'
import { recordProviderFailure, recordRateLimit, recordTextCall, recordTokens } from './modelTelemetry'
export interface Meter {model:string;status:number|string;ms:number;firstToken?:number;tokens?:number}
export interface ProviderHealth {model:string;cooldownUntil:number;rateLimits:number;failures:number;successes:number}
export interface StreamOptions {
 system:string;user:string;maxTokens?:number;temperature?:number;timeoutMs?:number;
 json?:boolean;purpose?:"geometry"|"code";signal?:AbortSignal;onFirstToken?:(ms:number)=>void;meter?:Meter[]
}
let catalog:{at:number;ids:string[];json:Set<string>}={at:0,ids:[],json:new Set()}
const cooldown=new Map<string,number>()
const health=new Map<string,{cooldownUntil:number;rateLimits:number;failures:number;successes:number}>()
export function getProviderHealth():ProviderHealth[]{
 return [...health.entries()].map(([model,h])=>({model,...h})).sort((a,b)=>b.cooldownUntil-a.cooldownUntil)
}
function noteHealth(model:string,kind:'ratelimit'|'failure'|'success',cdMs=0){
 const h=health.get(model)??{cooldownUntil:0,rateLimits:0,failures:0,successes:0}
 if(kind==='ratelimit'){h.rateLimits++;h.cooldownUntil=Date.now()+cdMs}
 else if(kind==='failure'){h.failures++;if(cdMs)h.cooldownUntil=Date.now()+cdMs}
 else {h.successes++;h.cooldownUntil=0}
 health.set(model,h)
}
const base='https://openrouter.ai/api/v1/'
export async function* streamFreeModelTokens(opts:StreamOptions):AsyncGenerator<string>{
 const client=zeroCostClient()
 if(!client?.key)throw Error('No verified free model. Configure OpenRouter locally or use a local action.')
 const user=redactSecrets(opts.user)
 if(user!==opts.user||/([a-z]:\\|\\\\|https?:|password|passcode|api[_ -]?key|secret|@|[A-Za-z0-9_-]{38,})/i.test(user)||user.length>1500)
   throw Error('Kept this request local. Remove private paths, links or sensitive details before using a model.')
 const deadline=Date.now()+(opts.timeoutMs??18000)
 // Overall deadline plus explicit cancellation: abort must interrupt connects and body reads.
 const timeoutSignal=AbortSignal.timeout(opts.timeoutMs??18000)
 const signal=opts.signal?AbortSignal.any([opts.signal,timeoutSignal]):timeoutSignal
 recordTextCall()
 if(Date.now()-catalog.at>180000){
   const r=await client.transport(base+'models',{signal,redirect:'error',cache:'no-store'})
   if(!r.ok)throw Error('Free pricing lookup failed. No inference sent.')
   const {data}=await r.json()
   const free=data.filter(freeSku)
   catalog={at:Date.now(),ids:free.map((m:{id:string})=>m.id),
     json:new Set(free.filter((m:{supported_parameters?:string[]})=>m.supported_parameters?.includes("response_format")).map((m:{id:string})=>m.id))}
 }
 const fast=['nvidia/nemotron-3.5-super-vl:free','z-ai/glm-5.3:free','nvidia/nemotron-3.5-lightning:free','nvidia/nemotron-3-ultra-550b-a55b:free','google/gemma-4-26b-a4b-it:free','google/gemma-4-31b-it:free','nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free']
 // For structured creative work, prefer larger instruction models over low-latency routing.
 const preferred=opts.purpose?[...fast,'z-ai/glm-5.3:free']:fast
 // For JSON planning, put models that actually support response_format first.
 const jsonCapable=[...catalog.json]
 const picks=opts.json
   ?[...new Set([...preferred.filter(id=>catalog.json.has(id)),...jsonCapable,...preferred])]
   :[...new Set([...preferred,...jsonCapable])]

 let reason='No free provider currently available. Check model availability or retry later.'
 const eligible=picks.filter(id=>catalog.ids.includes(id)&&(cooldown.get(id)||0)<Date.now())
 for(const model of eligible.slice(0,10)){
   signal.throwIfAborted()
   const remaining=deadline-Date.now()
   if(remaining<1200)break
   const attemptDeadline=AbortSignal.timeout(Math.min(remaining,8500))
   const attemptSignal=AbortSignal.any([signal,attemptDeadline])
   const start=performance.now()
   const m:Meter={model,status:'network',ms:0}
   opts.meter?.push(m);recordOutboundRequest()
   try{
     const res=await client.transport(base+'chat/completions',{method:'POST',redirect:'error',signal:attemptSignal,
       headers:{Authorization:'Bearer '+client.key,'Content-Type':'application/json'},
       body:JSON.stringify({model,...(opts.json&&catalog.json.has(model)?{response_format:{type:"json_object"}}:{}),...(model.startsWith('z-ai/')?{reasoning:{enabled:true,exclude:true}}:{}),stream:true,stream_options:{include_usage:true},temperature:opts.temperature??0,
         provider:{max_price:{prompt:0,completion:0}},max_tokens:opts.maxTokens??740,
         messages:[{role:'system',content:opts.system},{role:'user',content:user}]})})
     m.status=res.status
     if(!res.ok||!res.body){
       await res.body?.cancel()
       if(res.status===401||res.status===403)throw Error('OpenRouter denied access. Check the key and model permissions.')
       if(res.status===400||res.status===404){
         cooldown.set(model,Date.now()+300000)
         reason="The free model rejected the request format. Nothing was executed."
         continue
       }
       if(res.status===429||res.status>=500){
         const cd=Math.min(120000,Math.max(30000,(Number(res.headers.get('retry-after'))||0)*1000))
         cooldown.set(model,Date.now()+cd)
         noteHealth(model,res.status===429?'ratelimit':'failure',cd)
         if(res.status===429)recordRateLimit(model)
         reason='Free inference is busy or rate limited. Retry later. Local controls are still available.'
         continue
       }
       throw Error('Free inference returned HTTP '+res.status+'. No action taken.')
     }
     const reader=res.body.pipeThrough(new TextDecoderStream()).getReader()
     let buffer='',bytes=0,complete=false
     try{
       while(!complete){
         const part=await reader.read()
         if(part.done)break
         if((bytes+=part.value.length)>160000)throw Error('Model response too large.')
         buffer+=part.value
         const lines=buffer.split(/\r?\n/);buffer=lines.pop()!
         for(const line of lines){
           if(!line.startsWith('data:'))continue
           const data=line.slice(5).trim()
           if(data==='[DONE]'){complete=true;break}
           const event=JSON.parse(data)
           if(event.error||event.choices?.[0]?.finish_reason==='length')throw Error('Incomplete provider response.')
           if(event.usage){m.tokens=event.usage.total_tokens;recordTokens(event.usage.total_tokens)}
           const text=event.choices?.[0]?.delta?.content
           if(typeof text==='string'&&text){
             if(m.firstToken===undefined){m.firstToken=Math.round(performance.now()-start);opts.onFirstToken?.(m.firstToken)}
             if(signal.aborted)throw Error('Request was cancelled or timed out.')
             yield text
           }
         }
       }
     }finally{await reader.cancel().catch(()=>{})}
     if(!complete||m.firstToken===undefined)throw Error('Interrupted model stream. No action taken.')
     m.status='ok';noteHealth(model,'success');return
   }catch(e){
     if(opts.signal?.aborted)throw e
     if(m.status===200)m.status='incomplete'
     if((e as Error)?.name==='AbortError'||(e as Error)?.name==='TimeoutError'){
       if(signal.aborted)throw Error('Free inference timed out before completing. Local controls are still available.')
       // One slow provider does not consume the whole request budget.
       noteHealth(model,'failure',8000)
       cooldown.set(model,Date.now()+8000)
       recordProviderFailure()
       continue
     }
     throw e
   }
   finally{m.ms=Math.round(performance.now()-start);recordModelOutcome('openrouter',model,{ok:m.status==='ok',latencyMs:m.ms,status:typeof m.status==='number'?m.status:m.status==='ok'?'ok':'error'})}
 }
 throw Error(reason)
}
