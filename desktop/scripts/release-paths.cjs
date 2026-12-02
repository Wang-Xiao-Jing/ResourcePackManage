const fs=require('node:fs/promises');
const fsSync=require('node:fs');
const {COPYFILE_EXCL}=require('node:fs').constants;
const path=require('node:path');
const manifest=require('../package.json');

const desktop=path.resolve(__dirname,'..'),release=path.join(desktop,'release');
const versionFormat=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const artifactFormat=/^(?:resource-pack-workbench|资源包工作台)-([0-9A-Za-z.+-]+)-windows-x64(\.zip|-setup\.exe)$/i;
const legacyZip='资源包工作台-Windows-x64.zip';
const samePath=(left,right)=>process.platform==='win32'?left.toLowerCase()===right.toLowerCase():left===right;
const missing=error=>error.code==='ENOENT';
const stat=file=>fs.lstat(file,{bigint:true}).catch(error=>{if(!missing(error))throw error;return null;});
const sameFile=(left,right)=>left?.isFile()&&right?.isFile()&&left.ino!==0n&&left.ino===right.ino&&left.dev===right.dev;
const sameRevision=(left,right)=>left?.isFile()&&right?.isFile()&&left.ino===right.ino&&left.dev===right.dev&&
  left.size===right.size&&left.mtimeNs===right.mtimeNs&&left.ctimeNs===right.ctimeNs;
const noHardLink=error=>['ENOSYS','ENOTSUP','EOPNOTSUPP','EPERM','EXDEV'].includes(error.code);

function assertAmd64Pe(file){
  const handle=fsSync.openSync(file,'r');
  try{
    const dos=Buffer.alloc(64),coff=Buffer.alloc(24);
    const invalid=()=>new Error(`无效的 PE 文件：${file}`);
    if(fsSync.readSync(handle,dos,0,dos.length,0)!==dos.length||dos.toString('ascii',0,2)!=='MZ')throw invalid();
    const offset=dos.readUInt32LE(0x3c);
    if(offset<dos.length||offset>1024*1024||offset+coff.length>fsSync.fstatSync(handle).size||
      fsSync.readSync(handle,coff,0,coff.length,offset)!==coff.length||coff.readUInt32LE(0)!==0x4550)throw invalid();
    const machine=coff.readUInt16LE(4);
    if(machine!==0x8664)throw new Error(`PE 架构须为 AMD64，实际为 0x${machine.toString(16)}：${file}`);
  }finally{fsSync.closeSync(handle);}
}

async function checkedDirectory(directory,create=false){
  if(create){
    await checkedDirectory(path.dirname(directory));
    await fs.mkdir(directory).catch(error=>{if(error.code!=='EEXIST')throw error;});
  }
  const info=await stat(directory);
  if(!info?.isDirectory()||!samePath(await fs.realpath(directory),directory))throw new Error(`目录越界或无效：${directory}`);
}

function parseVersion(version){
  if(typeof version!=='string')return null;
  const match=versionFormat.exec(version);
  if(!match||match[0]!==version)return null;
  const prerelease=match[4]?.split('.')??[];
  if(prerelease.some(part=>/^0\d+$/.test(part)))return null;
  return {core:match.slice(1,4).map(BigInt),prerelease};
}

function olderVersion(candidate,current){
  const parsed=parseVersion(candidate);
  if(!parsed)return false;
  for(const [index,part] of current.core.entries()){
    if(parsed.core[index]!==part)return parsed.core[index]<part;
  }
  const left=parsed.prerelease,right=current.prerelease;
  if(!left.length||!right.length)return left.length>0;
  for(const [index,part] of left.entries()){
    if(index>=right.length)return false;
    const other=right[index];
    if(part===other)continue;
    const leftNumeric=/^\d+$/.test(part),rightNumeric=/^\d+$/.test(other);
    if(leftNumeric!==rightNumeric)return leftNumeric;
    return leftNumeric?BigInt(part)<BigInt(other):part<other;
  }
  return left.length<right.length;
}

function readLegacyVersion(file){
  try{
    const Zip=require('adm-zip'),zip=new Zip(file);
    const entries=['资源包工作台','ResourcePackWorkbench'].map(root=>zip.getEntry(`${root}/resources/app/package.json`)).filter(Boolean);
    if(entries.length!==1||entries[0].isDirectory||entries[0].header.size>64*1024)return null;
    const data=JSON.parse(entries[0].getData().toString('utf8'));
    return data.name===manifest.name&&parseVersion(data.version)?data.version:null;
  }catch{return null;}
}

function numberedName(filename,number){
  if(number===1)return filename;
  const extension=path.extname(filename);
  return `${filename.slice(0,-extension.length)} (${number})${extension}`;
}

async function sameContents(source,target,expected){
  const targetInfo=await stat(target);
  if(!targetInfo?.isFile()||targetInfo.size!==expected.size)return false;
  const sourceHandle=await fs.open(source,'r');
  try{
    const targetHandle=await fs.open(target,'r');
    try{
      if(!sameRevision(expected,await sourceHandle.stat({bigint:true}))||
        !sameRevision(targetInfo,await targetHandle.stat({bigint:true})))return false;
      const expectedChunk=Buffer.alloc(128*1024),actualChunk=Buffer.alloc(expectedChunk.length);
      for(let position=0;BigInt(position)<expected.size;){
        const {bytesRead}=await sourceHandle.read(expectedChunk,0,expectedChunk.length,position);
        const found=await targetHandle.read(actualChunk,0,expectedChunk.length,position);
        if(!bytesRead||bytesRead!==found.bytesRead||!expectedChunk.subarray(0,bytesRead).equals(actualChunk.subarray(0,bytesRead)))return false;
        position+=bytesRead;
      }
      return sameRevision(expected,await stat(source))&&sameRevision(targetInfo,await stat(target));
    }finally{await targetHandle.close();}
  }finally{await sourceHandle.close();}
}

