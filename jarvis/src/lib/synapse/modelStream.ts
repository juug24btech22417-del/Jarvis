
import { recordModelOutcome,recordOutboundRequest } from './cortex'
import { freeSku,zeroCostClient } from './freePolicy'
import { redactSecrets } from './privacy'
export interface Meter {model:string;status:number|string;ms:number;firstToken?:number;tokens?:number}
export interface StreamOptions {
 system:string;user:string;maxTokens?:number;temperature?:number;timeoutMs?:number;
 json?:boolean;purpose?:"geometry"|"code";signal?:AbortSignal;onFirstToken?:(ms:number)=>void;meter?:Meter[]
}
let catalog:{at:number;ids:string[];json:Set<string>}={at:0,ids:[],json:new Set()}
const cooldown=new Map<string,number>()
const base='https://openrouter.ai/api/v1/'
export async function* streamFreeModelTokens(opts:StreamOptions):AsyncGenerator<string>{
 const client=zeroCostClient()
 if(!client?.key)throw Error('No verified free model. Configure OpenRouter locally or use a local action.')
 const user=redactSecrets(opts.user)
 if(user!==opts.user||/([a-z]:\\|\\\\|https?:|password|passcode|api[_ -]?key|secret|@|[A-Za-z0-9_-]{38,})/i.test(user)||user.length>1500)
   throw Error('Kept this request local. Remove private paths, links or sensitive details before using a model.')
 const timeout=AbortSignal.timeout(opts.timeoutMs??10500)
 const signal=opts.signal?AbortSignal.any([opts.signal,timeout]):timeout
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
 for(const model of eligible.slice(0,14)){
   signal.throwIfAborted()
   const start=performance.now()
   const m:Meter={model,status:'network',ms:0}
   opts.meter?.push(m);recordOutboundRequest()
   try{
     const res=await client.transport(base+'chat/completions',{method:'POST',redirect:'error',signal,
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
         cooldown.set(model,Date.now()+Math.max(60000,(Number(res.headers.get('retry-after'))||0)*1000))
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
           if(event.usage)m.tokens=event.usage.total_tokens
           const text=event.choices?.[0]?.delta?.content
           if(typeof text==='string'&&text){
             if(m.firstToken===undefined){m.firstToken=Math.round(performance.now()-start);opts.onFirstToken?.(m.firstToken)}
             yield text
           }
         }
       }
     }finally{await reader.cancel().catch(()=>{})}
     if(!complete||m.firstToken===undefined)throw Error('Interrupted model stream. No action taken.')
     m.status='ok';return
   }catch(e){if(m.status===200)m.status='incomplete';throw e}
   finally{m.ms=Math.round(performance.now()-start);recordModelOutcome('openrouter',model,{ok:m.status==='ok',latencyMs:m.ms,status:typeof m.status==='number'?m.status:m.status==='ok'?'ok':'error'})}
 }
 throw Error(reason)
}
