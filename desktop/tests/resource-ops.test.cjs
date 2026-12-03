const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const core=require('../project.cjs');
const {decodePng,encodePng,encodeBmp}=require('../tools/codec.cjs');
test('指定尺寸空白 PNG 自动补后缀，可添加到命名空间根目录',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-blank-image-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',folder='assets/minecraft',own=path.join(root,'versions',version);
  await core.create({root,name:'Blank image',version});
  await fs.mkdir(path.join(own,folder),{recursive:true});
  const draft={operation:'addFile',folder,name:'empty',fileMode:'imageBlank',width:23,height:11};
  const plan=await core.planDirectory(root,version,draft),target=`${folder}/empty.png`;
  assert.equal(plan.groups[0].steps[0].to,target);
  const result=await core.applyDirectory(root,version,draft,plan.signature);
  assert.deepEqual(result.added,[target]);
  const {width,height,data}=decodePng(await fs.readFile(path.join(own,target)),{strict:true});
  assert.deepEqual([width,height],[23,11]);
  assert.ok(data.every(value=>value===0));
  for(const width of [0,1.5,4097]){
    await assert.rejects(core.planDirectory(root,version,{...draft,width}),{code:'resource.directoryImageSize'});
  }
  const uppercase=await core.planDirectory(root,version,{...draft,name:'another.PNG'});
  assert.equal(uppercase.groups[0].key,`${folder}/another.PNG`);
});

test('内存图片批量预览与跳过或覆盖，剪贴板 PNG 按名称写入',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-image-batch-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',folder='assets/example',own=path.join(root,'versions',version);
  const original=encodePng(1,1,Buffer.from([10,0,0,255])),left=encodePng(1,1,Buffer.from([20,0,0,255])),right=encodePng(1,1,Buffer.from([30,0,0,255]));
  await core.create({root,name:'Image batch',version});
  await fs.mkdir(path.join(own,folder),{recursive:true});
  await fs.writeFile(path.join(own,folder,'left.png'),original);
  const draft={operation:'addFile',folder,fileMode:'imageLocal',imageNames:['left.png','right.png']};
  const plan=await core.planDirectory(root,version,draft);
  assert.deepEqual(plan.groups.map(group=>group.key),[`${folder}/left.png`,`${folder}/right.png`]);
  assert.deepEqual(plan.decisions.skip.destinations,[`${folder}/right.png`]);
  assert.deepEqual(plan.decisions.overwrite.destinations,[`${folder}/left.png`,`${folder}/right.png`]);
  const skipped=await core.applyDirectory(root,version,draft,plan.signature,'skip',[left,right]);
  assert.deepEqual(skipped.added,[`${folder}/right.png`]);
  assert.deepEqual(await fs.readFile(path.join(own,folder,'left.png')),original);
  const revised=await core.planDirectory(root,version,draft);
  const replaced=await core.applyDirectory(root,version,draft,revised.signature,'overwrite',[left,right]);
  assert.deepEqual(replaced.added,[`${folder}/left.png`,`${folder}/right.png`]);
  assert.deepEqual(await fs.readFile(path.join(own,folder,'left.png')),left);
  assert.deepEqual(await fs.readFile(path.join(own,folder,'right.png')),right);
  const clip={...draft,fileMode:'imageClipboard',imageNames:['pasted']},clipPlan=await core.planDirectory(root,version,clip);
  await assert.rejects(core.applyDirectory(root,version,clip,clipPlan.signature,'skip',[Buffer.alloc(0)]),{code:'resource.directoryImageInvalid'});
  await assert.rejects(fs.access(path.join(own,folder,'pasted.png')),{code:'ENOENT'});
  await core.applyDirectory(root,version,clip,clipPlan.signature,'skip',[right]);
  assert.deepEqual(await fs.readFile(path.join(own,folder,'pasted.png')),right);
});