async function archiveByCopy(source,directory,filename){
  const claim=path.join(directory,`.copy-${filename}.lock`);
  const owner=path.join(claim,`owner-${process.pid}`);
  try{await fs.mkdir(claim);}catch(error){
    if(error.code!=='EEXIST')throw error;
    if(!(await stat(claim))?.isDirectory())return null;
    const entries=await fs.readdir(claim,{withFileTypes:true}).catch(error=>{if(!missing(error))throw error;return [];});
    const abandoned=entries.length===1&&entries[0].isFile()?/^(?:owner-)([1-9]\d*)$/.exec(entries[0].name):null;
    if(!abandoned)return null;
    try{process.kill(Number(abandoned[1]),0);return null;}catch(probe){if(probe.code!=='ESRCH')return null;}
    try{await fs.unlink(path.join(claim,abandoned[0]));}catch(remove){if(missing(remove))return null;throw remove;}
    await fs.rmdir(claim);
    return archiveByCopy(source,directory,filename);
  }
  try{
    await fs.writeFile(owner,'',{flag:'wx'});
    const before=await stat(source);
    if(!before?.isFile())return null;
    for(let index=1;;index++){
      const target=path.join(directory,numberedName(filename,index));
      let created=true;
      try{await fs.copyFile(source,target,COPYFILE_EXCL);}catch(error){
        if(error.code!=='EEXIST')throw error;
        created=false;
      }
      if(!await sameContents(source,target,before)){
        if(created)throw new Error(`归档复制期间文件已变化：${source}`);
        continue;
      }
      await fs.unlink(source);
      return target;
    }
  }finally{
    await fs.unlink(owner).catch(error=>{if(!missing(error))throw error;});
    await fs.rmdir(claim);
  }
}

async function archiveFile(source,directory,filename){
  const before=await stat(source);
  if(!before?.isFile())return null;
  for(let index=1;;index++){
    const target=path.join(directory,numberedName(filename,index));
    try{await fs.link(source,target);}catch(error){
      if(missing(error)&&!await stat(source))return null;
      if(noHardLink(error))return archiveByCopy(source,directory,filename);
      if(error.code!=='EEXIST')throw error;
      if(!sameFile(before,await stat(target)))continue;
    }
    const remaining=await stat(source);
    if(!remaining)return null;
    if(!sameFile(remaining,await stat(target)))throw new Error(`归档来源已变化：${source}`);
    try{await fs.unlink(source);}catch(error){if(!missing(error))throw error;return null;}
    return target;
  }
}

function createReleasePaths(root,version){
  root=path.resolve(root);
  const current=parseVersion(version);
  if(!current)throw new Error('无效的发布版本');
  const archive=path.join(root,'archive');
  const suffixes={portable:'.zip',installer:'-setup.exe'};
  function suffix(kind){
    if(!Object.hasOwn(suffixes,kind))throw new Error(`未知发布类型：${kind}`);
    return suffixes[kind];
  }
  const artifactName=kind=>`resource-pack-workbench-${version}-windows-x64${suffix(kind)}`;

  async function screenshotPath(filename){
    if(typeof filename!=='string'||!filename||/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(filename)||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename))throw new Error('无效的截图文件名');
    const screenshots=path.join(archive,'screenshots'),directory=path.join(screenshots,version);
    for(const folder of [root,archive,screenshots,directory])await checkedDirectory(folder,true);
    const target=path.join(directory,filename),existing=await stat(target);
    if(existing&&!existing.isFile())throw new Error(`无效的截图目标：${target}`);
    return target;
  }

  async function archiveOlder(kind){
    const moved=[],extension=suffix(kind);
    for(const entry of await fs.readdir(root,{withFileTypes:true})){
      if(!entry.isFile())continue;
      const source=path.join(root,entry.name),match=artifactFormat.exec(entry.name);
      const found=match&&match[0]===entry.name&&match[2].toLowerCase()===extension?match[1]:
        kind==='portable'&&entry.name.toLowerCase()===legacyZip.toLowerCase()?readLegacyVersion(source):null;
      if(!found||!olderVersion(found,current))continue;
      const directory=path.join(archive,found);
      await checkedDirectory(archive,true);
      await checkedDirectory(directory,true);
      const target=await archiveFile(source,directory,entry.name);
      if(target)moved.push(target);
    }
    return {moved};
  }

  async function publishArtifact(kind,staged){
    const output=path.join(root,artifactName(kind)),stageRoot=path.join(root,'.stage');
    const relative=path.relative(stageRoot,staged);
    if(!relative||relative==='..'||relative.startsWith(`..${path.sep}`)||path.isAbsolute(relative))throw new Error('发布暂存文件越界');
    await checkedDirectory(root);
    await checkedDirectory(path.dirname(staged));
    const source=await stat(staged),existing=await stat(output);
    if(!source?.isFile()||source.size===0n||existing&&!existing.isFile())throw new Error('发布文件或目标无效');
    await fs.rename(staged,output);
    return {output,...await archiveOlder(kind)};
  }

  return {screenshotPath,artifactName,publishArtifact};
}

module.exports={desktop,release,version:manifest.version,createReleasePaths,assertAmd64Pe,sameContents,...createReleasePaths(release,manifest.version)};
