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
const textExtension=/\.(json|mcmeta|fsh|vsh|glsl|properties|txt|jem|jpm|lang|cfg|toml|yml|yaml|csv|xml)$/i;
function resourceKind(key){
  if(/\.png$/i.test(key))return 'texture';
  if(/\.ogg$/i.test(key))return 'audio';
  if(textExtension.test(key))return 'text';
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
async function assertExternalDirectory(project,directory){
  const root=await fs.realpath(project),source=await cleanSourcePath(directory,true);
  const inside=(parent,child)=>{
    const relative=path.relative(parent,child);
    return relative===''||relative!=='..'&&!relative.startsWith(`..${path.sep}`)&&!path.isAbsolute(relative);
  };
  if(inside(root,source)||inside(source,root))throw localizedError('resource.error.templateOverlapsProject');
  return source;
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
const archiveEntryLimit=50_000,archiveExpandedLimit=1024*megabyte,modMetadataLimit=128*1024;
function limitedArchiveEntries(zip){
  if(zip.getEntryCount()>archiveEntryLimit)throw localizedError('project.error.importSize');
  const entries=zip.getEntries();
  if(entries.length>archiveEntryLimit)throw localizedError('project.error.importSize');
  return entries;
}
function templateArchiveEntries(zip){
  const entries=limitedArchiveEntries(zip),names=new Map(),files=new Map();
  let expanded=0;
  for(const entry of entries){
    const name=entry.entryName,relative=name.endsWith('/')?name.slice(0,-1):name,parts=relative.split('/');
    if(!parts.every(nameAllowed)||((entry.attr>>>16)&0xf000)===0xa000||entry.header.encrypted)throw unsafe();
    expanded+=entry.header.size;
    if(entry.header.size>importLimit||expanded>archiveExpandedLimit)throw localizedError('project.error.importSize');
    for(let index=1;index<=parts.length;index++){
      const spelling=parts.slice(0,index).join('/'),key=spelling.toLowerCase();
      const explicit=index===parts.length,directory=!explicit||entry.isDirectory,prior=names.get(key);
      if(prior&&(prior.spelling!==spelling||prior.directory!==directory||explicit&&prior.explicit)){
        throw localizedError('project.error.duplicateZipPath');
      }
      if(!prior||explicit)names.set(key,{spelling,directory,explicit});
    }
    if(!entry.isDirectory)files.set(name,entry);
  }
  return files;
}
function archiveBytes(entry,limit){
  if(!entry)return null;
  if(limit===0)return Buffer.alloc(0);
  if(entry.header.size>limit||entry.header.method===0&&entry.header.compressedSize>limit)throw localizedError('resource.error.size',{limit});
  const bytes=entry.getData();
  if(bytes.length>limit)throw localizedError('resource.error.size',{limit});
  if(bytes.length!==entry.header.size)throw unsafe();
  return bytes;
}
function archiveName(entries,file){
  if(path.extname(file).toLowerCase()==='.jar'){
    for(const key of ['fabric.mod.json','META-INF/neoforge.mods.toml','META-INF/mods.toml']){
      try{
        const contents=archiveBytes(entries.get(key),modMetadataLimit)?.toString('utf8').replace(/^\uFEFF/,'');
        if(!contents)continue;
        const name=key==='fabric.mod.json'?JSON.parse(contents)?.name:
          contents.split(/^\s*\[\[mods\]\]\s*$/m)[1]?.split(/^\s*\[/m)[0]?.match(/^\s*displayName\s*=\s*(["'])(.*?)\1/m)?.[2];
        if(typeof name==='string'&&name.trim())return name.trim();
      }catch{}
    }
  }
  return path.basename(file);
}
async function archiveSource(file){
  if(!file)return null;
  let actual,stat;
  try{actual=await cleanSourcePath(file,false);stat=await fs.lstat(actual);}
  catch(error){if(notFound(error))return null;throw error;}
  const signature=[stat.mtimeMs,stat.ctimeMs,stat.size].join(':');
  let cached=archives.get(actual);
  if(cached?.signature!==signature){
    const zip=new Zip(await readFile(actual,256*megabyte));
    const entries=templateArchiveEntries(zip);
    cached={signature,name:archiveName(entries,actual),keys:[...entries.keys()].filter(templateKey),
      async read(key,limit){return templateKey(key)?archiveBytes(entries.get(key),limit):null;}};
  }
  archives.delete(actual);archives.set(actual,cached);
  if(archives.size>2)archives.delete(archives.keys().next().value);
  return cached;
}
async function directorySource(directory){
  const root=await cleanSourcePath(directory,true),assets=path.join(root,'assets');
  try{await cleanSourcePath(assets,true);}catch(error){if(notFound(error))throw localizedError('resource.templateAssetsRoot');throw error;}
  const keys=new Set();
  let count=0;
  async function scan(folder,prefix){
    for await(const item of await fs.opendir(folder)){
      if(!nameAllowed(item.name)||item.isSymbolicLink())continue;
      if(++count>archiveEntryLimit)throw localizedError('project.error.importSize');
      const key=prefix+'/'+item.name,child=path.join(folder,item.name);
      if(item.isDirectory())await scan(await cleanSourcePath(child,true),key);
      else if(item.isFile()&&templateKey(key))keys.add(key);
    }
  }
  await scan(assets,'assets');
  return {name:path.basename(root),keys:[...keys],read:(key,limit)=>keys.has(key)?readDirectoryTemplate(root,key,limit):null};
}
async function readDirectoryTemplate(root,key,limit){
  if(!templateKey(key))return null;
  try{
    const file=await cleanSourcePath(path.join(root,...key.split('/')),false);
    return limit===0?Buffer.alloc(0):await readFile(file,limit);
  }catch(error){if(notFound(error))return null;throw error;}
}
async function resolveTemplateReaders(ids,resolve,name){
  const results=await Promise.all([...new Set(ids)].map(async id=>{
    try{
      const source=await resolve(id);
      if(!source)throw localizedError('resource.error.templateUnavailable');
      return {id,source};
    }catch(error){return {id,error:error.message,name:name(id)};}
  }));
  return {ready:results.filter(item=>item.source),issues:results.filter(item=>!item.source)};
}
function mixTemplateSources(sources){
  const hits=new Map(),readers=new Map();
  for(const {id,source} of sources){
    readers.set(id,source);
    for(const key of source.keys)if(templateKey(key)&&!hits.has(key))hits.set(key,id);
  }
  return {keys:[...hits.keys()],sourceIds:Object.fromEntries(hits),read(key,limit){
    return readers.get(hits.get(key))?.read(key,limit)??null;
  },async readWithSidecar(key,limit){
    const selected=readers.get(hits.get(key));
    if(!selected)return {bytes:null,sidecar:null};
    const bytes=await selected.read(key,limit),sidecar=/\.png$/i.test(key)?await selected.read(key+'.mcmeta',textLimit):null;
    return {bytes,sidecar};
  }};
}
function externalSources(file){
  let tail=Promise.resolve();
  async function load(){
    try{const value=JSON.parse(await fs.readFile(file,'utf8'));return Array.isArray(value)?value:[];}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  async function grant(project,directory,kind='directory',legacy=false){
    const root=await fs.realpath(project),dir=kind==='directory'?await assertExternalDirectory(root,directory):
      legacy?path.resolve(directory):await cleanSourcePath(directory,false);
    const op=tail.then(async()=>{
      const grants=await load();
      let entry=grants.find(item=>typeof item?.root==='string'&&typeof item.dir==='string'&&samePath(item.root,root)&&samePath(item.dir,dir));
      if(!entry){
        entry={id:randomUUID(),root,dir,kind};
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
    if(!entry||entry.kind&&entry.kind!=='directory'||typeof entry.dir!=='string'||!path.isAbsolute(entry.dir))throw localizedError('resource.error.sourceGrant');
    if(typeof relative!=='string'||relative!==''&&!relative.split('/').every(nameAllowed)||relative===''&&!directory)throw unsafe();
    const target=relative?path.join(entry.dir,...relative.split('/')):entry.dir;
    return cleanSourcePath(target,directory);
  }
  return {
    grant,
    async permits(project,source){
      const root=await fs.realpath(project);
      return typeof source?.path==='string'&&path.isAbsolute(source.path)&&(await load()).some(item=>
        samePath(item.root,root)&&samePath(item.dir,source.path)&&(item.kind??'directory')===source.kind);
    },
    async entries(project){
      const root=await fs.realpath(project);
      return (await load()).filter(item=>typeof item?.root==='string'&&samePath(item.root,root)&&typeof item?.dir==='string')
        .filter(item=>!item.kind||item.kind==='directory')
        .map(item=>({id:item.id,kind:'directory',name:path.basename(item.dir),path:item.dir}));
    },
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
module.exports={archiveSource,directorySource,readDirectoryTemplate,resolveTemplateReaders,mixTemplateSources,templateArchiveEntries,limitedArchiveEntries,externalSources,templateKey,resourceKind,previewBytes,textExtension,textLimit,mediaLimit,importLimit,cleanSourcePath,assertExternalDirectory,readFile};
