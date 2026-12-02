const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const core=require('../project.cjs');

test('通用资源分类、导出和共享文件隔离',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-generic-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'pack'),version='1.21.3';
  await core.create({root,name:'Fixture',version});
  const shared=path.join(root,'resources'),active=path.join(root,'versions',version);
  const model='assets/test/models/a.json',moved='assets/test/models/b.json',sound='assets/test/sounds/a.ogg',font='assets/test/unknown/a.ttf',texture='assets/test/textures/a.png';
  const write=async(base,key,data)=>{const file=path.join(base,key);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data);};
  for(const [key,data] of [[model,'{}'],[sound,'OggS'],[font,'font'],[texture,'image'],['assets/test/sounds.json','{}'],['assets/test/shaders/a.fsh','shader'],['assets/test/lang/en_us.json','{}'],['assets/test/textures/private.rpmtex','private']])await write(shared,key,data);
  await core.configure(root,{template:[texture,texture.replace('a.png','b.png')]});
  const view=await core.inspect(root),entries=new Map(view.entries.map(item=>[item.key,item]));
  assert.deepEqual(view.present,[texture]);assert.deepEqual(view.missing,[texture.replace('a.png','b.png')]);
  assert.equal(entries.get(model).kind,'text');assert.equal(entries.get(sound).kind,'audio');assert.equal(entries.get(font).category,'unknown');assert.equal(entries.get(font).kind,'binary');assert.equal(entries.get('assets/test/sounds.json').kind,'text');assert.equal(entries.get(texture).capabilities.projectMode,true);
  for(const op of ['move','rename','delete'])await assert.rejects(core.operateResource(root,version,op,'pack.mcmeta',moved),{code:'resource.error.protected'});
  await core.operateResource(root,version,'move',model,moved);await core.operateResource(root,version,'delete',sound);
  assert.equal(await fs.readFile(path.join(shared,model),'utf8'),'{}');assert.equal(await fs.readFile(path.join(shared,sound),'utf8'),'OggS');assert.equal(await fs.readFile(path.join(active,moved),'utf8'),'{}');
  const zip=path.join(temp,'export.zip');await core.exportZip(root,zip);const archive=new Zip(zip);
  for(const key of [moved,font,texture,'assets/test/shaders/a.fsh','assets/test/lang/en_us.json'])assert.ok(archive.getEntry(key),key);
  for(const key of [model,sound,'assets/test/textures/private.rpmtex'])assert.equal(archive.getEntry(key),null);
  const legacy=path.join(temp,'legacy'),pack=path.join(legacy,'pack');
  await write(legacy,core.manifest,JSON.stringify({name:'Legacy',version}));
  await write(pack,'pack.mcmeta','{"pack":{"pack_format":22}}');
  for(const [key,data] of [[model,'{}'],[sound,'OggS'],['assets/test/shaders/a.fsh','shader'],['assets/test/lang/en_us.json','{}'],['assets/test/textures/private.rpmtex','private'],['.rpm-projects/private.bin','private']])await write(pack,key,data);
  const legacyZip=path.join(temp,'legacy.zip');await core.exportZip(legacy,legacyZip);
  const legacyArchive=new Zip(legacyZip);
  for(const key of [model,sound,'assets/test/shaders/a.fsh','assets/test/lang/en_us.json'])assert.ok(legacyArchive.getEntry(key),key);
  assert.equal(legacyArchive.getEntry('assets/test/textures/private.rpmtex'),null);assert.equal(legacyArchive.getEntry('.rpm-projects/private.bin'),null);
});

