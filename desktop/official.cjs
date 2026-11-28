const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const Zip = require('adm-zip');

const manifestUrl = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const profiles = {'1.12.2':3,'1.20.1':15,'1.21.1':34,'1.21.3':42,'1.21.4':46,'26.1.2':[84,0],'26.3':[97,1]};
const convertible = ['1.12.2','1.20.1','1.21.1','26.1.2','26.3'];
function packFields(format) {
  if (Array.isArray(format) && format.length===2 && format.every(value=>Number.isInteger(value)&&value>=0)) return {min_format:format,max_format:format};
  if (Number.isInteger(format)&&format>0) return {pack_format:format};
  throw new Error('无法确认此版本的资源包格式；客户端下载仍可用');
}
function readClient(file,id) {
  const zip=new Zip(file), info=zip.readAsText('version.json');
  const version=info?JSON.parse(info):null;
  if(version?.id && version.id!==id) throw new Error('客户端版本不匹配');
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
  async function remote(url,timeout){const response=await fetcher(url,{signal:AbortSignal.timeout(timeout)});if(!response.ok)throw new Error(`官方下载失败：HTTP ${response.status}`);return Buffer.from(await response.arrayBuffer());}
  async function releases(refresh=false){
    let offline=false;
    if(!manifest||refresh){try{const bytes=await remote(manifestUrl,12000);const parsed=JSON.parse(bytes);if(!parsed.versions?.some(entry=>entry.type==='release'&&entry.id===parsed.latest?.release))throw new Error('官方清单无效');await write('manifest.json',bytes);manifest=parsed;}catch(error){offline=true;if(!manifest){try{manifest=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}catch{throw error;}}}}
    return {ids:manifest.versions.filter(entry=>entry.type==='release').map(entry=>entry.id),latest:manifest.latest.release,offline};
  }
  async function verified(name,url,sha1,size){
    if(!/^[a-f0-9]{40}$/.test(sha1)||new URL(url).protocol!=='https:')throw new Error('官方文件描述无效');
    const valid=data=>(size===undefined||data.length===size)&&createHash('sha1').update(data).digest('hex')===sha1;
    const file=path.join(directory,name);try{const data=await fs.readFile(file);if(valid(data))return file;}catch(error){if(error.code!=='ENOENT')throw error;}
    const data=await remote(url,180000);if(!valid(data))throw new Error('下载不完整或 SHA-1 不匹配；未采用此文件');return write(name,data);
  }
  const jobs=new Map(),local=new Map();let settings={source:'官方',custom:''},tail=Promise.resolve();
  function checkId(id){if(typeof id!=='string'||!/^\d[\w.-]*$/.test(id))throw new Error('无效版本号');}
  function validateSource(config){if(!['官方','BMCLAPI','自定义'].includes(config.source))throw new Error('未知下载源');if(config.custom||config.source==='自定义'){const url=new URL(config.custom);if(url.protocol!=='https:'||url.username||url.password||!config.custom.includes('{'))throw new Error('自定义源须为含 {version}、{sha1} 或 {path} 的 HTTPS 地址');if(!/\{(version|sha1|path)\}/.test(config.custom)||/[{}]/.test(config.custom.replace(/\{(version|sha1|path)\}/g,'')))throw new Error('自定义地址占位符无效');}return {source:config.source,custom:config.custom};}
  async function digest(file){const hash=createHash('sha1');for await(const chunk of require('node:fs').createReadStream(file))hash.update(chunk);return hash.digest('hex');}
  async function descriptor(id,cached){const list=cached||manifest;const entry=list?.versions.find(item=>item.type==='release'&&item.id===id);if(!entry)throw new Error('不在官方正式版本清单');const name=entry.sha1+'.json';if(!/^[0-9a-f]{40}\.json$/.test(name))throw new Error('版本描述摘要无效');const file=cached?path.join(directory,name):await verified(name,entry.url,entry.sha1);const bytes=await fs.readFile(file);if(createHash('sha1').update(bytes).digest('hex')!==entry.sha1)throw new Error('官方版本描述校验失败');const meta=JSON.parse(bytes),spec=meta.downloads?.client;if(meta.id!==id||!spec||!Number.isSafeInteger(spec.size)||spec.size<=0||!/^[a-f0-9]{40}$/.test(spec.sha1))throw new Error('官方客户端描述无效');return spec;}
  async function verifyLocal(id,spec){const file=path.join(directory,id+'.jar');const stat=await fs.stat(file);const good=stat.size===spec.size&&await digest(file)===spec.sha1;local.set(id,{id,size:stat.size,status:good?'已校验':'校验失败'});return good;}
  const ready=(async()=>{await fs.mkdir(directory,{recursive:true});try{settings=validateSource(JSON.parse(await fs.readFile(path.join(directory,'下载源.json'),'utf8')));}catch{}let cached;try{cached=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));}catch{}for(const name of await fs.readdir(directory)){if(!/^\d[\w.-]*\.jar$/.test(name))continue;const id=name.slice(0,-4);try{await verifyLocal(id,await descriptor(id,cached));}catch{local.set(id,{id,size:(await fs.stat(path.join(directory,name))).size,status:'待校验'});}}})();
  function enqueue(id,mode='normal'){
    checkId(id);const previous=jobs.get(id);if(previous&&['排队中','下载中','校验中'].includes(previous.state))return previous;
    const controller=new AbortController(),job={id,state:'排队中',done:0,total:0,source:'',error:'',controller};jobs.set(id,job);
    job.promise=tail.then(async()=>{await ready;const signal=controller.signal;signal.throwIfAborted();const config={...settings};job.source=config.source;await releases();const spec=await descriptor(id);signal.throwIfAborted();job.total=spec.size;job.state='校验中';const file=path.join(directory,id+'.jar');
      if(mode!=='force'){let good=false;try{good=await verifyLocal(id,spec);}catch(error){if(error.code!=='ENOENT')throw error;}signal.throwIfAborted();if(good){job.done=spec.size;return file;}if(mode==='verify')throw new Error('文件缺失或校验失败，请重新下载');}
      const url=config.source==='官方'?spec.url:config.source==='BMCLAPI'?`https://bmclapi2.bangbang93.com/version/${encodeURIComponent(id)}/client`:config.custom.replaceAll('{version}',encodeURIComponent(id)).replaceAll('{sha1}',spec.sha1).replaceAll('{path}',new URL(spec.url).pathname.slice(1));job.state='下载中';const response=await fetcher(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(300000)])});if(!response.ok||!response.body)throw new Error(`下载失败：HTTP ${response.status}`);
      const temp=file+'.'+randomUUID()+'.part',hash=createHash('sha1');const handle=await fs.open(temp,'wx');try{try{await handle.writeFile((async function*(){for await(const chunk of response.body){signal.throwIfAborted();job.done+=chunk.length;if(job.done>spec.size)throw new Error('文件超过官方大小');hash.update(chunk);yield chunk;}})());}finally{await handle.close();}job.state='校验中';signal.throwIfAborted();if(job.done!==spec.size||hash.digest('hex')!==spec.sha1)throw new Error('大小或 SHA-1 校验失败，未采用下载文件');await fs.rename(temp,file);local.set(id,{id,size:job.done,status:'已校验'});return file;}finally{await fs.rm(temp,{force:true});}
    }).then(file=>{job.state='完成';return file;},error=>{job.state=controller.signal.aborted?'已取消':'失败';job.error=error.message;throw error;});tail=job.promise.catch(()=>{});return job;
  }
  async function status(){await ready;return {settings,local:[...local.values()],jobs:[...jobs.values()].map(({promise,controller,...row})=>row)};}
  async function manage(action,id){await ready;checkId(id);const job=jobs.get(id);if(action==='cancel'){if(job){job.controller.abort();if(job.state==='排队中')job.state='已取消';}return;}if(action==='delete'){if(job&&['排队中','下载中','校验中'].includes(job.state))throw new Error('请先取消下载');await fs.rm(path.join(directory,id+'.jar'),{force:true});local.delete(id);jobs.delete(id);return;}if(!['normal','force','verify'].includes(action))throw new Error('未知操作');enqueue(id,action);}
  return {releases,client:id=>enqueue(id).promise,status,manage,async save(config){await ready;const value=validateSource(config);await write('下载源.json',JSON.stringify(value));settings=value;}};
}
module.exports={catalog,profiles,convertible,packFields,readClient};
