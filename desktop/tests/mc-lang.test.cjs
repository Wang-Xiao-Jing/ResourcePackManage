const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {createHash}=require('node:crypto'),Zip=require('adm-zip');
const core=require('../project.cjs'),{catalog}=require('../official.cjs'),{createMcLang}=require('../mc-lang.cjs');
const version='1.21.3',sha=bytes=>createHash('sha1').update(bytes).digest('hex');
const bytes=value=>Buffer.from(JSON.stringify(value));
async function fixture(context){const root=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-mclang-'));context.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}

test('翻译页采用资源目录的命名空间规则和安全路径限制',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),ctx={root,version},lang='en_us';
 await core.create({root,name:'Fixture',version});
 const service=createMcLang(path.join(temp,'cache'),{},null);
 for(const namespace of ['.palette','palette'.repeat(12)]){
  assert.ok((await core.createNamespace(root,namespace)).namespaces.includes(namespace));
  const view=await service.open(ctx,namespace,lang);
  const saved=await service.saveOverrides(ctx,namespace,lang,{hello:'Palette'},view.templateRev,view.resourceRev,view.sharedRev);
  assert.equal(saved.overrides.hello,'Palette');
 }
 for(const namespace of ['..','a.','con','../palette']){
  await assert.rejects(core.createNamespace(root,namespace));
  await assert.rejects(service.open(ctx,namespace,lang),{code:'mcLang.invalid'});
 }
});

