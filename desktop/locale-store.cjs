const {t,localizedError}=require('./locales.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {loadLocales,validCode,parsePack,builtinCodes}=require('./locales.cjs');
const PACK_LIMIT=1024*1024,INDEX_LIMIT=256*1024;

function normalizeSource(input,allowLoopback=false){
  const normalize=raw=>{
    if(typeof raw!=='string'||raw.length>2048)throw localizedError('locale.error.invalidSourceUrl');
    const url=new URL(raw.trim());
    if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||allowLoopback&&url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)))throw localizedError('locale.error.insecureSourceUrl');
    return url.href.replace(/\/+$/,'')+'/';
  };
  if(!input||typeof input.primary!=='string'||!Array.isArray(input.mirrors)||input.mirrors.length>8)throw localizedError('locale.error.invalidSourceConfig');
  return {primary:input.primary.trim()?normalize(input.primary):'',mirrors:[...new Set(input.mirrors.map(normalize))]};
}

function createLocaleStore(userDir,{allowLoopback=false,timeout=10000,fetcher=globalThis.fetch}={}){
  const config=path.join(userDir,'locale-source.json'),locales=path.join(userDir,'locales'),downloaded=path.join(locales,'downloaded');
  const active=new Set();
  async function atomic(file,bytes){
    const temp=path.join(path.dirname(file),`.${randomUUID()}.tmp`);
    try{await fs.writeFile(temp,bytes,{flag:'wx'});await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}
  }
  async function source(){
    try{return normalizeSource(JSON.parse(await fs.readFile(config,'utf8')).localeSource,allowLoopback);}
    catch(error){if(error.code!=='ENOENT')console.warn(t('locale.log.disabledSource'));return {primary:'',mirrors:[]};}
  }
  async function setSource(input){const localeSource=normalizeSource(input,allowLoopback);await atomic(config,JSON.stringify({localeSource},null,2)+'\n');return localeSource;}
  async function read(base,name,limit){
    const signal=AbortSignal.timeout(timeout),origin=new URL(base).origin;
    let url=new URL(name,base);
    for(let hop=0;hop<=4;hop++){
      const response=await fetcher(url,{signal,redirect:'manual'});
      if([301,302,303,307,308].includes(response.status)){
        const location=response.headers.get('location');await response.body?.cancel();
        if(!location)throw localizedError('locale.error.redirectWithoutLocation');
        url=new URL(location,url);if(url.origin!==origin||url.username||url.password)throw localizedError('locale.error.crossOriginRedirect');continue;
      }
      if(!response.ok||!response.body){await response.body?.cancel();throw localizedError('locale.error.sourceResponse',{status:response.status});}
      if(Number(response.headers.get('content-length'))>limit){await response.body.cancel();throw localizedError('locale.error.downloadLimit');}
      const reader=response.body.getReader(),chunks=[];let total=0;
      try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit)throw localizedError('locale.error.downloadLimit');chunks.push(value);}return Buffer.concat(chunks,total);}
      finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    }
    throw localizedError('locale.error.redirectLimit');
  }
  async function manifest(primary){
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await read(primary,'manifest.json',INDEX_LIMIT)));
    if(raw?.schemaVersion!==1||!Array.isArray(raw.packs))throw localizedError('locale.error.manifestFormat');
    const seen=new Set();
    return raw.packs.map(item=>{
      const {code,name,nativeName,revision,bytes,sha256}=item??{};
      if(!validCode(code)||seen.has(code)||builtinCodes.has(code)||![name,nativeName,revision].every(value=>typeof value==='string'&&value.length>0)||!Number.isInteger(bytes)||bytes<1||bytes>PACK_LIMIT||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))throw localizedError('locale.error.manifestEntry');
      seen.add(code);return {code,name,nativeName,revision,bytes,sha256};
    });
  }
  async function catalog(online=false){const settings=await source();return {source:settings,list:(await loadLocales(locales)).list,packs:online&&settings.primary?await manifest(settings.primary):[]};}
  async function exclusive(code,action){
    if(!validCode(code)||builtinCodes.has(code))throw localizedError('locale.error.codeNotManageable');
    if(active.has(code))throw localizedError('locale.error.operationBusy');
    active.add(code);try{return await action();}finally{active.delete(code);}
  }
  async function safeDirectory(create){
    for(const directory of [locales,downloaded]){
      if(create)await fs.mkdir(directory).catch(error=>{if(error.code!=='EEXIST')throw error;});
      const stat=await fs.lstat(directory).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(!stat)return false;if(stat.isSymbolicLink()||!stat.isDirectory())throw localizedError('locale.error.managedDirectory');
    }
    return true;
  }
  const install=code=>exclusive(code,async()=>{
    const settings=await source();if(!settings.primary)throw localizedError('settings.locale.noSource');
    const expected=(await manifest(settings.primary)).find(item=>item.code===code);if(!expected)throw localizedError('locale.error.languageNotListed');
    let bytes,lastError;
    for(const base of [settings.primary,...settings.mirrors])try{
      const candidate=await read(base,`locales/${code}.json`,PACK_LIMIT);
      if(candidate.length!==expected.bytes)throw localizedError('locale.error.byteMismatch');
      if(createHash('sha256').update(candidate).digest('hex')!==expected.sha256)throw localizedError('locale.error.digestMismatch');
      parsePack(candidate,code,true);bytes=candidate;break;
    }catch(error){lastError=error;}
    if(!bytes)throw lastError;
    await safeDirectory(true);await atomic(path.join(downloaded,`${code}.json`),bytes);return {code};
  });
  const remove=code=>exclusive(code,async()=>{if(await safeDirectory(false))await fs.rm(path.join(downloaded,`${code}.json`),{force:true});return {code};});
  return {catalog,install,remove,setSource};
}
module.exports={createLocaleStore};
