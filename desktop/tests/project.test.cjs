const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const os=require('node:os');const path=require('node:path');const Zip=require('adm-zip');const core=require('../project.cjs');
const {encodePng}=require('../tools/codec.cjs');

test('包信息保留外部修改的项目名称和作者',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-pack-manifest-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4',file=path.join(root,core.manifest);
  await core.create({root,name:'Before',version});
  const initial=await core.readPackInfo(root,version);
  const manifest=JSON.parse(await fs.readFile(file,'utf8'));
  await fs.writeFile(file,JSON.stringify({...manifest,name:'External',author:'Other'}));
  for(const payload of [{name:'Draft'},{author:'Draft'}]){
    await assert.rejects(core.savePackInfo(root,version,payload,initial.packMetaRev,initial.manifestFields),{code:'resource.error.conflict'});
  }
  const current=await core.readPackInfo(root,version);
  assert.deepEqual(current.manifestFields,{name:'External',author:'Other'});
  assert.equal(current.packMetaRev,initial.packMetaRev);
});

test('创建多个覆盖层目录中途失败时恢复目录和包信息',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-pack-overlay-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4',own=path.join(root,'versions',version);
  await core.create({root,name:'Before',version});
  const initial=await core.readPackInfo(root,version);
  await fs.mkdir(path.join(own,'existing'));
  await fs.writeFile(path.join(own,'blocked'),'foreign');
  const overlays={entries:['created','existing','blocked'].map(directory=>({directory,formats:46}))};
  await assert.rejects(core.savePackInfo(root,version,{name:'Draft',overlays,ensureOverlayDirs:true},initial.packMetaRev,initial.manifestFields),{code:'project.error.linkedResources'});
  assert.deepEqual(await core.readPackInfo(root,version),initial);
  await assert.rejects(fs.access(path.join(own,'created')),{code:'ENOENT'});
  assert.deepEqual(await fs.readdir(path.join(own,'existing')),[]);
  assert.equal(await fs.readFile(path.join(own,'blocked'),'utf8'),'foreign');
});

test('包信息已提交时最近项目列表写入失败只返回告警',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-pack-save-warning-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4',ts=require('typescript'),vm=require('node:vm');
  await core.create({root,name:'Before',version});
  const initial=await core.readPackInfo(root,version);
  const main=ts.createSourceFile('main.cjs',await fs.readFile(path.join(__dirname,'../main.cjs'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  let action;
  function visit(node){
    if(ts.isPropertyAssignment(node)&&node.name.text==='pack:saveInfo')action=node.initializer;
    else ts.forEachChild(node,visit);
  }
  visit(main);
  const save=vm.runInNewContext(action.getText(main),{core,path,withTextureIdentity:(_root,_version,run)=>run(root),
    projects:async()=>[{root,name:'Before'}],saveProjects:async()=>{throw new Error('fixture write failure');}});
  const result=await save({root,version},{name:'After',pack:{description:'Updated'}},initial.packMetaRev,initial.manifestFields);
  assert.equal(result.recentProjectsWarning,true);
  assert.equal(result.info.name,'After');
  assert.notEqual(result.info.packMetaRev,initial.packMetaRev);
  assert.deepEqual(result.info,await core.readPackInfo(root,version));
});

test('外部文件夹和 ZIP 仅读取包信息，缺失作者不提供空值',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rp-copy-external-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const packMeta={pack:{pack_format:46,description:{text:'Imported',extra:[{text:' detail'}]}},filter:{block:[]}};
  const meta=Buffer.from(JSON.stringify(packMeta)),cover=encodePng(1,1,Buffer.from([0,0,0,255]));
  await fs.writeFile(path.join(root,'pack.mcmeta'),meta);
  await fs.writeFile(path.join(root,'pack.png'),cover);
  const archive=new Zip(),zip=path.join(root,'Imported.zip');
  archive.addFile('pack.mcmeta',meta);archive.addFile('pack.png',cover);archive.addFile('assets/example/unused.json',Buffer.from('unused'));archive.writeZip(zip);
  for(const [source,kind] of [[root,'folder'],[zip,'zip']]){
    const preview=await core.previewExternalPackInfo(source,kind);
    assert.equal(preview.author,null);
    assert.deepEqual(preview.packMeta,packMeta);
    assert.equal(preview.cover.width,1);
  }
});

test('外部包信息 ZIP 在展开中央目录前拒绝过多条目',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-pack-zip-count-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const zip=path.join(root,'oversized.zip');
  const header=Buffer.alloc(22);
  header.writeUInt32LE(0x06054b50);
  header.writeUInt16LE(50_001,8);
  header.writeUInt16LE(50_001,10);
  await fs.writeFile(zip,header);
  await assert.rejects(core.previewExternalPackInfo(zip,'zip'),{code:'project.error.importSize'});
});

test('同次保存先拒绝封面修订冲突，再一起写入草稿和封面',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rp-copy-save-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.4',bytes=encodePng(1,1,Buffer.from([0,0,0,255]));
  await core.create({root,name:'Before',version});
  const original=await core.readPackInfo(root,version);
  const cover=(await core.savePackCover(root,version,bytes)).cover;
  const next=encodePng(2,1,Buffer.alloc(8,255)),dataUrl=`data:image/png;base64,${next.toString('base64')}`;
  const payload={name:'After',pack:{description:{text:'Copied'}},cover:{dataUrl,expectedRevision:null}};
  await assert.rejects(core.savePackInfo(root,version,payload,original.packMetaRev),error=>error.messageKey==='resource.error.conflict');
  assert.deepEqual(await core.readPackInfo(root,version),original);
  assert.equal((await core.readPackCover(root,version)).revision,cover.revision);
  payload.cover.expectedRevision=cover.revision;
  const result=await core.savePackInfo(root,version,payload,original.packMetaRev);
  assert.equal(result.info.name,'After');
  assert.deepEqual(result.info.packMeta.pack.description,{text:'Copied'});
  assert.equal((await core.readPackCover(root,version)).dataUrl,dataUrl);
});
test('导入导出过滤非资源包文件；未绘制只比较路径；旧格式只读打开',async t=>{const base=await fs.mkdtemp(path.join(os.tmpdir(),'rp-core-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));const zip=new Zip();const texture='assets/minecraft/textures/block/ore.png';zip.addFile('pack.mcmeta',Buffer.from('{"pack":{"pack_format":42,"description":"样例"}}'));zip.addFile(texture,Buffer.from('不需要解码'));zip.addFile('custom/private.bin',Buffer.from([0,2,255]));const source=path.join(base,'input.zip');zip.writeZip(source);const root=path.join(base,'项目');await core.create({root,name:'测试',version:'1.21.3',source,kind:'zip'});const jar=new Zip();jar.addFile(texture,Buffer.from(''));jar.addFile(texture.replace('ore','missing'),Buffer.from(''));const template=path.join(base,'template.jar');jar.writeZip(template);await core.template(root,template);const before=await fs.readFile(path.join(root,core.manifest));assert.deepEqual((await core.inspect(root)).missing,[texture.replace('ore','missing')]);assert.deepEqual(await fs.readFile(path.join(root,core.manifest)),before);const out=path.join(base,'out.zip');await core.exportZip(root,out);const result=new Zip(out);assert.equal(result.getEntry('custom/private.bin'),null);assert(result.getEntry(texture));assert(!result.getEntry(core.manifest));});
