// Read entries at drop time, while the browser still grants access to the drag.
window.JarvisFolders=(()=>{
  function builder(){
    let size=0,count=0;
    const entries=[],files=[];
    function add(name,file){
      const dir=!file,bytes=file?.size||0;
      size+=bytes;
      if(bytes>268435456||size>536870912||entries.length>=4096||name.split("/").length>40)
        throw Error("Choose a smaller folder. Up to 4,096 entries, 256 MB per file and 512 MB total.");
      entries.push({name,dir,size:bytes});
      if(file){files.push(file);count++}
    }
    function finish(){
      const header=new TextEncoder().encode(JSON.stringify(entries));
      if(!entries.length||header.length>1048576||size+header.length+4>536870912)
        throw Error("Choose a smaller folder with shorter paths.");
      const prefix=new DataView(new ArrayBuffer(4));prefix.setUint32(0,header.length);
      return {folder:true,name:entries[0].name,size,count,blob:new Blob([prefix,header,...files])};
    }
    return {add,finish};
  }
  async function collect(roots){
    const tree=builder();
    const parent=roots.length===1?"":"Jarvis Drop/";
    if(parent)tree.add("Jarvis Drop");
    async function visit(node,base){
      const name=base+node.name;
      if(node.isFile||node.kind==="file"){
        const file=node.getFile?await node.getFile():await new Promise((resolve,reject)=>node.file(resolve,reject));
        tree.add(name,file);return;
      }
      if(!node.isDirectory&&node.kind!=="directory")throw Error("Unsupported entry. Remove shortcuts and retry.");
      tree.add(name);
      if(node.createReader){
        const reader=node.createReader();
        while(true){
          const children=await new Promise((resolve,reject)=>reader.readEntries(resolve,reject));
          if(!children.length)break;
          for(const child of children)await visit(child,name+"/");
        }
      }else for await(const child of node.values())await visit(child,name+"/");
    }
    for(const root of roots)await visit(root,parent);
    return tree.finish();
  }
  function pickerFiles(list){
    const tree=builder(),dirs=new Set();
    for(const file of list){
      const parts=file.webkitRelativePath.split("/");
      if(parts.length<2)throw Error("Choose the folder again.");
      for(let i=1;i<parts.length;i++){
        const dir=parts.slice(0,i).join("/");
        if(!dirs.has(dir)){tree.add(dir);dirs.add(dir)}
      }
      tree.add(file.webkitRelativePath,file);
    }
    return tree.finish();
  }
  async function drop(data){
    const files=Array.from(data.files);
    const entries=Array.from(data.items||[]).filter(i=>i.kind==="file").map(i=>i.webkitGetAsEntry?.());
    if(!entries.some(e=>e?.isDirectory))return files;
    if(entries.some(e=>!e))throw Error("A folder could not be read. Use Add folder and choose it again.");
    try{return [await collect(entries)]}
    catch(e){throw Error(e.name==="NotReadableError"||e.name==="NotFoundError"?"A file moved or is locked. Close it and select the folder again.":e.message)}
  }
  return {collect,pickerFiles,drop};
})();
