const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {resolveMessage}=require('./i18n-format.cjs');
const builtinCodes=new Set(['zh-CN','en-US']);
function validCode(code){try{return typeof code==='string'&&code.length<=63&&/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(code)&&Intl.getCanonicalLocales(code)[0]===code;}catch{return false;}}
function parsePack(bytes,code,strict=false){
  const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw localizedError('locale.error.packObject');
  const {_meta={},...messages}=parsed;
  if(!_meta||typeof _meta!=='object'||Array.isArray(_meta))throw localizedError('locale.error.invalidMetadata');
  const actual=_meta.code??code;
  if(!validCode(actual)||strict&&(_meta.code!==code||typeof _meta.name!=='string'||typeof _meta.nativeName!=='string'||Object.values(messages).some(value=>typeof value!=='string')))throw localizedError('locale.error.packStructure');
  return {code:actual,meta:_meta,messages:Object.fromEntries(Object.entries(messages).filter(([,value])=>typeof value==='string'))};
}

async function loadLocales(userDir) {
  const packs = new Map();
  for (const [directory, source] of [[path.join(__dirname, 'locales'), 'builtin'], [path.join(userDir,'downloaded'),'downloaded'], [userDir,'manual']]) {
    const custom=source!=='builtin';
    let files;
    try { files = await fs.readdir(directory, {withFileTypes: true}); }
    catch (error) { if (custom && error.code === 'ENOENT') continue; throw error; }
    const list = files.filter(item => item.isFile() && /\.json$/i.test(item.name)).sort((left,right)=>left.name.localeCompare(right.name));
    const entries = await Promise.all(list.map(async file => {
      try {
        const bytes=await fs.readFile(path.join(directory,file.name)),code=file.name.slice(0,-5);
        if(source==='downloaded'&&builtinCodes.has(code))return null;
        return {...parsePack(bytes,code,source==='downloaded'),sha256:createHash('sha256').update(bytes).digest('hex')};
      } catch (error) { console.warn(t('locale.log.packReadFailed',{file:file.name,detail:error.message})); return null; }
    }));
    for (const entry of entries) {
      if (!entry) continue;
      const {code,meta:_meta,messages,sha256}=entry;
      const previous = packs.get(code);
      const name = typeof _meta.name === 'string' ? _meta.name : previous?.info.name || code;
      const nativeName = typeof _meta.nativeName === 'string' ? _meta.nativeName : previous?.info.nativeName || name;
      packs.set(code, {info:{code,name,nativeName,custom,source,sha256,revision:typeof _meta.revision==='string'?_meta.revision:undefined,removable:source==='downloaded',downloadedSha256:source==='downloaded'?sha256:previous?.info.downloadedSha256}, messages:{...previous?.messages,...messages}});
    }
  }
  const fallback = packs.get('zh-CN')?.messages??{};
  return {userDir,fallbackMessages:fallback, list:[...packs.values()].map(pack=>pack.info), messages:Object.fromEntries([...packs].map(([code,pack])=>[code,{...fallback,...pack.messages}]))};
}

const builtinMessages=code=>require(code==='en-US'?'./locales/en-US.json':'./locales/zh-CN.json');
const builtinMessage=(code,key,vars)=>resolveMessage(builtinMessages(code),builtinMessages('zh-CN'),key,vars);
let activeSnapshot;
function setRuntimeLocale(snapshot){activeSnapshot=snapshot;}
function t(key,vars){return activeSnapshot?resolveMessage(activeSnapshot.messages[activeSnapshot.activeCode],activeSnapshot.fallbackMessages,key,vars):builtinMessage('zh-CN',key,vars);}
function localizedError(messageKey,vars,code=messageKey){return Object.assign(new Error(t(messageKey,vars)),{messageKey,vars,code});}
function createLocaleState(userDir,defaultCode='zh-CN'){
  const file=path.join(userDir,'locale-pref.json'),directory=path.join(userDir,'locales');
  let snapshot,preference,initialized=false,tail=Promise.resolve();
  const serialize=action=>{const result=tail.then(action);tail=result.catch(()=>{});return result;};
  async function persist(code){
    const temporary=file+'.'+randomUUID()+'.tmp';
    try{await fs.writeFile(temporary,JSON.stringify({code})+'\n',{flag:'wx'});await fs.rename(temporary,file);}finally{await fs.rm(temporary,{force:true});}
    preference=code;
  }
  async function refresh(){
    if(!initialized){
      try{const saved=JSON.parse(await fs.readFile(file,'utf8'));if(validCode(saved?.code))preference=saved.code;}
      catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
      initialized=true;
    }
    const data=await loadLocales(directory);
    if(preference&&!Object.hasOwn(data.messages,preference))await persist('zh-CN');
    snapshot={...data,activeCode:preference??(Object.hasOwn(data.messages,defaultCode)?defaultCode:'zh-CN'),hasPreference:!!preference};
    return snapshot;
  }
  return {
    getLocaleSnapshot:()=>serialize(refresh),
    setActive:(code,{migration=false}={})=>serialize(async()=>{
      const data=await refresh();if(migration&&data.hasPreference)return data;
      if(!validCode(code)||!Object.hasOwn(data.messages,code))throw localizedError('locale.error.notInstalled');
      await persist(code);return snapshot={...data,activeCode:code,hasPreference:true};
    }),
    t:(key,vars)=>snapshot?resolveMessage(snapshot.messages[snapshot.activeCode],snapshot.fallbackMessages,key,vars):builtinMessage(defaultCode,key,vars)
  };
}
module.exports = {loadLocales,validCode,parsePack,builtinCodes,builtinMessage,createLocaleState,setRuntimeLocale,t,localizedError};
