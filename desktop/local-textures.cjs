const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

function localTextureAccess(denied){
  const authorized=new Set();
  const writes=new Map();
  async function normalize(file){
    if(typeof file!=='string'||!path.isAbsolute(file)||!/\.(png|ase|aseprite)$/i.test(file))throw denied();
    const absolute=path.resolve(file);
    const canonical=path.join(await fs.realpath(path.dirname(absolute)),path.basename(absolute));
    const stat=await fs.lstat(canonical).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(stat&&!stat.isFile())throw denied();
    return stat?fs.realpath(canonical):canonical;
  }
  const key=file=>process.platform==='win32'?file.toLowerCase():file;
  async function requirePath(file){
    const resolved=await normalize(file);
    if(!authorized.has(key(resolved)))throw denied();
    return resolved;
  }
  return {
    async authorize(file){const resolved=await normalize(file);authorized.add(key(resolved));return resolved;},
    requirePath,
    async write(file,bytes){
      const resolved=await requirePath(file),temp=path.join(path.dirname(resolved),`${randomUUID()}.tmp`);
      const identity=key(resolved);
      const write=(writes.get(identity)??Promise.resolve()).catch(()=>{}).then(async()=>{
        try{
          await fs.writeFile(temp,bytes,{flag:'wx'});
          if(key(await requirePath(resolved))!==identity)throw denied();
          await fs.rename(temp,resolved);
        }finally{await fs.rm(temp,{force:true});}
      });
      writes.set(identity,write);
      try{await write;}finally{if(writes.get(identity)===write)writes.delete(identity);}
      return resolved;
    },
    key,
  };
}

module.exports={localTextureAccess};
