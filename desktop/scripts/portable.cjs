const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const Zip=require('adm-zip');

const {protectedName}=require('../paths.cjs');
const {assertVersionInChangelog}=require('../changelog.cjs');
const {desktop,release,version,publishArtifact,assertAmd64Pe}=require('./release-paths.cjs');
const product='ResourcePackWorkbench';
const runtimeFiles=['chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll','dxil.dll',
  'ffmpeg.dll','icudtl.dat','libEGL.dll','libGLESv2.dll','LICENSE','LICENSES.chromium.html','resources.pak',
  'snapshot_blob.bin','v8_context_snapshot.bin','version','vk_swiftshader_icd.json','vk_swiftshader.dll','vulkan-1.dll',
  'locales/zh-CN.pak','locales/en-US.pak'];
const appFiles=['main.cjs','preload.cjs','changelog.cjs','project.cjs','official.cjs','client-assets.cjs','locales.cjs','locale-store.cjs','icons.cjs','themes.cjs','palettes.cjs','conversion.cjs','keybindings.cjs','locales/zh-CN.json','locales/en-US.json','ui/index.html',
  'texture-project.cjs','i18n-format.cjs','paths.cjs','mc-lang.cjs','version-rules.cjs','resource-sources.cjs','local-textures.cjs'];
const appDirs=['icons','themes','palettes','tools','ui/build','ui/licenses'];
const appAsset=/\.(cjs|js|json|svg|png|webp|woff2|txt)$/i;
const dependencyAsset=/\.(js|json)$|(?:^|\/)LICENSE$/i;
const samePath=(left,right)=>process.platform==='win32'?left.toLowerCase()===right.toLowerCase():left===right;
const appPrefix='resources/app/';

