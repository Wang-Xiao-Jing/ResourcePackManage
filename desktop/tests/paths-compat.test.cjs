const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {profilePath,registryPath,cachePath,protectedName,skipCloseGuardAllowed}=require('../paths.cjs');
const sync=require('../scripts/sync-run.cjs');
const clean=require('../scripts/clean.cjs');
const {convert}=require('../conversion.cjs');
const {localTextureAccess}=require('../local-textures.cjs');

test('本地保存及读取路径拒绝未经授权的文件',async context=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rpm-local-paths-'));
  context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const first=path.join(root,'a'),second=path.join(root,'b');
  fs.mkdirSync(first);fs.mkdirSync(second);
  const authorized=path.join(first,'same.png'),untrusted=path.join(second,'same.png');
  fs.writeFileSync(authorized,'first');fs.writeFileSync(untrusted,'second');
  const access=localTextureAccess(()=>new Error('denied'));
  await access.authorize(authorized);
  await assert.rejects(access.requirePath(untrusted),/denied/);
  await assert.rejects(access.write(untrusted,'replacement'),/denied/);
  assert.equal(fs.readFileSync(untrusted,'utf8'),'second');
  await access.write(authorized,'replacement');
  assert.equal(fs.readFileSync(authorized,'utf8'),'replacement');
  await assert.rejects(localTextureAccess(()=>new Error('denied')).write(authorized,'new session'),/denied/);
});

test('转换支持新旧输出目录，并拒绝写入项目根目录',async context=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rpm-convert-'));
  context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const name of ['output','输出']){
    const project=path.join(root,name),pack=path.join(project,'pack');
    fs.mkdirSync(pack,{recursive:true});fs.mkdirSync(path.join(project,name));
    fs.writeFileSync(path.join(project,'resourcepack.project.json'),JSON.stringify({name:'Fixture',version:'1.12.2'}));
    fs.writeFileSync(path.join(pack,'pack.mcmeta'),JSON.stringify({pack:{pack_format:3,description:'Fixture'}}));
    const from={format:3,keys:new Set()},to={format:15,keys:new Set()};
    const destination=path.join(project,name,'converted.zip');
    assert.equal((await convert(project,'1.12.2','1.20.1',from,to,destination)).destination,destination);
    assert.ok(fs.statSync(destination).size>0);
    await assert.rejects(convert(project,'1.12.2','1.20.1',from,to,path.join(project,'blocked.zip')),{code:'conversion.error.outputOnly'});
  }
});

test('数据目录原地接管，显式路径优先，新旧并存时记录选择',context=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rpm-paths-'));
  context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const modern=path.join(root,'workbench-data'),legacy=path.join(root,'工作台数据');
  fs.mkdirSync(legacy);
  assert.equal(profilePath(root),legacy);
  assert.equal(fs.existsSync(modern),false);
  fs.rmdirSync(legacy);
  assert.equal(profilePath(root),modern);
  assert.equal(profilePath(root),modern);
  fs.mkdirSync(legacy);
  assert.equal(profilePath(root),legacy);
  assert.equal(profilePath(root,undefined,paths=>{assert.deepEqual(paths,[modern,legacy].map(item=>fs.realpathSync(item)));return 0;}),modern);
  assert.equal(profilePath(root),modern);
  assert.equal(profilePath(root,path.join(root,'explicit')),path.join(root,'explicit'));
});

test('旧登记与缓存不被新路径遮蔽，脚本保护两代目录',context=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rpm-legacy-'));
  context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const registry=path.join(root,'项目列表.json'),cache=path.join(root,'官方客户端');
  fs.writeFileSync(registry,'[]');fs.mkdirSync(cache);
  assert.equal(registryPath(root),registry);assert.equal(cachePath(root),cache);
  assert.equal(fs.existsSync(path.join(root,'projects.json')),false);
  assert.equal(fs.existsSync(path.join(root,'official-clients')),false);
  for(const name of ['workbench-data','工作台数据','工作台原目录-旧','.WORKBENCH-PROFILE']){
    const target=path.join(root,name);fs.mkdirSync(target);
    assert.equal(sync.protectedName(name),true);
    assert.throws(()=>clean.inspect(target),/Protected/);
    fs.rmdirSync(target);
  }
  assert.equal(protectedName('.workbench-profile-old'),false);
});

