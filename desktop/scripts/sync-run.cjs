const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {build,stageApp,desktop,product,legacyPayloadName,safeRelative,checkedSource,filesIn}=require('./portable.cjs');
const {protectedName}=require('../paths.cjs');
const packageName=require('../package.json').name;
const manifestName='.workbench-managed-manifest.json';
const lockName='.workbench-sync.lock';
const oldLauncher='资源包工作台.exe';
const key=name=>name.toLowerCase();
const validFile=name=>safeRelative(name)&&name.split('/').every(part=>![manifestName,lockName].includes(key(part))&&!key(part).startsWith(retiredPrefix));
const inspect=file=>fs.lstatSync(file,{throwIfNoEntry:false});
const transactionId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const retiredPrefix=`${lockName}.done-`;

function ensureStopped(){
  if(process.platform!=='win32')throw new Error('仅支持同步 Windows 运行目录');
  const check=spawnSync('tasklist.exe',['/FO','CSV','/NH'],{encoding:'buffer',windowsHide:true});
  if(check.error||check.status!==0)throw new Error('无法核验工作台进程，停止同步');
  const output=new TextDecoder('gbk').decode(check.stdout);
  if([output,check.stdout.toString('utf8')].some(text=>/ResourcePackWorkbench\.exe|资源包工作台\.exe/i.test(text)))throw new Error('Close Resource Pack Workbench before syncing');
}
function namesOf(files){
  const names=new Map();
  for(const name of files){
    if(!validFile(name)||key(name)===key(oldLauncher)||names.has(key(name)))throw new Error(`非法或重复的受管文件：${name}`);
    names.set(key(name),name);
  }
  for(const name of names.keys()){
    for(let parent=path.posix.dirname(name);parent!=='.';parent=path.posix.dirname(parent))
      if(names.has(parent))throw new Error(`受管文件与目录冲突：${name}`);
  }
  return names;
}

function targetFile(target,name){
  const parts=name.split('/');
  let current=target;
  for(const [index,part] of parts.entries()){
    const next=path.join(current,part);
    if(!inspect(next)){
      if(fs.readdirSync(current).some(entry=>key(entry)===key(part)))throw new Error(`文件名大小写冲突：${next}`);
      return null;
    }
    const info=checkedSource(next,index===parts.length-1?'file':'directory');
    if(index===parts.length-1)return info;
    current=next;
  }
}

function previousManifest(target){
  if(!targetFile(target,manifestName))return null;
  try{
    const manifest=JSON.parse(fs.readFileSync(path.join(target,manifestName),'utf8'));
    if(manifest?.schema!==1||!Array.isArray(manifest.files)||
      Object.keys(manifest).some(name=>!['schema','files','transaction'].includes(name))||
      ('transaction' in manifest&&(typeof manifest.transaction!=='string'||!transactionId.test(manifest.transaction))))throw new Error('无效结构');
    return {files:namesOf(manifest.files),transaction:manifest.transaction};
  }catch(error){throw new Error(`受管清单损坏：${manifestName}`,{cause:error});}
}

function recognizedLegacy(target,old){
  if(!old&&!targetFile(target,`${product}.exe`))return false;
  const name='resources/app/package.json';
  if(!targetFile(target,name))return false;
  try{
    const data=JSON.parse(fs.readFileSync(path.join(target,name),'utf8'));
    return data.name===packageName&&data.main==='main.cjs'&&/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(data.version);
  }catch{return false;}
}

function readOwner(lock){
  const owner=path.join(lock,'owner.json');
  checkedSource(owner,'file');
  const data=JSON.parse(fs.readFileSync(owner,'utf8'));
  if(!Number.isSafeInteger(data?.pid)||data.pid<=0||typeof data.transaction!=='string'||!transactionId.test(data.transaction))
    throw new Error(`同步锁记录无效：${lock}`);
  return data;
}

function ownerStopped(pid){
  try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}
}