function safeRelative(relative){
  return typeof relative==='string'&&relative.split('/').every(part=>part&&part!=='.'&&part!=='..'&&
    !/[\\:*?"<>|\u0000-\u001f]|[. ]$/.test(part)&&!/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)&&!protectedName(part));
}

function checkedSource(file,kind){
  if(!path.isAbsolute(file)||!samePath(path.resolve(file),file))throw new Error(`路径须为规范绝对路径：${file}`);
  const info=fs.lstatSync(file);
  if(info.isSymbolicLink()||!(kind==='directory'?info.isDirectory():info.isFile())||!samePath(fs.realpathSync(file),file))
    throw new Error(`路径越界或类型无效：${file}`);
  if(info.dev!==fs.statSync(path.dirname(file)).dev)throw new Error(`路径跨卷：${file}`);
  return info;
}

function filesIn(root,relative='',include=()=>true,directories){
  const folder=path.join(root,relative),files=[];
  checkedSource(folder,'directory');
  for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
    const name=relative?`${relative}/${entry.name}`:entry.name;
    if(!safeRelative(name))throw new Error(`非法发行路径：${name}`);
    const source=path.join(root,name);
    if(entry.isDirectory()){
      directories?.add(name);
      files.push(...filesIn(root,name,include,directories));
    }else{
      checkedSource(source,'file');
      if(include(name))files.push(name);
    }
  }
  return files;
}

function packageContents(manifest){
  const {name,version,main,productName,description}=manifest;
  return Buffer.from(JSON.stringify({name,version,main,productName,description},null,2)+'\n');
}

function payloadPlan({appRoot=desktop,runtime=path.dirname(require('electron')),
  dependency=path.dirname(require.resolve('adm-zip/package.json')),license=path.resolve(appRoot,'../LICENSE')}={}){
  const releaseLog=path.resolve(appRoot,'../CHANGELOG.md'),packageFile=path.join(appRoot,'package.json');
  checkedSource(packageFile,'file');
  const manifest=JSON.parse(fs.readFileSync(packageFile,'utf8'));
  checkedSource(releaseLog,'file');
  assertVersionInChangelog(releaseLog,manifest.version);
  for(const directory of [appRoot,runtime,dependency,path.join(appRoot,'ui')])checkedSource(directory,'directory');
  const plan=new Map(),names=new Set();
  const add=(name,source,contents)=>{
    if(!safeRelative(name)||names.has(name.toLowerCase()))throw new Error(`重复或非法发行路径：${name}`);
    names.add(name.toLowerCase());
    if(source)checkedSource(source,'file');
    plan.set(name,{source,contents});
  };
  for(const name of runtimeFiles)add(name,path.join(runtime,name));
  add(`${product}.exe`,path.join(runtime,'electron.exe'));
  for(const name of appFiles)add(appPrefix+name,path.join(appRoot,name));
  for(const name of fs.readdirSync(path.join(appRoot,'ui')).filter(name=>name.endsWith('.css')))
    add(appPrefix+`ui/${name}`,path.join(appRoot,'ui',name));
  for(const directory of appDirs)
    for(const name of filesIn(appRoot,directory,name=>appAsset.test(name)))add(appPrefix+name,path.join(appRoot,name));
  for(const name of filesIn(dependency,'',name=>dependencyAsset.test(name)))
    add(appPrefix+`node_modules/adm-zip/${name}`,path.join(dependency,name));
  add(appPrefix+'LICENSE',license);
  add(appPrefix+'CHANGELOG.md',releaseLog);
  add(appPrefix+'package.json',undefined,packageContents(manifest));
  return plan;
}

function legacyPayloadName(name){
  const lower=name.toLowerCase();
  if([`${product}.exe`,...runtimeFiles].some(file=>file.toLowerCase()===lower))return true;
  if(!lower.startsWith(appPrefix))return false;
  const relative=lower.slice(appPrefix.length);
  return appFiles.some(file=>file.toLowerCase()===relative)||relative==='package.json'||/^ui\/[^/]+\.css$/.test(relative)||
    appDirs.some(directory=>relative.startsWith(`${directory}/`)&&appAsset.test(relative))||
    (relative.startsWith('node_modules/adm-zip/')&&dependencyAsset.test(relative));
}

function build(){
  checkedSource(desktop,'directory');
  const ui=path.join(desktop,'ui'),output=path.join(ui,'build');
  checkedSource(ui,'directory');
  if(fs.lstatSync(output,{throwIfNoEntry:false})){
    filesIn(output);
    fs.rmSync(output,{recursive:true});
  }
  const tsc=require.resolve('typescript/bin/tsc');
  for(const script of [tsc,path.join(__dirname,'ui-assets.mjs')]){
    const result=spawnSync(process.execPath,[script],{cwd:desktop,stdio:'inherit',windowsHide:true});
    if(result.error)throw result.error;
    if(result.status!==0)throw new Error(`构建退出码 ${result.status}`);
  }
}

function checkedDirectory(directory){
  checkedSource(path.dirname(directory),'directory');
  try{fs.mkdirSync(directory);}catch(error){if(error.code!=='EEXIST')throw error;}
  checkedSource(directory,'directory');
}

function stageApp(){
  const plan=payloadPlan();
  checkedDirectory(release);
  const base=path.join(release,'.stage');
  let temporary;
  for(let attempt=0;!temporary;attempt++){
    try{
      checkedDirectory(base);
      temporary=fs.mkdtempSync(path.join(base,'app-'));
    }catch(error){if(error.code!=='ENOENT'||attempt>=2)throw error;}
  }
  const root=path.join(temporary,product),app=path.join(root,'resources','app');
  const cleanup=()=>{
    if(fs.realpathSync(temporary).toLowerCase()!==temporary.toLowerCase())throw new Error('暂存目录路径不匹配');
    fs.rmSync(temporary,{recursive:true});
    try{fs.rmdirSync(base);}catch(error){if(!['ENOTEMPTY','ENOENT'].includes(error.code))throw error;}
  };
  try{
    for(const [name,{source,contents}] of plan){
      const destination=path.join(root,name);
      fs.mkdirSync(path.dirname(destination),{recursive:true});
      if(source)fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);
      else fs.writeFileSync(destination,contents,{flag:'wx'});
    }
    assertAmd64Pe(path.join(root,`${product}.exe`));
    return {root,app,cleanup,plan};
  }catch(error){cleanup();throw error;}
}

async function main(){
  if(!process.argv.includes('--skip-build'))build();
  const stage=stageApp();
  try{
    const staged=path.join(path.dirname(stage.root),'portable.zip');
    const zip=new Zip();zip.addLocalFolder(stage.root,product);await zip.writeZipPromise(staged);
    const {output,moved}=await publishArtifact('portable',staged);
    console.log(output);
    for(const file of moved)console.log(`已归档：${file}`);
  }finally{if(process.argv.includes('--keep-stage'))console.log(stage.root);else stage.cleanup();}
}

module.exports={build,stageApp,desktop,release,product,version,payloadPlan,packageContents,legacyPayloadName,safeRelative,checkedSource,filesIn};
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
