const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const core=require('../project.cjs');
const {archiveSource,externalSources,previewBytes}=require('../resource-sources.cjs');
const {encodePng}=require('../tools/codec.cjs');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');

test('资源计数覆盖全部匹配文件，命名空间切换回退到可见目录',()=>{
  const context=vm.createContext({});
  for(const name of ['directory-controls','resource-browser']){
    const source=readFileSync(path.join(__dirname,'../ui',`${name}.ts`),'utf8');
    vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  }
  const {filteredListing}=context.ResourceBrowser;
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
