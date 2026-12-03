const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),Zip=require('adm-zip');
const core=require('../project.cjs'),{buildConversion}=require('../conversion.cjs');
test('移除旧目录模板后切换版本不会重新导入目录授权',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-migration-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const first='1.20.1',second='1.21.4',directory={id:'directory',kind:'directory',name:'External',path:path.join(path.dirname(root),'external-template')};
  const archive={id:'legacy-jar',kind:'jar',name:'Legacy',path:path.join(root,'old.jar')};
  await core.create({root,name:'Migration',version:first});
  await core.addVersion(root,second,46);await core.switchVersion(root,first);
  assert.deepEqual((await core.updateTemplateSources(root,first,{legacy:[],legacyDirectories:[directory]})).sources,[directory]);
  await core.updateTemplateSources(root,first,{remove:[directory.id]});
  await core.switchVersion(root,second);
  const config=await core.updateTemplateSources(root,second,{legacy:[archive.id],upsert:[archive],legacyDirectories:[directory]});
  assert.deepEqual(config.sources,[archive]);
  assert.deepEqual(config.defaults[1].sourceIds,[archive.id,'official']);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,core.manifest),'utf8')).legacyDirectoryMigrated,true);
});

test('模板标签按变体保存独立模式与来源顺序，并发更新保留现有配置',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rp-template-tabs-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4',older='1.20.1';
  await core.create({root,name:'Tabs',version:older});await core.addVersion(root,version,46);
  const local={id:'local',kind:'jar',name:'Missing JAR',path:path.join(root,'missing.jar')};
  const directory={id:'folder',kind:'directory',name:'Folder',path:path.join(root,'source')};
  const migrated=await core.updateTemplateSources(root,version,{upsert:[local,directory],legacy:['local']});
  assert.equal(migrated.tabs,null);
  assert.deepEqual(migrated.defaults[1].sourceIds,['local','official']);
  const tabs=[{id:'alpha',kind:'template',mode:'missing',sourceIds:['local','official']},
    {id:'beta',kind:'template',mode:'full',sourceIds:['folder','local']}];
  const info=await core.readPackInfo(root,version);
  await Promise.all([core.saveResourceTabs(root,version,tabs),core.configure(root,{exclude:['assets/test/hidden.json']}),
    core.savePackInfo(root,version,{author:'Author'},info.packMetaRev)]);
  await core.switchVersion(root,older);
  assert.equal((await core.readResourceTabConfig(root,older)).tabs,null);
  await core.switchVersion(root,version);
  const config=await core.readResourceTabConfig(root,version),manifest=JSON.parse(await fs.readFile(path.join(root,core.manifest),'utf8'));
  assert.deepEqual(config.tabs,tabs);assert.deepEqual(config.sources,[local,directory]);
  assert.deepEqual(manifest.variants[version].exclude,['assets/test/hidden.json']);
  assert.equal(manifest.author,'Author');assert.equal(manifest.schema,2);
});