function syncFixture(context){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'rpm-sync-'));
  context.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'stage'),target=path.join(root,'target');
  fs.mkdirSync(source);fs.mkdirSync(target);
  return {root,source,target};
}
function put(root,name,text){
  const file=path.join(root,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,text);
  return file;
}
const read=(root,name)=>fs.readFileSync(path.join(root,name),'utf8');
const oldLauncher='资源包工作台.exe';
const managed=(root,files)=>put(root,sync.manifestName,JSON.stringify({schema:1,files}));

test('首次同步仅接管已识别发行文件并迁移旧启动器，后续只清理受管文件',context=>{
  const {source,target}=syncFixture(context);
  put(target,oldLauncher,'旧启动器');
  put(target,'resources/app/package.json',JSON.stringify({name:'resource-pack-workbench',version:'0.3.1',main:'main.cjs'}));
  put(target,'resources/app/main.cjs','旧版本');
  put(target,'resources/app/用户资源.txt','保留');
  put(target,'用户项目/assets/texture.png','保留');
  put(target,'未知文件.txt','保留');
  put(target,'.WORKBENCH-PROFILE','workbench-data');
  put(source,'resources/app/main.cjs','新版');
  put(source,'retired/old.js','即将移除');
  sync.sync(source,target);
  assert.equal(fs.existsSync(path.join(target,oldLauncher)),false);
  assert.equal(read(target,'resources/app/main.cjs'),'新版');
  for(const name of ['resources/app/用户资源.txt','用户项目/assets/texture.png','未知文件.txt'])assert.equal(read(target,name),'保留');
  assert.equal(read(target,'.WORKBENCH-PROFILE'),'workbench-data');
  assert.deepEqual(JSON.parse(read(target,sync.manifestName)).files,['resources/app/main.cjs','retired/old.js']);
  fs.unlinkSync(path.join(source,'retired/old.js'));
  sync.sync(source,target);
  assert.equal(fs.existsSync(path.join(target,'retired')),false);
  assert.equal(read(target,'用户项目/assets/texture.png'),'保留');
});

