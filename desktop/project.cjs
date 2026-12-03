const {t,localizedError}=require('./locales.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const Zip = require('adm-zip');

const manifest = 'resourcepack.project.json';
const {profiles:versions,packFields}=require('./official.cjs');
const {versionFeatures,resolveVersionFormat,normalizeFormatTuple,compareFormat,classifyResourceIcon,overlayDirectory}=require('./version-rules.cjs');
const {decodePng,encodePng}=require('./tools/codec.cjs');
const {archiveSource,templateKey,textExtension,limitedArchiveEntries,assertExternalDirectory,importLimit,cleanSourcePath,readFile:readSourceFile}=require('./resource-sources.cjs');
class OperationError extends Error {
  constructor(step, target, cause) {
    super(cause.message, {cause});
    this.messageKey=cause.messageKey;this.vars=cause.vars;this.code=cause.code;
    this.diagnostic = {step, path:target, code:cause.code || "VALIDATION", message:cause.message};
  }
}
async function at(step, target, work) {
  try { return await work(); } catch (error) { if (error instanceof OperationError) throw error; throw new OperationError(step, target, error); }
}
function check(ok, key, vars) { if (!ok) throw localizedError(key,vars); }
function segment(name) {
  check(name && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name), 'project.error.invalidSegment',{name:name});
  return name;
}
function clean(relative) { return relative.split('/').map(segment).join('/'); }
const privateTextureKey=key=>/(?:^|\/)\.rpm-projects(?:\/|$)|\.rpmtex(?:\.meta\.json)?$/i.test(key);
function isPackKey(key) {
  if(privateTextureKey(key))return false;
  const name = key.split('/').pop()?.toLowerCase() || '';
  if (name === '.ds_store' || name === 'thumbs.db' || name === 'desktop.ini') return false;
  const overlay=/^([^/]+)\/assets\/.+/.exec(key);
  return key === 'pack.mcmeta' || key === 'pack.png' || key.startsWith('assets/') || !!overlay&&overlayDirectory(overlay[1]);
}
const LAYOUT = { logs: ['logs', '日志'], resources: ['resources', '资源'], versions: ['versions', '版本'], output: ['output', '输出'] };
async function resolveDir(root, kind) {
  const [en, zh] = LAYOUT[kind];
  try { await fs.access(path.join(root, en)); return en; } catch {}
  try { await fs.access(path.join(root, zh)); return zh; } catch {}
  return en;
}
async function walk(base, prefix='', ignoreLinks=false) {
  const found=[];
  for(const item of await fs.readdir(path.join(base,prefix), {withFileTypes:true})) {
    const key=prefix+item.name;
    if(item.isSymbolicLink()&&ignoreLinks)continue;
    check(!item.isSymbolicLink(), 'project.error.unsupportedLink',{path:key});
    if(item.isDirectory()) found.push(...await walk(base,key+'/',ignoreLinks));
    else if(item.isFile()) found.push(key);
  }
  return found;
}
async function regular(base, relative) {
  const target=path.join(base,clean(relative));
  const actual=await fs.realpath(target), root=await fs.realpath(base);
  check(actual.startsWith(root+path.sep), 'project.error.outsideResources');
  return actual;
}
async function sourceInfo(file, kind) {
  return at(t('project.step.readSource'),file,async()=>{
    let read, keys;
    if(kind==='folder') {
      keys=await walk(file); read=async key=>fs.readFile(await regular(file,key));
    } else {
      const zip=new Zip(file); const entries=zip.getEntries().filter(entry=>!entry.isDirectory);
      let size=0; const unique=new Set();
      for(const entry of entries){const key=clean(entry.entryName).toLowerCase();check(!unique.has(key),'project.error.duplicateZipPath');unique.add(key);size+=entry.header.size;check(entry.header.size<=256*1024*1024 && size<=2*1024**3,'project.error.importSize');}
      keys=entries.map(entry=>entry.entryName); read=async key=>zip.getEntry(key).getData();
    }
    check(keys.includes('pack.mcmeta'),'project.error.missingPackMeta');
    keys = keys.filter(isPackKey);
    const meta=JSON.parse((await read('pack.mcmeta')).toString('utf8').replace(/^\uFEFF/,''));check(meta.pack && typeof meta.pack==='object','project.error.missingPack');
    return {keys,read,format:meta.pack.pack_format??normalizeFormatTuple(meta.pack.min_format),description:meta.pack.description};
  });
}
async function create({root,name,description='',version,format=versions[version],source,kind}) {
  const owned=[];
  async function dir(target){await at(t('project.step.createDirectory'),target,()=>fs.mkdir(target));owned.push([target,true]);}
  async function write(target,data){await at(t('project.step.writeFile'),target,async()=>{const handle=await fs.open(target,'wx');owned.push([target,false]);try{await handle.writeFile(data);}finally{await handle.close();}});}
  const pack=path.join(root,'versions',segment(version));
  try {
    await at(t('project.step.checkLocation'),root,async()=>{
      segment(name);segment(version);if(!source)packFields(format);
      if(source && kind==='folder'){const rel=path.relative(await fs.realpath(source),root);check(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel),'project.error.nestedProject');}
      try {check(!(await fs.readdir(root)).length,'project.error.folderNotEmpty');}catch(error){if(error.code!=='ENOENT')throw error;await dir(root);}
    });
    const input=source?await sourceInfo(source,kind):null;
    for(const folder of ['logs','resources','versions','output'])await dir(path.join(root,folder));await dir(pack);
    if(input){const dirs=new Set(['']); for(const key of input.keys){const parts=clean(key).split('/');parts.pop();let parent='';for(const part of parts){parent=parent?parent+'/'+part:part;if(!dirs.has(parent)){await dir(path.join(pack,parent));dirs.add(parent);}}await write(path.join(pack,key),await at(t('project.step.readAsset'),key,()=>input.read(key)));}}
    else {await dir(path.join(pack,'assets'));await write(path.join(pack,'pack.mcmeta'),JSON.stringify({pack:{...packFields(format),description}},null,2));}
    await write(path.join(root,'logs','operations.jsonl'),event(version,source?t('project.log.import'):t('project.log.create')));await write(path.join(root,manifest),JSON.stringify({schema:2,name,version,variants:{[version]:{}}},null,2));
    return root;
  } catch(error){for(const [target,isDir] of owned.reverse()){try{if(isDir) await fs.rmdir(target);else await fs.unlink(target);}catch(cleanup){error.message+=t('project.error.cleanup',{path:target,detail:cleanup.message});if(error.diagnostic)error.diagnostic.message=error.message;}}throw error;}
}
async function metadata(root){return at(t('project.step.readManifest'),path.join(root,manifest),async()=>{const value=JSON.parse(await fs.readFile(path.join(root,manifest),'utf8'));check(typeof value.name==='string' && typeof value.version==='string','project.error.invalidManifest');return value;});}
function event(version,action,detail=''){return JSON.stringify({time:new Date().toISOString(),version,action,detail})+'\n';}
async function folder(root,key){const dir=path.join(root,clean(key));const actual=await fs.realpath(dir);check(actual===path.join(await fs.realpath(root),clean(key)),'project.error.linkedSubfolder',{path:key});return dir;}
async function log(root,version,action,detail){const dir=await folder(root,await resolveDir(root,'logs'));const file=path.join(dir,'operations.jsonl');try{check((await fs.lstat(file)).isFile(),'project.error.invalidLogFile');}catch(error){if(error.code!=='ENOENT')throw error;}await fs.appendFile(file,event(version,action,detail));}
function state(meta){if(meta.schema===undefined)return meta;check(meta.schema===2&&Object.hasOwn(meta.variants,meta.version),'project.error.invalidState');return meta.variants[meta.version];}
async function activeBase(root,meta){return folder(root,meta.schema===2?await resolveDir(root,'versions')+'/'+segment(meta.version):'pack');}
async function resources(root,meta,ignoreLinks=false){meta=meta||await metadata(root);const config=state(meta);const files=new Map();async function layer(dir,origin){for(const key of await walk(dir,'',ignoreLinks))if(isPackKey(key))files.set(key,{dir,origin});}
 if(meta.schema===2){await layer(await folder(root,await resolveDir(root,'resources')),'shared');for(const key of config.exclude||[])files.delete(key);}
 await layer(await activeBase(root,meta),'version');
 return {keys:[...files.keys()],files,async read(key){check(files.has(key),'project.error.missingResource',{path:key});return fs.readFile(await regular(files.get(key).dir,key));}};
}
const textureProjectKey=key=>/^assets\/[a-z0-9_.-]+\/textures\/.+\.png$/.test(key);
function editableResourcePng(key){
  if(typeof key!=='string'||!isPackKey(key)||!/\.png$/i.test(key))return false;
  const asset=key.startsWith('assets/')?key:key.slice(key.indexOf('/')+1);
  return templateKey(asset);
}
function isOverlayTextureKey(key){
  if(typeof key!=='string'||!isPackKey(key))return false;
  const match=/^([^/]+)\/assets\/[a-z0-9_.-]+\/textures\/(?:[^/]+\/)*[^/]+\.png$/.exec(key);
  if(!match||!overlayDirectory(match[1]))return false;
  try{clean(key);return true;}catch{return false;}
}
function describeResource(key,origin,size,legacy){
 const parts=key.split('/'),overlay=parts[0]!=='assets'&&parts[1]==='assets'?parts[0]:null;
 const offset=overlay?1:0,namespace=parts[offset]==='assets'?parts[offset+1]:null;
 const kind=/\.png$/i.test(key)?'texture':textExtension.test(key)?'text':/\.ogg$/i.test(key)?'audio':'binary';
 const pixelEdit=editableResourcePng(key),projectMode=textureProjectKey(key)&&!legacy,mutable=key.toLowerCase()!=='pack.mcmeta';
 return {key,namespace,category:overlay?parts[3]||'root':namespace&&parts.length>3?parts[2]:'root',kind,origin,size,icon:classifyResourceIcon(key,kind),overlay,capabilities:{pixelEdit,textEdit:kind==='text',audioPreview:kind==='audio',rename:mutable,move:mutable,duplicate:true,delete:mutable,projectMode}};
}
const assetSegment=/^[a-z0-9_.-]+$/;
const validAssetSegment=value=>typeof value==='string'&&assetSegment.test(value)&&value!=='.'&&value!== '..';
function validateNamespace(namespace){
  check(validAssetSegment(namespace),'project.error.invalidNamespace');
  return segment(namespace);
}
async function listAssetDirs(baseDir){
  const namespaces=[],folders=[],resourceDirectories=[];
  async function directories(directory){
    try{
      if(!(await fs.lstat(directory)).isDirectory())return [];
      return (await fs.readdir(directory,{withFileTypes:true})).filter(entry=>entry.isDirectory()&&!entry.isSymbolicLink()).map(entry=>entry.name);
    }catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  async function textures(directory,prefix){
    for(const name of await directories(directory)){
      const key=prefix+'/'+name;
      folders.push(key);
      await textures(path.join(directory,name),key);
    }
  }
  const assets=path.join(baseDir,'assets');
  for(const namespace of await directories(assets)){
    if(!validAssetSegment(namespace))continue;
    namespaces.push(namespace);
    await textures(path.join(assets,namespace,'textures'),namespace);
  }
  async function collect(prefix){
    const children=await directories(path.join(baseDir,prefix));
    for(const name of children){
      if(!validAssetSegment(name)||privateTextureKey(name))continue;
      const key=`${prefix}/${name}`;
      resourceDirectories.push(key);await collect(key);
    }
  }
  if((await directories(baseDir)).includes('assets')){
    resourceDirectories.push('assets');await collect('assets');
  }
  for(const name of await directories(baseDir)){
    if(!overlayDirectory(name)||name==='assets'||!(await directories(path.join(baseDir,name))).includes('assets'))continue;
    resourceDirectories.push(name,`${name}/assets`);await collect(`${name}/assets`);
  }
  return {namespaces,folders,resourceDirectories};
}
async function inspect(root){
  const meta=await metadata(root),config=state(meta);
  return at(t('project.step.readResources'),root,async()=>{
    const input=await resources(root,meta,true);
    const present=input.keys.filter(key=>key.startsWith('assets/')&&key.endsWith('.png')).sort(),have=new Set(present);
    const missing=(config.template||[]).filter(key=>!have.has(key)).sort();
    const bases=[await activeBase(root,meta)];
    if(meta.schema===2)bases.push(await folder(root,await resolveDir(root,'resources')));
    const namespaces=new Set(),folders=new Set(),directoryKeys=new Set();
    for(const base of bases){
      const listing=await listAssetDirs(base);
      for(const name of listing.namespaces)namespaces.add(name);
      for(const name of listing.folders)folders.add(name);
      for(const key of listing.resourceDirectories)if(base===bases[0]||!config.exclude?.includes(`${key}/`))directoryKeys.add(key);
    }
    for(const key of [...present,...missing]){
      const [assets,namespace,kind,...parts]=key.split('/');
      if(assets!=='assets'||kind!=='textures'||!validAssetSegment(namespace)||!parts.length)continue;
      namespaces.add(namespace);
      parts.pop();
      let prefix=namespace;
      for(const part of parts){
        if(!validAssetSegment(part))break;
        prefix+='/'+part;
        folders.add(prefix);
      }
    }
    if(!namespaces.size)namespaces.add('minecraft');
    const sortedNamespaces=[...namespaces].filter(name=>name!=='minecraft').sort();
    if(namespaces.has('minecraft'))sortedNamespaces.unshift('minecraft');
    const entries=[];for(const [key,{dir,origin}] of input.files){const stat=await fs.lstat(path.join(dir,key));if(stat.isFile())entries.push({...describeResource(key,origin,stat.size,meta.schema!==2),revision:resourceRevision(origin,stat)});}
    let overlays=[];
    try{overlays=overlayEntries(JSON.parse((await input.read('pack.mcmeta')).toString('utf8').replace(/^\uFEFF/,'')));}catch{}
    const validOverlays=new Set(overlays.map(entry=>entry?.directory));
    const directories=[...directoryKeys].filter(key=>key==='assets'||key.startsWith('assets/')||validOverlays.has(key.split('/')[0])).sort();
    return {root,name:meta.name,author:meta.author||'',hasCover:input.files.has('pack.png'),overlays,version:meta.version,legacy:meta.schema!==2,versionIds:meta.schema===2?Object.keys(meta.variants):[meta.version],scope:config.scope||'',present,template:Array.isArray(config.template),missing,namespaces:sortedNamespaces,folders:[...folders].sort(),directories,entries};
  });
}
async function createAssetDir(root,namespace,parts){
  validateNamespace(namespace);
  for(const name of parts)segment(name);
  const meta=await metadata(root);
  state(meta);
  let target=await activeBase(root,meta);
  for(const name of ['assets',namespace,'textures',...parts]){
    target=path.join(target,name);
    await at(t('project.step.createTextureDirectory'),target,async()=>{
      try{await fs.mkdir(target);}catch(error){if(error.code!=='EEXIST')throw error;}
      check((await fs.lstat(target)).isDirectory(),'project.error.unsafeTextureDirectory');
    });
  }
  return inspect(root);
}
async function createNamespace(root,ns){return createAssetDir(root,ns,[]);}
async function createTextureFolder(root,ns,relPath){
  check(typeof relPath==='string','project.error.invalidTextureDirectory');
  const parts=relPath.replace(/\\/g,'/').replace(/^\/+|\/+$/g,'').split('/');
  check(parts.every(part=>validAssetSegment(part)&&!part.includes('..')),'project.error.invalidTextureDirectory');
  return createAssetDir(root,ns,parts);
}
const manifestWrites=new Map();
async function withManifestWrite(root,action){
  const identity=await fs.realpath(root);
  const pending=(manifestWrites.get(identity)??Promise.resolve()).then(action);
  const tail=pending.catch(()=>{});manifestWrites.set(identity,tail);
  try{return await pending;}finally{if(manifestWrites.get(identity)===tail)manifestWrites.delete(identity);}
}
async function updateManifest(root,change){
  const meta=await metadata(root),patch=typeof change==='function'?change(meta):change;
  if(!patch)return;
  await at(t('project.step.saveSettings'),path.join(root,manifest),()=>atomicTextureWrite(path.join(root,manifest),Buffer.from(JSON.stringify({...meta,...patch},null,2))));
}
const update=(root,change)=>withManifestWrite(root,()=>updateManifest(root,change));
function variantChange(meta,version,change){
  check(meta.schema===2&&Object.hasOwn(meta.variants,version),'project.error.unownedVersion');
  const current=meta.variants[version];
  return {variants:{...meta.variants,[version]:{...current,...change(current)}}};
}
async function configure(root,change){
  await update(root,meta=>{
    check(meta.schema===2,'project.error.legacyMigrationRequired');
    return variantChange(meta,meta.version,()=>change);
  });
}
const validTemplateId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(id);
function defaultResourceTabs(sourceIds=['official']){
  return [{id:'pack',kind:'pack'},{id:'template',kind:'template',mode:'missing',sourceIds},
    {id:'template-full',kind:'template',mode:'full',sourceIds}];
}
function resourceTabConfig(meta){
  const variant=state(meta),sources=Array.isArray(meta.templateSources)?meta.templateSources:[];
  const sourceIds=[...(variant.templateSourceIds??[]),'official'];
  const legacyDirectoryMigrated=meta.legacyDirectoryMigrated===true||Object.values(meta.variants??{}).some(entry=>entry.templateSourceIds!==undefined);
  return {sources,tabs:Array.isArray(variant.resourceTabs)?variant.resourceTabs:null,defaults:defaultResourceTabs(sourceIds),migrated:variant.templateSourceIds!==undefined,legacyDirectoryMigrated};
}
async function readResourceTabConfig(root,version){
  const meta=await metadata(root);check(meta.version===version,'project.contextChanged');
  return resourceTabConfig(meta);
}
async function saveResourceTabs(root,version,tabs){
  await update(root,meta=>{
    check(meta.version===version,'project.contextChanged');
    const available=new Set(['official',...resourceTabConfig(meta).sources.map(source=>source.id)]);
    check(Array.isArray(tabs)&&tabs.length>0&&tabs.length<=40,'resource.templateInvalidConfig');
    const ids=new Set();
    const normalized=tabs.map(tab=>{
      check(validTemplateId(tab?.id)&&tab.id!=='inspector'&&!ids.has(tab.id),'resource.templateInvalidConfig');ids.add(tab.id);
      if(tab.kind==='pack')return {id:tab.id,kind:tab.kind};
      check(tab.kind==='template'&&['missing','full'].includes(tab.mode)&&Array.isArray(tab.sourceIds)&&tab.sourceIds.every(id=>available.has(id)),'resource.templateInvalidConfig');
      return {id:tab.id,kind:tab.kind,mode:tab.mode,sourceIds:[...new Set(tab.sourceIds)]};
    });
    return variantChange(meta,version,()=>({resourceTabs:normalized}));
  });
  return readResourceTabConfig(root,version);
}
async function updateTemplateSources(root,version,{upsert=[],remove=[],legacy,legacyDirectories=[]}){
  await update(root,meta=>{
    check(meta.version===version,'project.contextChanged');
    if(meta.schema!==2)return;
    const current=resourceTabConfig(meta),sources=new Map(current.sources.map(source=>[source.id,source]));
    if(legacy&&current.migrated)return;
    const imports=legacy&&!current.legacyDirectoryMigrated?legacyDirectories.filter(source=>!sources.has(source.id)):[];
    for(const source of [...imports,...upsert]){
      check(validTemplateId(source.id)&&source.id!=='official'&&['directory','zip','jar'].includes(source.kind)&&typeof source.name==='string'&&path.isAbsolute(source.path),'resource.templateInvalidConfig');
      sources.set(source.id,source);
    }
    for(const id of remove)sources.delete(id);
    const variants={...meta.variants};
    for(const [id,variant] of Object.entries(variants)){
      const next={...variant};
      if(id===version&&legacy)next.templateSourceIds=legacy;
      if(Array.isArray(next.resourceTabs)&&remove.length)next.resourceTabs=next.resourceTabs.map(tab=>tab.kind==='template'?{...tab,sourceIds:tab.sourceIds.filter(sourceId=>!remove.includes(sourceId))}:tab);
      if(next.templateSourceIds&&remove.length)next.templateSourceIds=next.templateSourceIds.filter(sourceId=>!remove.includes(sourceId));
      variants[id]=next;
    }
    return {templateSources:[...sources.values()],variants,...(legacy?{legacyDirectoryMigrated:true}:{})};
  });
  return readResourceTabConfig(root,version);
}
async function template(root,jar){const keys=await at(t('project.step.indexTemplate'),jar,async()=>{
  const archive=await archiveSource(jar);
  check(archive?.keys.length,'resource.error.templateEmpty');
  return archive.keys.filter(key=>/^assets\/[^/]+\/textures\/.+\.png$/.test(key)).sort();
});await configure(root,{template:keys});}
async function effectivePackMetadata(input){
  if(!input.files.has('pack.mcmeta'))return null;
  const bytes=await input.read('pack.mcmeta');
  try{return JSON.parse(new TextDecoder().decode(bytes));}catch{return null;}
}
async function templateIndex(root,version,source,mode='missing',mixed=false){
  const meta=await metadata(root);check(meta.version===version,'project.contextChanged');
  const input=await resources(root,meta,true),pack=await effectivePackMetadata(input);
  const format=resolveVersionFormat(version)??pack?.pack?.min_format??pack?.pack?.pack_format;
  const overlays=new Set(overlayEntries(pack).filter(entry=>{
    if(!overlayDirectory(entry?.directory))return false;
    const range=formatRange(entry,true);
    return range&&compareFormat(format,range[0])>=0&&compareFormat(format,range[1])<=0;
  }).map(entry=>entry.directory));
  const have=new Set();
  for(const key of input.keys){
    if(templateKey(key)){have.add(key);continue;}
    const slash=key.indexOf('/');
    if(slash>=0&&overlays.has(key.slice(0,slash)))have.add(key.slice(slash+1));
  }
  const keys=source?.keys??(mixed?[]:state(meta).template??[]);
  const result={keys:[...new Set(Array.isArray(keys)?keys:[])].filter(key=>templateKey(key)&&(mode==='full'||!have.has(key))).sort(),available:!!source};
  return mixed?{...result,sourceIds:Object.fromEntries(result.keys.map(key=>[key,source.sourceIds[key]]))}:result;
}
async function importSourceState(root,version,targetKey,{resolveOverlay=false}={}){
  const base=await resourceContext(root,version,targetKey),candidates=[];
  if(targetKey.startsWith('assets/')){
    const info=await readPackInfo(root,version);
    for(const overlay of effectiveOverlayScopes(info.packMeta,version)){
      const candidate=await resourceContext(root,version,`${overlay}/${targetKey}`).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(candidate?.file)candidates.push(candidate);
    }
  }
  const current=resolveOverlay&&candidates.length?candidates[0]:base,key=current.parts.join('/');
  const contexts=[base,...candidates];
  const sidecar=/\.png$/i.test(key)?await resourceContext(root,version,key+'.mcmeta'):null;
  if(sidecar)contexts.push(sidecar);
  const stamp=async file=>file?resourceRevision(file,await fs.lstat(file)):null;
  const projectFile=current.meta.schema===2&&textureProjectKey(key)?await projectPathOrNull(root,version,key):null;
  const projectStamp=async file=>{
    try{return await stamp(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  };
  const projectRevision=projectFile?await projectStamp(projectFile):null;
  const revision=JSON.stringify([
    ...await Promise.all(contexts.map(async context=>[await stamp(context.own),await stamp(context.common),context.file])),
    projectRevision,projectFile?await projectStamp(projectFile+'.meta.json'):null,
  ]);
  return {key,exists:!!(current.file||sidecar?.file||projectRevision),canEdit:!!(current.file||projectRevision),revision};
}
async function importSourceResource(root,version,targetKey,bytes,sidecar=null,options={}){
  return withTextureLock(root,async()=>{
    const requested=targetKey;
    if(options.resolveOverlay===true)targetKey=(await importSourceState(root,version,requested,options)).key;
    const ctx=await resourceContext(root,version,targetKey),{parts,base,meta}=ctx;
    if(options.sourceDirectory)await assertExternalDirectory(root,options.sourceDirectory);
    const overlay=parts[0]!=='assets'&&parts[1]==='assets'?parts[0]:null;
    const asset=parts.slice(overlay?1:0).join('/');
    check(targetKey==='pack.png'||templateKey(asset),'project.error.invalidTexturePath');
    if(overlay){
      const pack=await effectivePackMetadata(await resources(root,meta,true));
      check(overlayEntries(pack).some(entry=>entry?.directory===overlay),'project.error.invalidTexturePath');
    }
    check(Buffer.isBuffer(bytes)&&bytes.length<=importLimit,'resource.error.size',{limit:importLimit});
    if(editableResourcePng(targetKey))decodePng(bytes,{maxPixels:4096**2});
    const files=[[ctx,bytes]],written=[],prepared=[];
    if(sidecar&&asset.startsWith('assets/')&&/\.png$/i.test(asset)){
      check(Buffer.isBuffer(sidecar)&&sidecar.length<=textLimit,'resource.error.size',{limit:textLimit});
      files.push([await resourceContext(root,version,targetKey+'.mcmeta'),sidecar]);
    }
    if(options.overwrite!==true){
      for(const [destination] of files)check(!destination.file,'resource.error.conflict');
      if(options.expectedRevision!==undefined)check(!(await importSourceState(root,version,requested,options)).exists,'resource.error.conflict');
    }
    else check(typeof options.expectedRevision==='string','resource.error.conflict');
    const backups=[];
    try{
      for(const [destination,data] of files){
        const file=await safeTarget(base,destination.parts,true),temp=file+'.'+randomUUID()+'.tmp';
        const handle=await fs.open(temp,'wx');
        prepared.push([temp,file]);
        try{await handle.writeFile(data);}finally{await handle.close();}
      }
      check((await metadata(root)).version===version,'project.contextChanged');
      if(options.expectedRevision!==undefined){
        const actual=await importSourceState(root,version,requested,options);
        check(actual.key===targetKey&&actual.revision===options.expectedRevision,'resource.error.conflict');
      }
      for(const [index,[temp,file]] of prepared.entries()){
        if(options.overwrite===true&&files[index][0].own){
          const previous=file+'.'+randomUUID()+'.tmp';
          await fs.rename(file,previous);backups.push([previous,file]);
        }
        await fs.link(temp,file);written.push(file);
      }
    }catch(error){
      for(const file of written.reverse())await fs.unlink(file);
      for(const [previous,file] of backups.reverse())await fs.rename(previous,file);
      if(error.code==='EEXIST')throw localizedError('resource.error.conflict');
      throw error;
    }finally{
      for(const [temp] of prepared)await fs.rm(temp,{force:true});
    }
    for(const [previous] of backups)await fs.unlink(previous);
    return inspect(root);
  });
}
const directoryOps=new Set(['delete','unpack','move','rename','addFile','addFolder']);
const directoryImageLimit=32;
const directoryImageBounds={maxWidth:4096,maxHeight:4096,maxPixels:4096**2};
function checkDirectoryImageSize(width,height){
  check([width,height].every(value=>Number.isInteger(value)&&value>=1&&value<=directoryImageBounds.maxWidth),'resource.directoryImageSize');
}
function validateDirectoryImage(bytes){
  check(Buffer.isBuffer(bytes)&&bytes.length>0,'resource.directoryImageInvalid');
  check(bytes.length<=importLimit,'resource.error.size',{limit:importLimit});
  return decodePng(bytes,{...directoryImageBounds,strict:true});
}
const parentKey=key=>key.includes('/')?key.slice(0,key.lastIndexOf('/')):'';
const leafKey=key=>key.slice(key.lastIndexOf('/')+1);
const atOrBelow=(key,base)=>key===base||key.startsWith(base+'/');
const appendKey=(prefix,name)=>prefix?`${prefix}/${name}`:name;
function directoryKey(key,overlays){
  if(key==='')return key;
  check(typeof key==='string'&&!privateTextureKey(key)&&key.split('/').every((part,index)=>validAssetSegment(part)||index===0&&overlays.includes(part)),'project.error.invalidTexturePath');
  clean(key);
  const [head,second]=key.split('/');
  check(head==='assets'||overlays.includes(head)&&(!second||second==='assets'),'project.error.invalidTexturePath');
  return key;
}
async function directoryLayer(base,overlays){
  const entries=new Map();
  async function visit(relative){
    const file=path.join(base,relative);
    let stat;
    try{stat=await fs.lstat(file);}catch(error){if(error.code==='ENOENT')return;throw error;}
    const kind=stat.isSymbolicLink()?'unsafe':stat.isDirectory()?'directory':stat.isFile()?'file':'unsafe';
    entries.set(relative,{key:relative,kind,file,revision:resourceRevision(kind,stat)});
    if(kind!=='directory')return;
    const names=(await fs.readdir(file)).sort();
    for(const name of names)await visit(`${relative}/${name}`);
  }
  for(const root of ['assets',...overlays])await visit(root);
  for(const root of ['pack.mcmeta','pack.png'])await visit(root);
  return entries;
}
async function directoryScope(root,version){
  const meta=await metadata(root);check(meta.version===version,'project.contextChanged');check(meta.schema===2,'project.error.legacyMigrationRequired');
  const config=state(meta),excluded=new Set(config.exclude??[]),base=await activeBase(root,meta);
  const pack=await effectivePackMetadata(await resources(root,meta,true));
  const overlays=overlayEntries(pack).map(entry=>entry?.directory).filter(overlayDirectory);
  const common=await directoryLayer(await folder(root,await resolveDir(root,'resources')),overlays),own=await directoryLayer(base,overlays);
  const effective=new Map([...common].filter(([key,entry])=>!excluded.has(entry.kind==='directory'?key+'/':key)));
  for(const [key,entry] of own)effective.set(key,entry);
  const targets=new Map();
  for(const layer of [common,own])for(const [key,entry] of layer){
    const folded=key.toLowerCase(),matches=targets.get(folded)??[];
    matches.push(entry);targets.set(folded,matches);
  }
  return {base,config,overlays,common,own,effective,targets};
}
async function directoryPlan(root,version,input){
  const {operation,folder:rawFolder,name,destination,fileMode,imageNames,width,height}=input??{};
  check(directoryOps.has(operation),'resource.error.type');
  const scope=await directoryScope(root,version),source=directoryKey(rawFolder,scope.overlays);
  const adding=operation==='addFile'||operation==='addFolder';
  const blankImage=operation==='addFile'&&fileMode==='imageBlank';
  const importedImages=operation==='addFile'&&['imageLocal','imageClipboard'].includes(fileMode);
  check(adding||source&&source!=='assets'&&!scope.overlays.some(overlay=>source===overlay||source===`${overlay}/assets`),'resource.directoryRootProtected');
  check((adding||source)&&(!source||scope.effective.get(source)?.kind==='directory'),'resource.directoryInvalid');
  let target=null;
  if(operation==='rename'||adding&&!blankImage&&!importedImages){check(typeof name==='string','resource.directoryInvalid');segment(name);}
  if(operation==='rename')target=directoryKey(appendKey(parentKey(source),name),scope.overlays);
  if(operation==='addFolder')target=directoryKey(appendKey(source,name),scope.overlays);
  if(operation==='move'){
    const parent=directoryKey(destination,scope.overlays);
    check(!parent||scope.effective.get(parent)?.kind==='directory','resource.directoryInvalid');
    target=directoryKey(appendKey(parent,leafKey(source)),scope.overlays);
  }
  if(operation==='move'||operation==='rename')check(!atOrBelow(target.toLowerCase(),source.toLowerCase()),'resource.directoryInvalid');
  let fileTargets=[];
  if(blankImage)checkDirectoryImageSize(width,height);
  if(importedImages)check(Array.isArray(imageNames)&&imageNames.length>0&&imageNames.length<=directoryImageLimit,'resource.directoryImageInvalid');
  if(operation==='addFile'){
    const names=importedImages?imageNames:[name],unique=new Set();
    fileTargets=names.map(value=>{
      check(typeof value==='string'&&value.trim(),'resource.directoryInvalid');
      segment(value);
      const file=(blankImage||importedImages)&&!/\.png$/i.test(value)?`${value}.png`:value;
      const key=appendKey(source,file),asset=key.startsWith('assets/')?key:key.slice(key.indexOf('/')+1);
      check(key==='pack.png'||key==='pack.mcmeta'||isPackKey(key)&&templateKey(asset),'project.error.invalidTexturePath');
      check(!unique.has(key.toLowerCase()),'resource.directoryImageDuplicate',{name:file});
      unique.add(key.toLowerCase());
      return key;
    });
  }
  const groups=[],conflicts=[],buckets=new Map();
  const projects=adding?new Set():new Set(await listTextureProjects(root,version));
  function group(key){const value={key,steps:[]};groups.push(value);return value;}
  function sourceGroup(key){
    const relative=key.slice(source.length+1),child=relative.split('/')[0];
    const png=child.replace(/\.mcmeta$/i,'');
    const grouping=operation!=='unpack'?source:relative===child&&/\.png\.mcmeta$/i.test(child)&&
      (scope.effective.get(appendKey(source,png))?.kind==='file'||projects.has(appendKey(source,png)))?png:child;
    if(!buckets.has(grouping))buckets.set(grouping,group(grouping));
    return buckets.get(grouping);
  }
  function conflict(groupKey,key,replaceable){
    if(!conflicts.some(item=>item.group===groupKey&&item.path===key))conflicts.push({group:groupKey,path:key,replaceable});
  }
  function addStep(bucket,from,to,kind){
    const current=from?scope.effective.get(from):null;
    if(from)check(current&&current.kind!=='unsafe'&&(kind!=='file'||isPackKey(from)),'project.error.unsafeFile');
    if(to){
      for(let parent=parentKey(to);parent;parent=parentKey(parent)){
        const entries=scope.targets.get(parent.toLowerCase())??[];
        if(entries.some(entry=>entry.key!==parent||entry.kind!=='directory'))conflict(bucket.key,parent,false);
      }
      for(const entry of scope.targets.get(to.toLowerCase())??[]){
        if(entry.key!==to||entry.kind==='unsafe'||entry.kind!==kind)conflict(bucket.key,to,false);
        else if(kind==='file'||adding)conflict(bucket.key,to,kind==='file');
      }
    }
    bucket.steps.push({from,to,kind});
  }
  if(operation==='addFile')for(const key of fileTargets)addStep(group(key),null,key,'file');
  else if(adding)addStep(group(target),null,target,'directory');
  else{
    const selected=[...scope.effective].filter(([key])=>atOrBelow(key,source));
    for(const [key,entry] of selected){
      if(operation==='unpack'&&key===source)continue;
      const relative=key===source?'':key.slice(source.length+1);
      const bucket=sourceGroup(key);
      const next=operation==='delete'?null:operation==='unpack'?appendKey(parentKey(source),relative):relative?`${target}/${relative}`:target;
      if(next&&entry.kind==='directory')directoryKey(next,scope.overlays);
      if(next&&entry.kind==='file'){
        const asset=next.startsWith('assets/')?next:next.slice(next.indexOf('/')+1);
        check(isPackKey(next)&&templateKey(asset),'project.error.invalidTexturePath');
      }
      addStep(bucket,key,next,entry.kind);
    }
  }
  if(!adding){
    for(const key of projects){
      if(!atOrBelow(key,source))continue;
      const bucket=sourceGroup(key);
      const relative=key.slice(source.length+1);
      const existing=bucket.steps.find(step=>step.from===key);
      const next=existing?existing.to:operation==='delete'?null:operation==='unpack'?appendKey(parentKey(source),relative):appendKey(target,relative);
      if(next&&!textureProjectKey(next)){conflict(bucket.key,next,false);continue;}
      const from=await projectPathOrNull(root,version,key);
      const to=next?await projectPathOrNull(root,version,next):null;
      const stamp=file=>fs.lstat(file).then(stat=>{
        check(stat.isFile()&&!stat.isSymbolicLink(),'project.error.unsafeFile');
        return resourceRevision('project',stat);
      }).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      const sourceStamp=await Promise.all([stamp(from),stamp(from+'.meta.json')]);
      const targetStamp=to?await Promise.all([stamp(to),stamp(to+'.meta.json')]):[];
      if(targetStamp.some(Boolean))conflict(bucket.key,next,true);
      bucket.steps.push({from:key,to:next,kind:'project',projectStamp:[sourceStamp,targetStamp]});
    }
  }
  const relevant=new Set([source.toLowerCase(),...groups.flatMap(bucket=>bucket.steps.flatMap(step=>[step.from,step.to].filter(Boolean).map(key=>key.toLowerCase())))]);
  for(const value of [...relevant])for(let parent=parentKey(value);parent;parent=parentKey(parent))relevant.add(parent);
  const signature=JSON.stringify([operation,source,fileMode,blankImage?[width,height]:null,groups,conflicts,[...relevant].sort().map(key=>[key,scope.targets.get(key)?.map(entry=>[entry.key,entry.revision])])]);
  const documents=[...new Set(groups.flatMap(bucket=>bucket.steps.flatMap(step=>[step.from,step.to])).filter(key=>key==='pack.png'||editableResourcePng(key)))];
  return {operation,folder:source,groups,conflicts,signature,documents,scope};
}
async function planDirectory(root,version,input){
  return withTextureLock(root,async()=>{
    const {scope,...plan}=await directoryPlan(root,version,input);
    const decisions=Object.fromEntries(['skip','overwrite'].map(decision=>{
      const groups=acceptedDirectoryGroups(plan,decision),steps=groups.flatMap(group=>group.steps);
      const originals=[...new Set(steps.map(step=>step.from).filter(key=>plan.documents.includes(key)))];
      const destinations=[...new Set(steps.map(step=>step.to).filter(key=>plan.documents.includes(key)&&!originals.includes(key)))];
      return [decision,{groups:groups.map(group=>group.key),originals,destinations}];
    }));
    return {...plan,decisions};
  });
}
function acceptedDirectoryGroups(plan,decision){
  let accepted=plan.groups.filter(bucket=>!plan.conflicts.some(conflict=>conflict.group===bucket.key&&(decision!=='overwrite'||!conflict.replaceable)));
  for(;;){
    const preserved=new Set(plan.groups.filter(bucket=>!accepted.includes(bucket)).flatMap(bucket=>bucket.steps.map(step=>step.from).filter(Boolean)));
    const next=accepted.filter(bucket=>!bucket.steps.some(step=>step.to&&preserved.has(step.to)));
    if(next.length===accepted.length)return accepted;
    accepted=next;
  }
}
async function applyDirectory(root,version,input,expected,decision='skip',bytes=null){
  return withTextureLock(root,()=>withManifestWrite(root,async()=>{
    check(['skip','overwrite'].includes(decision),'resource.error.type');
    const plan=await directoryPlan(root,version,input);
    check(plan.signature===expected,'resource.error.conflict');
    const {scope,operation}=plan,restore=[],temporary=[],hidden=new Set(scope.config.exclude??[]);
    const imageMode=operation==='addFile'&&['imageLocal','imageClipboard'].includes(input.fileMode);
    const imageBytes=new Map();
    if(imageMode){
      check(Array.isArray(bytes)&&bytes.length===plan.groups.length,'resource.directoryImageInvalid');
      check(bytes.every(Buffer.isBuffer),'resource.directoryImageInvalid');
      check(bytes.reduce((total,image)=>total+image.length,0)<=importLimit,'resource.error.size',{limit:importLimit});
      bytes.forEach((image,index)=>{validateDirectoryImage(image);imageBytes.set(plan.groups[index].key,image);});
    }else if(bytes!==null)check(operation==='addFile'&&Buffer.isBuffer(bytes)&&bytes.length<=importLimit,'resource.error.size',{limit:importLimit});
    const accepted=acceptedDirectoryGroups(plan,decision);
    const steps=accepted.flatMap(bucket=>bucket.steps),changes=new Map();
    if(operation==='addFile'&&steps.some(step=>step.to==='pack.mcmeta')){
      const contents=bytes??directoryNewFile('pack.mcmeta');
      check(contents.length<=textLimit,'resource.error.size',{limit:textLimit});
      parsePackMeta(decodeText(contents).text);
    }
    const stage=await fs.mkdtemp(path.join(scope.base,'.rpm-directory-'));
    let failurePath=plan.folder,rollbackFailed=false,view;
    function stageFile(){return path.join(stage,randomUUID());}
    async function makeParent(base,parts){
      let current=base;
      for(const part of parts){
        current=path.join(current,segment(part));
        try{await fs.mkdir(current);const created=current;restore.push([created,()=>fs.rmdir(created)]);}
        catch(error){if(error.code!=='EEXIST')throw error;const stat=await fs.lstat(current);check(stat.isDirectory()&&!stat.isSymbolicLink(),'project.error.linkedResources');}
      }
      return current;
    }
    async function displace(file){
      const stat=await fs.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(!stat)return;
      check(stat.isFile()&&!stat.isSymbolicLink(),'project.error.unsafeFile');
      const prior=stageFile();await fs.rename(file,prior);
      temporary.push(prior);restore.push([file,()=>fs.rename(prior,file)]);
    }
    async function stageContents(from,data){
      const staged=stageFile();temporary.push(staged);
      if(from){
        await cleanSourcePath(from,false);
        await fs.copyFile(from,staged,require('node:fs').constants.COPYFILE_EXCL);
      }
      else await fs.writeFile(staged,data,{flag:'wx'});
      return staged;
    }
    async function materialize(to,staged){
      await displace(to);await fs.link(staged,to);restore.push([to,()=>fs.unlink(to)]);
    }
    try{
      const stagedFiles=new Map(),sourceFiles=new Set();
      for(const step of steps){
        failurePath=step.from??step.to;
        if(step.kind==='directory')continue;
        if(step.kind==='project'){
          const original=await projectPathOrNull(root,version,step.from),records=new Map();
          for(const suffix of ['','.meta.json']){
            const from=original+suffix;
            if(await optionalFile(from)){
              sourceFiles.add(from);
              if(step.to)records.set(suffix,await stageContents(from));
            }
          }
          stagedFiles.set(step,records);
        }else{
          if(step.from){
            const own=scope.own.get(step.from);
            if(own)sourceFiles.add(own.file);
            if(scope.common.has(step.from))hidden.add(step.from);
          }
          if(step.to){
            const source=step.from?scope.effective.get(step.from).file:null;
            const data=imageMode?imageBytes.get(step.to):bytes;
            stagedFiles.set(step,await stageContents(source,source?undefined:data??directoryNewFile(step.to,input)));
          }
        }
      }
      for(const file of sourceFiles){failurePath=file;await displace(file);}
      for(const step of steps){
        failurePath=step.to??step.from;
        if(step.kind==='directory'){
          if(step.to)await makeParent(scope.base,step.to.split('/'));
          continue;
        }
        if(step.kind==='project'){
          if(step.to){
            const destination=textureKey(step.to),parts=['.rpm-projects',version,...destination.slice(1,-1)];
            const parent=await makeParent(await fs.realpath(root),parts);
            const target=path.join(parent,destination.at(-1).replace(/\.png$/,'.rpmtex')),records=stagedFiles.get(step);
            for(const suffix of ['','.meta.json']){
              const staged=records.get(suffix);
              if(staged)await materialize(target+suffix,staged);
              else await displace(target+suffix);
            }
          }
          changes.set(step.from,step.to);
          continue;
        }
        if(step.to){
          const parts=step.to.split('/'),parent=await makeParent(scope.base,parts.slice(0,-1));
          await materialize(path.join(parent,parts.at(-1)),stagedFiles.get(step));
        }
        if(step.from)changes.set(step.from,step.to);
      }
      const removed=steps.filter(step=>step.from&&step.kind==='directory').map(step=>step.from);
      if(operation==='unpack'&&accepted.length===plan.groups.length)removed.push(plan.folder);
      const keptDirectories=new Set(steps.filter(step=>step.to&&step.kind!=='project').map(step=>step.kind==='directory'?step.to:parentKey(step.to)));
      for(const key of keptDirectories)if(parentKey(key))keptDirectories.add(parentKey(key));
      for(const key of [...new Set(removed)].sort((first,second)=>second.split('/').length-first.split('/').length)){
        if(keptDirectories.has(key))continue;
        failurePath=key;
        const own=scope.own.get(key);
        if(own){
          try{await fs.rmdir(own.file);restore.push([own.file,()=>fs.mkdir(own.file)]);}
          catch(error){if(error.code==='ENOTEMPTY'||error.code==='EEXIST')continue;throw error;}
        }
        if(scope.common.has(key))hidden.add(key+'/');
      }
      check((await metadata(root)).version===version,'project.contextChanged');
      if(hidden.size!==(scope.config.exclude??[]).length){
        const manifestFile=path.join(root,manifest),prior=await fs.readFile(manifestFile);
        await updateManifest(root,meta=>variantChange(meta,version,()=>({exclude:[...hidden]})));
        restore.push([manifestFile,()=>atomicTextureWrite(manifestFile,prior)]);
      }
      view=await inspect(root);
    }catch(error){
      for(const [target,undo] of restore.reverse()){
        try{await undo();}catch(cleanup){rollbackFailed=true;error.message+=t('resource.directoryRollbackFailure',{path:target,detail:cleanup.message});}
      }
      throw new OperationError(t('resource.directoryOperation'),failurePath,error);
    }finally{
      if(!rollbackFailed){
        for(const file of temporary)await fs.rm(file,{force:true});
        await fs.rmdir(stage);
      }
    }
    const added=operation==='addFile'?steps.map(step=>step.to):[];
    return {changes:[...changes].map(([from,to])=>({from,to})),skipped:plan.groups.filter(bucket=>!accepted.includes(bucket)).map(bucket=>bucket.key),view,added};
  }));
}
function directoryNewFile(key,input={}){
  if(/\.png$/i.test(key)){
    const {width=1,height=1}=input.fileMode==='imageBlank'?input:{};
    return encodePng(width,height,Buffer.alloc(width*height*4));
  }
  if(key.endsWith('.png.mcmeta'))return Buffer.from('{"animation":{}}\n');
  if(key==='pack.mcmeta')return Buffer.from('{"pack":{"description":"","pack_format":1}}\n');
  if(/\.(json|mcmeta)$/i.test(key))return Buffer.from('{}\n');
  check(textExtension.test(key),'resource.error.type');
  return Buffer.alloc(0);
}
async function exportZip(root,destination){const pack=path.join(root,'pack');return at(t('project.exportAction'),destination,async()=>{const parent=await fs.realpath(path.dirname(destination));const rel=path.relative(await fs.realpath(root),parent);check(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel),'project.error.outsideExport');const keys=(await walk(pack)).filter(key=>!privateTextureKey(key));const meta=JSON.parse(await fs.readFile(await regular(pack,'pack.mcmeta'),'utf8'));check(meta.pack,'project.error.invalidPackMeta');const zip=new Zip();for(const key of keys){zip.addFile(key,await fs.readFile(await regular(pack,key)));}const data=await zip.toBufferPromise();const temp=path.join(parent,randomUUID()+'.tmp');await fs.writeFile(temp,data,{flag:'wx'});try{await fs.rename(temp,destination);}finally{await fs.rm(temp,{force:true});}return destination;});}
async function publish(root,destination){const meta=await metadata(root);if(meta.schema!==2)return exportZip(root,destination);const output=await folder(root,await resolveDir(root,'output'));const parent=await fs.realpath(path.dirname(destination));const rel=path.relative(await fs.realpath(root),parent);check(parent===await fs.realpath(output)||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'project.error.outputOnly');const input=await resources(root,meta);check(JSON.parse(await input.read('pack.mcmeta')).pack,'project.error.invalidPackMeta');const zip=new Zip();for(const key of input.keys)zip.addFile(key,await input.read(key));const temp=path.join(parent,randomUUID()+'.tmp');try{await fs.writeFile(temp,await zip.toBufferPromise(),{flag:'wx'});await fs.rename(temp,destination);}finally{await fs.rm(temp,{force:true});}await log(root,meta.version,t('project.log.export'),destination);return destination;}
async function migrate(root){const meta=await metadata(root);check(meta.schema===undefined,'project.error.notLegacy');const version=segment(meta.version),old=await folder(root,'pack');await walk(old);const names=(await fs.readdir(root)).map(name=>name.toLowerCase());for(const name of ['logs','resources','versions','output'])check(!names.includes(name),'project.error.migrationFolderExists',{name:name});const created=[];try{for(const name of ['logs','resources','versions','output']){const dir=path.join(root,name);await fs.mkdir(dir);created.push(dir);}await fs.cp(old,path.join(root,'versions',version),{recursive:true});await fs.copyFile(path.join(root,manifest),path.join(root,'logs','pre-migration-project.json'));await log(root,version,t('project.log.migrate'),t('project.log.migrateDetail'));await update(root,{schema:2,variants:{[version]:{scope:meta.scope||'',template:meta.template}}});}catch(error){for(const dir of created.reverse())await fs.rm(dir,{recursive:true,force:true});throw error;}}
async function switchVersion(root,id){await update(root,meta=>{check(meta.schema===2&&Object.hasOwn(meta.variants,id),'project.error.unownedVersion');return {version:id};});}
async function addVersion(root,id,format,converted){const meta=await metadata(root);check(meta.schema===2&&!Object.hasOwn(meta.variants,id),'project.error.versionUnavailable');const dir=path.join(await folder(root,await resolveDir(root,'versions')),segment(id)),exclude=[];await fs.mkdir(dir);try{if(converted){const common=await folder(root,await resolveDir(root,'resources'));const shared=new Set((await walk(common)).filter(isPackKey));const result=new Set();for(const entry of converted.zip.getEntries()){if(entry.isDirectory)continue;const key=clean(entry.entryName);if(!isPackKey(key))continue;result.add(key);const data=entry.getData();if(shared.has(key)&&(await fs.readFile(await regular(common,key))).equals(data))continue;const file=path.join(dir,key);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data,{flag:'wx'});}for(const key of shared)if(!result.has(key))exclude.push(key);await log(root,id,t('project.basicConversion'),converted.report);}else{await fs.writeFile(path.join(dir,'pack.mcmeta'),JSON.stringify({pack:{...packFields(format),description:meta.name}},null,2));await log(root,id,t('addVersion'));}await update(root,current=>({version:id,variants:{...current.variants,[id]:{exclude}}}));}catch(error){await fs.rm(dir,{recursive:true,force:true});throw error;}}
async function readTexture(root,key){const meta=await metadata(root),config=state(meta);if(meta.schema!==2)return fs.readFile(await regular(await folder(root,'pack'),key));try{return await fs.readFile(await regular(await folder(root,await resolveDir(root,'versions')+'/'+segment(meta.version)),key));}catch(error){if(error.code!=='ENOENT')throw error;}check(!(config.exclude||[]).includes(key),'project.error.excludedResource');return fs.readFile(await regular(await folder(root,await resolveDir(root,'resources')),key));}
async function locateTexture(root,key){const meta=await metadata(root),config=state(meta);if(meta.schema!==2)return regular(await folder(root,'pack'),key);try{return await regular(await folder(root,await resolveDir(root,'versions')+'/'+segment(meta.version)),key);}catch(error){if(error.code!=='ENOENT')throw error;}check(!(config.exclude||[]).includes(key),'project.error.excludedResource');return regular(await folder(root,await resolveDir(root,'resources')),key);}
async function readOriginalTexture(root,version,key){
  check(editableResourcePng(key),'resource.error.type');
  const {file}=await resourceContext(root,version,key);
  check(file,'project.error.missingResource',{path:key});
  return bounded(file,audioLimit);
}
async function saveTexture(root,key,buffer,version){
  const normalized=String(key||'').replace(/\\/g,'/').replace(/^\/+/,'');
  const overlay=isOverlayTextureKey(normalized);
  check(!overlay||typeof version==='string'&&key===normalized,'project.contextChanged');
  return withTextureLock(root,async()=>writePackTexture(root,version??(await metadata(root)).version,normalized,buffer));
}
async function writePackTexture(root,version,key,bytes){
  check(key==='pack.png'||editableResourcePng(key),'project.error.invalidTexturePath');
  const ctx=await resourceContext(root,version,key);
  if(key!=='pack.png'&&!textureProjectKey(key))check(ctx.file,'project.error.missingResource',{path:key});
  const target=await safeTarget(ctx.base,ctx.parts,true);
  await atomicTextureWrite(target,bytes);
  if(ctx.config.exclude?.includes(key)){
    await update(root,meta=>variantChange(meta,version,config=>({exclude:config.exclude.filter(item=>item!==key)})));
  }
  if(ctx.meta.schema===2)await log(root,version,t('project.log.saveTexture'),`${version} · ${key}`).catch(()=>{});
  return target;
}
const textureOps=new Set();
async function textureProjectPath(root,version,key,create=false){
  const [,namespace,,...parts]=textureKey(key);
  const meta=await metadata(root);check(meta.schema===2&&Object.hasOwn(meta.variants,version),'project.error.invalidVersion');
  let directory=await fs.realpath(root);
  for(const part of ['.rpm-projects',segment(version),namespace,'textures',...parts.slice(0,-1)]){
    directory=path.join(directory,part);
    if(create)await fs.mkdir(directory).catch(error=>{if(error.code!=='EEXIST')throw error;});
    const stat=await fs.lstat(directory);check(stat.isDirectory()&&!stat.isSymbolicLink(),'project.error.linkedTextureProject');
  }
  return path.join(directory,parts.at(-1).replace(/\.png$/,'.rpmtex'));
}
async function optionalFile(file,limit=128*1024*1024){
  try{const stat=await fs.lstat(file);check(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=limit,'project.error.unsafeFile');return await fs.readFile(file);}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function projectPathOrNull(root,version,key){try{return await textureProjectPath(root,version,key);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function hasTextureProject(root,version,key){const file=await projectPathOrNull(root,version,key);return !!file&&!!await optionalFile(file);}
async function listTextureProjects(root,version){
  const meta=await metadata(root);if(meta.schema!==2)return [];check(Object.hasOwn(meta.variants,version),'project.error.invalidVersion');
  let directory;try{await folder(root,'.rpm-projects');directory=await folder(root,'.rpm-projects/'+segment(version));}catch(error){if(error.code==='ENOENT')return [];throw error;}
  return (await walk(directory,'',true)).filter(key=>key.endsWith('.rpmtex')).map(key=>'assets/'+key.replace(/\.rpmtex$/,'.png')).filter(key=>{try{textureKey(key);return true;}catch{return false;}}).sort();
}
const digest=bytes=>bytes?require('node:crypto').createHash('sha256').update(bytes).digest('hex'):null;
async function atomicTextureWrite(file,bytes){
  await optionalFile(file);const temp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(temp,bytes,{flag:'wx'});await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}
}
async function originalTexture(root,version,key){
  textureKey(key);const meta=await metadata(root);check(meta.schema===2&&Object.hasOwn(meta.variants,version),'project.error.invalidVersion');
  const base=await folder(root,await resolveDir(root,'versions')+'/'+segment(version)),shared=await folder(root,await resolveDir(root,'resources'));
  async function read(directory,relative,suffix='',limit){try{return await optionalFile(await textureTarget(directory,relative)+suffix,limit);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
  const exclude=meta.variants[version].exclude??[],attachment=key+'.mcmeta';
  const png=await read(base,key)??(exclude.includes(key)?null:await read(shared,key));
  const sidecar=await read(base,key,'.mcmeta',4*1024*1024)??(exclude.includes(attachment)?null:await read(shared,key,'.mcmeta',4*1024*1024));
  return {png:digest(png),mcmeta:digest(sidecar),text:sidecar?.toString('utf8')??null};
}
async function readTextureProject(root,version,key){
  const file=await projectPathOrNull(root,version,key),bytes=file&&await optionalFile(file);
  const saved=bytes&&await optionalFile(file+'.meta.json',4096),lastExport=saved?JSON.parse(saved):null;
  const {text,...current}=await originalTexture(root,version,key);
  return {snapshot:bytes?require('./texture-project.cjs').decode(bytes):null,revision:digest(bytes),current,lastExport,conflict:!!lastExport&&(current.png!==lastExport.png||current.mcmeta!==lastExport.mcmeta)};
}
async function withTextureLock(root,action){
  const lock=await fs.realpath(root);check(!textureOps.has(lock),'project.error.textureBusy');textureOps.add(lock);
  try{return await action();}finally{textureOps.delete(lock);}
}
async function saveTextureProject(root,version,key,snapshot){return withTextureLock(root,async()=>{
  const bytes=require('./texture-project.cjs').encode(snapshot),file=await textureProjectPath(root,version,key,true);
  await atomicTextureWrite(file,bytes);return {revision:digest(bytes)};
});}
async function exportTextureProject(root,version,key,{forceOverwrite=false,expectedFingerprint,revision}={}){return withTextureLock(root,async()=>{
  const meta=await metadata(root);check(meta.version===version,'project.error.exportCurrentOnly');
  const state=await readTextureProject(root,version,key);check(state.snapshot,'project.error.textureProjectUnsaved');
  check(revision===undefined||revision===state.revision,'project.error.revisionChanged');
  const expected=state.lastExport??expectedFingerprint;
  if(forceOverwrite!==true&&(state.conflict||!expected&&(state.current.png||state.current.mcmeta)||expected&&(expected.png!==state.current.png||expected.mcmeta!==state.current.mcmeta)))return {conflict:true,current:state.current};
  const plan=require('./texture-project.cjs').runExportPipeline(state.snapshot),png=require('./tools/codec.cjs').encodePng(plan.width,plan.height,plan.pixels),previous=await originalTexture(root,version,key);
  const merged=require('./tools/mcmeta.cjs').mergeAnimationMcmeta(previous.text,plan.frameDurationsMs);
  const base=await activeBase(root,meta),target=await textureTarget(base,key,true),file=await textureProjectPath(root,version,key);
  await atomicTextureWrite(target,png);
  try{
    if(merged.jsonText.trim()==='{}'){await optionalFile(target+'.mcmeta');await fs.rm(target+'.mcmeta',{force:true});}
    else await atomicTextureWrite(target+'.mcmeta',Buffer.from(merged.jsonText));
    const {text,...fingerprint}=await originalTexture(root,version,key);await atomicTextureWrite(file+'.meta.json',Buffer.from(JSON.stringify(fingerprint)));
  }catch(error){throw localizedError('project.error.textureExportPartial',{detail:error.message});}
  return {conflict:false,warnings:merged.warnings,revision:state.revision};
});}
function textureKey(key){
  const parts=typeof key==='string'?key.split('/'):[];
  check(parts.length>=4&&parts[0]==='assets'&&parts[2]==='textures'&&parts.slice(1).every(part=>validAssetSegment(part)&&!part.includes('..')&&!part.endsWith('.')&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))&&/^[a-z0-9_.-]+\.png$/.test(parts.at(-1)),'project.error.textureName');
  return parts;
}
async function textureTarget(base,key,create=false){return safeTarget(base,textureKey(key),create);}
async function safeTarget(base,parts,create=false,onCreate){
  let directory=await fs.realpath(base);
  for(const part of parts.slice(0,-1)){
    directory=path.join(directory,part);
    if(create){
      try{await fs.mkdir(directory);onCreate?.(directory);}
      catch(error){if(error.code!=='EEXIST')throw error;}
    }
    const stat=await fs.lstat(directory);check(stat.isDirectory()&&!stat.isSymbolicLink(),'project.error.linkedResources');
  }
  return path.join(directory,parts.at(-1));
}
const textLimit=4*1024*1024,audioLimit=16*1024*1024;
const revision=bytes=>createHash('sha256').update(bytes).digest('hex');
function resourceParts(key){check(typeof key==='string'&&isPackKey(key),'project.error.invalidTexturePath');return clean(key).split('/');}
async function resourceFile(base,parts){
  try{const file=await safeTarget(base,parts),stat=await fs.lstat(file);check(stat.isFile()&&!stat.isSymbolicLink(),'project.error.unsafeFile');return file;}catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function resourceContext(root,version,key,sourceMeta){
  const parts=resourceParts(key),meta=sourceMeta??await metadata(root);check(meta.version===version,'project.contextChanged');
  const base=await activeBase(root,meta),config=state(meta),own=await resourceFile(base,parts);
  const shared=meta.schema===2?await folder(root,await resolveDir(root,'resources')):null;
  const common=shared?await resourceFile(shared,parts):null;
  return {parts,meta,base,shared,config,own,common,file:own||(config.exclude?.includes(key)?null:common)};
}
async function bounded(file,limit){
  const handle=await fs.open(file,'r');
  try{const stat=await handle.stat();check(stat.isFile()&&stat.size<=limit,'resource.error.size',{limit});const bytes=Buffer.alloc(stat.size+1);let total=0;while(total<bytes.length){const {bytesRead}=await handle.read(bytes,total,bytes.length-total,total);if(!bytesRead)break;total+=bytesRead;}check(total<=limit&&total===stat.size,'resource.error.conflict');return bytes.subarray(0,total);}finally{await handle.close();}
}
function decodeText(bytes){
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw localizedError('resource.error.utf8');}
  const bom=bytes.subarray(0,3).equals(Buffer.from([239,187,191])),eol=text.match(/\r\n|\n|\r/)?.[0]??'\n';
  return {text,bom,eol,size:bytes.length,rev:revision(bytes)};
}
async function readText(root,version,key){
  check(textExtension.test(key),'resource.error.type');const {file}=await resourceContext(root,version,key);
  check(file,'project.error.missingResource',{path:key});return decodeText(await bounded(file,textLimit));
}
async function textLayers(ctx){
 const read=async file=>file?decodeText(await bounded(file,textLimit)):null;
 const [own,shared]=await Promise.all([read(ctx.own),read(ctx.common)]);
 return {own,shared,effective:ctx.file?(ctx.own?own:shared):null};
}
async function readTextLayers(root,version,key){check(textExtension.test(key),'resource.error.type');return textLayers(await resourceContext(root,version,key));}
async function readOverlayTextLayers(root,version,key){
  const base=await readTextLayers(root,version,key);
  const metadata=await readTextLayers(root,version,'pack.mcmeta');
  let pack;
  try{pack=JSON.parse(metadata.effective?.text??'null');}catch(error){if(!(error instanceof SyntaxError))throw error;}
  for(const scope of effectiveOverlayScopes(pack,version)){
    const overlayKey=`${scope}/${key}`,layers=await readTextLayers(root,version,overlayKey);
    if(layers.effective)return {key:overlayKey,layers};
  }
  return {key,layers:base};
}
function effectiveOverlayScopes(pack,version,layer=null){
  const entries=overlayEntries(pack).filter(entry=>overlayDirectory(entry?.directory));
  const selected=layer?entries.findIndex(entry=>entry.directory===layer):-1;
  const format=resolveVersionFormat(version)??pack?.pack?.min_format??pack?.pack?.pack_format;
  const includes=(range,value)=>range&&compareFormat(range[0],value)<=0&&compareFormat(range[1],value)>=0;
  const selectedRange=selected>=0?formatRange(entries[selected],true):null;
  const effectiveFormat=selectedRange&&!includes(selectedRange,format)?selectedRange[0]:format;
  return (selected>=0?entries.slice(0,selected):entries).filter(entry=>includes(formatRange(entry,true),effectiveFormat)).reverse().map(entry=>entry.directory);
}
const pngDataUrl=bytes=>'data:image/png;base64,'+bytes.toString('base64');
async function sidecarImage(root,version,key,template){
  check(typeof key==='string'&&/\.png\.mcmeta$/i.test(key),'resource.error.type');
  const sidecar=await resourceContext(root,version,key);
  check(sidecar.file,'project.error.missingResource',{path:key});
  const parts=sidecar.parts,layer=parts[0]==='assets'?null:parts[0];
  const asset=parts.slice(layer?1:0).join('/').slice(0,-'.mcmeta'.length);
  check(asset.startsWith('assets/'),'resource.error.type');
  const packFile=await resourceContext(root,version,'pack.mcmeta');
  let pack;
  if(packFile.file){
    try{pack=JSON.parse(decodeText(await bounded(packFile.file,textLimit)).text);}
    catch(error){if(!(error instanceof SyntaxError))throw error;}
  }
  const scopes=new Set([...(layer?[layer]:[]),...effectiveOverlayScopes(pack,version,layer),null]);
  function imageData(bytes){
    check(bytes.length>=24&&bytes.readUInt32BE(0)===0x89504e47&&bytes.readUInt32BE(4)===0x0d0a1a0a,'main.error.pngData');
    const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
    check(width>0&&height>0&&width*height<=16*1024*1024,'main.error.pngData');
    return pngDataUrl(bytes);
  }
  for(const scope of scopes){
    const candidate=scope?`${scope}/${asset}`:asset;
    const ctx=await resourceContext(root,version,candidate);
    if(ctx.file)return {dataUrl:imageData(await bounded(ctx.file,16*1024*1024)),kind:scope?'overlay':'project',layer:scope,key:candidate};
  }
  const matched=await template(asset);
  if(!matched)return null;
  check(matched.bytes.length<=16*1024*1024,'resource.error.size',{limit:16*1024*1024});
  return {dataUrl:imageData(matched.bytes),kind:matched.kind,key:asset};
}
const resourceRevision=(origin,stat)=>`${origin}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
async function readThumbnails(root,version,keys,resize,expected){
  const meta=await metadata(root);check(meta.version===version,'project.contextChanged');
  const base=await activeBase(root,meta),excluded=new Set(state(meta).exclude);
  const shared=meta.schema===2?await folder(root,await resolveDir(root,'resources')):null;
  const result=Object.create(null);
  for(const key of new Set(keys)){
    result[key]=null;
    if(typeof key!=='string'||!isPackKey(key)||!/\.png$/i.test(key))continue;
    const parts=resourceParts(key);
    if(parts.some(part=>!part||/[\\:\0]|[. ]$/.test(part)))continue;
    try{
      const own=await resourceFile(base,parts);
      const file=own||(shared&&!excluded.has(key)?await resourceFile(shared,parts):null);
      if(!file)continue;
      const stat=await fs.lstat(file),origin=own?'version':'shared';
      if(stat.size>audioLimit)continue;
      const revision=resourceRevision(origin,stat);
      if(expected&&expected[key]!==revision)continue;
      const bytes=await bounded(file,audioLimit);
      if(resourceRevision(origin,await fs.lstat(file))!==revision)continue;
      const thumbnail=resize?resize(bytes):bytes;
      if(thumbnail)result[key]=pngDataUrl(thumbnail);
    }catch(error){if(error.code!=='ENOENT'&&error.messageKey!=='resource.error.size'&&error.messageKey!=='resource.error.conflict')throw error;}
  }
  return result;
}
const objectValue=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const overlayEntries=meta=>Array.isArray(meta?.overlays?.entries)?meta.overlays.entries:[];
function parsePackMeta(text){
  let packMeta;
  try{packMeta=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw localizedError('resource.error.json');}
  check(objectValue(packMeta?.pack),'project.error.invalidPackMeta');
  return packMeta;
}
async function packInfoSourceVersions(root){
  const meta=await metadata(root);state(meta);
  return {name:meta.name,versions:meta.schema===2?Object.keys(meta.variants):[meta.version]};
}
function previewCover(bytes){
  if(!bytes)return null;
  const {width,height}=decodePng(bytes,{maxPixels:4096**2});
  return {dataUrl:pngDataUrl(bytes),width,height,size:bytes.length};
}
async function previewPackInfoSource(root,version){
  const meta=await metadata(root);state(meta);
  check(meta.schema===2?Object.hasOwn(meta.variants,version):meta.version===version,'project.error.unownedVersion');
  const source={...meta,version};
  const [info,cover]=await Promise.all(['pack.mcmeta','pack.png'].map(key=>resourceContext(root,version,key,source)));
  const packMeta=info.file?parsePackMeta(decodeText(await bounded(info.file,textLimit)).text):{};
  return {name:meta.name,author:sourceAuthor(meta.author,packMeta),packMeta,
    cover:previewCover(cover.file?await bounded(cover.file,audioLimit):null)};
}
function sourceAuthor(author,packMeta){
  return [author,packMeta.author,packMeta.pack?.author].find(value=>typeof value==='string'&&value.trim())??null;
}
async function previewExternalPackInfo(source,kind){
  check(kind==='zip'||kind==='folder','resource.error.type');
  const actual=await cleanSourcePath(source,kind==='folder');
  const zip=kind==='zip'?new Zip(await readSourceFile(actual,importLimit)):null;
  const entries=zip?limitedArchiveEntries(zip):null;
  async function read(key,limit){
    if(!zip){
      const file=await resourceFile(actual,[key]);
      return file?readSourceFile(file,limit):null;
    }
    const candidates=entries.filter(entry=>entry.entryName.toLowerCase()===key);
    check(candidates.length<=1,'project.error.duplicateZipPath');
    const [entry]=candidates;if(!entry)return null;
    check(!entry.isDirectory&&((entry.attr>>>16)&0xf000)!==0xa000,'project.error.unsafeFile');
    check(entry.header.size<=limit,'resource.error.size',{limit});
    const bytes=entry.getData();
    check(bytes.length<=limit,'resource.error.size',{limit});
    return bytes;
  }
  const info=await read('pack.mcmeta',textLimit);check(info,'project.error.missingPackMeta');
  const packMeta=parsePackMeta(decodeText(info).text);
  return {name:kind==='zip'?path.basename(actual,path.extname(actual)):path.basename(actual),author:sourceAuthor(null,packMeta),
    packMeta,cover:previewCover(await read('pack.png',audioLimit))};
}
async function readPackInfo(root,version){
  const ctx=await resourceContext(root,version,'pack.mcmeta');
  const current=(await textLayers(ctx)).effective;
  const packMeta=current?parsePackMeta(current.text):{};
  const features=versionFeatures(resolveVersionFormat(version)===undefined?(packMeta.pack?.min_format??packMeta.pack?.pack_format):version);
  return {name:ctx.meta.name,author:ctx.meta.author??packMeta.author??packMeta.pack?.author??'',version,
    legacy:ctx.meta.schema!==2,
    packMetaRev:current?.rev??null,manifestFields:{name:ctx.meta.name,author:ctx.meta.author??null},packMeta,versionFeatures:features};
}
async function savePackInfo(root,version,payload,expectedRev,expectedManifest){
  return withTextureLock(root,()=>withManifestWrite(root,async()=>{
    const ctx=await resourceContext(root,version,'pack.mcmeta'),layers=await textLayers(ctx),current=layers.effective;
    check(expectedRev===undefined||(current?.rev??null)===expectedRev,'resource.error.conflict');
    function checkManifestFields(meta){
      for(const field of ['name','author']){
        if(expectedManifest!==undefined&&Object.hasOwn(payload,field)){
          check(expectedManifest?.[field]===(meta[field]??null),'resource.error.conflict');
        }
      }
    }
    checkManifestFields(ctx.meta);
    const packMeta=current?parsePackMeta(current.text):{pack:{}};
    const settings={};
    if(Object.hasOwn(payload,'name')){
      check(typeof payload.name==='string','project.error.invalidManifest');
      settings.name=segment(payload.name.trim());
    }
    if(Object.hasOwn(payload,'author')){
      check(typeof payload.author==='string','project.error.invalidManifest');
      settings.author=payload.author;
    }
    if(objectValue(payload.rawExtra)){
      for(const [key,value] of Object.entries(payload.rawExtra)){
        if(['pack','overlays','filter','language','author','__proto__'].includes(key))continue;
        if(value===null)delete packMeta[key];else packMeta[key]=value;
      }
    }
    if(objectValue(payload.pack)){
      for(const field of ['description','pack_format','supported_formats','min_format','max_format']){
        if(Object.hasOwn(payload.pack,field)){
          if(payload.pack[field]===null&&field!=='description')delete packMeta.pack[field];else packMeta.pack[field]=payload.pack[field];
        }
      }
      if(['pack_format','supported_formats','min_format','max_format'].some(field=>Object.hasOwn(payload.pack,field))){
        const pack=packMeta.pack;
        if(pack.min_format!==undefined||pack.max_format!==undefined){
          const modern=completeFormatRange(pack.min_format,pack.max_format);
          check(modern,'project.diagnose.invalidFormatRange');
          const legacy=legacyFormatRange(pack.supported_formats??pack.pack_format);
          const hasLegacy=pack.supported_formats!==undefined||pack.pack_format!==undefined;
          if(hasLegacy){
            const [min,max]=modern;
            check(legacy&&min[0]<=64&&legacy[0][0]===min[0]&&Math.min(64,legacy[1][0])===Math.min(64,max[0])&&
              (pack.pack_format===undefined||Number.isInteger(pack.pack_format)&&pack.pack_format>=legacy[0][0]&&pack.pack_format<=Math.min(64,legacy[1][0])),
            'packInfo.formatRangeConflict');
          }
        }
      }
    }
    for(const field of ['overlays','filter','language']){
      if(!Object.hasOwn(payload,field))continue;
      const value=payload[field],list=field==='overlays'?value?.entries:field==='filter'?value?.block:undefined;
      if(!objectValue(value)||!Object.keys(value).length||Object.keys(value).length===1&&Array.isArray(list)&&!list.length)delete packMeta[field];
      else packMeta[field]=value;
    }
    if(Object.hasOwn(settings,'author')&&payload.syncAuthorToPackMeta!==false){
      if(settings.author)packMeta.author=settings.author;else delete packMeta.author;
    }
    const ensure=payload.ensureOverlayDirs?overlayEntries(packMeta).map(entry=>entry?.directory):[];
    for(const directory of ensure)check(overlayDirectory(directory),'project.error.invalidTexturePath');
    const cover=payload.cover;
    let coverBytes,coverContext;
    if(cover!==undefined){
      check(objectValue(cover)&&(cover.expectedRevision===null||typeof cover.expectedRevision==='string'),'resource.error.type');
      coverBytes=packCoverBytes(cover.dataUrl);
      coverContext=await resourceContext(root,version,'pack.png');
      const currentCover=await readPackCover(root,version,cover.expectedRevision??undefined);
      check(cover.expectedRevision===null?currentCover.status==='missing':currentCover.status==='unchanged','resource.error.conflict');
      if(coverContext.config.exclude?.includes('pack.png')){
        settings.variants={...ctx.meta.variants,[version]:{...ctx.config,exclude:ctx.config.exclude.filter(key=>key!=='pack.png')}};
      }
    }
    const restore=[];
    async function replace(file,previous,write){
      await write();
      restore.push(()=>previous?atomicTextureWrite(file,previous):fs.unlink(file));
    }
    try{
      if(!current||JSON.stringify(packMeta)!==JSON.stringify(parsePackMeta(current.text))){
        const target=path.join(ctx.base,'pack.mcmeta'),prior=ctx.own?await bounded(ctx.own,textLimit):null;
        await replace(target,prior,()=>writeTextUnlocked(root,version,'pack.mcmeta',JSON.stringify(packMeta,null,2)+'\n',current?.rev,{
          createIfMissing:!current,layerRevs:{own:layers.own?.rev??null,shared:layers.shared?.rev??null},
          sharedActive:!!layers.shared&&current===layers.shared}));
      }
      if(coverContext){
        const target=path.join(coverContext.base,'pack.png'),prior=coverContext.own?await bounded(coverContext.own,audioLimit):null;
        const latest=await readPackCover(root,version,cover.expectedRevision??undefined);
        check(cover.expectedRevision===null?latest.status==='missing':latest.status==='unchanged','resource.error.conflict');
        await replace(target,prior,()=>atomicTextureWrite(target,coverBytes));
      }
      if(Object.keys(settings).length){
        const target=path.join(root,manifest),prior=await fs.readFile(target);
        await replace(target,prior,()=>updateManifest(root,meta=>{checkManifestFields(meta);return settings;}));
      }
      for(const directory of ensure)await safeTarget(ctx.base,[directory,'assets','minecraft','placeholder'],true,created=>{
        restore.push(()=>fs.rmdir(created));
      });
      return {info:await readPackInfo(root,version),view:await inspect(root)};
    }catch(error){
      for(const undo of restore.reverse()){
        try{await undo();}catch(cleanup){error.message+=t('project.error.cleanup',{path:root,detail:cleanup.message});}
      }
      throw error;
    }
  }));
}
async function readPackCover(root,version,expectedRevision){
  let entry='unknown',rev;
  try{
    const meta=await metadata(root);check(meta.version===version,'project.contextChanged');
    const base=await activeBase(root,meta),shared=meta.schema===2&&!state(meta).exclude?.includes('pack.png')?await folder(root,await resolveDir(root,'resources')):null;
    for(const [directory,origin] of [[base,'version'],[shared,'shared']]){
      if(!directory)continue;
      const file=path.join(directory,'pack.png');
      const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
      if(!stat)continue;
      entry=stat.isFile()?'file':stat.isDirectory()?'directory':'other';
      rev=resourceRevision(origin,stat);
      if(rev===expectedRevision)return {status:'unchanged',revision:rev};
      check(entry==='file','project.error.unsafeFile');
      const bytes=await bounded(await regular(directory,'pack.png'),audioLimit);
      const {width,height}=decodePng(bytes,{maxPixels:4096**2});
      return {status:'ready',revision:rev,dataUrl:pngDataUrl(bytes),width,height,size:bytes.length,origin};
    }
    return {status:'missing'};
  }catch(error){return {status:'error',entry,revision:rev,message:error.message};}
}
function packCoverBytes(pngBytesOrDataUrl,resizeTo){
  let bytes=pngBytesOrDataUrl;
  if(typeof bytes==='string'){
    check(bytes.length<=Math.ceil(audioLimit/3)*4+22&&/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(bytes),'resource.error.type');
    bytes=Buffer.from(bytes.slice(22),'base64');
  }
  check(bytes instanceof Uint8Array&&bytes.byteLength<=audioLimit,'resource.error.type');
  bytes=Buffer.from(bytes);
  const {width,height,data}=decodePng(bytes,{maxPixels:4096**2});
  if(resizeTo!==undefined&&resizeTo!==null){
    check(Number.isInteger(resizeTo)&&resizeTo>0&&resizeTo<=1024,'resource.error.type');
    const side=Math.min(width,height),left=Math.floor((width-side)/2),top=Math.floor((height-side)/2);
    const resized=Buffer.alloc(resizeTo**2*4);
    for(let row=0;row<resizeTo;row++)for(let column=0;column<resizeTo;column++){
      const source=(top+Math.floor((row+0.5)*side/resizeTo))*width+left+Math.floor((column+0.5)*side/resizeTo);
      resized.set(data.subarray(source*4,source*4+4),(row*resizeTo+column)*4);
    }
    bytes=encodePng(resizeTo,resizeTo,resized);
  }
  return bytes;
}
async function savePackCover(root,version,pngBytesOrDataUrl,resizeTo){
  const bytes=packCoverBytes(pngBytesOrDataUrl,resizeTo);
  return withTextureLock(root,async()=>{
    await writePackTexture(root,version,'pack.png',bytes);
    return {cover:await readPackCover(root,version),view:await inspect(root)};
  });
}
async function deletePackCover(root,version){
  return withTextureLock(root,async()=>{
    const meta=await metadata(root);check(meta.version===version,'project.contextChanged');
    const config=state(meta),parts=['pack.png'],own=await resourceFile(await activeBase(root,meta),parts);
    if(meta.schema===2&&!config.exclude?.includes('pack.png')&&await resourceFile(await folder(root,await resolveDir(root,'resources')),parts)){
      const exclude=[...(config.exclude??[]),'pack.png'];
      await update(root,current=>variantChange(current,version,()=>({exclude})));
    }
    if(own)await fs.unlink(own);
    return {view:await inspect(root)};
  });
}
const resourceTemplates={
  'sounds.json':[/^sounds\.json$/,null,()=>({example:{sounds:['minecraft:example']}})],
  atlases:[/^atlases\/.+\.json$/,'atlases',()=>({sources:[]})],
  blockstates:[/^blockstates\/.+\.json$/,null,()=>({variants:{'':{model:'minecraft:block/stone'}}})],
  models_item:[/^models\/item\/.+\.json$/,null,features=>({parent:'minecraft:item/generated',textures:{layer0:`minecraft:${features.flattenedTextures?'item':'items'}/stick`}})],
  models_block:[/^models\/block\/.+\.json$/,null,features=>({parent:'minecraft:block/cube_all',textures:{all:`minecraft:${features.flattenedTextures?'block':'blocks'}/stone`}})],
  items:[/^items\/.+\.json$/,'clientItemsAndEquipment',()=>({model:{type:'minecraft:model',model:'minecraft:item/stick'}})],
  equipment:[/^equipment\/.+\.json$/,'clientItemsAndEquipment',()=>({layers:{humanoid:[{texture:'minecraft:iron'}]}})],
  font:[/^font\/.+\.json$/,'flattenedTextures',()=>({providers:[]})],
  particles:[/^particles\/.+\.json$/,null,()=>({textures:['minecraft:generic_0']})],
  post_effect:[/^post_effect\/.+\.json$/,'postEffect',()=>({targets:{},passes:[]})],
  splashes:[/^texts\/splashes\.txt$/,null,()=>'Minecraft!\n'],
  mcmeta_animation:[/^textures\/.+\.png\.mcmeta$/,null,()=>({animation:{frametime:1}})],
  mcmeta_gui:[/^textures\/gui\/sprites\/.+\.png\.mcmeta$/,'guiSprites',()=>({gui:{scaling:{type:'stretch'}}})]
};
async function createResourceTemplate(root,version,templateKind,targetKey){
  return withTextureLock(root,async()=>{
    const ctx=await resourceContext(root,version,targetKey),offset=ctx.parts[1]==='assets'?1:0;
    const relative=ctx.parts.slice(offset+2).join('/');
    const features=versionFeatures(version);
    const template=Object.hasOwn(resourceTemplates,templateKind)?resourceTemplates[templateKind]:null;
    check(template&&ctx.parts[offset]==='assets'&&template[0].test(relative),'resource.error.type');
    if(offset){
      const {packMeta}=await readPackInfo(root,version);
      const entry=overlayEntries(packMeta).find(item=>item?.directory===ctx.parts[0]);
      const format=entry&&formatRange(entry,true)?.[0];
      if(format)Object.assign(features,versionFeatures(format));
    }
    check(!template[1]||features[template[1]],'resource.error.type');
    check(!ctx.own&&!ctx.common,'resource.error.conflict');
    const initial=template[2](features);
    await writeTextUnlocked(root,version,targetKey,typeof initial==='string'?initial:JSON.stringify(initial,null,2)+'\n',undefined,{createIfMissing:true});
    return {key:targetKey,view:await inspect(root)};
  });
}
async function writeText(root,version,key,text,expectedRev,options={}){
 return withTextureLock(root,()=>writeTextUnlocked(root,version,key,text,expectedRev,options));
}
async function writeTextUnlocked(root,version,key,text,expectedRev,options){
  check(typeof text==='string'&&textExtension.test(key),'resource.error.type');
  const ctx=await resourceContext(root,version,key),{base,parts,file,common}=ctx;
  async function checkLayers(current){if(options.layerRevs){const {own,shared,effective}=await textLayers(current);check((own?.rev??null)===options.layerRevs.own&&(shared?.rev??null)===options.layerRevs.shared&&(!!shared&&effective===shared)===options.sharedActive,'resource.error.conflict');}}
  await checkLayers(ctx);
  check(options.createIfMissing?!file&&(!common||ctx.config.exclude?.includes(key)||options.layerRevs):!!file,'resource.error.conflict');
  const old=file?decodeText(await bounded(file,textLimit)):null;
  if(expectedRev!==undefined)check(old?.rev===expectedRev,'resource.error.conflict');
  if(/\.(json|mcmeta)$/i.test(key)){
    let data;try{data=JSON.parse(text);}catch{throw localizedError('resource.error.json');}
    if(key.toLowerCase()==='pack.mcmeta')check(data?.pack&&typeof data.pack==='object'&&!Array.isArray(data.pack),'project.error.invalidPackMeta');
  }
  const bytes=Buffer.from((old?.bom?'\uFEFF':'')+text.replace(/\r\n|\r|\n/g,old?.eol??'\n'));
  check(bytes.length<=textLimit,'resource.error.size',{limit:textLimit});
  const target=await safeTarget(base,parts,true),temp=target+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(temp,bytes,{flag:'wx'});
    const latest=await resourceContext(root,version,key);
    await checkLayers(latest);
    check(old?latest.file&&revision(await bounded(latest.file,textLimit))===old.rev:!latest.file&&(!latest.common||latest.config.exclude?.includes(key)||options.layerRevs),'resource.error.conflict');
    if(options.createIfMissing)await fs.link(temp,target);else await fs.rename(temp,target);
  }finally{await fs.rm(temp,{force:true});}
  return {rev:revision(bytes),size:bytes.length};
}
async function readAudio(root,version,key){
  check(/\.ogg$/i.test(key),'resource.error.type');const {file}=await resourceContext(root,version,key);
  check(file,'project.error.missingResource',{path:key});const bytes=await bounded(file,audioLimit);
  check(bytes.subarray(0,4).toString()==='OggS','resource.error.ogg');return bytes;
}
async function operateResource(root,version,op,key,targetKey,expectedRev){
  check(['rename','move','duplicate','delete'].includes(op),'project.error.unknownTextureAction');
  const parts=resourceParts(key),targetParts=op==='delete'?null:resourceParts(targetKey);
  check(key.toLowerCase()!=='pack.mcmeta'||op==='duplicate','resource.error.protected');
  const meta=await metadata(root);
  if(textureProjectKey(key)&&meta.schema===2){
    if(targetParts){check(textureProjectKey(targetKey),'resource.error.type');if(op==='rename')check(parts.slice(0,-1).join('/')===targetParts.slice(0,-1).join('/'),'project.error.invalidDestination');if(op==='move')check(parts.at(-1)===targetParts.at(-1),'project.error.invalidDestination');}
    return operateTexture(root,key,op==='duplicate'?'copy':op,{name:targetParts?.at(-1),namespace:targetParts?.[1],directory:targetParts?.slice(3,-1).join('/'),targetKey,version,expectedRev});
  }
  return withTextureLock(root,async()=>{
    const ctx=await resourceContext(root,version,key);check(ctx.file,'project.error.missingResource',{path:key});
    if(expectedRev!==undefined)check(revision(await fs.readFile(ctx.file))===expectedRev,'resource.error.conflict');
    if(targetParts)check(!(await resources(root,ctx.meta,true)).keys.some(item=>item.toLowerCase()===targetKey.toLowerCase()),'project.error.destinationExists');
    const target=targetParts?await safeTarget(ctx.base,targetParts,true):null;
    const backup=ctx.own&&op!=='duplicate'?ctx.own+'.'+randomUUID()+'.tmp':null;
    let copied=false,removed=false;
    try{
      if(target){await fs.copyFile(ctx.file,target,require('node:fs').constants.COPYFILE_EXCL);copied=true;}
      if(backup){await fs.rename(ctx.own,backup);removed=true;}
      if(ctx.common&&op!=='duplicate')await update(root,meta=>variantChange(meta,version,config=>({exclude:[...new Set([...(config.exclude||[]),key])]})));
    }catch(error){if(removed)await fs.rename(backup,ctx.own);if(copied)await fs.unlink(target);throw error;}
    if(removed)await fs.unlink(backup);
    return {key,nextKey:targetParts?targetKey:null};
  });
}
async function createFromReference(root,version,key,readAsset){
  textureKey(key);
  const png=await readAsset(version,key);
  if(!png)return false;
  const sidecar=await readAsset(version,key+'.mcmeta');
  return withTextureLock(root,async()=>{
    const meta=await metadata(root);
    check(meta.version===version,'project.contextChanged');
    const input=await resources(root,meta);
    if(input.keys.includes(key))return true;
    const base=await folder(root,meta.schema===2?(await resolveDir(root,'versions'))+'/'+segment(version):'pack');
    const target=await textureTarget(base,key,true);
    let wroteSidecar=false;
    await fs.writeFile(target,png,{flag:'wx'});
    try{
      if(sidecar){await fs.writeFile(target+'.mcmeta',sidecar,{flag:'wx'});wroteSidecar=true;}
      if(meta.schema===2&&state(meta).exclude?.includes(key)){
        await update(root,current=>variantChange(current,version,config=>({exclude:config.exclude.filter(item=>item!==key)})));
      }
    }catch(error){if(wroteSidecar)await fs.unlink(target+'.mcmeta');await fs.unlink(target);throw error;}
    return true;
  });
}
async function operateTexture(root,key,operation,options={},companions=()=>[]){
  const parts=textureKey(key),lock=await fs.realpath(root);
  check(!textureOps.has(lock),'project.error.textureBusy');textureOps.add(lock);
  try{
    const meta=await metadata(root),config=state(meta);check(meta.schema===2,'project.error.legacyMigrationRequired');
    if(options.version!==undefined)check(meta.version===options.version,'project.contextChanged');
    const base=await activeBase(root,meta),shared=await folder(root,await resolveDir(root,'resources'));
    const activeFile=await textureTarget(base,key).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    const optional=async file=>{if(!file)return false;try{const stat=await fs.lstat(file);check(stat.isFile()&&!stat.isSymbolicLink(),'project.error.linkedResourceFile');return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
    const own=await optional(activeFile),sharedFile=await textureTarget(shared,key).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    const common=await optional(sharedFile);
    check(own||common&&!(config.exclude||[]).includes(key),'project.error.textureMissing');
    const source=own?activeFile:sharedFile,keys=new Set((await resources(root,meta,true)).keys.map(item=>item.toLowerCase()));
    if(options.expectedRev!==undefined)check(revision(await fs.readFile(source))===options.expectedRev,'resource.error.conflict');
    const parent=parts.slice(0,-1).join('/'),filename=parts.at(-1);let next=null;
    if(operation==='rename'){
      const name=options.name;check(typeof name==='string'&&validAssetSegment(name),'project.error.invalidFilename');next=`${parent}/${name.endsWith('.png')?name:name+'.png'}`;
    }else if(operation==='move'){
      check(typeof options.namespace==='string'&&typeof options.directory==='string','project.error.invalidDestination');
      next=`assets/${options.namespace}/textures/${options.directory?options.directory+'/':''}${filename}`;
      check(validAssetSegment(options.namespace),'project.error.invalidNamespace');
    }else if(operation==='copy'){
      if(options.targetKey)next=options.targetKey;
      else{
        const reserved=new Set(Array.isArray(options.reservedPaths)?options.reservedPaths
          .filter(key=>typeof key==='string').map(key=>key.trim().replaceAll('\\','/').toLowerCase()):[]);
        const stem=filename.slice(0,-4);let sequence=1;
        do{next=`${parent}/${stem}_copy${sequence===1?'':'_'+sequence}.png`;sequence++;}
        while(keys.has(next)||keys.has(next+'.mcmeta')||reserved.has(next));
      }
    }else check(operation==='delete','project.error.unknownTextureAction');
    if(next===key)return {key,nextKey:next};
    if(next){textureKey(next);check(!keys.has(next)&&!keys.has(next+'.mcmeta'),'project.error.destinationExists');}
    const suffixes=['', '.mcmeta',...await companions({root,key,nextKey:next,operation})];
    check(suffixes.every(suffix=>suffix===''||/^\.[a-z0-9.-]+$/.test(suffix)&&!suffix.includes('..')),'project.error.sidecarSuffix');
    const target=next?await textureTarget(base,next,true):null,created=[],removed=[];
    try{
      const projectFile=await projectPathOrNull(root,meta.version,key);
      if(projectFile&&await optionalFile(projectFile)){
        const destination=next?await textureProjectPath(root,meta.version,next,true):null;
        for(const suffix of ['', '.meta.json']){
          const from=projectFile+suffix,bytes=await optionalFile(from);if(!bytes)continue;
          if(destination){await fs.writeFile(destination+suffix,bytes,{flag:'wx'});created.push(destination+suffix);}
          if(operation!=='copy'){const temporary=from+'.'+randomUUID()+'.tmp';await fs.rename(from,temporary);removed.push([from,temporary]);}
        }
      }
      for(const suffix of new Set(suffixes)){
        const activeCompanion=own&&await optional(source+suffix),commonCompanion=sharedFile&&!(config.exclude||[]).includes(key+suffix)&&await optional(sharedFile+suffix);
        const from=activeCompanion?source+suffix:commonCompanion?sharedFile+suffix:null;if(!from)continue;
        if(target){await fs.copyFile(from,target+suffix,require('node:fs').constants.COPYFILE_EXCL);created.push(target+suffix);}
        if(activeCompanion&&operation!=='copy'){const temporary=from+'.'+randomUUID()+'.tmp';await fs.rename(from,temporary);removed.push([from,temporary]);}
      }
      if(operation!=='copy'&&sharedFile){
        const hidden=[];for(const suffix of new Set(suffixes))if(await optional(sharedFile+suffix))hidden.push(key+suffix);
        if(hidden.length)await update(root,current=>variantChange(current,meta.version,variant=>({exclude:[...new Set([...(variant.exclude||[]),...hidden])]})));
      }
    }catch(error){for(const [from,temporary] of removed.reverse())await fs.rename(temporary,from);for(const file of created)await fs.unlink(file);throw error;}
    for(const [,temporary] of removed)await fs.unlink(temporary);
    return {key,nextKey:next};
  }finally{textureOps.delete(lock);}
}
function legacyFormatRange(value){
  const bounds=Array.isArray(value)?value:objectValue(value)?[value.min_inclusive,value.max_inclusive]:[value,value];
  if(bounds.length!==2||!bounds.every(Number.isInteger))return null;
  return completeFormatRange(bounds[0],bounds[1]);
}
function completeFormatRange(minimum,maximum){
  const min=normalizeFormatTuple(minimum),max=normalizeFormatTuple(maximum,true);
  return min&&max&&compareFormat(min,max)<=0?[min,max]:null;
}
function formatRange(data,overlay=false){
  if(Object.hasOwn(data,'min_format')||Object.hasOwn(data,'max_format'))return completeFormatRange(data.min_format,data.max_format);
  if(overlay)return legacyFormatRange(data.formats);
  return legacyFormatRange(data.supported_formats??data.pack_format);
}
function hasHexComponent(value){
  return Array.isArray(value)?value.some(hasHexComponent):objectValue(value)&&(
    typeof value.color==='string'&&/^#[a-f0-9]{6}$/i.test(value.color)||Object.values(value).some(hasHexComponent));
}
function modelReferences(value){
  if(Array.isArray(value))return value.flatMap(modelReferences);
  if(!objectValue(value))return [];
  const refs=Object.values(value).flatMap(modelReferences);
  if(typeof value.model==='string'&&['model','minecraft:model','special','minecraft:special'].includes(value.type))refs.push(value.model);
  if(typeof value.base==='string'&&['special','minecraft:special'].includes(value.type))refs.push(value.base);
  return refs;
}
function validNineSlice(scaling){
  const {width,height,border}=scaling;
  const edges=Number.isInteger(border)?[border,border,border,border]:[border?.left,border?.right,border?.top,border?.bottom];
  return Number.isInteger(width)&&width>0&&Number.isInteger(height)&&height>0&&
    edges.every(value=>Number.isInteger(value)&&value>=0)&&edges[0]+edges[1]<width&&edges[2]+edges[3]<height;
}
function inspectPackMcmeta(pm,version,issue){
  const packKey='pack.mcmeta',pack=pm?.pack,declared=new Map();
  let target=resolveVersionFormat(version),features=versionFeatures(version);
  if(!objectValue(pack))issue('error',packKey,t('project.diagnose.packField'));
  else{
      if(target===undefined){
        target=normalizeFormatTuple(pack.min_format??pack.pack_format)??undefined;
        if(target)features=versionFeatures(target);
      }
      const range=formatRange(pack);
      if(!range||features.majorMinorFormat&&(!Object.hasOwn(pack,'min_format')||!Object.hasOwn(pack,'max_format')))
        issue('error',packKey,t('project.diagnose.invalidFormatRange'));
      if(target!==undefined&&range&&(compareFormat(target,range[0])<0||compareFormat(target,range[1])>0))
        issue('warn',packKey,t('project.diagnose.versionFormatMismatch',{version}));
      const legacyRange=legacyFormatRange(pack.supported_formats);
      const legacyField=Number.isInteger(pack.pack_format)&&pack.pack_format>=0;
      if(!features.majorMinorFormat&&target!==undefined&&!legacyField)issue('error',packKey,t('project.diagnose.requireIntegerFormat'));
      if(pack.supported_formats!==undefined&&(!legacyRange||legacyField&&(compareFormat(pack.pack_format,legacyRange[0])<0||compareFormat(pack.pack_format,legacyRange[1])>0)))
        issue('error',packKey,t('project.diagnose.invalidSupportedFormats'));
      if(!features.packOverlays&&pack.supported_formats!==undefined)issue('warn',packKey,t('project.diagnose.unsupportedSupportedFormats'));
      if(features.majorMinorFormat&&range?.[0][0]<=64&&(!legacyField||!legacyRange))
        issue('warn',packKey,t('project.diagnose.legacyCompatRequired'));
      if(features.majorMinorFormat&&range?.[0][0]>=65&&pack.supported_formats!==undefined)
        issue('warn',packKey,t('project.diagnose.redundantSupportedFormats'));
      if(!features.jsonTextDescription&&objectValue(pack.description)||!features.jsonTextDescription&&Array.isArray(pack.description))
        issue('warn',packKey,t('project.diagnose.stringDescriptionOnly'));
      if(!features.hexTextColors&&hasHexComponent(pack.description))issue('warn',packKey,t('project.diagnose.unsupportedHexColor'));
      if(!features.packFilter&&pm.filter!==undefined)issue('warn',packKey,t('project.diagnose.unsupportedFilter'));
      if(!features.packOverlays&&pm.overlays!==undefined)issue('warn',packKey,t('project.diagnose.unsupportedOverlays'));
      if(pm.overlays!==undefined&&!Array.isArray(pm.overlays?.entries))issue('error',packKey,t('project.diagnose.invalidOverlaysEntries'));
      const overlays=overlayEntries(pm);
      const needsLegacyFormats=features.majorMinorFormat&&overlays.some(entry=>objectValue(entry)&&formatRange(entry,true)?.[0][0]<65);
      for(const entry of overlays){
        const directory=entry?.directory;
        if(!overlayDirectory(directory)){issue('error',packKey,t('project.diagnose.invalidOverlayDir'));continue;}
        const overlayRange=formatRange(entry,true);
        if(!overlayRange)issue('error',packKey,t('project.diagnose.invalidOverlayRange',{directory}));
        else if(features.majorMinorFormat&&(!Object.hasOwn(entry,'min_format')||!Object.hasOwn(entry,'max_format')))
          issue('warn',packKey,t('project.diagnose.missingOverlayMinMax',{directory}));
        if(needsLegacyFormats&&!legacyFormatRange(entry.formats))
          issue('warn',packKey,t('project.diagnose.missingOverlayLegacyFormats',{directory}));
        if(features.majorMinorFormat&&!needsLegacyFormats&&entry.formats!==undefined)
          issue('warn',packKey,t('project.diagnose.unusedOverlayFormats',{directory}));
        declared.set(directory,overlayRange?versionFeatures(overlayRange[0]):features);
      }
  }
  return {features,declared};
}
function inspectTextureMcmeta(key,data,features,issue){
  const scaling=data?.gui?.scaling;
  if(scaling===undefined)return;
  if(!features.guiSprites)issue('warn',key,t('project.diagnose.unsupportedGuiScaling'));
  if(['nine_slice','minecraft:nine_slice'].includes(scaling?.type)&&!validNineSlice(scaling))
    issue('error',key,t('project.diagnose.invalidNineSlice'));
}
async function validateResourceDraft(root,version,key,text){
  check(typeof key==='string','resource.error.type');
  check(typeof text==='string'&&Buffer.byteLength(text)<=textLimit,'resource.error.size',{limit:textLimit});
  if(key!=='pack.mcmeta'&&!key.endsWith('.png.mcmeta'))return [];
  const ctx=await resourceContext(root,version,key);
  check(ctx.file,'project.error.missingResource',{path:key});
  const current=decodeText(await bounded(ctx.file,textLimit)).text;
  const overlay=ctx.parts[0]!=='assets'&&ctx.parts[1]==='assets'?ctx.parts[0]:null;
  let features=versionFeatures(version);
  if(key!=='pack.mcmeta'&&(overlay||resolveVersionFormat(version)===undefined)){
    const packContext=await resourceContext(root,version,'pack.mcmeta');
    if(packContext.file){
      const raw=decodeText(await bounded(packContext.file,textLimit)).text;
      let parsed;
      try{parsed=JSON.parse(raw);}catch{}
      if(parsed){
        const scope=inspectPackMcmeta(parsed,version,()=>{});
        features=scope.declared.get(overlay)??scope.features;
      }
    }
  }
  function checkDraft(source){
    let value;
    try{value=JSON.parse(source);}catch{throw localizedError('resource.error.json');}
    const issues=[];
    const issue=(severity,file,message)=>issues.push({severity,file,message});
    if(key==='pack.mcmeta')inspectPackMcmeta(value,version,issue);
    else inspectTextureMcmeta(key,value,features,issue);
    return issues;
  }
  const issues=checkDraft(text);
  let existing=[];
  try{existing=current===text?issues:checkDraft(current);}catch{}
  return issues.map(issue=>({...issue,blocking:issue.severity==='error'&&!existing.some(previous=>previous.severity===issue.severity&&previous.message===issue.message)}));
}
async function diagnose(root){
  const meta=await metadata(root),config=state(meta),input=await resources(root,meta),keys=input.keys,have=new Set(keys),tpl=new Set(config.template||[]),issues=[];
  const issue=(severity,file,message)=>issues.push({severity,file,message});
  const packKey='pack.mcmeta';
  const parse=async key=>JSON.parse((await input.read(key)).toString('utf8').replace(/^\uFEFF/,''));
  const seen=new Set();
  let features=versionFeatures(meta.version),declared=new Map();
  try{({features,declared}=inspectPackMcmeta(await parse(packKey),meta.version,issue));}
  catch(error){issue('error',packKey,t('project.diagnose.invalidMetadata',{detail:error.message}));}
  for(const key of keys){
    const parts=key.split('/'),overlay=parts[0]!=='assets'&&parts[1]==='assets'?parts[0]:null;
    const offset=overlay?1:0,category=parts[offset+2],scoped=overlay?(declared.get(overlay)??features):features;
    if(overlay)seen.add(overlay);
    if(parts[offset]==='assets'){
      const pathPattern=scoped.lowercasePaths?/^[a-z0-9/._-]+$/:/^[a-z0-9/._-]+$/i;
      if(parts.length<offset+3)issue('warn',key,t('project.diagnose.incompletePath'));
      else{
        if(!pathPattern.test(parts[offset+1]))issue('error',key,t('project.diagnose.namespace'));
        if(!pathPattern.test(parts.slice(offset+2).join('/')))issue('error',key,t('project.diagnose.resourcePath'));
      }
      const subdir=parts[offset+3];
      if(category==='models'&&subdir==='equipment'&&scoped.equipmentDir!=='models/equipment')
        issue('warn',key,t('project.diagnose.unsupportedCategoryDir'));
      if(category==='textures'&&(scoped.flattenedTextures?['blocks','items']:['block','item']).includes(subdir))
        issue('warn',key,t('project.diagnose.textureDirVersionMismatch',{subdir}));
      if(category==='lang'&&/\.(lang|json)$/i.test(key)&&!key.toLowerCase().endsWith('.'+scoped.langFormat))
        issue('warn',key,t('project.diagnose.langFormatMismatch',{format:scoped.langFormat}));
      if(category==='atlases'&&!scoped.atlases||category==='post_effect'&&!scoped.postEffect||
        ['items','equipment'].includes(category)&&!scoped.clientItemsAndEquipment||
        category==='textures'&&subdir==='gui'&&parts[offset+4]==='sprites'&&!scoped.guiSprites)
        issue('warn',key,t('project.diagnose.unsupportedCategoryDir'));
    }
    if(key.endsWith('.mcmeta')&&key!==packKey){
      try{
        const data=await parse(key);
        if(key.endsWith('.png.mcmeta'))inspectTextureMcmeta(key,data,scoped,issue);
      }catch(error){issue('error',key,t('project.diagnose.sidecarJson',{detail:error.message}));}
      if(key.endsWith('.png.mcmeta')&&!have.has(key.slice(0,-7))&&!(overlay&&have.has(key.slice(overlay.length+1,-7))))
        issue('warn',key,t('project.diagnose.missingPng'));
    }
    function reference(slot,ref,dir,extension){
      if(typeof ref!=='string'||ref.startsWith('#'))return;
      const [ns,rel]=ref.includes(':')?ref.split(':',2):['minecraft',ref];
      const targetKey=`assets/${ns}/${dir}/${rel}.${extension}`;
      if(!have.has(targetKey)&&!tpl.has(targetKey)&&!(overlay&&have.has(`${overlay}/${targetKey}`)))
        issue('warn',key,t('project.diagnose.missingReference',{slot,path:targetKey}));
    }
    if(parts[offset]==='assets'&&key.endsWith('.json')&&(['models','items'].includes(category)||parts[offset+2]==='sounds.json')){
      try{
        const data=await parse(key);
        if(category==='models'){
          if(parts[offset+3]==='item'&&scoped.clientItemsAndEquipment&&Array.isArray(data?.overrides))
            issue('warn',key,t('project.diagnose.legacyModelOverrides'));
          if(objectValue(data?.textures))for(const [slot,ref] of Object.entries(data.textures))reference(slot,ref,'textures','png');
        }else if(category==='items'){
          for(const ref of new Set(modelReferences(data)))reference('model',ref,'models','json');
        }
      }catch(error){issue('error',key,t('project.diagnose.modelJson',{detail:error.message}));}
    }
  }
  for(const directory of seen)if(!declared.has(directory))issue('warn',directory,t('project.diagnose.undeclaredOverlay'));
  for(const directory of declared.keys())if(!seen.has(directory))issue('warn',directory,t('project.diagnose.emptyOverlay'));
  return {checked:keys.length,issues};
}
module.exports={manifest,versions,OperationError,at,create,inspect,createNamespace,createTextureFolder,configure,template,exportZip:publish,sourceInfo,regular,segment,resources,migrate,addVersion,switchVersion,log,readTexture,locateTexture,saveTexture,operateTexture,hasTextureProject,listTextureProjects,readTextureProject,saveTextureProject,exportTextureProject,diagnose,resolveDir,isPackKey};
module.exports.createFromReference=createFromReference;
module.exports.validateNamespace=validateNamespace;
module.exports.sidecarImage=sidecarImage;
module.exports.readTextLayers=readTextLayers;
module.exports.readOverlayTextLayers=readOverlayTextLayers;
Object.assign(module.exports,{readThumbnails,readOriginalTexture,readPackInfo,savePackInfo,readPackCover,savePackCover,deletePackCover,packInfoSourceVersions,previewPackInfoSource,previewExternalPackInfo,createResourceTemplate,validateResourceDraft,templateIndex,importSourceResource});
Object.assign(module.exports,{operateResource,readText,writeText,readAudio,locateResource:async(root,version,key)=>{const {file}=await resourceContext(root,version,key);check(file,'project.error.missingResource',{path:key});return file;}});
Object.assign(module.exports,{readResourceTabConfig,saveResourceTabs,updateTemplateSources});
module.exports.importSourceState=importSourceState;
Object.assign(module.exports,{planDirectory,applyDirectory,validateDirectoryImage,checkDirectoryImageSize,directoryImageLimit});
