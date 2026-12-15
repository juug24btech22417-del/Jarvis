const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
process.chdir(__dirname)
const read=p=>fs.readFileSync(p,'utf8'),app='../../jarvis/'
const icons={}
function icon(name){
  if(!icons[name]){
    const source=read(app+'node_modules/lucide-react/dist/esm/icons/'+name+'.js')
    const list=vm.runInNewContext(source.split('const __iconNode = ')[1].split(';')[0])
    icons[name]='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" aria-hidden="true">'+list.map(([tag,{key,...attr}])=>'<'+tag+' '+Object.keys(attr).map(k=>k+'="'+attr[k]+'"').join(' ')+'/>').join('')+'</svg>'
  }
  return icons[name]
}
let html=read('index.html').replace(/@icon:([\w-]+)/g,(_,name)=>icon(name))
const preview=read('../jarvis-after-dark.html')
const render=preview.slice(preview.indexOf(' function paint(){'),preview.indexOf(' const copy=')).replace(' function paint(){',' function paintOriginal(){').replace('const R=Math.min(H*.35,W*.33);','const R=H*.35;').replace('if(voice>.01){','if(voice>.01 && thinking<.3){')
  .replace('H*.35;', 'H*(.35-.023*voice);')
  .replace('lines.sort((a,b)=>a[4]-b[4]);','')
  .replace('for(const [a,b,c,d,z,l,i] of lines){','const batches=new Map();for(const [a,b,c,d,z,l,i] of lines){')
  .replace(/g\.strokeStyle=inks\[Math\.round\(power\*79\)\];[\s\S]*?g\.stroke\(\);/, `
     const depth=Math.min(5,Math.max(0,Math.floor((z+1)*3)));
     const pen=depth*160+(i%5===0?80:0)+Math.round(power*79);
     let path=batches.get(pen);
     if(!path){path=new Path2D();batches.set(pen,path)}
     path.moveTo(a,b);path.lineTo(c,d);
   }
   for(const pen of [...batches.keys()].sort((a,b)=>a-b)){
     g.strokeStyle=inks[pen%80];
     g.lineWidth=(pen%160>=80?1.28:.75)*(.91+.32*((Math.floor(pen/160)+.5)/3-1));
     g.stroke(batches.get(pen));`)
const js=['reactor.js','stage.js'].map(read).join('\n').replace('/*original*/',()=>render)
new vm.Script(js)
const css=(read('design.css')+read('scenes.css')).replace('GEIST_DATA',fs.readFileSync(app+'src/app/fonts/GeistVF.woff').toString('base64'))
html=html.replace('/*style*/',()=>css).replace('/*script*/',()=>js)
html=html.replace('</body>',()=>'<!-- '+read(app+'node_modules/lucide-react/LICENSE')+' -->\n</body>')
fs.writeFileSync('../Jarvis Motion Preview.html',html)
