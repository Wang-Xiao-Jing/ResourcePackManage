const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const core=require('../project.cjs');
const {archiveSource,directorySource,mixTemplateSources,resolveTemplateReaders,templateArchiveEntries,externalSources,previewBytes,resourceKind}=require('../resource-sources.cjs');
const {encodePng}=require('../tools/codec.cjs');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');

test('无 pack.mcmeta 的 Mod JAR 能识别 Fabric、NeoForge、Forge 与回退名称',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-mod-templates-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const texture='assets/example/textures/item/test.png';
  const fixtures=[
    ['fabric.jar','fabric.mod.json','{"name":"Fabric Example"}','Fabric Example'],
    ['neoforge.jar','META-INF/neoforge.mods.toml','[[mods]]\nmodId="example"\ndisplayName="NeoForge Example"','NeoForge Example'],
    ['forge.jar','META-INF/mods.toml',"[[mods]]\ndisplayName='Forge Example'",'Forge Example'],
    ['fallback.jar','fabric.mod.json','invalid','fallback.jar'],
  ];
  for(const [name,metadata,contents,expected] of fixtures){
    const zip=new Zip(),file=path.join(root,name);
    zip.addFile(texture,Buffer.from('sample'));zip.addFile(metadata,Buffer.from(contents));zip.writeZip(file);
    const source=await archiveSource(file);
    assert.deepEqual(source.keys,[texture]);
    assert.equal(source.name,expected);
    await assert.rejects(source.read(texture,2),error=>error.messageKey==='resource.error.size');
  }
});

test('模板归档索引拒绝非法路径、冲突、符号链接以及条目和解压预算超限',()=>{
  const entry=(entryName,{size=1,attr=0,isDirectory=false}={})=>({entryName,attr,isDirectory,header:{size}});
  const scan=(...entries)=>templateArchiveEntries({getEntryCount:()=>entries.length,getEntries:()=>entries});
  for(const name of ['../invalid','/assets/example/test','C:/assets/example/test','assets\\example\\test']){
    assert.throws(()=>scan(entry(name)),error=>error.messageKey==='resource.error.sourcePath');
  }
  assert.throws(()=>scan(entry('assets/Test/a'),entry('assets/test/b')),error=>error.messageKey==='project.error.duplicateZipPath');
  assert.throws(()=>scan(entry('assets/test/a'),entry('assets/test/a')),error=>error.messageKey==='project.error.duplicateZipPath');
  assert.throws(()=>scan(entry('assets/test'),entry('assets/test/file')),error=>error.messageKey==='project.error.duplicateZipPath');
  assert.throws(()=>scan(entry('assets/test/link',{attr:0xa0000000})),error=>error.messageKey==='resource.error.sourcePath');
  assert.throws(()=>scan(entry('large',{size:64*1024**2+1})),error=>error.messageKey==='project.error.importSize');
  assert.throws(()=>scan(...Array.from({length:17},(_,index)=>entry(`large-${index}`,{size:64*1024**2}))),error=>error.messageKey==='project.error.importSize');
  assert.throws(()=>templateArchiveEntries({getEntryCount:()=>50_001,getEntries:()=>assert.fail('超限后仍展开 ZIP 条目')}),{code:'project.error.importSize'});
});

test('混合索引保留可用目录，并从获胜来源读取图片和伴生文件',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-mix-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const key='assets/example/textures/item/test.png',directory=path.join(root,'source');
  await fs.mkdir(path.dirname(path.join(directory,key)),{recursive:true});
  await fs.writeFile(path.join(directory,key),'local');
  const other={keys:[key,key+'.mcmeta'],async read(resource){return Buffer.from(resource===key?'other':'sidecar');}};
  const {ready,issues}=await resolveTemplateReaders(['missing','local','other'],id=>id==='other'?other:directorySource(id==='local'?directory:root),id=>id);
  assert.deepEqual(issues.map(issue=>issue.id),['missing']);assert.match(issues[0].error,/assets/);
  const mixed=mixTemplateSources(ready),result=await mixed.readWithSidecar(key,1024);
  assert.equal(mixed.sourceIds[key],'local');assert.equal(mixed.sourceIds[key+'.mcmeta'],'other');
  assert.equal(result.bytes.toString(),'local');assert.equal(result.sidecar,null);
  const reversed=mixTemplateSources([...ready].reverse());
  assert.equal(reversed.sourceIds[key],'other');
  assert.equal((await reversed.readWithSidecar(key,1024)).sidecar.toString(),'sidecar');
});

function loadBrowser(){
  const context=vm.createContext({});
  for(const name of ['directory-controls','resource-browser']){
    const source=readFileSync(path.join(__dirname,'../ui',`${name}.ts`),'utf8');
    vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  }
  return context.ResourceBrowser;
}

