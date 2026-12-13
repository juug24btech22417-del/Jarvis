// Isolated PDF parsing keeps large documents off the remote-control event loop.
import fs from "node:fs/promises";
import {getDocument} from "pdfjs-dist/legacy/build/pdf.mjs";
import remote from "../src/lib/os/remoteFiles.cjs";
const files=remote.create(process.env.JARVIS_LIBRARY_ROOT);
const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
const {entries,query}=JSON.parse(Buffer.concat(chunks));
const terms=query.toLowerCase().split(/\s+/).filter(Boolean);
const hits=[],end=Date.now()+13500;
let limited=false;
for(const e of entries){
  if(Date.now()>end){limited=true;break}
  let doc;
  try{
    const {file,stat}=await files.resolve(e.parts);
    if(stat.size>18000000){limited=true;continue}
    const data=await fs.readFile(file);
    if(/\.pdf$/i.test(e.name)){
      doc=await getDocument({data:new Uint8Array(data),isEvalSupported:false,disableFontFace:true,verbosity:0}).promise;
      if(doc.numPages>25)limited=true;
    }
    for(let page=1;page<=Math.min(doc?.numPages||1,25);page++){
      const text=doc?(await (await doc.getPage(page)).getTextContent()).items.map(x=>x.str).join(" "):data.toString("utf8");
      const haystack=text.toLowerCase();
      if(terms.every(t=>haystack.includes(t))){hits.push({...e,page});break}
    }
  }catch{limited=true}finally{await doc?.destroy()}
}
process.stdout.write(JSON.stringify({entries:hits,limited}));