test('图片授权仅接受主进程选择令牌，转换 BMP 并清理已取消预览',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-image-token-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',ctx={root,version},folder='assets/example';
  await core.create({root,name:'Image token',version});
  await fs.mkdir(path.join(root,'versions',version,folder),{recursive:true});
  const ts=require('typescript'),vm=require('node:vm'),mainFile=path.join(__dirname,'../main.cjs');
  const main=ts.createSourceFile(mainFile,await fs.readFile(mainFile,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const methods=['resource:selectDirectoryImages','resource:releaseDirectoryDraft','resource:planDirectory','resource:applyDirectory'];
  const names=['nativeDirectoryPng','convertDirectoryImage','directoryRecord'];
  const declarations=[],handlers=[];
  function visit(node){
    if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))declarations.push(node.getText(main));
    if(ts.isPropertyAssignment(node)&&methods.includes(node.name.text))handlers.push(node.getText(main));
    ts.forEachChild(node,visit);
  }
  visit(main);
  const pixels=Buffer.from([127,31,19,255]),bmp=encodeBmp(1,1,pixels),png=encodePng(1,1,pixels);
  const sourcePath=path.join(root,'image.bmp'),pngPath=path.join(root,'original.png');
  const read=[];
  const actions=vm.runInNewContext(`${declarations.join('\n')}\n({${handlers.join(',')}})`,{
    core,path,t:key=>key,window:{},localizedError:require('../locales.cjs').localizedError,require:require('node:module').createRequire(mainFile),
    withTextureIdentity:async(_root,_version,run)=>run(root),directoryPlans:new Map(),directoryImageSelections:new Map(),
    directoryImageExtensions:['bmp','png'],importLimit:64*1024*1024,
    dialog:{showOpenDialog:async(_window,options)=>{
      assert.ok(options.properties.includes('multiSelections'));
      return {canceled:false,filePaths:[sourcePath,pngPath]};
    }},
    readImportFile:async file=>{read.push(file);return file===sourcePath?bmp:png;},
  });
  const data={operation:'addFile',folder,fileMode:'imageLocal',path:sourcePath};
  await assert.rejects(actions['resource:planDirectory'](ctx,{...data,selectionId:'untrusted'}),{code:'resource.directoryImageSelectionRequired'});
  assert.deepEqual(read,[]);
  const selection=await actions['resource:selectDirectoryImages'](ctx,'imageLocal');
  assert.equal(selection.images[0].name,'image.png');
  const canceled=await actions['resource:planDirectory'](ctx,{...data,selectionId:selection.id});
  actions['resource:releaseDirectoryDraft'](ctx,canceled.id,selection.id);
  await assert.rejects(actions['resource:applyDirectory'](ctx,canceled.id,'skip'),{code:'project.contextChanged'});
  await assert.rejects(actions['resource:planDirectory'](ctx,{...data,selectionId:selection.id}),{code:'resource.directoryImageSelectionRequired'});
  const confirmed=await actions['resource:selectDirectoryImages'](ctx,'imageLocal');
  const plan=await actions['resource:planDirectory'](ctx,{...data,selectionId:confirmed.id});
  await actions['resource:applyDirectory'](ctx,plan.id,'skip');
  const output=path.join(root,'versions',version,folder);
  assert.deepEqual([...decodePng(await fs.readFile(path.join(output,'image.png'))).data],[...pixels]);
  assert.deepEqual(await fs.readFile(path.join(output,'original.png')),png);
});

test('展平源路径与目标重叠时保留两个文件',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-overlap-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',folder='assets/example/models/x',own=path.join(root,'versions',version);
  await core.create({root,name:'Overlap',version});
  await fs.mkdir(path.join(own,folder,'x'),{recursive:true});
  await fs.writeFile(path.join(own,folder,'z.json'),'"A"');
  await fs.writeFile(path.join(own,folder,'x','z.json'),'"B"');
  const draft={operation:'unpack',folder},plan=await core.planDirectory(root,version,draft);
  const result=await core.applyDirectory(root,version,draft,plan.signature,'overwrite');
  assert.deepEqual(result.skipped,[]);
  assert.equal(await fs.readFile(path.join(own,'assets/example/models/z.json'),'utf8'),'"A"');
  assert.equal(await fs.readFile(path.join(own,folder,'z.json'),'utf8'),'"B"');
  await assert.rejects(fs.access(path.join(own,folder,'x')),{code:'ENOENT'});
});

test('展平受非空目录阻塞时，两种冲突决策均排除级联跳过的绘制文档',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-blocked-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',parent='assets/test/textures',folder=`${parent}/x`,own=path.join(root,'versions',version);
  await core.create({root,name:'Blocked flatten',version});
  await fs.mkdir(path.join(own,folder,'x'),{recursive:true});
  await fs.mkdir(path.join(own,parent,'z.png'),{recursive:true});
  await fs.writeFile(path.join(own,parent,'z.png','keep.json'),'{}');
  await fs.writeFile(path.join(own,folder,'z.png'),'outer');
  await fs.writeFile(path.join(own,folder,'x','z.png'),'inner');
  const draft={operation:'unpack',folder},plan=await core.planDirectory(root,version,draft);
  for(const decision of ['skip','overwrite']){
    assert.deepEqual(plan.decisions[decision],{groups:[],originals:[],destinations:[]});
    const result=await core.applyDirectory(root,version,draft,plan.signature,decision);
    assert.deepEqual(result.changes,[]);
    assert.equal(result.skipped.length,2);
  }
  assert.equal(await fs.readFile(path.join(own,folder,'z.png'),'utf8'),'outer');
  assert.equal(await fs.readFile(path.join(own,folder,'x','z.png'),'utf8'),'inner');
});