test('资源计数覆盖全部匹配文件，命名空间切换回退到可见目录',()=>{
  const {filteredListing}=loadBrowser();
  const entries=[
    {key:'assets/minecraft/textures/item/one.png',kind:'texture'},
    {key:'assets/minecraft/textures/block/two.png',kind:'texture'},
    {key:'assets/mod/lang/en_us.json',kind:'text'},
    {key:'retro/assets/mod/textures/item/one.png',kind:'texture'},
  ];
  const snapshot={rootPath:'',overlays:['retro'],entries};
  const state={namespace:'minecraft',folder:'assets/minecraft'};
  const minecraft=filteredListing(snapshot,state);
  assert.equal(minecraft.count,2);
  assert.equal(minecraft.shown.length,0);
  assert.equal(minecraft.directories.byPath.get(state.folder).count,2);
  const mod={...state,namespace:'mod'};
  assert.equal(filteredListing(snapshot,mod).folder,'');
  assert.equal(filteredListing(snapshot,{...mod,overlay:'retro'}).folder,'retro/assets/mod');
  const searched=filteredListing(snapshot,{...mod,query:'en_us'});
  assert.equal(searched.folder,'assets/mod');
  assert.equal(searched.count,1);
  assert.equal(searched.shown[0].key,'assets/mod/lang/en_us.json');
  assert.equal(searched.directories.byPath.has('retro'),false);
  assert.equal(state.namespace,'minecraft');
  assert.equal(state.folder,'assets/minecraft');
  const external=filteredListing({rootPath:'external',directoryOnly:true,entries:[
    {key:'folder/subfolder',kind:'binary',directory:true},{key:'folder/file.png',kind:'texture'},
  ]},{folder:'folder'});
  assert.equal(external.folder,'folder');
  assert.equal(external.count,1);
});
test('后缀计数包含完整范围并在切换目录后回退到全部',()=>{
  const {filteredListing}=loadBrowser();
  const folder='assets/example/textures',snapshot={rootPath:'',overlays:['retro'],entries:[
    ...Array.from({length:97},(_,index)=>({key:`${folder}/texture_${index}.PNG`,kind:'texture'})),
    {key:`${folder}/texture_96.png.mcmeta`,kind:'text'},
    {key:'assets/example/models/texture_96.json',kind:'text'},
    {key:`retro/${folder}/texture_96.fsh`,kind:'text'},
  ]};
  const active=filteredListing(snapshot,{folder,kind:'ext:.mcmeta',namespace:'example',overlay:'__main__'});
  assert.deepEqual({...Object.fromEntries(active.suffixes)},{'.mcmeta':1,'.png':97});
  assert.equal(active.shown[0].key,`${folder}/texture_96.png.mcmeta`);
  const moved=filteredListing(snapshot,{folder:'assets/example/models',kind:'ext:.mcmeta',namespace:'example',overlay:'__main__'});
  assert.equal(moved.kind,'');assert.equal(moved.shown.length,1);
  const search=filteredListing(snapshot,{folder,query:'texture_96',kind:'ext:.json',namespace:'example',overlay:'__main__'});
  assert.equal(search.shown[0].key,'assets/example/models/texture_96.json');
});

test('覆盖模板图片要求确认当前修订，保留已存在的伴生且不修改来源',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-replace-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',key='assets/mod/gui/icon.png',png=encodePng(1,1,Buffer.from([100,0,0,255]));
  const sidecar=Buffer.from('{"animation":{"frametime":2}}'),replacement=encodePng(1,1,Buffer.from([0,100,0,255]));
  await core.create({root,name:'Copy and edit',version});
  await core.importSourceResource(root,version,key,png,sidecar);
  const archive=new Zip(),source=path.join(root,'template.jar');
  archive.addFile(key,replacement);archive.writeZip(source);
  const bytesBefore=await fs.readFile(source);
  const reader=await archiveSource(source),status=await core.importSourceState(root,version,key);
  assert.equal(status.exists,true);
  await assert.rejects(core.importSourceResource(root,version,key,replacement),error=>error.messageKey==='resource.error.conflict');
  await assert.rejects(core.importSourceResource(root,version,key,replacement,null,{overwrite:true,expectedRevision:'stale'}),error=>error.messageKey==='resource.error.conflict');
  const view=await core.importSourceResource(root,version,key,await reader.read(key,1024),null,{overwrite:true,expectedRevision:status.revision});
  assert.equal(view.entries.find(entry=>entry.key===key).capabilities.pixelEdit,true);
  assert.deepEqual(await core.readOriginalTexture(root,version,key),replacement);
  assert.equal((await core.readText(root,version,key+'.mcmeta')).text,sidecar.toString());
  assert.deepEqual(await fs.readFile(source),bytesBefore);
});

