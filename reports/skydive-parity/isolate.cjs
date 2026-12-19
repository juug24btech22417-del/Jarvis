const fs=require('node:fs'),path=require('node:path')
const raw=globalThis.fetch
globalThis.fetch=async function(url,opts){
  const u=new URL(typeof url==='string'?url:url.url||url.href)
  const model=u.hostname==='openrouter.ai'&&u.pathname==='/api/v1/chat/completions'
  if(!['127.0.0.1','localhost'].includes(u.hostname)||!['3046','3386'].includes(u.port)){
    const allowed=process.env.PARITY_ONLINE==='yes'&&u.protocol==='https:'&&(u.hostname==='openrouter.ai'&&(!model||JSON.parse(opts.body).model.endsWith(':free'))||['registry.npmjs.org','pypi.org','en.wikipedia.org','www.youtube.com','api.github.com','registry.npmjs.com'].includes(u.hostname))
    fs.appendFileSync(path.resolve('egress.jsonl'),JSON.stringify({at:Date.now(),host:u.hostname,model,allowed})+'\n')
    if(!allowed)throw Error('Isolated acceptance session')
  }
  return raw(url,opts)
}
