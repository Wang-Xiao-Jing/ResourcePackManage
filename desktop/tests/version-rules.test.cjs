const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const rules=require('../version-rules.cjs');
const core=require('../project.cjs');
const {encodePng}=require('../tools/codec.cjs');
const {buildOverlayConversion,convert}=require('../conversion.cjs');
const Zip=require('adm-zip');

test('正式版边界、主次格式和特性按版本解析',()=>{
  assert.equal(rules.resolveVersionFormat('1.6.1'),1);
  assert.equal(rules.resolveVersionFormat('1.12.2'),3);
  assert.equal(rules.resolveVersionFormat('1.13'),4);
  assert.equal(rules.resolveVersionFormat('1.16.1'),5);
  assert.equal(rules.resolveVersionFormat('1.16.2'),6);
  assert.equal(rules.resolveVersionFormat('1.18.8'),undefined);
  assert.equal(rules.versionFeatures('1.7.2').jsonTextDescription,false);
  assert.equal(rules.versionFeatures('1.7.3').jsonTextDescription,true);
  assert.equal(rules.versionFeatures('1.21.2').equipmentDir,'models/equipment');
  assert.equal(rules.resolveVersionFormat('1.21.8'),64);
  assert.deepEqual(rules.resolveVersionFormat('1.21.9'),[69,0]);
  assert.deepEqual(rules.resolveVersionFormat('26.3'),[97,1]);
  assert.deepEqual(rules.normalizeFormatTuple([69],true),[69,0x7fffffff]);
  assert.equal(rules.normalizeFormatTuple([69,-1]),null);
  assert.ok(rules.compareFormat([97,0],[97,1])<0);
  assert.equal(rules.versionFeatures('1.10.2').legacyMixedCaseLang,true);
  assert.equal(rules.versionFeatures('1.12.2').langFormat,'lang');
  assert.equal(rules.versionFeatures('1.15.2').hexTextColors,false);
  assert.equal(rules.versionFeatures('1.16').hexTextColors,true);
  assert.equal(rules.versionFeatures('1.20.2').guiSprites,true);
  assert.equal(rules.versionFeatures('1.21.11').majorMinorFormat,true);
});

test('旧语言文件保留注释和顺序并支持删除键',()=>{
  const previous='# header\r\nsecond=2\r\nfirst=1=one\r\n';
  assert.deepEqual(rules.parseLangFile(previous),{second:'2',first:'1=one'});
  assert.equal(rules.serializeLangFile({first:null,second:'updated',third:'3'},previous),'# header\r\nsecond=updated\r\nthird=3\r\n');
  assert.equal(rules.classifyResourceIcon('late/assets/example/items/test.json','text'),'fileModel');
  assert.equal(rules.classifyResourceIcon('pack.png','texture'),'packInfo');
});

test('资源包信息、封面与覆盖层模板通过项目接口保存',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-version-rules-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='26.3';
  await core.create({root,name:'Initial',version});
  const original=await core.readPackInfo(root,version);
  const result=await core.savePackInfo(root,version,{
    name:'Updated',author:'Author',pack:{description:{text:'Hello'}},rawExtra:{custom:true},
    overlays:{entries:[{directory:'extra',min_format:[97,1],max_format:[97,1]}]},ensureOverlayDirs:true
  },original.packMetaRev);
  assert.equal(result.view.name,'Updated');
  assert.equal(result.info.packMeta.author,'Author');
  assert.equal(result.info.packMeta.custom,true);
  assert.deepEqual(result.info.packMeta.pack.min_format,[97,1]);
  await assert.rejects(core.savePackInfo(root,version,{author:'Other'},original.packMetaRev));
  const key='extra/assets/minecraft/atlases/example.json';
  const template=await core.createResourceTemplate(root,version,'atlases',key);
  assert.equal(template.view.entries.find(entry=>entry.key===key).overlay,'extra');
  await assert.rejects(core.createResourceTemplate(root,version,'atlases',key));
  const cover=await core.savePackCover(root,version,encodePng(2,1,Buffer.alloc(8,255)),64);
  assert.equal(cover.cover.width,64);
  assert.equal(cover.cover.height,64);
  assert.equal((await core.readThumbnails(root,version,['pack.png','missing.png']))['pack.png'],cover.cover.dataUrl);
  assert.equal((await core.diagnose(root)).issues.length,0);
  assert.equal((await core.deletePackCover(root,version)).view.hasCover,false);
});

