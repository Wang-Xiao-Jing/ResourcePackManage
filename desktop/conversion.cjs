const fs=require('node:fs/promises');
const path=require('node:path');
const Zip=require('adm-zip');
const {resources}=require('./project.cjs');
const {convertible,packFields}=require('./official.cjs');
const sources={flatten:'https://minecraft.wiki/w/Java_Edition_1.13/Resource_pack_changes',items:'https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-4',metadata:'https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-9'};
const renamed={planks_oak:'oak_planks',planks_spruce:'spruce_planks',planks_birch:'birch_planks',stonebrick:'stone_bricks',wool_colored_white:'white_wool',log_oak:'oak_log',log_oak_top:'oak_log_top'};
function candidate(key,source,target){
  let name=key;const old=source==='1.12.2',back=target==='1.12.2';
  if(old!==back){const match=name.match(/^assets\/minecraft\/textures\/(blocks?|items?)\/([^/]+)\.png$/);if(match){const block=match[1].startsWith('block');const map=old?renamed:Object.fromEntries(Object.entries(renamed).map(([before,after])=>[after,before]));const base=block?(map[match[2]]??match[2]):match[2];name=`assets/minecraft/textures/${block?'block':'item'}${back?'s':''}/${base}.png`;}}
  const modern=id=>convertible.indexOf(id)>=3;
  if(modern(source)!==modern(target)){const before=modern(target)?'broken_elytra':'elytra_broken',after=modern(target)?'elytra_broken':'broken_elytra';name=name.replace(new RegExp(`^(assets/minecraft/textures/items?/)${before}\\.png$`),`$1${after}.png`);}
  return name;
}
async function buildConversion(root,source,target,from,to){
  if(!convertible.includes(source)||!convertible.includes(target)||source===target)throw new Error('请选择两个不同且已有基础规则的版本');
  const input=await resources(root);const report={source,target,status:'待人工实机验证',sources,changed:[],review:[]};const zip=new Zip();const occupied=new Set(input.keys.map(key=>key.toLowerCase()));const planned=new Map();
  for(const key of input.keys){const image=key.replace(/\.png\.mcmeta$/,'.png');if(!image.endsWith('.png')||!from.keys.has(image))continue;const next=candidate(image,source,target);if(next!==image&&to.keys.has(next))planned.set(key,next+key.slice(image.length));}
  const counts=new Map();for(const dest of planned.values())counts.set(dest.toLowerCase(),(counts.get(dest.toLowerCase())||0)+1);
  const blocked=new Set();for(const [key,dest] of planned){if(occupied.has(dest.toLowerCase())||counts.get(dest.toLowerCase())>1)blocked.add(key.replace(/\.png\.mcmeta$/,'.png'));}
  for(const key of input.keys){let name=key,bytes=await input.read(key);const image=key.replace(/\.png\.mcmeta$/,'.png');
    if(key==='pack.mcmeta'){const meta=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));const expected=packFields(from.format);if(Object.entries(expected).some(([field,value])=>JSON.stringify(meta.pack[field])!==JSON.stringify(value)))report.review.push([key,'声明格式与所选源版本不完全一致，请核对']);for(const field of ['pack_format','min_format','max_format','supported_formats'])delete meta.pack[field];Object.assign(meta.pack,packFields(to.format));if(meta.overlays||meta.filter)report.review.push([key,'叠加层或过滤条件需人工核对']);bytes=Buffer.from(JSON.stringify(meta,null,2));report.changed.push([key,'更新目标版本元数据',sources.metadata]);}
    else if(blocked.has(image)){report.review.push([key,'目标路径冲突，保留原路径和内容']);}
    else if(planned.has(key)){name=planned.get(key);report.changed.push([key,name,...(source==='1.12.2'||target==='1.12.2'?[sources.flatten]:[]),...(name.includes('elytra')?[sources.items]:[])]);}
    else if(key!=='pack.png'&&!(image.endsWith('.png')&&to.keys.has(image)&&from.keys.has(image)))report.review.push([key,'没有经过核对的等价规则，保留原文件；检查引用、结构或目标版本支持情况']);
    zip.addFile(name,bytes);
  }
  return {zip,report,occupied};
}
async function convert(root,source,target,from,to,destination){const rel=path.relative(await fs.realpath(root),await fs.realpath(path.dirname(destination)));if(!(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||rel==='输出'))throw new Error('项目内只允许另存到输出目录');const {zip,report,occupied}=await buildConversion(root,source,target,from,to);let reportName='工作台转换报告.json';while(occupied.has(reportName.toLowerCase()))reportName='_'+reportName;zip.addFile(reportName,Buffer.from(JSON.stringify(report,null,2)));const bytes=await zip.toBufferPromise();const handle=await fs.open(destination,'wx');try{await handle.writeFile(bytes);}catch(error){await handle.close();await fs.unlink(destination);throw error;}await handle.close();return {destination,review:report.review.length};}
module.exports={convert,buildConversion};
