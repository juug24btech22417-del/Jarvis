// One short-lived input channel per paired phone and focused input field.
// No durable queue, clipboard integration or text in sync/history responses.
const crypto=require("node:crypto");
const stale=()=>{throw Error("Keyboard disconnected. Tap Connect in the Jarvis keyboard, then focus the typing area again.")};
const active=k=>k&&Date.now()-k.seen<2400;
function reset(p){
  const k=p.keyboard;
  delete p.keyboard;
  if(!k)return;
  k.finish?.({closed:true});
  k.keys.length=0;
  k.secret.fill(0);
}
function poll(p,b,res){
  if(!/^[a-f0-9-]{36}$/.test(b.session))stale();
  let k=p.keyboard;
  if(b.op==="stop"){
    if(k?.session===b.session)reset(p);
    return {ok:true};
  }
  if(b.op==="connect"){
    const pub=crypto.createPublicKey({key:Buffer.from(String(b.pub||""),"base64"),type:"spki",format:"der"});
    if(pub.asymmetricKeyDetails?.namedCurve!=="prime256v1")stale();
    const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    const secret=crypto.createHash("sha256").update(crypto.diffieHellman({privateKey:pair.privateKey,publicKey:pub})).digest();
    reset(p);
    p.keyboard={session:b.session,secret,seen:Date.now(),keys:[],seq:0};
    return {pub:pair.publicKey.export({format:"der",type:"spki"}).toString("base64")};
  }
  if(b.op!=="poll"||!active(k)||k.session!==b.session)stale();
  k.seen=Date.now();
  k.finish?.({closed:true});
  return new Promise(resolve=>{
    const finish=value=>{
      clearTimeout(timer);
      res.off("close",cancel);
      if(k.finish===finish)delete k.finish;
      resolve(value);
    };
    const cancel=()=>finish(null);
    const timer=setTimeout(()=>finish({keys:[]}),700);
    res.once("close",cancel);
    k.finish=finish;
    flush(p);
  });
}
function flush(p){
  const k=p.keyboard;
  if(!k.finish||!k.keys.length)return;
  if(Date.now()-k.keys[0].at>650){reset(p);return}
  k.finish({keys:k.keys.splice(0)});
}
function type(p,b){
  const k=p.keyboard;
  if(!active(k)||b.session!==k.session||Date.now()-k.seen>1300||k.keys.length>=40)stale();
  if(!["text","back","left","right","delete","line"].includes(b.key))stale();
  const text=b.key==="text"?String(b.text||""):"";
  if(text.length>2048)throw Error("Paste at most 2,048 characters at a time.");
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv("aes-256-gcm",k.secret,iv);
  const seq=++k.seq;
  cipher.setAAD(Buffer.from(k.session+":"+seq));
  const bytes=Buffer.concat([iv,cipher.update(JSON.stringify({key:b.key,text})),cipher.final(),cipher.getAuthTag()]);
  k.keys.push({seq,at:Date.now(),data:bytes.toString("base64")});
  flush(p);
  return {ok:true};
}
module.exports={poll,type,active,reset};