test('受管清单损坏、路径逃逸、来源不明和文件目录冲突均在写入前中止',context=>{
  const {root,source,target}=syncFixture(context);
  put(source,'app/main.js','新版');
  put(target,oldLauncher,'旧启动器');
  for(const manifest of ['{','[]','{"schema":1,"files":["../outside"]}','{"schema":1,"files":[".WORKBENCH-PROFILE"]}','{"schema":1,"files":["x","X/y"]}']){
    put(target,sync.manifestName,manifest);
    assert.throws(()=>sync.sync(source,target),/受管清单损坏/);
    assert.equal(read(target,sync.manifestName),manifest);
    assert.equal(read(target,oldLauncher),'旧启动器');
    assert.equal(fs.existsSync(path.join(target,'app')),false);
  }
  fs.unlinkSync(path.join(target,sync.manifestName));
  assert.throws(()=>sync.sync(source,target),/旧启动器来源不明/);
  assert.equal(read(target,oldLauncher),'旧启动器');
  assert.equal(fs.existsSync(path.join(target,'app')),false);
  fs.unlinkSync(path.join(target,oldLauncher));
  put(target,'app/main.js','用户文件');
  assert.throws(()=>sync.sync(source,target),/来源不明/);
  assert.equal(read(target,'app/main.js'),'用户文件');
  fs.unlinkSync(path.join(target,'app/main.js'));
  fs.mkdirSync(path.join(target,'app/main.js'));
  assert.throws(()=>sync.sync(source,target),/类型无效/);
  fs.rmdirSync(path.join(target,'app/main.js'));fs.rmdirSync(path.join(target,'app'));
  const outside=path.join(root,'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(target,'app'),'junction');
  assert.throws(()=>sync.sync(source,target),/类型无效/);
  assert.deepEqual(fs.readdirSync(outside),[]);
});

test('清理暂存备份占用时保留已提交结果，下次同步回收滞留目录',context=>{
  const {source,target}=syncFixture(context);
  put(source,'main.js','旧发行版本');
  sync.sync(source,target);
  put(source,'main.js','新发行版本');
  const result=sync.sync(source,target,{remove(file,options){
    if(path.basename(file)==='previous')throw Object.assign(new Error('注入 Windows 目录占用'),{code:'EBUSY'});
    fs.rmSync(file,options);
  }});
  assert.equal(result.committed,true);
  assert.match(result.warnings.join(' '),/目录占用/);
  assert.equal(read(target,'main.js'),'新发行版本');
  assert.equal(fs.readdirSync(target).filter(name=>name.startsWith('.workbench-sync.lock.done-')).length,1);
  assert.equal(fs.existsSync(path.join(target,'.workbench-sync.lock')),false);
  put(source,'main.js','后续发行版本');
  assert.deepEqual(sync.sync(source,target),{committed:true,warnings:[]});
  assert.equal(read(target,'main.js'),'后续发行版本');
  assert.deepEqual(fs.readdirSync(target).sort(),[sync.manifestName,'main.js'].sort());
});

test('替换或清单提交失败恢复旧启动器、受管文件、目录及原清单',context=>{
  const {source,target}=syncFixture(context);
  const original=managed(target,['old/removed.js','app/main.js']);
  put(target,'old/removed.js','旧文件');
  put(target,'app/main.js','旧主文件');
  put(source,'app/main.js','新主文件');put(source,'new/item.js','新文件');
  const before=read(target,sync.manifestName);
  for(const failed of [path.join(target,'app/main.js'),original]){
    assert.throws(()=>sync.sync(source,target,{move(from,to){
      if(to===failed)throw new Error('注入写入失败');
      fs.renameSync(from,to);
    }}),/注入写入失败/);
    assert.deepEqual(fs.readdirSync(target).sort(),[sync.manifestName,'app','old'].sort());
    assert.equal(read(target,'old/removed.js'),'旧文件');
    assert.equal(read(target,'app/main.js'),'旧主文件');
    assert.equal(read(target,sync.manifestName),before);
  }
  const migration=syncFixture(context);
  put(migration.target,oldLauncher,'旧启动器');
  put(migration.target,'resources/app/package.json',JSON.stringify({name:'resource-pack-workbench',version:'0.3.1',main:'main.cjs'}));
  put(migration.source,'app/main.js','发布文件');
  assert.throws(()=>sync.sync(migration.source,migration.target,{move(from,to){
    if(to===path.join(migration.target,sync.manifestName))throw new Error('注入提交失败');
    fs.renameSync(from,to);
  }}),/注入提交失败/);
  assert.equal(read(migration.target,oldLauncher),'旧启动器');
  assert.equal(fs.existsSync(path.join(migration.target,'app')),false);
});

test('已有受管清单时同名旧启动器冲突，保留用户文件并中止更新',context=>{
  const {source,target}=syncFixture(context);
  put(source,'main.js','先前发布');sync.sync(source,target);
  const before=read(target,sync.manifestName);
  put(target,oldLauncher,'用户后来放入的文件');
  put(source,'main.js','待发布');
  assert.throws(()=>sync.sync(source,target),/不在受管清单内/);
  assert.equal(read(target,oldLauncher),'用户后来放入的文件');
  assert.equal(read(target,'main.js'),'先前发布');
  assert.equal(read(target,sync.manifestName),before);
});

test('关闭守卫仅对显式双开关和经核实的独立临时配置豁免',context=>{
  const {root,target}=syncFixture(context);
  const normal=path.join(root,'normal'),profile=path.join(root,'case','profile');
  fs.mkdirSync(normal);
  const args=['--silent-test','--skip-close-guard',`--user-data-dir=${profile}`];
  const allowed=(argv,explicit=profile)=>skipCloseGuardAllowed(argv,explicit,[normal],root);
  assert.equal(allowed(args),true);
  for(let index=0;index<args.length;index++)assert.equal(allowed(args.filter((_,position)=>position!==index)),false);
  assert.equal(allowed([...args,`--user-data-dir=${normal}`]),false);
  assert.equal(allowed(['--',...args]),false);
  const alias=path.join(target,'alias');
  fs.symlinkSync(normal,alias,'junction');
  for(const directory of [root,normal,path.join(normal,'child'),path.join(root,'workbench-data','child'),path.join(root,'工作台数据'),path.join(alias,'child'),path.dirname(root),'relative']){
    assert.equal(allowed([...args.slice(0,2),`--user-data-dir=${directory}`],directory),false,directory);
  }
});
