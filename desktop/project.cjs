const {t,localizedError}=require('./locales.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const Zip = require('adm-zip');

const manifest = 'resourcepack.project.json';
const {profiles:versions,packFields}=require('./official.cjs');
const {versionFeatures,resolveVersionFormat,normalizeFormatTuple,compareFormat,classifyResourceIcon,overlayDirectory}=require('./version-rules.cjs');
const {decodePng,encodePng}=require('./tools/codec.cjs');
const {archiveSource,templateKey,importLimit}=require('./resource-sources.cjs');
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
const textExtension=/\.(json|mcmeta|fsh|vsh|glsl|properties|txt|jem|jpm|lang|cfg|toml|yml|yaml)$/i;
const textureProjectKey=key=>/^assets\/[a-z0-9_.-]+\/textures\/.+\.png$/.test(key);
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
 const pixelEdit=textureProjectKey(key)||isOverlayTextureKey(key),projectMode=textureProjectKey(key)&&!legacy,mutable=key.toLowerCase()!=='pack.mcmeta';
 return {key,namespace,category:overlay?parts[3]||'root':namespace&&parts.length>3?parts[2]:'root',kind,origin,size,icon:classifyResourceIcon(key,kind),overlay,capabilities:{pixelEdit,textEdit:kind==='text',audioPreview:kind==='audio',rename:mutable,move:mutable,duplicate:true,delete:mutable,projectMode}};
}
const assetSegment=/^[a-z0-9_.-]+$/;
const validAssetSegment=value=>typeof value==='string'&&assetSegment.test(value)&&value!=='.'&&value!== '..';
function validateNamespace(namespace){
  check(validAssetSegment(namespace),'project.error.invalidNamespace');
  return segment(namespace);
}
async function listAssetDirs(baseDir){
  const namespaces=[],folders=[];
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
  return {namespaces,folders};
}
async function inspect(root){
  const meta=await metadata(root),config=state(meta);
  return at(t('project.step.readResources'),root,async()=>{
    const input=await resources(root,meta,true);
    const present=input.keys.filter(key=>key.startsWith('assets/')&&key.endsWith('.png')).sort(),have=new Set(present);
    const missing=(config.template||[]).filter(key=>!have.has(key)).sort();
    const bases=[await activeBase(root,meta)];
    if(meta.schema===2)bases.push(await folder(root,await resolveDir(root,'resources')));
    const namespaces=new Set(),folders=new Set();
    for(const base of bases){
      const listing=await listAssetDirs(base);
      for(const name of listing.namespaces)namespaces.add(name);
      for(const name of listing.folders)folders.add(name);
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
    return {root,name:meta.name,author:meta.author||'',hasCover:input.files.has('pack.png'),overlays,version:meta.version,legacy:meta.schema!==2,versionIds:meta.schema===2?Object.keys(meta.variants):[meta.version],scope:config.scope||'',present,template:Array.isArray(config.template),missing,namespaces:sortedNamespaces,folders:[...folders].sort(),entries};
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
async function update(root,change){const meta=await metadata(root);const target=path.join(root,manifest);await at(t('project.step.saveSettings'),target,async()=>{const temp=path.join(root,randomUUID()+'.tmp');await fs.writeFile(temp,JSON.stringify({...meta,...change},null,2),{flag:'wx'});try{await fs.rename(temp,target);}finally{await fs.rm(temp,{force:true});}});}
async function configure(root,change){const meta=await metadata(root);check(meta.schema===2,'project.error.legacyMigrationRequired');await update(root,{variants:{...meta.variants,[meta.version]:{...state(meta),...change}}});}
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
async function templateIndex(root,version,source){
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
  const keys=source?.keys??state(meta).template??[];
  return {keys:[...new Set(Array.isArray(keys)?keys:[])].filter(key=>templateKey(key)&&!have.has(key)).sort(),available:!!source};
}
async function importSourceResource(root,version,targetKey,bytes,sidecar=null){
  return withTextureLock(root,async()=>{
    const ctx=await resourceContext(root,version,targetKey),{parts,base,meta}=ctx;
    const overlay=parts[0]!=='assets'&&parts[1]==='assets'?parts[0]:null;
    const asset=parts.slice(overlay?1:0).join('/');
    check(targetKey==='pack.png'||templateKey(asset),'project.error.invalidTexturePath');
    if(overlay){
      const pack=await effectivePackMetadata(await resources(root,meta,true));
      check(overlayEntries(pack).some(entry=>entry?.directory===overlay),'project.error.invalidTexturePath');
    }
    check(Buffer.isBuffer(bytes)&&bytes.length<=importLimit,'resource.error.size',{limit:importLimit});
    const files=[[ctx,bytes]],written=[],prepared=[];
    if(sidecar&&asset.startsWith('assets/')&&/\.png$/i.test(asset)){
      check(Buffer.isBuffer(sidecar)&&sidecar.length<=textLimit,'resource.error.size',{limit:textLimit});
      files.push([await resourceContext(root,version,targetKey+'.mcmeta'),sidecar]);
    }
    for(const [destination] of files)check(!destination.file,'resource.error.conflict');
    try{
      for(const [destination,data] of files){
        const file=await safeTarget(base,destination.parts,true),temp=file+'.'+randomUUID()+'.tmp';
        const handle=await fs.open(temp,'wx');
        prepared.push([temp,file]);
        try{await handle.writeFile(data);}finally{await handle.close();}
      }
      check((await metadata(root)).version===version,'project.contextChanged');
      for(const [temp,file] of prepared){await fs.link(temp,file);written.push(file);}
    }catch(error){
      for(const file of written.reverse())await fs.unlink(file).catch(()=>{});
      if(error.code==='EEXIST')throw localizedError('resource.error.conflict');
      throw error;
    }finally{
      for(const [temp] of prepared)await fs.rm(temp,{force:true});
    }
    return inspect(root);
  });
}
async function exportZip(root,destination){const pack=path.join(root,'pack');return at(t('project.exportAction'),destination,async()=>{const parent=await fs.realpath(path.dirname(destination));const rel=path.relative(await fs.realpath(root),parent);check(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel),'project.error.outsideExport');const keys=(await walk(pack)).filter(key=>!privateTextureKey(key));const meta=JSON.parse(await fs.readFile(await regular(pack,'pack.mcmeta'),'utf8'));check(meta.pack,'project.error.invalidPackMeta');const zip=new Zip();for(const key of keys){zip.addFile(key,await fs.readFile(await regular(pack,key)));}const data=await zip.toBufferPromise();const temp=path.join(parent,randomUUID()+'.tmp');await fs.writeFile(temp,data,{flag:'wx'});try{await fs.rename(temp,destination);}finally{await fs.rm(temp,{force:true});}return destination;});}
async function publish(root,destination){const meta=await metadata(root);if(meta.schema!==2)return exportZip(root,destination);const output=await folder(root,await resolveDir(root,'output'));const parent=await fs.realpath(path.dirname(destination));const rel=path.relative(await fs.realpath(root),parent);check(parent===await fs.realpath(output)||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'project.error.outputOnly');const input=await resources(root,meta);check(JSON.parse(await input.read('pack.mcmeta')).pack,'project.error.invalidPackMeta');const zip=new Zip();for(const key of input.keys)zip.addFile(key,await input.read(key));const temp=path.join(parent,randomUUID()+'.tmp');try{await fs.writeFile(temp,await zip.toBufferPromise(),{flag:'wx'});await fs.rename(temp,destination);}finally{await fs.rm(temp,{force:true});}await log(root,meta.version,t('project.log.export'),destination);return destination;}
async function migrate(root){const meta=await metadata(root);check(meta.schema===undefined,'project.error.notLegacy');const version=segment(meta.version),old=await folder(root,'pack');await walk(old);const names=(await fs.readdir(root)).map(name=>name.toLowerCase());for(const name of ['logs','resources','versions','output'])check(!names.includes(name),'project.error.migrationFolderExists',{name:name});const created=[];try{for(const name of ['logs','resources','versions','output']){const dir=path.join(root,name);await fs.mkdir(dir);created.push(dir);}await fs.cp(old,path.join(root,'versions',version),{recursive:true});await fs.copyFile(path.join(root,manifest),path.join(root,'logs','pre-migration-project.json'));await log(root,version,t('project.log.migrate'),t('project.log.migrateDetail'));await update(root,{schema:2,variants:{[version]:{scope:meta.scope||'',template:meta.template}}});}catch(error){for(const dir of created.reverse())await fs.rm(dir,{recursive:true,force:true});throw error;}}
async function switchVersion(root,id){const meta=await metadata(root);check(meta.schema===2&&Object.hasOwn(meta.variants,id),'project.error.unownedVersion');await update(root,{version:id});}
async function addVersion(root,id,format,converted){const meta=await metadata(root);check(meta.schema===2&&!Object.hasOwn(meta.variants,id),'project.error.versionUnavailable');const dir=path.join(await folder(root,await resolveDir(root,'versions')),segment(id)),exclude=[];await fs.mkdir(dir);try{if(converted){const common=await folder(root,await resolveDir(root,'resources'));const shared=new Set((await walk(common)).filter(isPackKey));const result=new Set();for(const entry of converted.zip.getEntries()){if(entry.isDirectory)continue;const key=clean(entry.entryName);if(!isPackKey(key))continue;result.add(key);const data=entry.getData();if(shared.has(key)&&(await fs.readFile(await regular(common,key))).equals(data))continue;const file=path.join(dir,key);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data,{flag:'wx'});}for(const key of shared)if(!result.has(key))exclude.push(key);await log(root,id,t('project.basicConversion'),converted.report);}else{await fs.writeFile(path.join(dir,'pack.mcmeta'),JSON.stringify({pack:{...packFields(format),description:meta.name}},null,2));await log(root,id,t('addVersion'));}await update(root,{version:id,variants:{...meta.variants,[id]:{exclude}}});}catch(error){await fs.rm(dir,{recursive:true,force:true});throw error;}}
async function readTexture(root,key){const meta=await metadata(root),config=state(meta);if(meta.schema!==2)return fs.readFile(await regular(await folder(root,'pack'),key));try{return await fs.readFile(await regular(await folder(root,await resolveDir(root,'versions')+'/'+segment(meta.version)),key));}catch(error){if(error.code!=='ENOENT')throw error;}check(!(config.exclude||[]).includes(key),'project.error.excludedResource');return fs.readFile(await regular(await folder(root,await resolveDir(root,'resources')),key));}
async function locateTexture(root,key){const meta=await metadata(root),config=state(meta);if(meta.schema!==2)return regular(await folder(root,'pack'),key);try{return await regular(await folder(root,await resolveDir(root,'versions')+'/'+segment(meta.version)),key);}catch(error){if(error.code!=='ENOENT')throw error;}check(!(config.exclude||[]).includes(key),'project.error.excludedResource');return regular(await folder(root,await resolveDir(root,'resources')),key);}
async function readOriginalTexture(root,version,key){
  check(typeof key==='string'&&(key.startsWith('assets/')&&/\.png$/i.test(key)||isOverlayTextureKey(key)),'resource.error.type');
  const {file}=await resourceContext(root,version,key);
  check(file,'project.error.missingResource',{path:key});
  return fs.readFile(file);
}
async function saveTexture(root,key,buffer,version){
  const normalized=String(key||'').replace(/\\/g,'/').replace(/^\/+/,'');
  const overlay=isOverlayTextureKey(normalized);
  check(!overlay||typeof version==='string'&&key===normalized,'project.contextChanged');
  return withTextureLock(root,async()=>writePackTexture(root,version??(await metadata(root)).version,normalized,buffer));
}
async function writePackTexture(root,version,key,bytes){
  check(key==='pack.png'||textureProjectKey(key)&&!key.includes('..')||isOverlayTextureKey(key),'project.error.invalidTexturePath');
  const ctx=await resourceContext(root,version,key);
  if(isOverlayTextureKey(key))check(ctx.file,'project.error.missingResource',{path:key});
  const target=await safeTarget(ctx.base,ctx.parts,true);
  await atomicTextureWrite(target,bytes);
  if(ctx.config.exclude?.includes(key)){
    await update(root,{variants:{...ctx.meta.variants,[version]:{...ctx.config,exclude:ctx.config.exclude.filter(item=>item!==key)}}});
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
async function safeTarget(base,parts,create=false){
  let directory=await fs.realpath(base);
  for(const part of parts.slice(0,-1)){
    directory=path.join(directory,part);
    if(create)await fs.mkdir(directory).catch(error=>{if(error.code!=='EEXIST')throw error;});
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
async function resourceContext(root,version,key){
  const parts=resourceParts(key),meta=await metadata(root);check(meta.version===version,'project.contextChanged');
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
  try{packMeta=JSON.parse(text);}catch{throw localizedError('resource.error.json');}
  check(objectValue(packMeta?.pack),'project.error.invalidPackMeta');
  return packMeta;
}
async function readPackInfo(root,version){
  const ctx=await resourceContext(root,version,'pack.mcmeta');
  const current=(await textLayers(ctx)).effective;
  const packMeta=current?parsePackMeta(current.text):{};
  const features=versionFeatures(resolveVersionFormat(version)===undefined?(packMeta.pack?.min_format??packMeta.pack?.pack_format):version);
  return {name:ctx.meta.name,author:ctx.meta.author??packMeta.author??packMeta.pack?.author??'',version,
    legacy:ctx.meta.schema!==2,hasCover:!!(await resourceContext(root,version,'pack.png')).file,
    packMetaRev:current?.rev??null,packMeta,versionFeatures:features};
}
async function savePackInfo(root,version,payload,expectedRev){
  return withTextureLock(root,async()=>{
    const ctx=await resourceContext(root,version,'pack.mcmeta'),layers=await textLayers(ctx),current=layers.effective;
    check(expectedRev===undefined||(current?.rev??null)===expectedRev,'resource.error.conflict');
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
    if(!current||JSON.stringify(packMeta)!==JSON.stringify(parsePackMeta(current.text))){
      await writeTextUnlocked(root,version,'pack.mcmeta',JSON.stringify(packMeta,null,2)+'\n',current?.rev,{
        createIfMissing:!current,layerRevs:{own:layers.own?.rev??null,shared:layers.shared?.rev??null},
        sharedActive:!!layers.shared&&current===layers.shared});
    }
    if(Object.keys(settings).length)await update(root,settings);
    for(const directory of ensure)await safeTarget(ctx.base,[directory,'assets','minecraft','placeholder'],true);
    return {info:await readPackInfo(root,version),view:await inspect(root)};
  });
}
async function readPackCover(root,version){
  const ctx=await resourceContext(root,version,'pack.png');
  if(!ctx.file)return null;
  const bytes=await bounded(ctx.file,audioLimit);
  const {width,height}=decodePng(bytes,{maxPixels:4096**2});
  return {dataUrl:pngDataUrl(bytes),width,height,size:bytes.length,origin:ctx.own?'version':'shared'};
}
async function savePackCover(root,version,pngBytesOrDataUrl,resizeTo){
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
  return withTextureLock(root,async()=>{
    await writePackTexture(root,version,'pack.png',bytes);
    return {cover:await readPackCover(root,version),view:await inspect(root)};
  });
}
async function deletePackCover(root,version){
  return withTextureLock(root,async()=>{
    const ctx=await resourceContext(root,version,'pack.png');
    if(ctx.common&&!ctx.config.exclude?.includes('pack.png')){
      const exclude=[...(ctx.config.exclude??[]),'pack.png'];
      await update(root,{variants:{...ctx.meta.variants,[version]:{...ctx.config,exclude}}});
    }
    if(ctx.own)await fs.unlink(ctx.own);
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
      if(ctx.common&&op!=='duplicate')await update(root,{variants:{...ctx.meta.variants,[version]:{...ctx.config,exclude:[...new Set([...(ctx.config.exclude||[]),key])]}}});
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
        state(meta).exclude=state(meta).exclude.filter(item=>item!==key);
        await update(root,{variants:meta.variants});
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
      const stem=filename.slice(0,-4);let sequence=1;
      do{next=`${parent}/${stem}_copy${sequence===1?'':'_'+sequence}.png`;sequence++;}while(keys.has(next)||keys.has(next+'.mcmeta'));
      if(options.targetKey)next=options.targetKey;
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
        if(hidden.length)await update(root,{variants:{...meta.variants,[meta.version]:{...config,exclude:[...new Set([...(config.exclude||[]),...hidden])]}}});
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
Object.assign(module.exports,{readThumbnails,readOriginalTexture,readPackInfo,savePackInfo,readPackCover,savePackCover,deletePackCover,createResourceTemplate,validateResourceDraft,templateIndex,importSourceResource});
Object.assign(module.exports,{operateResource,readText,writeText,readAudio,locateResource:async(root,version,key)=>{const {file}=await resourceContext(root,version,key);check(file,'project.error.missingResource',{path:key});return file;}});