test('文本保留 BOM 与 CRLF，拒绝非法编码、超限和旧修订；音频检查 OggS 与上限',async context=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-generic-io-'));
  context.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'pack'),version='1.21.3',key='assets/test/models/a.json',audio='assets/test/sounds/a.ogg';
  await core.create({root,name:'Fixture',version});
  const file=path.join(root,'versions',version,key),audioFile=path.join(root,'versions',version,audio);
  await fs.mkdir(path.dirname(file),{recursive:true});await fs.mkdir(path.dirname(audioFile),{recursive:true});
  await fs.writeFile(file,'\uFEFF{\r\n  "value": 1\r\n}\r\n');
  const initial=await core.readText(root,version,key);assert.equal(initial.bom,true);assert.equal(initial.eol,'\r\n');
  await assert.rejects(core.writeText(root,version,key,'{',initial.rev),{code:'resource.error.json'});
  await assert.rejects(core.writeText(root,version,'pack.mcmeta','{}'),{code:'project.error.invalidPackMeta'});
  await core.writeText(root,version,key,'{\n  "value": 2\n}\n',initial.rev);
  assert.equal(await fs.readFile(file,'utf8'),'\uFEFF{\r\n  "value": 2\r\n}\r\n');
  await fs.writeFile(file,'{"external":true}');await assert.rejects(core.writeText(root,version,key,'{}',initial.rev),{code:'resource.error.conflict'});assert.equal(await fs.readFile(file,'utf8'),'{"external":true}');
  await fs.writeFile(file,Buffer.from([255]));await assert.rejects(core.readText(root,version,key),{code:'resource.error.utf8'});
  await fs.truncate(file,4*1024*1024+1);await assert.rejects(core.readText(root,version,key),{code:'resource.error.size'});
  await fs.writeFile(audioFile,'bad');await assert.rejects(core.readAudio(root,version,audio),{code:'resource.error.ogg'});
  await fs.writeFile(audioFile,'OggSfixture');assert.equal((await core.readAudio(root,version,audio)).toString(),'OggSfixture');
  await fs.truncate(audioFile,16*1024*1024+1);await assert.rejects(core.readAudio(root,version,audio),{code:'resource.error.size'});
});

test('原版起稿复制像素与伴生元数据，缺少原版时不落盘',async context=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-vanilla-'));
  context.after(()=>fs.rm(base,{recursive:true,force:true}));
  const root=path.join(base,'project'),version='1.21.3';
  const key='assets/minecraft/textures/block/sample.png',missing=key.replace('sample','missing');
  await core.create({root,name:'Fixture',version});
  const png=require('../tools/codec.cjs').encodePng(1,1,Uint8Array.of(10,20,30,255));
  const meta=Buffer.from('{"animation":{"frametime":2}}');
  const read=async (requested,asset)=>{assert.equal(requested,version);return new Map([[key,png],[key+'.mcmeta',meta]]).get(asset);};
  assert.equal(await core.createFromReference(root,version,missing,read),false);
  assert.equal((await core.inspect(root)).present.includes(missing),false);
  assert.equal(await core.createFromReference(root,version,key,read),true);
  assert.deepEqual(await core.readTexture(root,key),png);
  assert.deepEqual(await fs.readFile((await core.locateTexture(root,key))+'.mcmeta'),meta);
});

test('贴图改名、移动、复制、删除同步元数据，原路径按模板重新判定',async()=>{
  const temp=path.resolve(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'rpm-resource-'));
  try{
    await core.create({root,name:'测试',version:'1.21.3'});
    const old='assets/minecraft/textures/block/old.png',renamed=old.replace('old','new'),moved='assets/example/textures/item/sub/new.png';
    const jar=new Zip();for(const key of [old,renamed,moved])jar.addFile(key,Buffer.alloc(0));
    const template=path.join(root,'template.jar');jar.writeZip(template);await core.template(root,template);
    const file=await core.saveTexture(root,old,Buffer.from('pixels'));await fs.writeFile(file+'.mcmeta','meta');
    await assert.rejects(core.operateTexture(root,old,'rename',{name:'../escape'}),/文件名/);
    await assert.rejects(core.operateTexture(root,old,'move',{namespace:'example',directory:'../escape'}),/路径/);
    const first=await core.operateTexture(root,old,'copy'),second=await core.operateTexture(root,old,'copy');
    assert.match(first.nextKey,/_copy\.png$/);assert.match(second.nextKey,/_copy_2\.png$/);
    for(const key of [first.nextKey,second.nextKey])assert.equal(await fs.readFile((await core.locateTexture(root,key))+'.mcmeta','utf8'),'meta');
    await assert.rejects(core.operateTexture(root,old,'rename',{name:'old_copy.png'}),/已存在/);
    assert.equal((await core.operateTexture(root,old,'rename',{name:'new'})).nextKey,renamed);
    assert.ok((await core.inspect(root)).missing.includes(old));await assert.rejects(fs.stat(file+'.mcmeta'),{code:'ENOENT'});
    await core.operateTexture(root,renamed,'move',{namespace:'example',directory:'item/sub'});
    assert.ok((await core.inspect(root)).missing.includes(renamed));
    const target=await core.locateTexture(root,moved);assert.equal(await fs.readFile(target+'.mcmeta','utf8'),'meta');
    await core.operateTexture(root,moved,'delete');assert.ok((await core.inspect(root)).missing.includes(moved));await assert.rejects(fs.stat(target+'.mcmeta'),{code:'ENOENT'});
  }finally{assert.equal(path.dirname(root),temp);await fs.rm(root,{recursive:true,force:true});}
});