test('语言对象独立校验下载，本地英文零联网，失败保留缓存',async context=>{
 const root=await fixture(context),jar=new Zip();jar.addFile('assets/minecraft/lang/en_us.json',bytes({hello:'Hello'}));jar.addFile('assets/minecraft/lang/other.json',bytes({wrong:'Wrong'}));
 const client=jar.toBuffer(),routes=new Map(),hits=[];
 const good=bytes({hello:'Sample'}),bad=bytes({hello:'Broken'});
 function publish(object,body=object){
  const hash=sha(object),index=bytes({objects:{'minecraft/lang/zh_cn.json':{hash,size:object.length}}}),descriptor=bytes({id:version,assetIndex:{url:'https://fixture.test/index',sha1:sha(index),size:index.length},downloads:{client:{url:'https://fixture.test/client',sha1:sha(client),size:client.length}}});
  const manifest=bytes({latest:{release:version},versions:[{type:'release',id:version,url:'https://fixture.test/descriptor',sha1:sha(descriptor)}]});
  for(const [key,value] of [['/mc/game/version_manifest_v2.json',manifest],['/descriptor',descriptor],['/index',index],[`/${hash.slice(0,2)}/${hash}`,body],['/client',client]])routes.set(key,value);
  return {manifest,descriptor};
 }
 const server=http.createServer((request,response)=>{hits.push(request.url);const body=routes.get(request.url);response.writeHead(body?200:503);response.end(body);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));context.after(()=>new Promise(resolve=>server.close(resolve)));
 const fetcher=(url,options)=>fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`,options);
 publish(good);const official=catalog(root,fetcher),cache=path.join(root,'mc-lang'),service=createMcLang(cache,official,fetcher);
 assert.deepEqual((await service.update(version,'zh_cn')).template,{hello:'Sample'});
 const snapshot=path.join(cache,version,'zh_cn.json'),original=await fs.readFile(snapshot);
 const hitCount=()=>hits.filter(item=>/\/[a-f0-9]{2}\/[a-f0-9]{40}$/.test(item)).length;
 await service.update(version,'zh_cn');assert.equal(hitCount(),1);
 publish(bad,good);assert.equal((await service.update(version,'zh_cn')).offline,true);assert.deepEqual(await fs.readFile(snapshot),original);
 routes.clear();assert.equal((await service.update(version,'zh_cn')).offline,true);assert.deepEqual(await fs.readFile(snapshot),original);
 const {manifest,descriptor}=publish(good);
 assert.deepEqual(await service.update(version,'en_us'),{needsClientDownload:true,clientSize:client.length});assert.equal(hits.includes('/client'),false);
 await fs.writeFile(path.join(root,'manifest.json'),manifest);await fs.writeFile(path.join(root,sha(descriptor)+'.json'),descriptor);await fs.writeFile(path.join(root,version+'.jar'),client);
 const local=createMcLang(cache,catalog(root,fetcher),fetcher),before=hits.length;
 assert.deepEqual((await local.update(version,'en_us')).template,{hello:'Hello'});assert.equal(hits.length,before);
 assert.equal((await local.status(version,'en_us')).rev,sha(client)+':assets/minecraft/lang/en_us.json');
 await fs.unlink(path.join(root,version+'.jar'));
 assert.deepEqual((await local.update(version,'en_us')).template,{hello:'Hello'});assert.equal(hits.length,before);
 const template=await local.readTemplate(version,'zh_cn');template.template.hello='Mutation';
 assert.equal((await local.readTemplate(version,'zh_cn')).template.hello,'Sample');
 const downloaded=createMcLang(path.join(root,'confirmed'),official,fetcher);
 assert.deepEqual((await downloaded.update(version,'en_us',true)).template,{hello:'Hello'});
 assert.equal(hits.filter(hit=>hit==='/client').length,1);
 await assert.rejects(fs.stat(path.join(root,'extracted')),{code:'ENOENT'});
});

test('精简覆写与导出隔离，保存拒绝任一层外改',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),cache=path.join(temp,'cache'),namespace='minecraft',lang='zh_cn',ctx={root,version};
 await core.create({root,name:'Fixture',version});await fs.mkdir(path.join(cache,version),{recursive:true});
 const file=path.join(cache,version,lang+'.json'),snapshot=bytes({template:{hello:'Vanilla',other:'Other'},rev:'template',format:'json'});await fs.writeFile(file,snapshot);
 const key=`assets/${namespace}/lang/${lang}.json`,shared=path.join(root,'resources',key);await fs.mkdir(path.dirname(shared),{recursive:true});const sharedBytes=bytes({hello:'Shared',inherited:'Keep'});await fs.writeFile(shared,sharedBytes);
 const otherVersion='1.21.1';await core.addVersion(root,otherVersion,34);await core.switchVersion(root,otherVersion);
 await core.writeText(root,otherVersion,key,'{"other":"Another version"}');
 const another=await core.readText(root,otherVersion,key);await core.switchVersion(root,version);
 const service=createMcLang(cache,{},null);
 let view=await service.open(ctx,namespace,lang);
 const save=changes=>service.saveOverrides(ctx,namespace,lang,changes,view.templateRev,view.resourceRev,view.sharedRev);
 view=await save({hello:'Edited',other:'Edited too',custom:'New'});
 assert.deepEqual(view.overrides,{hello:'Edited',other:'Edited too',inherited:'Keep',custom:'New'});
 view=await save({hello:null,other:null,inherited:null});
 assert.deepEqual(view.overrides,{hello:'Vanilla',custom:'New'});
 const delta=await core.readText(root,version,key);
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,namespace,lang)),{hello:'Vanilla',other:'Other',custom:'New'});
 assert.deepEqual(await core.readText(root,version,key),delta);
 assert.deepEqual(JSON.parse((await core.readText(root,version,key)).text),view.overrides);assert.deepEqual(await fs.readFile(file),snapshot);
 assert.deepEqual(await fs.readFile(shared),sharedBytes);
 await core.switchVersion(root,otherVersion);assert.deepEqual(await core.readText(root,otherVersion,key),another);await core.switchVersion(root,version);
 await fs.writeFile(shared,bytes({hello:'Externally changed'}));
 await assert.rejects(save({custom:'Changed'}),{code:'resource.error.conflict'});
 view=await service.open(ctx,namespace,lang);await core.writeText(root,version,key,'{"custom":"External version edit"}');
 await assert.rejects(save({custom:'Changed'}),{code:'resource.error.conflict'});
});

test('旧版混合大小写 .lang 通过镜像下载，只读且不创建 JSON',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),legacy='1.12.2',ctx={root,version:legacy};
 await core.create({root,name:'Fixture',version:legacy});
 const object=Buffer.from('# Legacy\nhello=First=Second\n'),hash=sha(object),index=bytes({objects:{'lang/zh_CN.lang':{hash,size:object.length}}});
 const indexUrl='https://fixture.test/index',objectUrl=`https://bmclapi2.bangbang93.com/assets/${hash.slice(0,2)}/${hash}`;
 const urls=[];
 const service=createMcLang(path.join(temp,'cache'),{languageDescription:async()=>({assetIndexSpec:{url:indexUrl,sha1:sha(index),size:index.length},source:'bmclapi'})},async url=>{
  urls.push(url);return new Response(url===indexUrl?index:object);
 });
 await service.update(legacy,'zh_cn');assert.deepEqual(urls,[indexUrl,objectUrl]);
 const view=await service.open(ctx,'minecraft','zh_cn');assert.equal(view.format,'lang');assert.deepEqual(view.template,{hello:'First=Second'});
 await assert.rejects(service.saveOverrides(ctx,'minecraft','zh_cn',{hello:'Change'},view.templateRev,view.resourceRev,view.sharedRev),{code:'mcLang.readOnly'});
 await assert.rejects(core.readText(root,legacy,'assets/minecraft/lang/zh_cn.json'),{code:'project.error.missingResource'});
 await assert.rejects(service.readTemplate('../escape','zh_cn'),{code:'mcLang.invalid'});
});