function acquireLock(target,lock){
  try{fs.mkdirSync(lock);return;}catch(error){if(error.code!=='EEXIST')throw error;}
  checkedSource(lock,'directory');
  const owner=readOwner(lock),finished=path.join(lock,'finished');
  const completed=inspect(finished)&&checkedSource(finished,'file')&&fs.readFileSync(finished,'utf8')===owner.transaction;
  if(!completed&&!(ownerStopped(owner.pid)&&previousManifest(target)?.transaction===owner.transaction))
    throw new Error(`同步锁仍在使用或需要恢复：${lock}`);
  fs.renameSync(lock,path.join(target,retiredPrefix+owner.transaction));
  fs.mkdirSync(lock);
}

function cleanRetired(directory,transaction,remove){
  if(!inspect(directory))return;
  checkedSource(directory,'directory');
  if(!inspect(path.join(directory,'owner.json'))){fs.rmdirSync(directory);return;}
  if(readOwner(directory).transaction!==transaction)throw new Error(`同步清理目录标识不符：${directory}`);
  for(const name of ['new','previous']){
    const child=path.join(directory,name);
    if(inspect(child)){filesIn(child);remove(child,{recursive:true});}
  }
  for(const name of ['next-manifest','finished','owner.json']){
    const file=path.join(directory,name);
    if(inspect(file)){checkedSource(file,'file');fs.unlinkSync(file);}
  }
  fs.rmdirSync(directory);
}

