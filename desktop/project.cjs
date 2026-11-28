const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const Zip = require('adm-zip');

const manifest = 'resourcepack.project.json';
const {profiles:versions,packFields}=require('./official.cjs');
class OperationError extends Error {
  constructor(step, target, cause) {
    super(cause.message, {cause});
    this.diagnostic = {step, path:target, code:cause.code || '业务校验', message:cause.message};
  }
}
async function at(step, target, work) {
  try { return await work(); } catch (error) { if (error instanceof OperationError) throw error; throw new OperationError(step, target, error); }
}
function check(ok, message) { if (!ok) throw new Error(message); }
function segment(name) {
  check(name && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name), `无效的文件或目录名：${name}`);
  return name;
}
function clean(relative) { return relative.split('/').map(segment).join('/'); }
async function walk(base, prefix='') {
  const found=[];
  for(const item of await fs.readdir(path.join(base,prefix), {withFileTypes:true})) {
    const key=prefix+item.name;
    check(!item.isSymbolicLink(), `不支持链接：${key}`);
    if(item.isDirectory()) found.push(...await walk(base,key+'/'));
    else if(item.isFile()) found.push(key);
  }
  return found;
}
async function regular(base, relative) {
  const target=path.join(base,clean(relative));
  const actual=await fs.realpath(target), root=await fs.realpath(base);
  check(actual.startsWith(root+path.sep), '文件不在资源目录中');
  return actual;
}
async function sourceInfo(file, kind) {
  return at('读取导入来源',file,async()=>{
    let read, keys;
    if(kind==='folder') {
      keys=await walk(file); read=async key=>fs.readFile(await regular(file,key));
    } else {
      const zip=new Zip(file); const entries=zip.getEntries().filter(entry=>!entry.isDirectory);
      let size=0; const unique=new Set();
      for(const entry of entries){const key=clean(entry.entryName).toLowerCase();check(!unique.has(key),'压缩包包含重复路径');unique.add(key);size+=entry.header.size;check(entry.header.size<=256*1024*1024 && size<=2*1024**3,'资源超过当前导入大小限制');}
      keys=entries.map(entry=>entry.entryName); read=async key=>zip.getEntry(key).getData();
    }
    check(keys.includes('pack.mcmeta'),'资源包根目录缺少 pack.mcmeta');
    const meta=JSON.parse((await read('pack.mcmeta')).toString('utf8').replace(/^\uFEFF/,''));check(meta.pack && typeof meta.pack==='object','pack.mcmeta 缺少 pack 信息');
    return {keys,read,format:meta.pack.pack_format,description:meta.pack.description};
  });
}
async function create({root,name,description='',version,format=versions[version],source,kind}) {
  const owned=[];
  async function dir(target){await at('创建目录',target,()=>fs.mkdir(target));owned.push([target,true]);}
  async function write(target,data){await at('写入文件',target,async()=>{const handle=await fs.open(target,'wx');owned.push([target,false]);try{await handle.writeFile(data);}finally{await handle.close();}});}
  const pack=path.join(root,'版本',segment(version));
  try {
    await at('检查项目位置',root,async()=>{
      segment(name);segment(version);if(!source)packFields(format);
      if(source && kind==='folder'){const rel=path.relative(await fs.realpath(source),root);check(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel),'项目不能建在导入来源内');}
      try {check(!(await fs.readdir(root)).length,'项目目录不是空目录，请换位置或打开已有项目');}catch(error){if(error.code!=='ENOENT')throw error;await dir(root);}
    });
    const input=source?await sourceInfo(source,kind):null;
    for(const folder of ['日志','资源','版本','输出'])await dir(path.join(root,folder));await dir(pack);
    if(input){const dirs=new Set(['']); for(const key of input.keys){const parts=clean(key).split('/');parts.pop();let parent='';for(const part of parts){parent=parent?parent+'/'+part:part;if(!dirs.has(parent)){await dir(path.join(pack,parent));dirs.add(parent);}}await write(path.join(pack,key),await at('读取素材',key,()=>input.read(key)));}}
    else {await dir(path.join(pack,'assets'));await write(path.join(pack,'pack.mcmeta'),JSON.stringify({pack:{...packFields(format),description}},null,2));}
    await write(path.join(root,'日志','操作.jsonl'),event(version,source?'导入':'创建'));await write(path.join(root,manifest),JSON.stringify({schema:2,name,version,variants:{[version]:{}}},null,2));
    return root;
  } catch(error){for(const [target,isDir] of owned.reverse()){try{if(isDir) await fs.rmdir(target);else await fs.unlink(target);}catch(cleanup){error.message+=`；未清理 ${target}：${cleanup.message}`;if(error.diagnostic)error.diagnostic.message=error.message;}}throw error;}
}
async function metadata(root){return at('读取项目文件',path.join(root,manifest),async()=>{const value=JSON.parse(await fs.readFile(path.join(root,manifest),'utf8'));check(typeof value.name==='string' && typeof value.version==='string','不是受支持的资源包项目');return value;});}
function event(version,action,detail=''){return JSON.stringify({time:new Date().toISOString(),version,action,detail})+'\n';}
async function folder(root,key){const dir=path.join(root,clean(key));const actual=await fs.realpath(dir);check(actual===path.join(await fs.realpath(root),clean(key)),'项目子目录不能是链接：'+key);return dir;}
async function log(root,version,action,detail){const dir=await folder(root,'日志');const file=path.join(dir,'操作.jsonl');try{check((await fs.lstat(file)).isFile(),'日志路径不是普通文件');}catch(error){if(error.code!=='ENOENT')throw error;}await fs.appendFile(file,event(version,action,detail));}
function state(meta){if(meta.schema===undefined)return meta;check(meta.schema===2&&Object.hasOwn(meta.variants,meta.version),'未知项目格式或当前版本无效');return meta.variants[meta.version];}
async function resources(root,meta){meta=meta||await metadata(root);const config=state(meta);const files=new Map();async function layer(dir){for(const key of await walk(dir))files.set(key,dir);}
 if(meta.schema===2){await layer(await folder(root,'资源'));for(const key of config.exclude||[])files.delete(key);await layer(await folder(root,'版本/'+segment(meta.version)));}else await layer(await folder(root,'pack'));
 return {keys:[...files.keys()],async read(key){check(files.has(key),'资源不存在：'+key);return fs.readFile(await regular(files.get(key),key));}};
}
async function inspect(root){const meta=await metadata(root),config=state(meta);return at('读取资源目录',root,async()=>{const input=await resources(root,meta),present=input.keys.filter(key=>key.startsWith('assets/')&&key.endsWith('.png')).sort(),have=new Set(present);return {root,name:meta.name,version:meta.version,legacy:meta.schema!==2,versionIds:meta.schema===2?Object.keys(meta.variants):[meta.version],scope:config.scope||'',present,template:Array.isArray(config.template),missing:(config.template||[]).filter(key=>!have.has(key)).sort()};});}
async function update(root,change){const meta=await metadata(root);const target=path.join(root,manifest);await at('保存项目设置',target,async()=>{const temp=path.join(root,randomUUID()+'.tmp');await fs.writeFile(temp,JSON.stringify({...meta,...change},null,2),{flag:'wx'});try{await fs.rename(temp,target);}finally{await fs.rm(temp,{force:true});}});}
async function configure(root,change){const meta=await metadata(root);check(meta.schema===2,'请先迁移旧项目');await update(root,{variants:{...meta.variants,[meta.version]:{...state(meta),...change}}});}
async function template(root,jar){const keys=await at('索引原版模板',jar,async()=>{const names=new Zip(jar).getEntries().map(entry=>entry.entryName).filter(key=>/^assets\/[^/]+\/textures\/.+\.png$/.test(key));check(names.length,'模板中未找到贴图');return [...new Set(names)].sort();});await configure(root,{template:keys});}
async function exportZip(root,destination){const pack=path.join(root,'pack');return at('导出资源包',destination,async()=>{const parent=await fs.realpath(path.dirname(destination));const rel=path.relative(await fs.realpath(root),parent);check(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel),'请导出到项目目录以外');const keys=await walk(pack);const meta=JSON.parse(await fs.readFile(await regular(pack,'pack.mcmeta'),'utf8'));check(meta.pack,'资源包元数据无效');const zip=new Zip();for(const key of keys){zip.addFile(key,await fs.readFile(await regular(pack,key)));}const data=await zip.toBufferPromise();const temp=path.join(parent,randomUUID()+'.tmp');await fs.writeFile(temp,data,{flag:'wx'});try{await fs.rename(temp,destination);}finally{await fs.rm(temp,{force:true});}return destination;});}
async function publish(root,destination){const meta=await metadata(root);if(meta.schema!==2)return exportZip(root,destination);const output=await folder(root,'输出');const parent=await fs.realpath(path.dirname(destination));const rel=path.relative(await fs.realpath(root),parent);check(parent===await fs.realpath(output)||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'项目内只允许导出到输出目录');const input=await resources(root,meta);check(JSON.parse(await input.read('pack.mcmeta')).pack,'资源包元数据无效');const zip=new Zip();for(const key of input.keys)zip.addFile(key,await input.read(key));const temp=path.join(parent,randomUUID()+'.tmp');try{await fs.writeFile(temp,await zip.toBufferPromise(),{flag:'wx'});await fs.rename(temp,destination);}finally{await fs.rm(temp,{force:true});}await log(root,meta.version,'导出',destination);return destination;}
async function migrate(root){const meta=await metadata(root);check(meta.schema===undefined,'不是可迁移的旧项目');const version=segment(meta.version),old=await folder(root,'pack');await walk(old);const names=(await fs.readdir(root)).map(name=>name.toLowerCase());for(const name of ['日志','资源','版本','输出'])check(!names.includes(name),'目录已存在，未迁移：'+name);const created=[];try{for(const name of ['日志','资源','版本','输出']){const dir=path.join(root,name);await fs.mkdir(dir);created.push(dir);}await fs.cp(old,path.join(root,'版本',version),{recursive:true});await fs.copyFile(path.join(root,manifest),path.join(root,'日志','迁移前项目.json'));await log(root,version,'迁移','保留原始 pack 目录及项目配置备份');await update(root,{schema:2,variants:{[version]:{scope:meta.scope||'',template:meta.template}}});}catch(error){for(const dir of created.reverse())await fs.rm(dir,{recursive:true,force:true});throw error;}}
async function switchVersion(root,id){const meta=await metadata(root);check(meta.schema===2&&Object.hasOwn(meta.variants,id),'版本不属于当前项目');await update(root,{version:id});}
async function addVersion(root,id,format,converted){const meta=await metadata(root);check(meta.schema===2&&!Object.hasOwn(meta.variants,id),'请先迁移项目，或选择尚未添加的版本');const dir=path.join(await folder(root,'版本'),segment(id)),exclude=[];await fs.mkdir(dir);try{if(converted){const common=await folder(root,'资源');const shared=new Set(await walk(common));const result=new Set();for(const entry of converted.zip.getEntries()){if(entry.isDirectory)continue;const key=clean(entry.entryName);result.add(key);const data=entry.getData();if(shared.has(key)&&(await fs.readFile(await regular(common,key))).equals(data))continue;const file=path.join(dir,key);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data,{flag:'wx'});}for(const key of shared)if(!result.has(key))exclude.push(key);await log(root,id,'基础转换',converted.report);}else{await fs.writeFile(path.join(dir,'pack.mcmeta'),JSON.stringify({pack:{...packFields(format),description:meta.name}},null,2));await log(root,id,'添加版本');}await update(root,{version:id,variants:{...meta.variants,[id]:{exclude}}});}catch(error){await fs.rm(dir,{recursive:true,force:true});throw error;}}
async function readTexture(root,key){const meta=await metadata(root),config=state(meta);if(meta.schema!==2)return fs.readFile(await regular(await folder(root,'pack'),key));try{return await fs.readFile(await regular(await folder(root,'版本/'+segment(meta.version)),key));}catch(error){if(error.code!=='ENOENT')throw error;}check(!(config.exclude||[]).includes(key),'资源已被当前版本排除');return fs.readFile(await regular(await folder(root,'资源'),key));}
module.exports={manifest,versions,OperationError,at,create,inspect,configure,template,exportZip:publish,sourceInfo,regular,segment,resources,migrate,addVersion,switchVersion,log,readTexture};
