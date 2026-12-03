const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const format=require('../texture-project.cjs');
const core=require('../project.cjs');
const {encodePng}=require('../tools/codec.cjs');

function snapshot(){return {palette:[{rgba:[255,0,0,255],name:'红'}],exportSettings:{version:1,handler:'flatten',options:{}},doc:{width:1,height:1,
  layers:[{id:'group',parentId:null,kind:'group',name:'组',visible:true,locked:true,opacity:0.87654,blend:'screen'},
    {id:'paint',parentId:'group',kind:'layer',name:'绘制',visible:true,locked:false,opacity:0.98765,blend:'multiply'},
    {id:'ref',parentId:null,kind:'reference',name:'参考',visible:true,locked:false,opacity:1,blend:'normal'}],
  frames:[{id:'first',durationMs:80},{id:'second',durationMs:150}],
  cels:[{layerId:'paint',frameId:'first',bufferId:'shared',x:0,y:0,opacity:0.76543},{layerId:'ref',frameId:'first',bufferId:'shared',x:0,y:0,opacity:1},{layerId:'paint',frameId:'second',bufferId:'shared',x:0,y:0,opacity:1}],
  buffers:[{id:'shared',width:1,height:1,rgba:Uint8ClampedArray.of(255,0,0,255)}],tags:[{id:'tag',name:'往返',fromFrameIndex:0,toFrameIndex:1,direction:'pingpong'}]}};}

test('未导出工程覆盖目标时移除旧导出指纹，后续写入失败可恢复',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-export-record-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',folder='assets/test/textures/source',destination='assets/test/textures/destination';
  const original=`${folder}/icon.png`,target=`${destination}/source/icon.png`,second=`${folder}/second.png`;
  await core.create({root,name:'Export record',version});
  await fs.mkdir(path.join(root,'versions',version,folder),{recursive:true});
  const drawing=snapshot();
  await core.saveTextureProject(root,version,target,drawing);
  await core.exportTextureProject(root,version,target);
  const previous=(await core.readTextureProject(root,version,target)).lastExport;
  assert.ok(previous);
  drawing.palette[0].name='Moved';
  await core.saveTextureProject(root,version,original,drawing);
  await core.saveTextureProject(root,version,second,drawing);
  const draft={operation:'move',folder,destination},plan=await core.planDirectory(root,version,draft);
  const link=fs.link;
  const fault=t.mock.method(fs,'link',(from,to)=>{
    if(to.endsWith('second.rpmtex'))throw Object.assign(new Error('fixture fault'),{code:'EIO'});
    return link(from,to);
  });
  try{await assert.rejects(core.applyDirectory(root,version,draft,plan.signature,'overwrite'),{code:'EIO'});}
  finally{fault.mock.restore();}
  assert.deepEqual((await core.readTextureProject(root,version,target)).lastExport,previous);
  assert.deepEqual((await core.readTextureProject(root,version,original)).snapshot,drawing);
  const retry=await core.planDirectory(root,version,draft);
  await core.applyDirectory(root,version,draft,retry.signature,'overwrite');
  const moved=await core.readTextureProject(root,version,target);
  assert.equal(moved.lastExport,null);
  assert.deepEqual(moved.snapshot,drawing);
});

test('覆盖 PNG 保留绘制工程，目录重命名返回联动路径并迁移工程与伴生',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-texture-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',folder='assets/test/textures/sample',key=`${folder}/icon.png`;
  await core.create({root,name:'Drawing directory',version});
  await core.saveTextureProject(root,version,key,snapshot());
  const before=await core.exportTextureProject(root,version,key);
  assert.equal(before.conflict,false);
  const status=await core.importSourceState(root,version,key);
  const png=encodePng(1,1,Buffer.from([12,34,56,255]));
  await core.importSourceResource(root,version,key,png,null,{overwrite:true,expectedRevision:status.revision});
  assert.deepEqual((await core.readTextureProject(root,version,key)).snapshot,snapshot());
  const draft={operation:'rename',folder,name:'renamed'},plan=await core.planDirectory(root,version,draft);
  const result=await core.applyDirectory(root,version,draft,plan.signature);
  const renamed='assets/test/textures/renamed/icon.png';
  assert.ok(result.changes.some(change=>change.from===key&&change.to===renamed));
  assert.deepEqual(await core.listTextureProjects(root,version),[renamed]);
  assert.deepEqual(await core.readOriginalTexture(root,version,renamed),png);
  assert.ok((await core.readTextureProject(root,version,renamed)).lastExport);
  assert.ok((await core.readText(root,version,renamed+'.mcmeta')).text.includes('animation'));
  const destination='assets/test/textures/destination',own=path.join(root,'versions',version);
  await fs.mkdir(path.join(own,destination),{recursive:true});
  const addition={operation:'addFile',folder:'assets/test/textures/renamed',name:'notes.json'};
  const addPlan=await core.planDirectory(root,version,addition);
  assert.deepEqual(addPlan.documents,[]);
  await core.applyDirectory(root,version,addition,addPlan.signature);
  assert.deepEqual(await core.listTextureProjects(root,version),[renamed]);
  const move={operation:'move',folder:'assets/test/textures/renamed',destination};
  const movePlan=await core.planDirectory(root,version,move);
  const moved=`${destination}/renamed/icon.png`;
  const moveResult=await core.applyDirectory(root,version,move,movePlan.signature);
  assert.ok(moveResult.changes.some(change=>change.from===renamed&&change.to===moved));
  assert.deepEqual(await core.listTextureProjects(root,version),[moved]);
  assert.deepEqual((await core.readTextureProject(root,version,moved)).snapshot,snapshot());
  assert.ok((await core.readTextureProject(root,version,moved)).lastExport);
  assert.ok((await core.readText(root,version,moved+'.mcmeta')).text.includes('animation'));
});