test('根目录添加封面列入绘制门禁，覆盖前校验 pack.mcmeta',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-pack-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',own=path.join(root,'versions',version);
  await core.create({root,name:'Cover',version});
  const cover={operation:'addFile',folder:'',name:'pack.png'};
  assert.deepEqual((await core.planDirectory(root,version,cover)).documents,['pack.png']);
  const draft={operation:'addFile',folder:'',name:'pack.mcmeta'},plan=await core.planDirectory(root,version,draft);
  const original=await fs.readFile(path.join(own,'pack.mcmeta'));
  for(const [input,code] of [['{','resource.error.json'],['{"pack":[]}','project.error.invalidPackMeta']]){
    await assert.rejects(core.applyDirectory(root,version,draft,plan.signature,'overwrite',Buffer.from(input)),{code});
    assert.deepEqual(await fs.readFile(path.join(own,'pack.mcmeta')),original);
  }
});

test('目录计划展平时跳过非空目录冲突并保留共享层',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-plan-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',base='assets/test/models',selected=`${base}/nested`,shared=path.join(root,'resources'),own=path.join(root,'versions',version);
  await core.create({root,name:'Directory plan',version});
  async function write(layer,key,text){const file=path.join(layer,key);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);}
  await write(shared,`${selected}/shared.json`,'{"source":"shared"}');
  await write(own,`${selected}/protected.json`,'{"source":"source"}');
  await write(own,`${base}/protected.json/child.json`,'{"source":"destination"}');
  await write(own,`${selected}/child/model.json`,'{}');
  await fs.mkdir(path.join(own,selected,'empty'));
  const draft={operation:'unpack',folder:selected},plan=await core.planDirectory(root,version,draft);
  assert.deepEqual(plan.conflicts,[{group:'protected.json',path:`${base}/protected.json`,replaceable:false}]);
  for(const child of ['child','empty','protected.json','shared.json']){
    const first=plan.groups.find(group=>group.key===child).steps[0];
    assert.deepEqual([first.from,first.to],[`${selected}/${child}`,`${base}/${child}`]);
  }
  const result=await core.applyDirectory(root,version,draft,plan.signature,'overwrite');
  assert.deepEqual(result.skipped,['protected.json']);
  assert.deepEqual(result.changes,[
    {from:`${selected}/shared.json`,to:`${base}/shared.json`},
    {from:`${selected}/child/model.json`,to:`${base}/child/model.json`},
  ]);
  assert.ok((await fs.stat(path.join(own,base,'empty'))).isDirectory());
  assert.equal(await fs.readFile(path.join(shared,selected,'shared.json'),'utf8'),'{"source":"shared"}');
  assert.equal(await fs.readFile(path.join(own,selected,'protected.json'),'utf8'),'{"source":"source"}');
  assert.equal(await fs.readFile(path.join(own,base,'protected.json','child.json'),'utf8'),'{"source":"destination"}');
  const manifest=JSON.parse(await fs.readFile(path.join(root,core.manifest),'utf8'));
  assert.deepEqual(manifest.variants[version].exclude,[`${selected}/shared.json`]);
  await fs.unlink(path.join(own,base,'protected.json','child.json'));
  await fs.rmdir(path.join(own,base,'protected.json'));
  const final=await core.planDirectory(root,version,draft);
  assert.deepEqual((await core.applyDirectory(root,version,draft,final.signature)).skipped,[]);
  await assert.rejects(fs.access(path.join(own,selected)),{code:'ENOENT'});
  assert.ok(!(await core.inspect(root)).directories.includes(selected));
});

test('目录删除仅排除本版本共享项，拒绝根目录和已变化的计划',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-delete-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',other='1.20.1',folder='assets/example/models',key=`${folder}/model.json`;
  await core.create({root,name:'Directory delete',version});
  await core.addVersion(root,other,15);
  await core.switchVersion(root,version);
  const shared=path.join(root,'resources',key);
  await fs.mkdir(path.dirname(shared),{recursive:true});
  await fs.writeFile(shared,'{}');
  await assert.rejects(core.planDirectory(root,version,{operation:'delete',folder:'assets'}),{code:'resource.directoryRootProtected'});
  const draft={operation:'delete',folder},stale=await core.planDirectory(root,version,draft);
  await fs.writeFile(shared,'{"edited":true}');
  await assert.rejects(core.applyDirectory(root,version,draft,stale.signature),{code:'resource.error.conflict'});
  const plan=await core.planDirectory(root,version,draft);
  const result=await core.applyDirectory(root,version,draft,plan.signature);
  assert.deepEqual(result.changes,[{from:key,to:null}]);
  assert.ok(!result.view.directories.includes(folder));
  assert.equal(await fs.readFile(shared,'utf8'),'{"edited":true}');
  await core.switchVersion(root,other);
  assert.ok((await core.inspect(root)).entries.some(entry=>entry.key===key));
});