function sync(source,target,{beforeCommit=()=>{},move=fs.renameSync,remove=fs.rmSync}={}){
  checkedSource(source,'directory');
  if(!path.isAbsolute(target)||path.resolve(target)!==target)throw new Error(`目标须为规范绝对路径：${target}`);
  checkedSource(path.dirname(target),'directory');
  if([path.relative(source,target),path.relative(target,source)].some(relative=>relative===''||
    (!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith(`..${path.sep}`))))
    throw new Error('同步源和目标必须是独立目录');
  const incoming=namesOf(filesIn(source));
  if(!incoming.size)throw new Error('同步源没有发行文件');
  if(!inspect(target))fs.mkdirSync(target);
  checkedSource(target,'directory');
  const lock=path.join(target,lockName),transaction=randomUUID(),retired=path.join(target,retiredPrefix+transaction);
  acquireLock(target,lock);
  const undo=[],warnings=[];
  let failure,committed=false,ownerWritten=false;
  try{
    fs.writeFileSync(path.join(lock,'owner.json'),JSON.stringify({pid:process.pid,transaction}),{flag:'wx'});
    ownerWritten=true;
    for(const entry of fs.readdirSync(target).filter(name=>name.startsWith(retiredPrefix))){
      const id=entry.slice(retiredPrefix.length);
      if(!transactionId.test(id))continue;
      try{cleanRetired(path.join(target,entry),id,remove);}catch(error){warnings.push(error);}
    }
    const originalManifest=targetFile(target,manifestName),prior=previousManifest(target)?.files,old=targetFile(target,oldLauncher);
    const legacy=!prior&&recognizedLegacy(target,old),backups=new Map();
    if(old&&!legacy)throw new Error(`旧启动器来源不明或不在受管清单内，保留文件并停止同步：${oldLauncher}`);
    for(const [id,name] of incoming){
      const info=targetFile(target,name);
      if(!info)continue;
      if(!(prior?.has(id)||(legacy&&legacyPayloadName(name))))throw new Error(`拒绝覆盖来源不明的文件：${name}`);
      backups.set(name,info);
    }
    const stale=[];
    for(const [id,name] of prior??[]){
      if(incoming.has(id))continue;
      stale.push(name);
      const info=targetFile(target,name);
      if(info)backups.set(name,info);
    }
    if(old)backups.set(oldLauncher,old);
    const nextManifest=path.join(lock,'next-manifest');
    fs.writeFileSync(nextManifest,JSON.stringify({schema:1,files:[...incoming.values()].sort(),transaction},null,2)+'\n',{flag:'wx'});
    const prepared=path.join(lock,'new'),backup=path.join(lock,'previous');
    for(const name of incoming.values()){
      const file=path.join(prepared,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.copyFileSync(path.join(source,name),file,fs.constants.COPYFILE_EXCL);
    }
    for(const name of backups.keys())fs.mkdirSync(path.dirname(path.join(backup,name)),{recursive:true});
    beforeCommit();

    const unchanged=(name,previous)=>{
      const current=targetFile(target,name);
      const matches=current&&previous?['dev','ino','size','mtimeMs','ctimeMs'].every(field=>current[field]===previous[field]):current===previous;
      if(!matches)throw new Error(`同步期间文件已变化：${name}`);
    };
    unchanged(manifestName,originalManifest);
    for(const [name,info] of backups){
      unchanged(name,info);
      const from=path.join(target,name),to=path.join(backup,name);
      move(from,to);
      undo.push(()=>fs.renameSync(to,from));
    }
    for(const name of incoming.values()){
      const parts=name.split('/');
      let directory=target;
      for(const part of parts.slice(0,-1)){
        directory=path.join(directory,part);
        if(inspect(directory)){checkedSource(directory,'directory');continue;}
        fs.mkdirSync(directory);
        const created=directory;
        undo.push(()=>fs.rmdirSync(created));
      }
      const destination=path.join(target,name);
      if(inspect(destination))throw new Error(`同步期间出现目标文件：${name}`);
      move(path.join(prepared,name),destination);
      undo.push(()=>fs.unlinkSync(destination));
    }
    const directories=new Set();
    for(const file of stale)
      for(let name=path.posix.dirname(file);name!=='.';name=path.posix.dirname(name))directories.add(name);
    for(const name of [...directories].sort((left,right)=>right.length-left.length)){
      const directory=path.join(target,name);
      if(!inspect(directory))continue;
      checkedSource(directory,'directory');
      try{fs.rmdirSync(directory);undo.push(()=>fs.mkdirSync(directory));}
      catch(error){if(!['ENOTEMPTY','EEXIST'].includes(error.code))throw error;}
    }
    unchanged(manifestName,originalManifest);
    move(nextManifest,path.join(target,manifestName));
    committed=true;
  }catch(error){
    const failures=[];
    for(const restore of undo.reverse())try{restore();}catch(failure){failures.push(failure);}
    if(failures.length){
      throw new AggregateError([error,...failures],`同步回滚失败，恢复文件保留在 ${lock}`);
    }
    failure=error;
  }
  let detached=false;
  try{
    checkedSource(lock,'directory');
    fs.renameSync(lock,retired);
    detached=true;
    cleanRetired(retired,transaction,remove);
  }catch(error){
    warnings.push(error);
    if(ownerWritten&&!detached)
      try{fs.writeFileSync(path.join(lock,'finished'),transaction,{flag:'wx'});}catch(markerError){warnings.push(markerError);}
  }
  if(failure){
    if(warnings.length)throw new AggregateError([failure,...warnings],`${failure.message}；同步未提交，清理未完成`,{cause:failure});
    throw failure;
  }
  return {committed,warnings:warnings.map(error=>error.message)};
}
function main(){
  ensureStopped();build();
  const stage=stageApp(),target=path.resolve(desktop,'../run');
  let failure;
  try{
    const result=sync(stage.root,target,{beforeCommit:ensureStopped});
    console.log(`已同步 ${target}`);
    for(const warning of result.warnings)console.warn(`同步已提交，临时目录清理待重试：${warning}`);
  }catch(error){failure=error;}
  try{stage.cleanup();}catch(error){
    if(failure)throw new AggregateError([failure,error],`${failure.message}；暂存目录清理未完成`,{cause:failure});
    console.warn(`同步已提交，暂存目录清理未完成：${error.message}`);
  }
  if(failure)throw failure;
}
module.exports={sync,manifestName,protectedName};
if(require.main===module)try{main();}catch(error){console.error(error.message);process.exitCode=1;}