test('RPMTEX 无损往返、严格拒绝坏数据和可注册导出器',()=>{
  const source=snapshot(),bytes=format.encode(source);assert.deepEqual(format.decode(bytes),source);
  const malformed=Buffer.from(bytes);malformed[7]=2;assert.throws(()=>format.decode(malformed),/版本/);
  assert.throws(()=>format.decode(bytes.subarray(0,-1)));assert.throws(()=>format.decode(Buffer.concat([bytes,Buffer.of(0)])),/压缩段/);
  const bad=snapshot();bad.doc.cels[0].bufferId='missing';assert.throws(()=>format.encode(bad),/引用/);
  bad.doc.width=4097;assert.throws(()=>format.encode(bad),/超限/);
  const cycle=snapshot();cycle.doc.layers[0].parentId='group';assert.throws(()=>format.encode(cycle),/循环/);
  const plan=format.runExportPipeline(source);assert.deepEqual(plan.frameDurationsMs,[80,150]);assert.equal(plan.height,2);assert.ok(plan.pixels[3]>0&&plan.pixels[3]<255);
  const exporter=(_,options)=>options;format.registerExporter('unit-plan',exporter);assert.equal(format.getExporter('unit-plan'),exporter);
  assert.ok(format.listExporters().includes('unit-plan'));assert.deepEqual(format.runExportPipeline(source,{version:1,handler:'unit-plan',options:{scale:2}}),{scale:2});
});

test('RPMTEX 版本隔离、外改冲突、贴图操作联动及新旧 ZIP 排除',async()=>{
  const temp=path.resolve(os.tmpdir()),base=await fs.mkdtemp(path.join(temp,'rpm-tex-')),root=path.join(base,'project');
  const key='assets/minecraft/textures/block/source.png',version='1.21.3';
  try{
    await core.create({root,name:'测试',version});await core.addVersion(root,'1.21.4',46);
    await core.saveTextureProject(root,version,key,snapshot());assert.deepEqual(await core.listTextureProjects(root,version),[key]);assert.deepEqual(await core.listTextureProjects(root,'1.21.4'),[]);
    await core.switchVersion(root,version);
    assert.equal((await core.exportTextureProject(root,version,key)).conflict,false);
    const png=await core.locateTexture(root,key);await fs.writeFile(png,'外改');assert.equal((await core.readTextureProject(root,version,key)).conflict,true);
    assert.equal((await core.exportTextureProject(root,version,key)).conflict,true);
    await assert.rejects(core.saveTextureProject(root,version,key,{doc:{width:0}}));assert.equal(await fs.readFile(png,'utf8'),'外改');
    assert.equal((await core.exportTextureProject(root,version,key,{forceOverwrite:true})).conflict,false);
    const copy=(await core.operateTexture(root,key,'copy')).nextKey;assert.ok(await core.hasTextureProject(root,version,copy));assert.equal((await core.readTextureProject(root,version,copy)).conflict,false);
    const renamed=(await core.operateTexture(root,key,'rename',{name:'other'})).nextKey;assert.ok(!await core.hasTextureProject(root,version,key));
    const moved=(await core.operateTexture(root,renamed,'move',{namespace:'test',directory:'item'})).nextKey;
    assert.ok(await core.hasTextureProject(root,version,moved));await core.operateTexture(root,moved,'delete');assert.ok(!await core.hasTextureProject(root,version,moved));
    const privateDir=path.join(path.dirname(png),'.rpm-projects');await fs.mkdir(privateDir);await fs.writeFile(path.join(privateDir,'hidden.png'),'secret');await fs.writeFile(png.replace(/\.png$/,'.rpmtex'),'private');
    const zip=path.join(base,'new.zip');await core.exportZip(root,zip);assert.ok(new Zip(zip).getEntries().every(entry=>!/\.rpm-projects|\.rpmtex/.test(entry.entryName)));
    const old=path.join(base,'old'),pack=path.join(old,'pack');await fs.mkdir(path.join(pack,'.rpm-projects'),{recursive:true});
    await fs.writeFile(path.join(old,core.manifest),JSON.stringify({name:'旧版',version}));await fs.writeFile(path.join(pack,'pack.mcmeta'),' {"pack":{}}');
    await fs.writeFile(path.join(pack,'.rpm-projects','secret.png'),'secret');await fs.writeFile(path.join(pack,'sample.rpmtex'),'private');
    const legacyZip=path.join(base,'old.zip');await core.exportZip(old,legacyZip);assert.deepEqual(new Zip(legacyZip).getEntries().map(entry=>entry.entryName),['pack.mcmeta']);
  }finally{assert.equal(path.dirname(base),temp);await fs.rm(base,{recursive:true,force:true});}
});
