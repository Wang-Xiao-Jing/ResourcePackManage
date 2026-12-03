const {t,localizedError}=require('./locales.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const Zip = require('adm-zip');
const {assetKey,extractAssets}=require('./client-assets.cjs');
const {archiveSource,templateKey}=require('./resource-sources.cjs');

const manifestUrl = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const {profiles}=require('./version-rules.cjs');
const compatibleVersion='compatible';
const baseRelease=id=>typeof id==='string'?/^(\d+(?:\.\d+){1,3})(?=$|[-_+ ])/u.exec(id)?.[1]:undefined;
function resourcePackRelease(id){
  const normalized=baseRelease(id);
  if(!normalized||normalized!==id)return false;
  const [major,minor,patch=0]=normalized.split('.').map(Number);
  return major>1||major===1&&(minor>6||minor===6&&patch>=1);
}
function sourceReferenceVersion(sourcePath){
  const match=/(?:^|[\\/])versions[\\/]([^\\/]+)[\\/]resourcepacks(?:[\\/]|$)/i.exec(sourcePath);
  const version=baseRelease(match?.[1]);
  return resourcePackRelease(version)?version:undefined;
}
async function resolveCreationVersion(input,{importing=false,releaseCatalog}){
  if(typeof input!=='string'||/[<>:"/\\|?*\x00-\x1f]/.test(input)||/[. ]$/.test(input)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(input))throw localizedError('official.error.invalidVersion');
  const version=baseRelease(input);
  if(version&&!resourcePackRelease(version))throw localizedError('official.error.beforeResourcePacks');
  if(version&&Object.hasOwn(profiles,version))return {version,format:profiles[version]};
  if(version){
    let releases;
    try{releases=await releaseCatalog.releases();}catch(error){if(!importing)throw error;}
    if(releases?.ids.includes(version)){
      const format=importing?undefined:readClient(await releaseCatalog.client(version),version).format;
      return {version,format};
    }
  }
  if(importing)return {version:compatibleVersion,format:undefined};
  throw localizedError('official.error.invalidVersion');
}
const convertible = ['1.12.2','1.16.5','1.18.2','1.19.4','1.20.1','1.20.2','1.20.4','1.21.1','1.21.2','1.21.3','1.21.4','1.21.9','1.21.11','26.1.2','26.2','26.3'];
function packFields(format) {
  if (Array.isArray(format) && format.length===2 && format.every(value=>Number.isInteger(value)&&value>=0)) return {min_format:format,max_format:format};
  if (Number.isInteger(format)&&format>0) return {pack_format:format};
  throw localizedError('official.error.unknownFormat');
}
function readClient(file,id) {
  const zip=new Zip(file), info=zip.readAsText('version.json');
  const version=info?JSON.parse(info):null;
  if(version?.id && version.id!==id) throw localizedError('official.error.versionMismatch');
  const packed=version?.pack_version;
  let format=packed?.resource_major!==undefined?[packed.resource_major,packed.resource_minor]:packed?.resource??profiles[id];
  if(!format && /^1\.(6|7|8)(\.|$)/.test(id)) format=1;
  if(!format && /^1\.(9|10)(\.|$)/.test(id)) format=2;
  if(!format && /^1\.(11|12)(\.|$)/.test(id)) format=3;
  if(!format && /^1\.(13|14)(\.|$)/.test(id)) format=4;
  return {format,keys:new Set(zip.getEntries().filter(entry=>!entry.isDirectory&&entry.entryName.startsWith('assets/')).map(entry=>entry.entryName))};
}
function catalog(directory,fetcher) {
  let manifest;
  async function write(name,bytes){await fs.mkdir(directory,{recursive:true});const file=path.join(directory,name),temp=file+'.'+randomUUID();try{await fs.writeFile(temp,bytes,{flag:'wx'});await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}return file;}
  async function remote(url,timeout){const response=await fetcher(url,{signal:AbortSignal.timeout(timeout)});if(!response.ok)throw localizedError('official.error.officialHttp',{status:response.status});return Buffer.from(await response.arrayBuffer());}
  async function releases(refresh=false){
    let offline=false;
    if(!manifest||refresh){try{const bytes=await remote(manifestUrl,12000);const parsed=JSON.parse(bytes);if(!parsed.versions?.some(entry=>entry.type==='release'&&entry.id===parsed.latest?.release))throw localizedError('official.error.invalidManifest');await write('manifest.json',bytes);manifest=parsed;}catch(error){offline=true;if(!manifest){try{manifest=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}catch{throw error;}}}}
    return {ids:manifest.versions.filter(entry=>entry.type==='release').map(entry=>entry.id),latest:manifest.latest.release,offline};
  }
  async function verified(name,url,sha1,size,timeout=180000){
    if(!/^[a-f0-9]{40}$/.test(sha1)||new URL(url).protocol!=='https:')throw localizedError('official.error.invalidFileSpec');
    const valid=data=>(size===undefined||data.length===size)&&createHash('sha1').update(data).digest('hex')===sha1;
    const file=path.join(directory,name);try{const data=await fs.readFile(file);if(valid(data))return file;}catch(error){if(error.code!=='ENOENT')throw error;}
    const data=await remote(url,timeout);if(!valid(data))throw localizedError('official.error.invalidDownload');return write(name,data);
  }
  const legacySources=new Map([['官方','official'],['BMCLAPI','bmclapi'],['自定义','custom']]);
  const jobs=new Map(),local=new Map();let settings={source:'official',custom:''},tail=Promise.resolve();
  function checkId(id){if(typeof id!=='string'||!/^\d[\w.-]*$/.test(id))throw localizedError('official.error.invalidVersion');}
  const hashes=new Map(),extractions=new Map();
  async function prepareAssets(id,sha1){
    const known=extractions.get(id);
    if(known?.sha1===sha1)return known.promise;
    if(known)await known.promise.catch(()=>{});
    const root=path.join(directory,'extracted'),target=path.join(root,id),marker='client.json';
    const promise=(async()=>{
      try{const mark=JSON.parse(await fs.readFile(path.join(target,marker),'utf8'));if(mark.version===id&&mark.sha1===sha1)return target;}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
      await fs.mkdir(root,{recursive:true});const temp=await fs.mkdtemp(path.join(root,'.prepare-'));
      try{await extractAssets(path.join(directory,id+'.jar'),temp);await fs.writeFile(path.join(temp,marker),JSON.stringify({version:id,sha1}));await fs.rm(target,{recursive:true,force:true});await fs.rename(temp,target);return target;}finally{await fs.rm(temp,{recursive:true,force:true});}
    })();
    extractions.set(id,{sha1,promise});
    try{return await promise;}catch(error){if(extractions.get(id)?.promise===promise)extractions.delete(id);throw error;}
  }
  async function extractedAssetPath(id,key){
    checkId(id);if(!assetKey(key))return null;await ready;
    const sha1=hashes.get(id);if(!sha1)return null;
    const file=path.join(await prepareAssets(id,sha1),key);
    try{return (await fs.stat(file)).isFile()?file:null;}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;}
  }
  async function readClientAsset(id,key){
    const file=await extractedAssetPath(id,key);if(file)return fs.readFile(file);
    if(!assetKey(key)||!hashes.has(id))return null;
    return new Zip(path.join(directory,id+'.jar')).readFile(key);
  }
  const assetIndexes=new Map(),assetDescriptors=new Map();
  async function templateAssetIndex(id,download=false){
    await ready;checkId(id);
    let spec=assetDescriptors.get(id);
    if(!spec){
      let list=manifest;
      try{list??=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}
      catch(error){if(error.code==='ENOENT')return null;throw error;}
      try{({assetIndexSpec:spec}=await versionDescription(id,list));}
      catch(error){if(error.code==='ENOENT'||error.messageKey==='official.error.notListed')return null;throw error;}
      if(!spec||!/^[a-f0-9]{40}$/.test(spec.sha1)||!Number.isSafeInteger(spec.size)||spec.size<1||spec.size>32*1024*1024)return null;
      assetDescriptors.set(id,spec);
    }
    if(assetIndexes.has(spec.sha1))return assetIndexes.get(spec.sha1);
    const name=`asset-index-${spec.sha1}.json`;
    let bytes;
    try{
      const file=download?await verified(name,spec.url,spec.sha1,spec.size,20000):path.join(directory,name);
      const stat=await fs.lstat(file);
      if(stat.isSymbolicLink()||!stat.isFile()||stat.size!==spec.size)return null;
      bytes=await fs.readFile(file);
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
    if(bytes.length!==spec.size||createHash('sha1').update(bytes).digest('hex')!==spec.sha1)return null;
    const entries=new Map();
    for(const [name,entry] of Object.entries(JSON.parse(bytes)?.objects??{})){
      const key='assets/'+(/^(?:icons|lang|music|records|sound|sounds)\//.test(name)?'minecraft/':'')+name;
      if(templateKey(key)&&/^[a-f0-9]{40}$/.test(entry?.hash)&&Number.isSafeInteger(entry.size)&&entry.size>=0)entries.set(key,entry);
    }
    assetIndexes.set(spec.sha1,entries);
    if(assetIndexes.size>8)assetIndexes.delete(assetIndexes.keys().next().value);
    return entries;
  }
  async function readIndexedAsset(entry,limit){
    if(limit===0)return Buffer.alloc(0);
    if(entry.size>limit)throw localizedError('resource.error.size',{limit});
    const {hash,size}=entry,relative=`${hash.slice(0,2)}/${hash}`;
    const filename=path.join('asset-objects',relative),file=path.join(directory,filename);
    const valid=bytes=>bytes.length===size&&createHash('sha1').update(bytes).digest('hex')===hash;
    try{
      const stat=await fs.lstat(file);
      if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size===size){
        const bytes=await fs.readFile(file);
        if(valid(bytes))return bytes;
      }
    }catch(error){if(error.code!=='ENOENT')throw error;}
    const response=await fetcher(`https://resources.download.minecraft.net/${relative}`,{signal:AbortSignal.timeout(60000)});
    if(!response.ok||!response.body)throw localizedError('official.error.downloadHttp',{status:response.status});
    const chunks=[];let total=0;
    for await(const chunk of response.body){
      total+=chunk.length;
      if(total>size)throw localizedError('official.error.downloadSize');
      chunks.push(chunk);
    }
    const bytes=Buffer.concat(chunks,total);
    if(!valid(bytes))throw localizedError('official.error.checksumMismatch');
    await fs.mkdir(path.dirname(file),{recursive:true});
    await write(filename,bytes);
    return bytes;
  }
  async function templateAssets(id,localArchive){
    if(id===compatibleVersion)return localArchive??null;
    await ready;checkId(id);
    const jar=hashes.has(id)?await archiveSource(path.join(directory,id+'.jar')):null;
    const assets=await templateAssetIndex(id);
    if(!localArchive&&!jar&&!assets)return null;
    const keys=[...new Set([...(localArchive?.keys??[]),...(jar?.keys??[]),...(assets?.keys()??[])])];
    return {keys,async read(key,limit){
      if(!templateKey(key))return null;
      const bundled=await localArchive?.read(key,limit)??await jar?.read(key,limit);
      return bundled??(assets?.has(key)?await readIndexedAsset(assets.get(key),limit):null);
    }};
  }
  function validateSource(config){if(!['official','bmclapi','custom'].includes(config.source))throw localizedError('official.error.unknownSource');if(config.custom||config.source==='custom'){const url=new URL(config.custom);if(url.protocol!=='https:'||url.username||url.password||!config.custom.includes('{'))throw localizedError('official.error.customUrl');if(!/\{(version|sha1|path)\}/.test(config.custom)||/[{}]/.test(config.custom.replace(/\{(version|sha1|path)\}/g,'')))throw localizedError('official.error.customPlaceholders');}return {source:config.source,custom:config.custom};}
  async function digest(file){const hash=createHash('sha1');for await(const chunk of require('node:fs').createReadStream(file))hash.update(chunk);return hash.digest('hex');}
  async function versionDescription(id,cached){const list=cached||manifest;const entry=list?.versions.find(item=>item.type==='release'&&item.id===id);if(!entry)throw localizedError('official.error.notListed');const name=entry.sha1+'.json';if(!/^[0-9a-f]{40}\.json$/.test(name))throw localizedError('official.error.invalidDescriptorHash');const file=cached?path.join(directory,name):await verified(name,entry.url,entry.sha1);const bytes=await fs.readFile(file);if(createHash('sha1').update(bytes).digest('hex')!==entry.sha1)throw localizedError('official.error.descriptorMismatch');const meta=JSON.parse(bytes);if(meta.id!==id)throw localizedError('official.error.invalidClientSpec');return {clientSpec:meta.downloads?.client,assetIndexSpec:meta.assetIndex};}
  async function descriptor(id,cached){const {clientSpec:spec}=await versionDescription(id,cached);if(!spec||!Number.isSafeInteger(spec.size)||spec.size<=0||!/^[a-f0-9]{40}$/.test(spec.sha1))throw localizedError('official.error.invalidClientSpec');return spec;}
  async function localClient(id){
    await ready;checkId(id);const sha1=hashes.get(id);if(!sha1)return null;
    try{const bytes=await fs.readFile(path.join(directory,id+'.jar'));return createHash('sha1').update(bytes).digest('hex')===sha1?{bytes,sha1}:null;}catch(error){if(error.code==='ENOENT')return null;throw error;}
  }
  async function languageDescription(id){await ready;checkId(id);const {offline}=await releases(true);return {...await versionDescription(id),offline,source:settings.source==='bmclapi'?'bmclapi':'official'};}
  async function verifyLocal(id,spec){const file=path.join(directory,id+'.jar');const stat=await fs.stat(file);const good=stat.size===spec.size&&await digest(file)===spec.sha1;if(good)hashes.set(id,spec.sha1);else hashes.delete(id);local.set(id,{id,size:stat.size,status:good?'verified':'verification-failed'});return good;}
  const ready=(async()=>{await fs.mkdir(directory,{recursive:true});for(const cfg of ['download-source.json','下载源.json']){try{const saved=JSON.parse(await fs.readFile(path.join(directory,cfg),'utf8'));settings=validateSource({...saved,source:legacySources.get(saved.source)??saved.source});}catch{continue;}break;}let cached;try{cached=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}catch{}for(const name of await fs.readdir(directory)){if(!/^\d[\w.-]*\.jar$/.test(name))continue;const id=name.slice(0,-4);try{await verifyLocal(id,await descriptor(id,cached));}catch{local.set(id,{id,size:(await fs.stat(path.join(directory,name))).size,status:'unverified'});}}})();
  function enqueue(id,mode='normal',languageSpec=null){
    checkId(id);const previous=jobs.get(id);if(previous&&['queued','downloading','verifying'].includes(previous.state))return previous;
    const controller=new AbortController(),job={id,state:'queued',done:0,total:0,source:'',error:'',controller};jobs.set(id,job);
    let clientHash;
    job.promise=tail.then(async()=>{await ready;const signal=controller.signal;signal.throwIfAborted();const config={...settings};job.source=languageSpec?'official':config.source;if(!languageSpec)await releases();const spec=languageSpec??await descriptor(id);clientHash=spec.sha1;signal.throwIfAborted();job.total=spec.size;job.state='verifying';const file=path.join(directory,id+'.jar');
      if(mode!=='force'){let good=false;try{good=await verifyLocal(id,spec);}catch(error){if(error.code!=='ENOENT')throw error;}signal.throwIfAborted();if(good){job.done=spec.size;return file;}if(mode==='verify')throw localizedError('official.error.redownload');}
      const url=languageSpec||config.source==='official'?spec.url:config.source==='bmclapi'?`https://bmclapi2.bangbang93.com/version/${encodeURIComponent(id)}/client`:config.custom.replaceAll('{version}',encodeURIComponent(id)).replaceAll('{sha1}',spec.sha1).replaceAll('{path}',new URL(spec.url).pathname.slice(1));job.state='downloading';const response=await fetcher(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(300000)])});if(!response.ok||!response.body)throw localizedError('official.error.downloadHttp',{status:response.status});
      const temp=file+'.'+randomUUID()+'.part',hash=createHash('sha1');const handle=await fs.open(temp,'wx');try{try{await handle.writeFile((async function*(){for await(const chunk of response.body){signal.throwIfAborted();job.done+=chunk.length;if(job.done>spec.size)throw localizedError('official.error.downloadSize');hash.update(chunk);yield chunk;}})());}finally{await handle.close();}job.state='verifying';signal.throwIfAborted();if(job.done!==spec.size||hash.digest('hex')!==spec.sha1)throw localizedError('official.error.checksumMismatch');await fs.rename(temp,file);local.set(id,{id,size:job.done,status:'verified'});return file;}finally{await fs.rm(temp,{force:true});}
    }).then(async file=>{hashes.set(id,clientHash);if(!languageSpec)await prepareAssets(id,clientHash);controller.signal.throwIfAborted();job.state='complete';return file;}).catch(error=>{job.state=controller.signal.aborted?'cancelled':'failed';job.error=error.message;throw error;});tail=job.promise.catch(()=>{});return job;
  }
  async function status(){await ready;return {settings,local:[...local.values()],jobs:[...jobs.values()].map(({promise,controller,...row})=>row)};}
  async function manage(action,id){await ready;checkId(id);const job=jobs.get(id);if(action==='cancel'){if(job){job.controller.abort();if(job.state==='queued')job.state='cancelled';}return;}if(action==='delete'){if(job&&['queued','downloading','verifying'].includes(job.state))throw localizedError('official.error.activeDownload');hashes.delete(id);await extractions.get(id)?.promise.catch(()=>{});await fs.rm(path.join(directory,id+'.jar'),{force:true});await fs.rm(path.join(directory,'extracted',id),{recursive:true,force:true});extractions.delete(id);local.delete(id);jobs.delete(id);return;}if(!['normal','force','verify'].includes(action))throw localizedError('official.error.unknownAction');enqueue(id,action);}
  return {releases,client:id=>enqueue(id).promise,status,manage,readClientAsset,extractedAssetPath,localClient,languageDescription,templateAssets,prepareTemplateAssets:id=>templateAssetIndex(id,true),async languageClient(id,spec){await enqueue(id,'normal',spec).promise;const result=await localClient(id);if(result?.sha1!==spec.sha1)throw localizedError('official.error.checksumMismatch');return result;},async save(config){await ready;const value=validateSource(config);await write('download-source.json',JSON.stringify(value));settings=value;}};
}
module.exports={catalog,profiles,convertible,packFields,readClient,resolveCreationVersion,sourceReferenceVersion,compatibleVersion,resourcePackRelease};
