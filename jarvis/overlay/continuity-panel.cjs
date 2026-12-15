// Only this window can use this protocol. No new listening port or LAN route.
const path=require("node:path");
const {readFile}=require("node:fs/promises");
const origin="http://127.0.0.1";
const assets=new Set(["folders.js","continuity.css","continuity.js","air.js","bridges.js","passage.js","pdf.js","pdf.worker.js",
  "air-hand.task","air-vision.js","air-runtime.wasm","air-runtime.js"]);
const mime={".css":"text/css",".js":"text/javascript",".wasm":"application/wasm",".html":"text/html"};
const headers={
  "Content-Security-Policy":"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options":"nosniff","Cache-Control":"no-store"
};
const api={GET:["sync","data"],POST:["action","send","file","command","erase","presence"]};
function createHandler(brokerPort){
  if(!Number.isInteger(brokerPort)||brokerPort<1||brokerPort>65535)throw Error("Invalid broker port");
  return async function serve(request){
    const url=new URL(request.url);
    if(url.origin!==origin)return new Response(null,{status:403});
    const name=url.pathname.slice(1);
    try{
      if(request.method==="GET"&&(name==="panel.html"||name==="panel.js"||name==="edge.html"||name==="edge.js"||assets.has(name))){
        const parent=assets.has(name)?path.join(__dirname,"../phone-app"):__dirname;
        return new Response(await readFile(path.join(parent,name)),{headers:{...headers,
          "Content-Type":mime[path.extname(name)]||"application/octet-stream"}});
      }
      const op=/^\/api\/continuity\/([a-z]+)$/.exec(url.pathname)?.[1];
      if(!api[request.method]?.includes(op))return new Response(null,{status:404});
      const type=request.headers.get("content-type")||"";
      if(request.method==="POST"&&!/^(application\/json|application\/octet-stream)(;|$)/i.test(type))
        return new Response(null,{status:415});
      // Keep large uploads streaming. No credentials, cookies or caller-supplied host.
      const result=await fetch("http://127.0.0.1:"+brokerPort+url.pathname+url.search,{
        method:request.method,headers:{"Content-Type":type||"application/json"},
        body:request.body,duplex:"half",redirect:"error",signal:request.signal
      });
      const responseHeaders=new Headers(headers);
      for(const key of ["content-type","content-length","content-disposition"]){
        const value=result.headers.get(key);
        if(value)responseHeaders.set(key,value);
      }
      return new Response(result.body,{status:result.status,headers:responseHeaders});
    }catch{
      return Response.json({error:"The Jarvis sharing service is restarting. Keep this window open while it reconnects."},{status:503});
    }
  };
}
module.exports={createHandler,origin};