test('上行覆盖包保留低版根资源、已有范围和原件',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-overlay-up-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source='1.21.1',target='26.3',legacyKey='assets/minecraft/textures/item/broken_elytra.png';
  const modernKey='assets/minecraft/textures/item/elytra_broken.png';
  await core.create({root,name:'Overlay',version:source});
  const dir=path.join(root,'versions',source);
  const existing=[{directory:'first',formats:[34,42]},{directory:'second',formats:{min_inclusive:42,max_inclusive:46}}];
  const original=JSON.stringify({pack:{pack_format:34,supported_formats:[32,46],description:'Original'},overlays:{entries:existing}});
  await fs.writeFile(path.join(dir,'pack.mcmeta'),original);
  for(const key of [legacyKey,`first/${legacyKey}`,`second/${legacyKey}`]){
    await fs.mkdir(path.dirname(path.join(dir,key)),{recursive:true});
    await fs.writeFile(path.join(dir,key),key);
  }
  const from={format:34,keys:new Set([legacyKey])},to={format:[97,1],keys:new Set([modernKey])};
  const destination=path.join(root,'output','combined.zip');
  await convert(root,source,target,from,to,destination,'overlay');
  const zip=new Zip(destination),meta=JSON.parse(zip.readAsText('pack.mcmeta'));
  const [created,...preserved]=meta.overlays.entries;
  assert.deepEqual(meta.pack.min_format,[32,0]);
  assert.deepEqual(meta.pack.max_format,[97,1]);
  assert.deepEqual(meta.pack.supported_formats,[32,64]);
  assert.equal(meta.pack.pack_format,34);
  assert.deepEqual(created.min_format,[97,1]);
  assert.deepEqual(created.max_format,[97,1]);
  assert.deepEqual(created.formats,[97,97]);
  assert.deepEqual(preserved.map(entry=>[entry.directory,entry.formats]),existing.map(entry=>[entry.directory,entry.formats]));
  assert.equal(zip.readAsText(legacyKey),legacyKey);
  assert.equal(zip.readAsText(`${created.directory}/${modernKey}`),legacyKey);
  assert.equal(zip.readAsText(`first/${legacyKey}`),`first/${legacyKey}`);
  const report=JSON.parse(zip.readAsText('工作台转换报告.json'));
  assert.ok(report.review.some(([key])=>key===legacyKey));
  assert.equal(await fs.readFile(path.join(dir,'pack.mcmeta'),'utf8'),original);
  assert.equal(await fs.readFile(path.join(dir,legacyKey),'utf8'),legacyKey);
  await assert.rejects(fs.stat(path.join(dir,created.directory)),{code:'ENOENT'});
});

test('下行覆盖包将转换产物放在根并恢复原有高版范围',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-overlay-down-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source='26.3',target='1.21.1',legacyKey='assets/minecraft/textures/item/broken_elytra.png';
  const modernKey='assets/minecraft/textures/item/elytra_broken.png';
  await core.create({root,name:'Overlay',version:source});
  const dir=path.join(root,'versions',source),metadata=path.join(dir,'pack.mcmeta');
  await fs.mkdir(path.dirname(path.join(dir,modernKey)),{recursive:true});
  await fs.writeFile(path.join(dir,modernKey),'original');
  await fs.writeFile(metadata,JSON.stringify({pack:{description:'Original',min_format:[84,0],max_format:[97,1]}}));
  const from={format:[97,1],keys:new Set([modernKey])},to={format:34,keys:new Set([legacyKey])};
  const {zip,report}=await buildOverlayConversion(root,source,target,from,to);
  const meta=JSON.parse(zip.readAsText('pack.mcmeta')),entry=meta.overlays.entries[0];
  assert.equal(meta.pack.pack_format,34);
  assert.deepEqual(entry.min_format,[84,0]);
  assert.deepEqual(entry.max_format,[97,1]);
  assert.equal(zip.readAsText(legacyKey),'original');
  assert.equal(zip.readAsText(`${entry.directory}/${modernKey}`),'original');
  assert.ok(report.review.some(([key])=>key===legacyKey));
  await fs.writeFile(metadata,JSON.stringify({pack:{description:'Original',pack_format:34,supported_formats:[34,64],min_format:[34,0],max_format:[97,1]}}));
  await assert.rejects(buildOverlayConversion(root,source,target,from,to),error=>error.messageKey==='conversion.error.overlayRange');
});

test('覆盖层原图在活动版本中独立读写，拒绝未绑定或越界请求',async context=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-overlay-editor-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',baseKey='assets/minecraft/textures/gui/sprites/example.png';
  const directory='Extra.Layer',key=`${directory}/${baseKey}`,versionDir=path.join(root,'versions',version);
  const base=encodePng(1,1,Buffer.from([255,0,0,255]));
  const original=encodePng(1,1,Buffer.from([0,255,0,255]));
  const edited=encodePng(1,1,Buffer.from([0,0,255,255]));
  await core.create({root,name:'Overlay',version});
  await core.saveTexture(root,baseKey,base);
  await fs.mkdir(path.dirname(path.join(root,'resources',key)),{recursive:true});
  await fs.writeFile(path.join(root,'resources',key),original);
  const view=await core.inspect(root),entry=view.entries.find(item=>item.key===key);
  assert.equal(entry.capabilities.pixelEdit,true);
  assert.equal(entry.capabilities.projectMode,false);
  assert.deepEqual(await core.readOriginalTexture(root,version,key),original);
  await assert.rejects(core.readOriginalTexture(root,version,`../${baseKey}`));
  await assert.rejects(core.saveTexture(root,key,edited));
  await assert.rejects(core.saveTexture(root,key,edited,'1.21.4'));
  await assert.rejects(core.saveTexture(root,`${directory}/${baseKey}/../escape.png`,edited,version));
  await core.saveTexture(root,key,edited,version);
  assert.deepEqual(await fs.readFile(path.join(versionDir,key)),edited);
  assert.deepEqual(await fs.readFile(path.join(root,'resources',key)),original);
  assert.deepEqual(await core.readOriginalTexture(root,version,baseKey),base);

  await fs.writeFile(path.join(versionDir,'pack.mcmeta'),JSON.stringify({
    pack:{pack_format:42,description:'Overlay'},overlays:{entries:[{directory,formats:15}]}
  }));
  const sidecar=key+'.mcmeta',valid={gui:{scaling:{type:'nine_slice',width:5,height:5,border:2}},custom:{keep:true}};
  await fs.writeFile(path.join(versionDir,sidecar),JSON.stringify(valid));
  const issues=await core.validateResourceDraft(root,version,sidecar,JSON.stringify(valid));
  assert.ok(issues.some(issue=>issue.severity==='warn'&&!issue.blocking));
  valid.gui.scaling.border=3;
  const rejected=await core.validateResourceDraft(root,version,sidecar,JSON.stringify(valid));
  assert.ok(rejected.some(issue=>issue.severity==='error'&&issue.blocking));
});