test('模板合并所有资源类型，按目标版本计算缺少资源并保留旧 PNG 索引',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-sources-'));
  context.after(()=>fs.rm(temp,{force:true,recursive:true}));
  const root=path.join(temp,'project'),version='1.21.3';
  await core.create({root,name:'Sources',version});
  const jar=path.join(temp,'template.jar'),zip=new Zip();
  const png='assets/minecraft/textures/item/test.png',model='assets/minecraft/models/item/test.json';
  const sound='assets/minecraft/sounds/test.ogg',sidecar=png+'.mcmeta';
  const pngBytes=encodePng(1,1,Buffer.from([80,140,220,255]));
  zip.addFile(png,pngBytes);zip.addFile(sidecar,Buffer.from('{}'));
  zip.addFile(model,Buffer.from('{"parent":"minecraft:item/generated"}'));
  zip.addFile(sound,Buffer.from('OggSfixture'));
  zip.writeZip(jar);
  const original=await fs.readFile(jar);
  await core.template(root,jar);
  const archive=await archiveSource(jar),variant=path.join(root,'versions',version);
  await fs.writeFile(path.join(variant,'pack.mcmeta'),JSON.stringify({
    pack:{pack_format:42,description:'Sources'},
    overlays:{entries:[{directory:'Active',formats:42},{directory:'Other',formats:46}]}
  }));
  await core.importSourceResource(root,version,'Active/'+model,await archive.read(model,1024));
  await core.importSourceResource(root,version,'Other/'+sound,await archive.read(sound,1024));
  assert.deepEqual((await core.inspect(root)).missing,[png]);
  assert.deepEqual(await core.templateIndex(root,version,archive),{available:true,keys:[sound,png,sidecar]});
  assert.deepEqual(await core.templateIndex(root,version,null),{available:false,keys:[png]});
  assert.equal(previewBytes(sound,await archive.read(sound,1024)).kind,'audio');
  assert.match(previewBytes(model,await archive.read(model,1024)).text,/generated/);
  await core.importSourceResource(root,version,png,pngBytes,await archive.read(sidecar,1024));
  assert.deepEqual(await fs.readFile(path.join(variant,png)),pngBytes);
  assert.equal(await fs.readFile(path.join(variant,sidecar),'utf8'),'{}');
  await assert.rejects(core.importSourceResource(root,version,png,pngBytes),error=>error.messageKey==='resource.error.conflict');
  await assert.rejects(core.importSourceResource(root,version,'Unknown/'+model,Buffer.from('{}')));
  assert.deepEqual(await fs.readFile(jar),original);
});

test('外部素材授权跨实例保留且限定项目，拒绝越界与符号链接',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-external-sources-'));
  context.after(()=>fs.rm(temp,{force:true,recursive:true}));
  const first=path.join(temp,'first'),other=path.join(temp,'other');
  const chosen=path.join(temp,'chosen'),nested=path.join(chosen,'nested'),store=path.join(temp,'profile','sources.json');
  await fs.mkdir(first);await fs.mkdir(other);await fs.mkdir(nested,{recursive:true});
  await fs.writeFile(path.join(nested,'file.txt'),'safe');
  await fs.writeFile(path.join(other,'private.txt'),'private');
  await fs.symlink(other,path.join(chosen,'escape'),'junction');
  const granted=await externalSources(store).grant(first,chosen);
  const sources=externalSources(store);
  assert.equal((await sources.grant(first,chosen)).id,granted.id);
  assert.deepEqual(await sources.list(first,granted.id,''),{path:'',entries:[{name:'nested',dir:true,size:0}]});
  assert.equal((await sources.read(first,granted.id,'nested/file.txt',32)).toString(),'safe');
  await assert.rejects(sources.list(other,granted.id,''),error=>error.messageKey==='resource.error.sourceGrant');
  await assert.rejects(sources.read(first,granted.id,'../other/private.txt',32),error=>error.messageKey==='resource.error.sourcePath');
  await assert.rejects(sources.read(first,granted.id,'escape/private.txt',32),error=>error.messageKey==='resource.error.sourcePath');
  await assert.rejects(sources.read(first,granted.id,'nested/file.txt',1),error=>error.messageKey==='resource.error.size');
});

test('目录模板授权及导入均拒绝与项目重叠的实路径',async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-template-overlap-'));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'project'),version='1.21.3',key='assets/test/models/example.json';
  await core.create({root,name:'Template overlap',version});
  const sources=externalSources(path.join(temp,'grants.json'));
  for(const sourceDirectory of [temp,root,path.join(root,'resources'),path.join(root,'versions',version)]){
    await assert.rejects(sources.grant(root,sourceDirectory),{code:'resource.error.templateOverlapsProject'});
    await assert.rejects(core.importSourceResource(root,version,key,Buffer.from('{}'),null,{sourceDirectory}),{code:'resource.error.templateOverlapsProject'});
  }
  assert.ok(!(await core.inspect(root)).entries.some(entry=>entry.key===key));
});

test('CSV 和 XML 在模板预览、资源浏览和项目编辑中统一为文本',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-text-kind-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3';
  await core.create({root,name:'Text classification',version});
  const {kindFor}=loadBrowser();
  for(const [name,value] of [['example.csv','name,value'],['example.xml','<example/>']]){
    const key=`assets/test/config/${name}`,bytes=Buffer.from(value);
    assert.equal(kindFor(key),'text');
    assert.equal(resourceKind(key),'text');
    assert.deepEqual(previewBytes(key,bytes),{kind:'text',text:value});
    const view=await core.importSourceResource(root,version,key,bytes);
    assert.equal(view.entries.find(entry=>entry.key===key).capabilities.textEdit,true);
    assert.equal((await core.readText(root,version,key)).text,value);
  }
});