test('命名空间独立读取、保存及导出，兼容仅覆盖层语言文件',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),cache=path.join(temp,'cache'),lang='en_us',ctx={root,version};
 await core.create({root,name:'Fixture',version});
 const variant=path.join(root,'versions',version);
 const write=async(base,key,value)=>{
  const file=path.join(base,key);
  await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes(value));
 };
 await write(cache,`${version}/${lang}.json`,{template:{vanilla:'Vanilla'},rev:'template',format:'json'});
 await write(variant,'pack.mcmeta',{pack:{pack_format:42,description:'Fixture'},overlays:{entries:[{directory:'Active',formats:42},{directory:'Other',formats:46}]}});
 const alpha=`assets/alpha/lang/${lang}.json`,beta=`assets/beta/lang/${lang}.json`;
 await write(path.join(root,'resources'),alpha,{same:'Shared',inherited:'Keep'});
 await write(variant,`Active/${beta}`,{same:'Beta'});
 await write(variant,`Other/${beta}`,{same:'Inactive'});
 const service=createMcLang(cache,{},null);
 assert.deepEqual((await service.open(ctx,'minecraft',lang)).template,{vanilla:'Vanilla'});
 const save=(namespace,view,changes)=>service.saveOverrides(ctx,namespace,lang,changes,view.templateRev,view.resourceRev,view.sharedRev,{key:view.key});
 const shared=await service.open(ctx,'alpha',lang);
 assert.equal(shared.sharedActive,true);
 assert.deepEqual(shared.template,{});
 assert.deepEqual(shared.sharedOverrides,{same:'Shared',inherited:'Keep'});
 const alphaView=await save('alpha',shared,{same:'Alpha'});
 assert.deepEqual(alphaView.overrides,{same:'Alpha',inherited:'Keep'});
 const betaView=await service.open(ctx,'beta',lang);
 assert.equal(betaView.key,`Active/${beta}`);
 assert.deepEqual(betaView.overrides,{same:'Beta'});
 await save('beta',betaView,{same:'Edited beta'});
 await assert.rejects(save('beta',betaView,{same:'Stale edit'}),{code:'resource.error.conflict'});
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,'alpha',lang)),{same:'Alpha',inherited:'Keep'});
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,'beta',lang)),{same:'Edited beta'});
 const empty=await service.open(ctx,'new_namespace',lang);
 assert.equal(empty.format,'json');
 assert.deepEqual(empty.overrides,{});
 await save('new_namespace',empty,{first:'New'});
 assert.deepEqual(JSON.parse(await service.exportFull(ctx,'new_namespace',lang)),{first:'New'});
});

test('自定义旧版命名空间可创建并导出首个 .lang 翻译键',async context=>{
 const temp=await fixture(context),root=path.join(temp,'project'),legacy='1.12.2',ctx={root,version:legacy};
 await core.create({root,name:'Fixture',version:legacy});
 const service=createMcLang(path.join(temp,'cache'),{},null);
 const view=await service.open(ctx,'mod','zh_cn');
 assert.equal(view.format,'lang');
 assert.equal(view.key,'assets/mod/lang/zh_cn.lang');
 assert.deepEqual(view.overrides,{});
 const saved=await service.saveOverrides(ctx,'mod','zh_cn',{hello:'测试=旧版'},view.templateRev,view.resourceRev,view.sharedRev,{allowLang:true});
 assert.deepEqual(saved.overrides,{hello:'测试=旧版'});
 assert.deepEqual(await service.exportFullFile(ctx,'mod','zh_cn',{allowLang:true}),{format:'lang',data:'hello=测试=旧版\n'});
});
