const fs=require('node:fs/promises'),path=require('node:path'),Zip=require('adm-zip');
const {createHash,randomUUID}=require('node:crypto');
const {localizedError}=require('./locales.cjs'),core=require('./project.cjs');
const {compatibleVersion}=require('./official.cjs');
const {parseLangFile,serializeLangFile,versionFeatures}=require('./version-rules.cjs');
const digest=bytes=>createHash('sha1').update(bytes).digest('hex');
const limit=4*1024*1024;
function validate(version,lang,namespace='minecraft',allowCompatible=false){
  if(typeof version!=='string'||typeof lang!=='string'||!(allowCompatible&&version===compatibleVersion)&&!/^\d+(?:\.\d+){1,3}$/.test(version)||!/^[a-z]{2,3}(?:_[a-z0-9]{2,8}){1,3}$/.test(lang))throw localizedError('mcLang.invalid');
  try{core.validateNamespace(namespace);}catch{throw localizedError('mcLang.invalid');}
}
function parse(text,format){
  if(format==='lang')return parseLangFile(text);
  let value;try{value=JSON.parse(text);}catch{throw localizedError('resource.error.json');}
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.values(value).some(item=>typeof item!=='string'))throw localizedError('mcLang.invalid');
  return value;
}
async function download(fetcher,url,spec,max){
  if(!spec||!Number.isSafeInteger(spec.size)||spec.size<1||spec.size>max||!/^[0-9a-f]{40}$/.test(spec.sha1)||new URL(url).protocol!=='https:')throw localizedError('official.error.invalidFileSpec');
  const response=await fetcher(url,{signal:AbortSignal.timeout(60000)});
  if(!response.ok||!response.body)throw localizedError('official.error.downloadHttp',{status:response.status});
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>spec.size)throw localizedError('official.error.downloadSize');chunks.push(chunk);}
  const bytes=Buffer.concat(chunks,size);
  if(size!==spec.size||digest(bytes)!==spec.sha1)throw localizedError('official.error.checksumMismatch');
  return bytes;
}
function createMcLang(directory,official,fetcher){
  const pending=new Map(),offline=new Set();
  const location=(version,lang)=>path.join(directory,version,lang+'.json');
  async function cached(version,lang){validate(version,lang);try{return JSON.parse(await fs.readFile(location(version,lang),'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
  async function refresh(version,lang,confirmed){
    const old=await cached(version,lang),file=location(version,lang);let bytes,source,rev,format,availableLangs=[];
    try{
      if(lang==='en_us'){
        if(old)return {...old,offline:false};
        let jar=await official.localClient(version);
        if(!jar){const {clientSpec,offline:unavailable}=await official.languageDescription(version);if(unavailable)throw localizedError('mcLang.offline');if(!clientSpec||!Number.isSafeInteger(clientSpec.size)||clientSpec.size<1||!/^[a-f0-9]{40}$/.test(clientSpec.sha1)||new URL(clientSpec.url).protocol!=='https:')throw localizedError('official.error.invalidClientSpec');if(!confirmed)return {needsClientDownload:true,clientSize:clientSpec.size};jar=await official.languageClient(version,clientSpec);}
        const zip=new Zip(jar.bytes);
        const entry=zip.getEntry('assets/minecraft/lang/en_us.json')??zip.getEntries().find(item=>/^assets\/minecraft\/lang\/en_us\.lang$/i.test(item.entryName));
        if(!entry||entry.header.size>limit)throw localizedError('mcLang.missing');
        bytes=entry.getData();format=entry.entryName.toLowerCase().endsWith('.lang')?'lang':'json';source='client';rev=jar.sha1+':'+entry.entryName;
      }else{
        const {assetIndexSpec,source:transport,offline:unavailable}=await official.languageDescription(version);
        if(unavailable)throw localizedError('mcLang.offline');
        const index=JSON.parse(await download(fetcher,assetIndexSpec?.url,assetIndexSpec,32*1024*1024));
        const entries=Object.entries(index.objects??{}).filter(([name])=>/^(?:minecraft\/lang\/[a-z]{2,3}(?:_[a-z0-9]{2,8}){1,3}\.(?:json|lang)|lang\/[a-z]{2,3}(?:_[a-z0-9]{2,8}){1,3}\.lang)$/i.test(name));
        availableLangs=[...new Set(entries.map(([name])=>name.split('/').at(-1).split('.')[0].toLowerCase()))];
        const match=[`minecraft/lang/${lang}.json`,`minecraft/lang/${lang}.lang`,`lang/${lang}.lang`].map(key=>entries.find(([name])=>name.toLowerCase()===key)).find(Boolean);
        if(!match)throw localizedError('mcLang.missing');
        const [name,spec]=match;rev=spec.hash;format=name.toLowerCase().endsWith('.lang')?'lang':'json';source=transport;
        if(old?.rev===rev&&old.format===format){offline.delete(file);return {...old,offline:false};}
        const host=transport==='bmclapi'?'https://bmclapi2.bangbang93.com/assets':'https://resources.download.minecraft.net';
        bytes=await download(fetcher,`${host}/${String(rev).slice(0,2)}/${rev}`,{size:spec.size,sha1:rev},limit);
      }
      const snapshot={template:parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes),format),rev,source,updatedAt:new Date().toISOString(),format,availableLangs};
      await fs.mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';
      try{await fs.writeFile(temp,JSON.stringify(snapshot),{flag:'wx'});await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}
      offline.delete(file);return {...snapshot,offline:false};
    }catch(error){if(!old)throw error;offline.add(file);return {...old,offline:true};}
  }
  function update(version,lang,confirmed=false){validate(version,lang);const key=location(version,lang);if(pending.has(key))return pending.get(key);const job=refresh(version,lang,confirmed).finally(()=>pending.delete(key));pending.set(key,job);return job;}
  async function open(ctx,namespace,lang){
    validate(ctx.version,lang,namespace,true);
    const compatible=ctx.version===compatibleVersion,vanilla=namespace==='minecraft'&&!compatible;
    const snapshot=vanilla?await cached(ctx.version,lang):null;
    const stem=`assets/${namespace}/lang/`;
    const mixed=lang.replace(/_([^_]+)$/u,(_,region)=>'_'+region.toUpperCase());
    const features=compatible?(await core.readPackInfo(ctx.root,ctx.version)).versionFeatures:versionFeatures(ctx.version);
    const preferred=features.legacyMixedCaseLang?mixed:lang;
    let fileFormat=snapshot?.format??(compatible&&!features.major?'json':features.langFormat);
    const read=async key=>namespace==='minecraft'?{key,layers:await core.readTextLayers(ctx.root,ctx.version,key)}:core.readOverlayTextLayers(ctx.root,ctx.version,key);
    let {key,layers}=await read(stem+(fileFormat==='lang'?preferred+'.lang':lang+'.json'));
    if(fileFormat==='lang'&&!layers.own&&!layers.shared&&mixed!==lang){
      const alternate=stem+(preferred===lang?mixed:lang)+'.lang';
      const candidate=await read(alternate);
      if(candidate.layers.own||candidate.layers.shared)({key,layers}=candidate);
    }
    if(compatible&&!layers.own&&!layers.shared){
      const alternate=fileFormat==='lang'?'json':'lang';
      const names=alternate==='json'?[lang]:[preferred,preferred===lang?mixed:lang];
      for(const name of new Set(names)){
        const candidate=await read(`${stem}${name}.${alternate}`);
        if(candidate.layers.own||candidate.layers.shared){({key,layers}=candidate);fileFormat=alternate;break;}
      }
    }
    const format=snapshot?.format??(!vanilla||layers.effective?fileFormat:null);
    return {key,template:snapshot?.template??{},templateRev:snapshot?.rev??null,overrides:layers.own?parse(layers.own.text,fileFormat):{},sharedOverrides:layers.shared?parse(layers.shared.text,fileFormat):{},resourceRev:layers.own?.rev??null,sharedRev:layers.shared?.rev??null,sharedActive:layers.effective===layers.shared&&!!layers.shared,format,source:snapshot?.source??null,cachedAt:snapshot?.updatedAt??null,offline:vanilla&&offline.has(location(ctx.version,lang)),availableLangs:snapshot?.availableLangs??[]};
  }
  async function saveOverrides(ctx,namespace,lang,changes,templateRev,resourceRev,sharedRev,options={}){
    const view=await open(ctx,namespace,lang);
    const legacy=view.format==='lang'&&options?.allowLang===true;
    if(view.format!=='json'&&!legacy)throw localizedError('mcLang.readOnly');
    if(view.templateRev!==templateRev||view.resourceRev!==resourceRev||view.sharedRev!==sharedRev||options?.key!==undefined&&view.key!==options.key)throw localizedError('resource.error.conflict');
    if(!changes||typeof changes!=='object'||Array.isArray(changes)||Object.values(changes).some(value=>value!==null&&typeof value!=='string'))throw localizedError('mcLang.invalid');
    const values=new Map(Object.entries(resourceRev!==null?view.overrides:view.sharedActive?view.sharedOverrides:{}));
    for(const [key,value] of Object.entries(changes)){if(value===null){if(Object.hasOwn(view.template,key))values.set(key,view.template[key]);else values.delete(key);}else values.set(key,value);}
    for(const [key,value] of values)if(Object.hasOwn(view.template,key)&&value===view.template[key]&&(!Object.hasOwn(view.sharedOverrides,key)||view.sharedOverrides[key]===value))values.delete(key);
    const effective=resourceRev??(view.sharedActive?sharedRev:null);
    let text=JSON.stringify(Object.fromEntries(values),null,2)+'\n';
    if(legacy){
      if(Object.entries(changes).some(([key,value])=>!key||key.startsWith('#')||/[=\r\n]/.test(key)||value!==null&&/[\r\n]/.test(value)))throw localizedError('mcLang.invalid');
      const layers=await core.readTextLayers(ctx.root,ctx.version,view.key);
      const previous=layers.effective?.text??'';
      const updates=Object.fromEntries(Object.keys(parseLangFile(previous)).map(key=>[key,null]));
      text=serializeLangFile({...updates,...Object.fromEntries(values)},previous);
    }
    await core.writeText(ctx.root,ctx.version,view.key,text,effective??undefined,{createIfMissing:effective===null,layerRevs:{own:resourceRev,shared:sharedRev},sharedActive:view.sharedActive});
    return open(ctx,namespace,lang);
  }
  async function exportFullFile(ctx,namespace,lang,options={}){
    const view=await open(ctx,namespace,lang);
    if(namespace==='minecraft'&&ctx.version!==compatibleVersion?!view.templateRev:view.resourceRev===null&&!view.sharedActive)throw localizedError('mcLang.missing');
    const values={...view.template,...(view.resourceRev!==null?view.overrides:view.sharedActive?view.sharedOverrides:{})};
    if(view.format==='lang'&&options?.allowLang===true)return {format:view.format,data:serializeLangFile(values)};
    if(view.format!=='json')throw localizedError('mcLang.readOnly');
    return {format:view.format,data:JSON.stringify(values,null,2)+'\n'};
  }
  async function exportFull(ctx,namespace,lang,options){return (await exportFullFile(ctx,namespace,lang,options)).data;}
  async function readTemplate(version,lang){const data=await cached(version,lang);return data?{...data,offline:offline.has(location(version,lang))}:null;}
  return {status:async(version,lang)=>{const data=await readTemplate(version,lang);if(!data)return null;const {rev,source,updatedAt,format,offline}=data;return {rev,source,updatedAt,format,offline};},readTemplate,update,open,saveOverrides,exportFull,exportFullFile};
}
module.exports={createMcLang};