test('完整模板保留生效覆盖资源，未绘制模板扣除生效覆盖资源',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rp-template-overlay-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4',hidden='assets/example/models/item/active.json',remaining='assets/example/models/item/other.json';
  await core.create({root,name:'Template Overlay',version});
  const variant=path.join(root,'versions',version);
  await fs.writeFile(path.join(variant,'pack.mcmeta'),JSON.stringify({pack:{pack_format:46},overlays:{entries:[
    {directory:'Active',formats:46},{directory:'Inactive',formats:42}]} }));
  await core.importSourceResource(root,version,`Active/${hidden}`,Buffer.from('{}'));
  await core.importSourceResource(root,version,`Inactive/${remaining}`,Buffer.from('{}'));
  const source={keys:[hidden,remaining],sourceIds:{[hidden]:'local',[remaining]:'official'}};
  assert.deepEqual((await core.templateIndex(root,version,source,'full',true)).keys,[hidden,remaining]);
  const missing=await core.templateIndex(root,version,source,'missing',true);
  assert.deepEqual(missing.keys,[remaining]);assert.deepEqual(missing.sourceIds,{[remaining]:'official'});
});
test('读取本项目及其他项目的非活动版本，正确合并覆盖和排除且清单保持原样',async t=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'rp-copy-variants-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));
  for(const name of ['Current','Registered']){
    const root=path.join(base,name),source='1.20.1',active='1.21.4';
    await core.create({root,name,version:source,description:name});
    await core.addVersion(root,active,46);
    const file=path.join(root,core.manifest),manifest=JSON.parse(await fs.readFile(file,'utf8'));
    manifest.variants[source].exclude=['pack.png'];manifest.author='Author';
    await fs.writeFile(file,JSON.stringify(manifest));
    await fs.writeFile(path.join(root,'resources','pack.mcmeta'),'{"pack":{"pack_format":15,"description":"Shared"}}');
    await fs.writeFile(path.join(root,'resources','pack.png'),'Excluded data');
    const before=await fs.readFile(file,'utf8');
    assert.deepEqual((await core.packInfoSourceVersions(root)).versions,[source,active]);
    const preview=await core.previewPackInfoSource(root,source);
    assert.equal(preview.name,name);assert.equal(preview.author,'Author');
    assert.equal(preview.packMeta.pack.description,name);assert.equal(preview.cover,null);
    await fs.unlink(path.join(root,'versions',source,'pack.mcmeta'));
    assert.equal((await core.previewPackInfoSource(root,source)).packMeta.pack.description,'Shared');
    await assert.rejects(core.previewPackInfoSource(root,'1.8.9'),error=>error.messageKey==='project.error.unownedVersion');
    assert.equal(await fs.readFile(file,'utf8'),before);
    assert.equal((await core.inspect(root)).version,active);
  }
});
test('旧包迁移保留原件；转换只存差异，排除旧路径并隔离模板与范围',async context=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'工作台版本-'));context.after(()=>fs.rm(root,{recursive:true,force:true}));
 const legacy=JSON.stringify({name:'样例',version:'1.12.2',scope:'oak',extra:'保留'}),old='assets/minecraft/textures/blocks/planks_oak.png',next='assets/minecraft/textures/block/oak_planks.png';
 await fs.mkdir(path.join(root,'pack'),{recursive:true});await fs.writeFile(path.join(root,'pack','pack.mcmeta'),'{"pack":{"pack_format":3,"description":"样例"}}');await fs.writeFile(path.join(root,core.manifest),legacy);assert((await core.inspect(root)).legacy);assert.equal(await fs.readFile(path.join(root,core.manifest),'utf8'),legacy);
 await core.migrate(root);assert.equal(await fs.readFile(path.join(root,'logs','pre-migration-project.json'),'utf8'),legacy);assert((await fs.stat(path.join(root,'pack'))).isDirectory());
 const shared=path.join(root,'resources',old);await fs.mkdir(path.dirname(shared),{recursive:true});await fs.writeFile(shared,'共享');const override=path.join(root,'versions','1.12.2',old);await fs.mkdir(path.dirname(override),{recursive:true});await fs.writeFile(override,'覆盖');
 const result=await buildConversion(root,'1.12.2','1.20.1',{format:3,keys:new Set([old])},{format:15,keys:new Set([next])});await core.addVersion(root,'1.20.1',15,result);const view=await core.inspect(root);assert.deepEqual(view.present,[next]);assert.equal(view.scope,'');assert.equal((await core.readTexture(root,next)).toString(),'覆盖');const out=path.join(root,'output','样例-1.20.1.zip');await core.exportZip(root,out);const zip=new Zip(out);assert.equal(zip.readAsText(next),'覆盖');assert(!zip.getEntry(old));assert.equal(JSON.parse(zip.readAsText('pack.mcmeta')).pack.pack_format,15);
 await core.switchVersion(root,'1.12.2');assert.equal((await core.inspect(root)).scope,'oak');assert.deepEqual((await core.inspect(root)).present,[old]);await core.addVersion(root,'1.21.1',34);assert.equal((await core.readTexture(root,old)).toString(),'共享');await assert.rejects(core.addVersion(root,'1.21.1',34));
});