test('目录新增、移动、重命名、删除与逆序回滚',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-ops-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',namespace='assets/example',start=`${namespace}/models`,own=path.join(root,'versions',version);
  await core.create({root,name:'Directory operations',version});
  const apply=async draft=>{
    const plan=await core.planDirectory(root,version,draft);
    return core.applyDirectory(root,version,draft,plan.signature);
  };
  await apply({operation:'addFolder',folder:'assets',name:'example'});
  await apply({operation:'addFolder',folder:namespace,name:'models'});
  assert.ok((await core.inspect(root)).directories.includes(start));
  await assert.rejects(core.planDirectory(root,version,{operation:'addFolder',folder:start,name:'../escape'}),{code:'project.error.invalidSegment'});
  await assert.rejects(core.planDirectory(root,version,{operation:'addFile',folder:start,name:'CON.json'}),{code:'project.error.invalidSegment'});
  assert.deepEqual((await apply({operation:'addFolder',folder:namespace,name:'models'})).skipped,[start]);
  await apply({operation:'addFile',folder:start,name:'one.json'});
  await apply({operation:'addFile',folder:start,name:'two.json'});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(own,start,'one.json'),'utf8')),{});
  assert.deepEqual((await apply({operation:'addFile',folder:start,name:'ONE.json'})).skipped,[`${start}/ONE.json`]);
  const rename={operation:'rename',folder:start,name:'renamed'},plan=await core.planDirectory(root,version,rename);
  const link=fs.link;
  const patch=t.mock.method(fs,'link',async(from,to)=>{
    if(to.endsWith(path.join('renamed','two.json')))throw Object.assign(new Error('rename fixture fault'),{code:'EIO'});
    return link(from,to);
  });
  try{await assert.rejects(core.applyDirectory(root,version,rename,plan.signature),error=>error.code==='EIO'&&error.diagnostic.path.endsWith('two.json'));}
  finally{patch.mock.restore();}
  assert.deepEqual((await fs.readdir(path.join(own,start))).sort(),['one.json','two.json']);
  await assert.rejects(fs.access(path.join(own,namespace,'renamed')),{code:'ENOENT'});
  const renamed=await apply(rename);
  assert.deepEqual(renamed.changes.map(change=>change.to),[`${namespace}/renamed/one.json`,`${namespace}/renamed/two.json`]);
  await apply({operation:'addFolder',folder:'assets',name:'other'});
  await assert.rejects(core.planDirectory(root,version,{operation:'move',folder:`${namespace}/renamed`,destination:`${namespace}/renamed`}));
  const moved=await apply({operation:'move',folder:`${namespace}/renamed`,destination:'assets/other'});
  assert.equal(moved.changes[0].to,'assets/other/renamed/one.json');
  await apply({operation:'delete',folder:'assets/other/renamed'});
  await assert.rejects(fs.access(path.join(own,'assets','other','renamed')),{code:'ENOENT'});
});

test('展平跳过冲突 PNG 时保留其伴生，新建贴图为透明 PNG，导入保留原始字节',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-directory-png-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const version='1.21.3',own=path.join(root,'versions',version),parent='assets/example/textures',folder=`${parent}/nested`;
  await core.create({root,name:'Directory PNG',version});
  const apply=async(draft,bytes)=>{
    const plan=await core.planDirectory(root,version,draft);
    return core.applyDirectory(root,version,draft,plan.signature,'skip',bytes);
  };
  await fs.mkdir(path.join(own,folder),{recursive:true});
  for(const target of [folder,parent])await apply({operation:'addFile',folder:target,name:'icon.png'});
  await apply({operation:'addFile',folder,name:'icon.png.mcmeta'});
  const bytes=Buffer.from('OggS fixture');
  await apply({operation:'addFile',folder:parent,name:'sample.ogg'},bytes);
  assert.deepEqual(await fs.readFile(path.join(own,parent,'sample.ogg')),bytes);
  const {decodePng}=require('../tools/codec.cjs');
  assert.deepEqual([...decodePng(await fs.readFile(path.join(own,folder,'icon.png'))).data],[0,0,0,0]);
  const result=await apply({operation:'unpack',folder});
  assert.deepEqual(result.skipped,['icon.png']);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(own,folder,'icon.png.mcmeta'),'utf8')),{animation:{}});
  await assert.rejects(fs.access(path.join(own,parent,'icon.png.mcmeta')),{code:'ENOENT'});
});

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
