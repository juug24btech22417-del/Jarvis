// Inference credentials are confined to the audited adapter. No fallback keys.
const scope=globalThis as typeof globalThis & {__freeJarvis?:{key?:string;transport:typeof fetch}}
const providers=['GROQ_API_KEY','GEMINI_API_KEY','GOOGLE_GENERATIVE_AI_API_KEY','NVIDIA_API_KEY','OPENAI_API_KEY','ANTHROPIC_API_KEY','HUGGINGFACE_API_KEY','OPENROUTER_API_KEY','NEXT_PUBLIC_NVIDIA_API_KEY']
export function installZeroCost(){
  if(!scope.__freeJarvis)scope.__freeJarvis={key:process.env.OPENROUTER_API_KEY,transport:globalThis.fetch.bind(globalThis)}
  for (const key of providers) delete process.env[key]
}
export const zeroCostClient=()=>scope.__freeJarvis
export function freeSku(m:{id:string;pricing?:Record<string,unknown>}){
  return !!m && typeof m.id==="string"&&/^[\w.-]+\/[\w.-]+:free$/.test(m.id)&&
    !!m.pricing&&['prompt','completion'].every(k=>Object.prototype.hasOwnProperty.call(m.pricing,k))&&
    Object.values(m.pricing).every(v=>v===0||typeof v==="string"&&/^0(?:\.0+)?$/.test(v))
}
