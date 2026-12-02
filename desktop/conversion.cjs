const {t,localizedError}=require('./locales.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const Zip=require('adm-zip');
const {resources,resolveDir}=require('./project.cjs');
const {convertible,packFields}=require('./official.cjs');
const {resolveVersionFormat,normalizeFormatTuple,compareFormat,versionFeatures,parseLangFile,serializeLangFile,overlayDirectory}=require('./version-rules.cjs');
const sources={flatten:'https://minecraft.wiki/w/Java_Edition_1.13/Resource_pack_changes',items:'https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-4',metadata:'https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-9'};
const woods=['oak','spruce','birch','jungle','acacia','dark_oak'];
const colors=['white','orange','magenta','light_blue','yellow','lime','pink','gray','silver','cyan','purple','blue','brown','green','red','black'];
const blockNames=Object.fromEntries([
  ...woods.flatMap(wood=>[[`planks_${wood}`,`${wood}_planks`],[`log_${wood}`,`${wood}_log`],[`log_${wood}_top`,`${wood}_log_top`],[`leaves_${wood}`,`${wood}_leaves`],[`sapling_${wood}`,`${wood}_sapling`]]),
  ...colors.map(color=>[`wool_colored_${color}`,`${color==='silver'?'light_gray':color}_wool`]),
  ['stonebrick','stone_bricks'],['grass_top','grass_block_top'],['grass_side','grass_block_side'],['brick','bricks'],['web','cobweb']
]);
const itemNames={apple_golden:'golden_apple',fish_cod_raw:'cod',fish_cod_cooked:'cooked_cod',fish_salmon_raw:'salmon',fish_salmon_cooked:'cooked_salmon',porkchop_raw:'porkchop',porkchop_cooked:'cooked_porkchop',beef_raw:'beef',beef_cooked:'cooked_beef',chicken_raw:'chicken',chicken_cooked:'cooked_chicken'};
function candidate(key,source,target){
  let name=key;const old=!versionFeatures(source).flattenedTextures,back=!versionFeatures(target).flattenedTextures;
  if(old!==back){const match=name.match(/^assets\/minecraft\/textures\/(blocks?|items?)\/([^/]+)\.png$/);if(match){const block=match[1].startsWith('block');const names=block?blockNames:itemNames;const map=old?names:Object.fromEntries(Object.entries(names).map(([before,after])=>[after,before]));const base=Object.hasOwn(map,match[2])?map[match[2]]:match[2];name=`assets/minecraft/textures/${block?'block':'item'}${back?'s':''}/${base}.png`;}}
  const modern=id=>compareFormat(resolveVersionFormat(id),[84,0])>=0;
  if(modern(source)!==modern(target)){const before=modern(target)?'broken_elytra':'elytra_broken',after=modern(target)?'elytra_broken':'broken_elytra';name=name.replace(new RegExp(`^(assets/minecraft/textures/items?/)${before}\\.png$`),`$1${after}.png`);}
  return name;
}
async function buildConversion(root,source,target,from,to,input){
  if(!convertible.includes(source)||!convertible.includes(target)||source===target)throw localizedError('conversion.error.unsupportedPair');
  input??=await resources(root);
  const report={source,target,status:t('conversion.report.pendingQa'),sources,changed:[],review:[]};const zip=new Zip();const occupied=new Set(input.keys.map(key=>key.toLowerCase()));const planned=new Map();
  const fromLang=versionFeatures(source).langFormat,toLang=versionFeatures(target).langFormat;
  for(const key of input.keys){
    const equipment=/^(assets\/[^/]+\/)(models\/equipment|equipment)\/(.+\.json)$/.exec(key);
    if(equipment){
      const before=versionFeatures(source).equipmentDir,after=versionFeatures(target).equipmentDir;
      if(before&&after&&before!==after&&equipment[2]===before)planned.set(key,`${equipment[1]}${after}/${equipment[3]}`);
      continue;
    }
    const lang=/^(assets\/[^/]+\/lang\/)([^/]+)\.(lang|json)$/i.exec(key);
    if(lang&&fromLang!==toLang&&lang[3].toLowerCase()===fromLang){planned.set(key,lang[1]+lang[2].toLowerCase()+'.'+toLang);continue;}
    const image=key.replace(/\.png\.mcmeta$/,'.png');if(!image.endsWith('.png')||!from.keys.has(image))continue;const next=candidate(image,source,target);if(next!==image&&to.keys.has(next))planned.set(key,next+key.slice(image.length));
  }
  const counts=new Map();for(const dest of planned.values())counts.set(dest.toLowerCase(),(counts.get(dest.toLowerCase())||0)+1);
  const blocked=new Set();for(const [key,dest] of planned){if(occupied.has(dest.toLowerCase())||counts.get(dest.toLowerCase())>1)blocked.add(key.replace(/\.png\.mcmeta$/,'.png'));}
  for(const key of input.keys){let name=key,bytes=await input.read(key);const image=key.replace(/\.png\.mcmeta$/,'.png');
    if(key==='pack.mcmeta'){const meta=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));const expected=packFields(from.format);if(Object.entries(expected).some(([field,value])=>JSON.stringify(meta.pack[field])!==JSON.stringify(value)))report.review.push([key,t('conversion.report.sourceFormatMismatch')]);for(const field of ['pack_format','min_format','max_format','supported_formats'])delete meta.pack[field];Object.assign(meta.pack,packFields(to.format));if(meta.overlays||meta.filter)report.review.push([key,t('conversion.report.overlaysOrFilters')]);bytes=Buffer.from(JSON.stringify(meta,null,2));report.changed.push([key,t('conversion.report.metadataUpdated'),sources.metadata]);}
    else if(blocked.has(image)){report.review.push([key,t('conversion.report.pathCollision')]);}
    else if(planned.has(key)){
      name=planned.get(key);
      if(fromLang!==toLang&&/\/lang\/[^/]+\.(lang|json)$/i.test(key)){
        try{
          const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
          const values=fromLang==='lang'?parseLangFile(text):JSON.parse(text);
          if(!values||Array.isArray(values)||typeof values!=='object'||Object.entries(values).some(([langKey,value])=>typeof value!=='string'||toLang==='lang'&&(!langKey||langKey.startsWith('#')||/[=\r\n]/.test(langKey)||/[\r\n]/.test(value))))throw new Error();
          bytes=Buffer.from(toLang==='lang'?serializeLangFile(values):JSON.stringify(values,null,2)+'\n');
        }catch{name=key;report.review.push([key,t('conversion.report.unverifiedRule')]);}
      }
      if(name!==key)report.changed.push([key,name,...(fromLang!==toLang?[sources.flatten]:[]),...(name.includes('elytra')?[sources.items]:[])]);
    }
    else if(key!=='pack.png'&&!(image.endsWith('.png')&&to.keys.has(image)&&from.keys.has(image)))report.review.push([key,t('conversion.report.unverifiedRule')]);
    zip.addFile(name,bytes);
  }
  return {zip,report,occupied};
}
const overlayMinimum=18,modernMinimum=65;
const formatFields=['pack_format','supported_formats','min_format','max_format'];
const isRootAsset=key=>key.startsWith('assets/');
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const hasFormat=(range,format)=>compareFormat(range[0],format)<=0&&compareFormat(format,range[1])<=0;
const rejectRange=()=>{throw localizedError('conversion.error.overlayRange');};
function formatRange(min,max){
  const lower=normalizeFormatTuple(min),upper=normalizeFormatTuple(max,true);
  if(!lower||!upper||compareFormat(lower,upper)>0)rejectRange();
  return [lower,upper];
}
function legacyRange(value){
  const bounds=Array.isArray(value)?value:isObject(value)?[value.min_inclusive,value.max_inclusive]:[value,value];
  if(bounds.length!==2||!bounds.every(Number.isInteger))rejectRange();
  return formatRange(...bounds);
}
function declaredRange(value,legacyKey,defaultFormat,requireModern){
  const legacy=value[legacyKey]===undefined?null:legacyRange(value[legacyKey]);
  if(value.min_format===undefined&&value.max_format===undefined){
    if(requireModern)rejectRange();
    return legacy??legacyRange(defaultFormat);
  }
  const range=formatRange(value.min_format,value.max_format);
  if(legacy&&!(legacyKey==='formats'&&range[0][0]>=modernMinimum&&legacy[0][0]>=modernMinimum)&&(range[0][0]>=modernMinimum||legacy[0][0]!==range[0][0]||
    Math.min(legacy[1][0],modernMinimum-1)!==Math.min(range[1][0],modernMinimum-1)))rejectRange();
  return range;
}
function encodeRange(range,modern,legacyKey){
  const [min,max]=range,fields={};
  if(modern)Object.assign(fields,{min_format:min,max_format:max});
  if(min[0]<modernMinimum)fields[legacyKey]=[min[0],Math.min(max[0],modernMinimum-1)];
  return fields;
}
async function buildOverlayConversion(root,source,target,from,to){
  if(!convertible.includes(source)||!convertible.includes(target)||source===target)throw localizedError('conversion.error.unsupportedPair');
  const sourceFormat=normalizeFormatTuple(from.format),targetFormat=normalizeFormatTuple(to.format);
  if(!sourceFormat||!targetFormat||compareFormat(sourceFormat,targetFormat)===0)rejectRange();
  const ascending=compareFormat(sourceFormat,targetFormat)<0;
  const [low,high]=ascending?[sourceFormat,targetFormat]:[targetFormat,sourceFormat];
  if(high[0]<overlayMinimum)throw localizedError('conversion.error.overlayUnsupported');
  const input=await resources(root);
  const original=new Map();
  for(const key of input.keys)original.set(key,await input.read(key));
  const meta=JSON.parse(original.get('pack.mcmeta')?.toString('utf8').replace(/^\uFEFF/,'')??'null');
  if(!isObject(meta?.pack)||meta.overlays!==undefined&&(!isObject(meta.overlays)||!Array.isArray(meta.overlays.entries)))rejectRange();
  const sourceRange=declaredRange(meta.pack,'supported_formats',meta.pack.pack_format,sourceFormat[0]>=modernMinimum);
  if(!hasFormat(sourceRange,sourceFormat))rejectRange();
  const packRange=[
    compareFormat(sourceRange[0],low)<0?sourceRange[0]:low,
    compareFormat(sourceRange[1],high)>0?sourceRange[1]:high
  ];
  const modern=packRange[1][0]>=modernMinimum;
  const metadata={...meta.pack};
  for(const field of formatFields)delete metadata[field];
  Object.assign(metadata,encodeRange(packRange,modern,'supported_formats'));
  if(packRange[0][0]<modernMinimum){
    const previous=meta.pack.pack_format;
    if(previous!==undefined&&(!Number.isInteger(previous)||!hasFormat(sourceRange,previous)))rejectRange();
    const legacyRoot=packRange[0][0]<overlayMinimum?packRange[0][0]:previous??packRange[0][0];
    if(previous!==undefined&&previous<overlayMinimum&&previous!==legacyRoot)rejectRange();
    metadata.pack_format=legacyRoot;
    if(packRange[1][0]<overlayMinimum)delete metadata.supported_formats;
  }
  const existing=meta.overlays?.entries??[];
  const directories=new Set([...original.keys()].map(key=>key.split('/')[0].toLowerCase()));
  const existingRanges=[];
  const entries=existing.map(entry=>{
    if(!isObject(entry)||!overlayDirectory(entry.directory))rejectRange();
    directories.add(entry.directory.toLowerCase());
    const range=declaredRange(entry,'formats',undefined,sourceFormat[0]>=modernMinimum);
    existingRanges.push([entry.directory,range]);
    if(!modern&&(entry.min_format!==undefined||entry.max_format!==undefined))rejectRange();
    const result={...entry};
    if(modern){
      if(range[0][0]>=modernMinimum)delete result.formats;
      Object.assign(result,encodeRange(range,true,'formats'));
      if(range[0][0]<modernMinimum&&entry.formats!==undefined)result.formats=entry.formats;
    }
    return result;
  });
  const converted=await buildConversion(root,source,target,from,to,{
    keys:[...original.keys()].filter(key=>isRootAsset(key)||key==='pack.mcmeta'||key==='pack.png'),
    read:key=>original.get(key)
  });
  const oldAssets=new Map([...original].filter(([key])=>isRootAsset(key)));
  const newAssets=new Map(converted.zip.getEntries().filter(entry=>isRootAsset(entry.entryName)).map(entry=>[entry.entryName,entry.getData()]));
  const [baseAssets,highAssets]=ascending?[oldAssets,newAssets]:[newAssets,oldAssets];
  const highRange=ascending?formatRange(high,high):sourceRange;
  const delta=[...highAssets].filter(([key,bytes])=>!baseAssets.get(key)?.equals(bytes));
  const removed=[...baseAssets.keys()].filter(key=>!highAssets.has(key));
  if(!ascending&&(delta.length||removed.length)&&(highRange[0][0]<overlayMinimum||hasFormat(highRange,low)))rejectRange();
  for(const [name,range] of existingRanges){
    if(compareFormat(range[0],highRange[1])>0||compareFormat(range[1],highRange[0])<0)continue;
    if(delta.some(([key,bytes])=>{
      const existingBytes=original.get(`${name}/${key}`);
      return existingBytes&&!existingBytes.equals(bytes);
    }))rejectRange();
  }
  let directory=`rpm_overlay_${high.join('_')}`;
  while(directories.has(directory))directory+='_';
  if(delta.length)entries.unshift({directory,...encodeRange(highRange,modern,'formats')});
  if(modern&&entries.some(entry=>normalizeFormatTuple(entry.min_format)[0]<modernMinimum)){
    for(const entry of entries)entry.formats??=[normalizeFormatTuple(entry.min_format)[0],normalizeFormatTuple(entry.max_format,true)[0]];
  }
  const zip=new Zip();
  for(const [key,bytes] of original)if(key!=='pack.mcmeta'&&!isRootAsset(key))zip.addFile(key,bytes);
  for(const [key,bytes] of baseAssets)zip.addFile(key,bytes);
  for(const [key,bytes] of delta)zip.addFile(`${directory}/${key}`,bytes);
  meta.pack=metadata;
  if(meta.overlays||entries.length)meta.overlays={...meta.overlays,entries};
  zip.addFile('pack.mcmeta',Buffer.from(JSON.stringify(meta,null,2)));
  const {report}=converted;
  report.mode='overlay';
  report.overlay=delta.length?directory:null;
  for(const key of removed)report.review.push([key,t('conversion.report.overlayCannotRemove')]);
  return {zip,report,occupied:new Set(zip.getEntries().map(entry=>entry.entryName.toLowerCase()))};
}
async function convert(root,source,target,from,to,destination,mode){const actualRoot=await fs.realpath(root),parent=await fs.realpath(path.dirname(destination));const rel=path.relative(actualRoot,parent);if(!(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||rel===await resolveDir(actualRoot,'output')))throw localizedError('conversion.error.outputOnly');const build=mode==='overlay'?buildOverlayConversion:buildConversion;const {zip,report,occupied}=await build(root,source,target,from,to);let reportName='工作台转换报告.json';while(occupied.has(reportName.toLowerCase()))reportName='_'+reportName;zip.addFile(reportName,Buffer.from(JSON.stringify(report,null,2)));const bytes=await zip.toBufferPromise();const handle=await fs.open(destination,'wx');try{await handle.writeFile(bytes);}catch(error){await handle.close();await fs.unlink(destination);throw error;}await handle.close();return {destination,review:report.review.length};}
module.exports={convert,buildConversion,buildOverlayConversion};
