const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');

const dataNames=['workbench-data','工作台数据'];
const protectedName=name=>[...dataNames,'.workbench-profile'].includes(name.toLowerCase())||name.startsWith('工作台原目录-');
const pathKey=file=>process.platform==='win32'?file.toLowerCase():file;
function canonicalPath(file){
  for(let current=file;;current=path.dirname(current)){
    const stat=fs.lstatSync(current,{throwIfNoEntry:false});
    if(stat){
      if(!stat.isDirectory()||stat.isSymbolicLink()||pathKey(fs.realpathSync(current))!==pathKey(current))return null;
      return file;
    }
    if(path.dirname(current)===current)return null;
  }
}
function skipCloseGuardAllowed(argv,explicit,normalPaths,temp=os.tmpdir()){
  const end=argv.indexOf('--');
  const switches=end<0?argv:argv.slice(0,end);
  if(!switches.includes('--silent-test')||!switches.includes('--skip-close-guard')||!explicit||!path.isAbsolute(explicit))return false;
  const profiles=switches.flatMap((arg,index)=>arg==='--user-data-dir'?[switches[index+1]]:arg.startsWith('--user-data-dir=')?[arg.slice('--user-data-dir='.length)]:[]);
  if(profiles.length!==1||!profiles[0]||pathKey(profiles[0])!==pathKey(explicit))return false;
  const within=(parent,child)=>{
    const relative=path.relative(pathKey(parent),pathKey(child));
    return relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith(`..${path.sep}`));
  };
  try{
    const candidate=canonicalPath(path.resolve(explicit)),root=fs.realpathSync(temp);
    if(!candidate||pathKey(candidate)===pathKey(root)||!within(root,candidate)||candidate.split(path.sep).some(protectedName))return false;
    return normalPaths.every(normal=>{
      const resolved=path.resolve(normal),actual=fs.lstatSync(resolved,{throwIfNoEntry:false})?fs.realpathSync(resolved):resolved;
      return ![resolved,actual].some(item=>within(item,candidate)||within(candidate,item));
    });
  }catch{return false;}
}
function existing(file,kind){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat)return false;
  if(stat.isSymbolicLink()||!(kind==='file'?stat.isFile():stat.isDirectory()))throw new Error(`Unsafe path: ${file}`);
  return true;
}
function profilePath(base,explicit,choose){
  if(explicit){fs.mkdirSync(explicit,{recursive:true});return explicit;}
  const candidates=dataNames.map(name=>path.join(base,name));
  const present=candidates.filter(candidate=>existing(candidate,'directory'));
  if(present.length===2){
    const preference=path.join(base,'.workbench-profile');
    if(existing(preference,'file')){
      const saved=dataNames.indexOf(fs.readFileSync(preference,'utf8').trim());
      return present[saved]??present[1];
    }
    const selected=choose?.(present.map(candidate=>fs.realpathSync(candidate)));
    if(selected===0||selected===1){
      try{fs.writeFileSync(preference,dataNames[selected],{flag:'wx'});}catch{return present[1];}
      return present[selected];
    }
    return present[1];
  }
  if(present.length)return present[0];
  fs.mkdirSync(candidates[0]);return candidates[0];
}
function compatiblePath(base,current,legacy,kind){
  const old=path.join(base,legacy),next=path.join(base,current);
  if(existing(old,kind))return old;
  existing(next,kind);
  return next;
}
const registryPath=base=>compatiblePath(base,'projects.json','项目列表.json','file');
const cachePath=base=>compatiblePath(base,'official-clients','官方客户端','directory');
module.exports={profilePath,registryPath,cachePath,protectedName,skipCloseGuardAllowed};
