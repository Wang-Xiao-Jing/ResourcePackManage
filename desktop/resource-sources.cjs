const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const Zip=require('adm-zip');
const {assetKey}=require('./client-assets.cjs');
const {localizedError}=require('./locales.cjs');

const megabyte=1024*1024;
const textLimit=4*megabyte, mediaLimit=16*megabyte, importLimit=64*megabyte;
const nameAllowed=name=>!!name&&!/[. ]$|[<>:"/\\|?*\x00-\x1f]/.test(name)&&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
const templateKey=key=>assetKey(key)&&key.split('/').length>=3&&
  !/(?:^|\/)\.rpm-projects(?:\/|$)|\.rpmtex(?:\.meta\.json)?$|\/(?:\.ds_store|thumbs\.db|desktop\.ini)$/i.test(key);
const samePath=(left,right)=>process.platform==='win32'?left.toLowerCase()===right.toLowerCase():left===right;
const notFound=error=>error.code==='ENOENT'||error.code==='ENOTDIR';
function resourceKind(key){
  if(/\.png$/i.test(key))return 'texture';
  if(/\.ogg$/i.test(key))return 'audio';
  if(/\.(json|mcmeta|fsh|vsh|glsl|properties|txt|jem|jpm|lang|cfg|toml|yml|yaml|csv|xml)$/i.test(key))return 'text';
  return 'binary';
}
function unsafe(){return localizedError('resource.error.sourcePath');}
async function cleanSourcePath(file,directory){
  const absolute=path.resolve(file),{root}=path.parse(absolute);
  const parts=absolute.slice(root.length).split(path.sep).filter(Boolean);
  let cursor=root;
  for(const [index,part] of parts.entries()){
    cursor=path.join(cursor,part);
    const stat=await fs.lstat(cursor);
    const expectsDirectory=index<parts.length-1||directory;
    if(stat.isSymbolicLink()||!(expectsDirectory?stat.isDirectory():stat.isFile()))throw unsafe();
  }
  if(!samePath(absolute,await fs.realpath(absolute)))throw unsafe();
  return absolute;
}
async function readFile(file,limit){
  const before=await fs.lstat(file);
  if(before.isSymbolicLink()||!before.isFile())throw unsafe();
  const handle=await fs.open(file,'r');
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.dev!==before.dev||stat.ino!==before.ino||!samePath(file,await fs.realpath(file)))throw unsafe();
    if(stat.size>limit)throw localizedError('resource.error.size',{limit});
    const bytes=Buffer.alloc(stat.size+1);
    let total=0;
    while(total<bytes.length){
      const {bytesRead}=await handle.read(bytes,total,bytes.length-total,total);
      if(!bytesRead)break;
      total+=bytesRead;
    }
    if(total!==stat.size)throw localizedError('resource.error.conflict');
    return bytes.subarray(0,total);
  }finally{await handle.close();}
}
const archives=new Map();
async function archiveSource(file){
  if(!file)return null;
  let actual,stat;
  try{actual=await cleanSourcePath(file,false);stat=await fs.lstat(actual);}
  catch(error){if(notFound(error))return null;throw error;}
  const signature=[stat.mtimeMs,stat.ctimeMs,stat.size].join(':');
  let cached=archives.get(actual);
  if(cached?.signature!==signature){
    const zip=new Zip(await readFile(actual,256*megabyte));
    const entries=new Map(zip.getEntries().filter(entry=>!entry.isDirectory&&templateKey(entry.entryName)).map(entry=>[entry.entryName,entry]));
    cached={signature,keys:[...entries.keys()],async read(key,limit){
      const entry=entries.get(key);
      if(!entry)return null;
      if(limit===0)return Buffer.alloc(0);
      if(entry.header.size>limit)throw localizedError('resource.error.size',{limit});
      const bytes=entry.getData();
      if(bytes.length>limit)throw localizedError('resource.error.size',{limit});
      return bytes;
    }};
  }
  archives.delete(actual);archives.set(actual,cached);
  if(archives.size>2)archives.delete(archives.keys().next().value);
  return cached;
}
function externalSources(file){
  let tail=Promise.resolve();
  async function load(){
    try{const value=JSON.parse(await fs.readFile(file,'utf8'));return Array.isArray(value)?value:[];}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  async function grant(project,directory){
    const root=await fs.realpath(project),dir=await cleanSourcePath(directory,true);
    const op=tail.then(async()=>{
      const grants=await load();
      let entry=grants.find(item=>typeof item?.root==='string'&&typeof item.dir==='string'&&samePath(item.root,root)&&samePath(item.dir,dir));
      if(!entry){
        entry={id:randomUUID(),root,dir};
        const temp=file+'.'+randomUUID()+'.tmp';
        await fs.mkdir(path.dirname(file),{recursive:true});
        try{await fs.writeFile(temp,JSON.stringify([...grants,entry]),{flag:'wx'});await fs.rename(temp,file);}
        finally{await fs.rm(temp,{force:true});}
      }
      return {id:entry.id,name:path.basename(dir)||dir,path:dir};
    });
    tail=op.catch(()=>{});return op;
  }
  async function resolve(project,id,relative,directory){
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw localizedError('resource.error.sourceGrant');
    const root=await fs.realpath(project);
    const entry=(await load()).find(item=>item?.id===id&&typeof item.root==='string'&&samePath(item.root,root));
    if(!entry||typeof entry.dir!=='string'||!path.isAbsolute(entry.dir))throw localizedError('resource.error.sourceGrant');
    if(typeof relative!=='string'||relative!==''&&!relative.split('/').every(nameAllowed)||relative===''&&!directory)throw unsafe();
    const target=relative?path.join(entry.dir,...relative.split('/')):entry.dir;
    return cleanSourcePath(target,directory);
  }
  return {
    grant,
    async list(project,id,relative=''){
      const dir=await resolve(project,id,relative,true);
      const entries=[];
      const children=await fs.opendir(dir);
      try{if(!samePath(dir,await fs.realpath(dir)))throw unsafe();}
      catch(error){await children.close();throw error;}
      for await(const child of children){
        if(!nameAllowed(child.name)||child.isSymbolicLink()||!child.isFile()&&!child.isDirectory())continue;
        let stat;
        try{stat=await fs.lstat(path.join(dir,child.name));}
        catch(error){if(notFound(error))continue;throw error;}
        if(stat.isSymbolicLink()||!stat.isFile()&&!stat.isDirectory())continue;
        entries.push({name:child.name,dir:stat.isDirectory(),size:stat.isFile()?stat.size:0});
      }
      entries.sort((left,right)=>Number(right.dir)-Number(left.dir)||left.name.localeCompare(right.name));
      return {path:relative,entries};
    },
    async read(project,id,key,limit,optional=false){
      try{const file=await resolve(project,id,key,false);return limit===0?Buffer.alloc(0):await readFile(file,limit);}
      catch(error){if(optional&&notFound(error))return null;throw error;}
    }
  };
}
function previewBytes(key,bytes){
  const kind=resourceKind(key);
  if(kind==='texture'){
    if(bytes.length<24||bytes.readUInt32BE(0)!==0x89504e47||bytes.readUInt32BE(4)!==0x0d0a1a0a)throw localizedError('main.error.pngData');
    const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
    if(width<1||height<1||width*height>16*megabyte)throw localizedError('main.error.pngData');
    return {kind,dataUrl:'data:image/png;base64,'+bytes.toString('base64')};
  }
  if(kind==='audio'){
    if(bytes.toString('ascii',0,4)!=='OggS')throw localizedError('resource.error.ogg');
    return {kind,dataUrl:'data:audio/ogg;base64,'+bytes.toString('base64')};
  }
  if(kind==='text'){
    try{return {kind,text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)};}
    catch{throw localizedError('resource.error.utf8');}
  }
  return {kind};
}
module.exports={archiveSource,externalSources,templateKey,resourceKind,previewBytes,textLimit,mediaLimit,importLimit};
