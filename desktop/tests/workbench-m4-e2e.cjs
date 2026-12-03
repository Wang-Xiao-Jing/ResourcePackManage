const {_electron}=require('playwright-core');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const http=require('node:http'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const Zip=require('adm-zip'),core=require('../project.cjs'),{encodePng,decodePng}=require('../tools/codec.cjs');

async function main(){
  assert.equal(process.env.WORKBENCH_SILENT_TEST,'1');
  const temp=path.resolve(os.tmpdir()),fixture=await fs.mkdtemp(path.join(temp,'rpm-m4-'));
  const root=path.join(fixture,'project'),profile=path.join(fixture,'profile'),cache=path.join(profile,'official-clients');
  const shots=path.join(temp,'rpm-aseprite-verify'),version='1.21.3';
  const texture='assets/minecraft/textures/block/sample.png',json='assets/minecraft/models/item/sample.json',audio='assets/minecraft/sounds/sample.ogg',lang='assets/minecraft/lang/zh_cn.json';
  const bytes=value=>Buffer.from(JSON.stringify(value)),sha=value=>createHash('sha1').update(value).digest('hex');
  const routes=new Map(),hits=[],errors={console:[],uncaught:[]};
  const server=http.createServer((request,response)=>{hits.push(request.url);const body=routes.get(request.url);response.writeHead(body?200:404);response.end(body);});
  let app;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    await fs.mkdir(cache,{recursive:true});await fs.mkdir(shots,{recursive:true});
    await core.create({root,name:'M4 Fixture',version});
    const rgba=new Uint8Array(16*16*4);for(let row=2;row<9;row++)for(let col=2;col<9;col++)rgba.set([231,85,55,255],(row*16+col)*4);
    const png=encodePng(16,16,rgba),sidecar=bytes({animation:{frametime:2}}),jar=new Zip();
    jar.addFile(texture,png);jar.addFile(texture+'.mcmeta',sidecar);
    const client=jar.toBuffer(),jarPath=path.join(cache,version+'.jar');await fs.writeFile(jarPath,client);await core.template(root,jarPath);
    await core.writeText(root,version,json,'{"parent":"item/generated"}',undefined,{createIfMissing:true});
    const metaKey='assets/minecraft/sample.mcmeta';
    await core.writeText(root,version,metaKey,sidecar.toString(),undefined,{createIfMissing:true});
    const variant=path.join(root,await core.resolveDir(root,'versions'),version),audioFile=path.join(variant,audio);
    await fs.mkdir(path.dirname(audioFile),{recursive:true});await fs.writeFile(audioFile,Buffer.from('OggS'));
    const original={ 'fixture.apple':'原版苹果','fixture.stone':'原版石头' },object=bytes(original),hash=sha(object),objectPath=`/${hash.slice(0,2)}/${hash}`;
    const index=bytes({objects:{'minecraft/lang/zh_cn.json':{hash,size:object.length}}});
    const descriptor=bytes({id:version,downloads:{client:{url:'https://fixture.test/client',size:client.length,sha1:sha(client)}},assetIndex:{url:'https://fixture.test/index',size:index.length,sha1:sha(index)}});
    const manifest=bytes({latest:{release:version},versions:[{id:version,type:'release',url:'https://fixture.test/descriptor',sha1:sha(descriptor)}]});
    const manifestPath='/mc/game/version_manifest_v2.json';
    for(const [url,body] of [[manifestPath,manifest],['/descriptor',descriptor],['/index',index],[objectPath,object]])routes.set(url,body);
    await fs.writeFile(path.join(cache,'manifest.json'),manifest);await fs.writeFile(path.join(cache,sha(descriptor)+'.json'),descriptor);
    app=await _electron.launch({executablePath:path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe'),args:['--silent-test','--user-data-dir='+profile,root]});
    const exported=path.join(fixture,'full.json');
    await app.evaluate(({net,dialog},{port,exported})=>{
      const remote=net.fetch.bind(net);
      net.fetch=(url,options)=>remote(`http://127.0.0.1:${port}${new URL(url).pathname}`,options);
      dialog.showSaveDialog=async()=>({canceled:false,filePath:exported});
    },{port:server.address().port,exported});
    const page=await app.firstWindow();await page.setViewportSize({width:1440,height:950});page.setDefaultTimeout(10000);
    page.on('pageerror',error=>errors.uncaught.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.console.push(message.text());});
    const locator=id=>page.locator('#'+id),click=id=>locator(id).click(),tool=name=>page.locator(`[data-tool="${name}"]`).click();
    const screenshot=name=>page.screenshot({path:path.join(shots,name)});
    const select=(id,value)=>locator(id).evaluate((control,next)=>{control.value=next;control.dispatchEvent(new Event('change',{bubbles:true}));},value);
    await click('theme');await page.locator('#theme-menu button:has-text("深色")').click();
    await click('mode-draw');
    await page.locator('#resource-browser-dock [data-dock-tab="template"]').click();
    const template=page.locator('#resource-browser-dock [data-dock-panel="template"]');
    await template.locator('.rb-search').fill('sample.png');
    await template.locator(`[data-resource-key="${texture}"]`).dblclick();
    assert.equal(await locator('resource-source-target').inputValue(),texture);
    await click('resource-source-submit');
    await locator('ed-canvas').waitFor();
    assert.equal(await page.locator('#ed-tools [data-tool]').count(),12);
    assert.deepEqual(await fs.readFile(path.join(variant,texture)),png);
    assert.deepEqual(await fs.readFile(path.join(variant,texture+'.mcmeta')),sidecar);
    console.log('通过：未绘制贴图复制 PNG 和伴生元数据，并打开编辑器');

    await select('ed-compare','side');await locator('ed-ref-canvas').waitFor();
    const reference=locator('ed-ref-canvas'),refBox=await locator('ed-ref-plane').boundingBox();assert.ok(refBox);
    const point=(col,row)=>[refBox.x+(col+.5)*refBox.width/16,refBox.y+(row+.5)*refBox.height/16];
    await tool('eyedropper');await page.mouse.click(...point(4,4));assert.equal(await locator('ed-color').inputValue(),'#e75537');
    await tool('select');await page.mouse.move(...point(2,2));await page.mouse.down();await page.mouse.move(...point(6,6),{steps:4});await page.mouse.up();
    await page.keyboard.press('Control+c');
    await app.evaluate(async ({clipboard})=>{for(let tries=0;tries<40;tries++){const image=clipboard.readImage();if(image.getSize().width===5&&image.getSize().height===5)return;await new Promise(resolve=>setTimeout(resolve,50));}throw new Error('未复制参考选区');});
    await page.keyboard.press('Control+v');await page.locator('[data-tool="move"][aria-pressed="true"], [data-tool="move"].active').waitFor();
    await screenshot('18-compare-reference-ops.png');
    await page.keyboard.press('Enter');await click('ed-save');
    for(let tries=0;tries<40;tries++){if(!(await fs.readFile(path.join(variant,texture))).equals(png))break;await new Promise(resolve=>setTimeout(resolve,50));}
    assert.deepEqual([...decodePng(await fs.readFile(path.join(variant,texture))).data.subarray(0,4)],[231,85,55,255]);
    assert.deepEqual(await fs.readFile(jarPath),client);
    assert.deepEqual(await fs.readFile(path.join(cache,'extracted',version,texture)),png);
    assert.ok(await reference.isVisible());console.log('通过：参考图取色、框选、复制、粘贴保存；参考源字节不变');

    await click('mode-manage');
    const pack=page.locator('#resource-browser-dock [data-dock-panel="pack"]');
    const card=key=>pack.locator(`[data-resource-key="${key}"]`);
    const selectKind=value=>pack.locator('.rb-kind').evaluate((control,next)=>{
      control.value=next;control.dispatchEvent(new Event('change',{bubbles:true}));
    },value);
    await selectKind('audio');await pack.locator('.rb-search').fill('sample');await card(audio).click();
    await locator('resource-audio').waitFor();assert.equal(await locator('resource-audio').evaluate(element=>element.controls),true);
    await selectKind('text');assert.equal(await card(audio).count(),0);await card(metaKey).dblclick();
    await locator('resource-text-editor').waitFor();assert.equal(await locator('resource-text-input').inputValue(),sidecar.toString());await click('resource-text-close');
    await selectKind('');await card(json).dblclick();await locator('resource-text-editor').waitFor();
    assert.ok(await card(audio).isVisible());assert.ok(await card(metaKey).isVisible());
    await locator('resource-text-input').fill('{"parent":"item/handheld"}');await click('resource-text-format');
    assert.match(await locator('resource-text-input').inputValue(),/\n  "parent": "item\/handheld"/);
    await click('resource-text-save');await page.getByText('已保存文件',{exact:true}).waitFor();
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(variant,json),'utf8')),{parent:'item/handheld'});
    await screenshot('19-multi-file-text-editor.png');await click('resource-text-close');
    console.log('通过：全部资源、类型筛选、.mcmeta、JSON 格式化保存、音频控件');

    await click('mode-mc-lang');await click('mc-lang-update');await page.getByText(original['fixture.apple'],{exact:true}).waitFor();
    assert.deepEqual(hits,[manifestPath,'/index',objectPath]);
    const snapshot=path.join(cache,'mc-lang',version,'zh_cn.json'),snapshotBytes=await fs.readFile(snapshot);
    const row=key=>page.locator('#mc-lang-rows tr').filter({has:page.getByText(key,{exact:true})});
    const vanilla=row('fixture.apple').locator('td').nth(1);assert.equal(await vanilla.textContent(),original['fixture.apple']);
    assert.equal(await vanilla.locator('textarea,input,[contenteditable=true]').count(),0);
    await row('fixture.apple').locator('textarea').fill('资源包苹果');await click('mc-lang-add');
    await locator('mc-lang-new-key').fill('fixture.custom');await locator('mc-lang-new-key').press('Enter');
    await row('fixture.custom').locator('textarea').fill('自定义译文');await page.keyboard.press('Control+s');
    await page.waitForFunction(()=>!document.getElementById('mc-lang-save').disabled);
    const langFile=path.join(variant,lang),delta={ 'fixture.apple':'资源包苹果','fixture.custom':'自定义译文' };
    assert.deepEqual(JSON.parse(await fs.readFile(langFile,'utf8')),delta);
    await locator('mc-lang-search').fill('');await select('mc-lang-filter','modified');
    assert.equal(await page.locator('#mc-lang-rows tr').count(),1);
    await screenshot('20-mc-lang-editor.png');
    await row('fixture.apple').getByRole('button',{name:'还原原版'}).click();await click('mc-lang-save');
    await page.waitForFunction(()=>!document.getElementById('mc-lang-save').disabled);
    const remaining=await fs.readFile(langFile);assert.deepEqual(JSON.parse(remaining),{'fixture.custom':'自定义译文'});
    await click('mc-lang-export');await page.waitForFunction(()=>!document.getElementById('mc-lang-export').disabled);
    assert.deepEqual(JSON.parse(await fs.readFile(exported)),{...original,'fixture.custom':'自定义译文'});
    assert.deepEqual(await fs.readFile(langFile),remaining);assert.deepEqual(await fs.readFile(snapshot),snapshotBytes);
    assert.deepEqual(JSON.parse(snapshotBytes).template,original);assert.deepEqual(await fs.readFile(jarPath),client);
    console.log('通过：回环独立下载、只读模板、差量保存、单条还原、完整导出与缓存隔离');
    assert.deepEqual(errors,{console:[],uncaught:[]});console.log('控制台错误=0，未捕获异常=0');
  }finally{
    try{if(app)await app.close();}finally{
      await new Promise(resolve=>server.close(resolve));
      const resolved=await fs.realpath(fixture);assert.equal(path.dirname(resolved).toLowerCase(),(await fs.realpath(temp)).toLowerCase());
      await fs.rm(resolved,{recursive:true,force:true});
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
