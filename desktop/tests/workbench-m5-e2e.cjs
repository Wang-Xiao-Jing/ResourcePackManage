const {_electron}=require('playwright-core');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const http=require('node:http'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const Zip=require('adm-zip'),core=require('../project.cjs'),{encodePng}=require('../tools/codec.cjs');

function makeIconPng(w,h,paletteFn){
  const rgba=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const [r,g,b,a]=paletteFn(x,y,w,h),idx=(y*w+x)*4;
    rgba[idx]=r;rgba[idx+1]=g;rgba[idx+2]=b;rgba[idx+3]=a;
  }
  return encodePng(w,h,rgba);
}

async function main(){
  assert.equal(process.env.WORKBENCH_SILENT_TEST,'1');
  const temp=path.resolve(os.tmpdir()),fixture=await fs.mkdtemp(path.join(temp,'rpm-m5-'));
  const shots=path.join(temp,'rpm-m5-shots');
  await fs.mkdir(shots,{recursive:true});
  const root=path.join(fixture,'DessertUI'),profile=path.join(fixture,'profile'),cache=path.join(profile,'official-clients');
  const version='1.21.4',olderVersion='1.20.2',overlayDirectory='overlay_1_21_4';
  await fs.mkdir(cache,{recursive:true});
  await core.create({root,name:'Dessert UI',version,description:'\u00a76\u00a7lDessert UI \u00a77\u00b7 \u00a7eOriginal Taste'});
  const variant=path.join(root,await core.resolveDir(root,'versions'),version);
  const writeAsset=async(rel,data)=>{const target=path.join(variant,rel);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,data);};

  const warmSlot=makeIconPng(18,18,(x,y,w,h)=>{
    if(x===0||y===0||x===w-1||y===h-1)return [92,64,51,255];
    if(x===1||y===1)return [245,226,196,255];
    if(x===w-2||y===h-2)return [168,130,98,255];
    return [222,198,163,255];
  });
  const redSlot=makeIconPng(18,18,(x,y,w,h)=>{
    if(x===0||y===0||x===w-1||y===h-1)return [98,42,42,255];
    return ((x+y)%5===0)?[214,92,86,255]:[188,76,72,255];
  });
  const coverPng=makeIconPng(64,64,(x,y)=>{
    if(x<3||y<3||x>=61||y>=61)return [84,52,38,255];
    if(y>=36&&y<=50&&x>=14&&x<=50)return [218,160,109,255];
    if(y>=26&&y<36&&x>=14&&x<=50)return [255,243,224,255];
    if(y>=16&&y<26&&x>=28&&x<=36&&(x-32)**2+(y-21)**2<=20)return [239,68,68,255];
    return [42,34,38,255];
  });

  const guiNames=['button.png','button_highlighted.png','crafting_overlay_disabled_highlighted.png','furnace_filter_disabled_highlighted.png','slot_many_uncraftable.png','tab_selected.png'];
  for(let i=0;i<guiNames.length;i++)await writeAsset(`assets/minecraft/textures/gui/sprites/recipe_book/${guiNames[i]}`,i%2===0?warmSlot:redSlot);
  await writeAsset('assets/minecraft/textures/gui/sprites/recipe_book/overlay_recipe.png.mcmeta',JSON.stringify({gui:{scaling:{type:'nine_slice',width:25,height:25,border:5}}},null,2)+'\n');
  await writeAsset('assets/minecraft/textures/gui/sprites/tooltip/frame.png',warmSlot);
  await writeAsset('assets/minecraft/textures/gui/sprites/tooltip/frame.png.mcmeta',JSON.stringify({gui:{scaling:{type:'nine_slice',width:28,height:28,border:13,stretch_inner:false}}},null,2)+'\n');
  await writeAsset('assets/minecraft/items/sweet_berry_pie.json',JSON.stringify({model:{type:'minecraft:model',model:'minecraft:item/sweet_berry_pie'}},null,2)+'\n');
  await writeAsset('assets/minecraft/models/item/sweet_berry_pie.json',JSON.stringify({parent:'minecraft:item/generated',textures:{layer0:'minecraft:gui/sprites/recipe_book/tab_selected'}},null,2)+'\n');
  await writeAsset('assets/minecraft/blockstates/cake.json',JSON.stringify({variants:{'bites=0':{model:'minecraft:block/cake'}}},null,2)+'\n');
  await writeAsset('assets/minecraft/shaders/core/rendertype_gui.fsh','#version 150\nuniform sampler2D Sampler0;\nvoid main(){}\n');
  await writeAsset('assets/minecraft/font/default.json',JSON.stringify({providers:[]},null,2)+'\n');
  await writeAsset('assets/minecraft/sounds.json',JSON.stringify({'ui.toast.in':{sounds:['minecraft:ui/toast']}},null,2)+'\n');
  await writeAsset('assets/minecraft/sounds/ui/toast.ogg',Buffer.from('OggS'));
  const longName='workbench_thumbnail_resolution_and_resource_card_layout_regression_fixture.png';
  const largeKey=`assets/minecraft/textures/${longName}`,largeWidth=192,largeHeight=128;
  await writeAsset(largeKey,makeIconPng(largeWidth,largeHeight,(x,y)=>[(x*3)%256,(y*5)%256,112,255]));
  await writeAsset(`${overlayDirectory}/assets/minecraft/textures/overlay_sample.png`,warmSlot);
  await core.addVersion(root,olderVersion,18);
  const olderAsset=path.join(path.dirname(variant),olderVersion,largeKey);
  await fs.mkdir(path.dirname(olderAsset),{recursive:true});
  await fs.writeFile(olderAsset,redSlot);
  await core.switchVersion(root,version);

  const langData={
    'accessibility.onboarding.accessibility.button':'辅助功能设置...',
    'accessibility.onboarding.screen.narrator':'按下 \u00a7eEnter\u00a7r 键启用复述功能',
    'accessibility.onboarding.screen.title':'欢迎进入 \u00a76\u00a7lMinecraft\u00a7r！需要启用 %1$s 或访问设置吗？',
    'addServer.add':'完成',
    'addServer.enterIp':'服务器地址',
    'addServer.enterName':'服务器名称',
    'addServer.resourcePack':'服务器资源包',
    'addServer.resourcePack.enabled':'\u00a7a启用',
    'addServer.resourcePack.disabled':'\u00a7c禁用',
    'advMode.command':'控制台命令',
    'advMode.mode.auto':'循环',
  };
  const sha=buf=>createHash('sha1').update(buf).digest('hex'),bytes=val=>Buffer.from(JSON.stringify(val));
  const jar=new Zip();jar.addFile('assets/minecraft/textures/gui/sprites/recipe_book/button.png',warmSlot);
  const clientBuf=jar.toBuffer();await fs.writeFile(path.join(cache,`${version}.jar`),clientBuf);
  const langObj=bytes(langData),langHash=sha(langObj),langObjPath=`/${langHash.slice(0,2)}/${langHash}`;
  const indexBuf=bytes({objects:{'minecraft/lang/zh_cn.json':{hash:langHash,size:langObj.length}}});
  const descBuf=bytes({id:version,downloads:{client:{url:'https://fixture.test/client',size:clientBuf.length,sha1:sha(clientBuf)}},assetIndex:{url:'https://fixture.test/index',size:indexBuf.length,sha1:sha(indexBuf)}});
  const manifestBuf=bytes({latest:{release:version},versions:[{id:version,type:'release',url:'https://fixture.test/descriptor',sha1:sha(descBuf)}]});
  await fs.writeFile(path.join(cache,'manifest.json'),manifestBuf);
  await fs.writeFile(path.join(cache,`${sha(descBuf)}.json`),descBuf);

  const routes=new Map([['/mc/game/version_manifest_v2.json',manifestBuf],['/descriptor',descBuf],['/index',indexBuf],[langObjPath,langObj]]);
  const server=http.createServer((req,res)=>{const body=routes.get(req.url);res.writeHead(body?200:404);res.end(body);});
  const errors={console:[],uncaught:[]};
  let app;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    app=await _electron.launch({executablePath:path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe'),args:['--silent-test',`--user-data-dir=${profile}`,root]});
    const page=await app.firstWindow();
    await app.evaluate(({net},{port})=>{const remote=net.fetch.bind(net);net.fetch=(url,opts)=>remote(`http://127.0.0.1:${port}${new URL(url).pathname}`,opts);},{port:server.address().port});
    page.setDefaultTimeout(10000);
    await page.setViewportSize({width:1480,height:920});
    page.on('pageerror',err=>errors.uncaught.push(err.message));
    page.on('console',msg=>{if(msg.type()==='error')errors.console.push(msg.text());});

    await page.locator('#theme').click();
    await page.locator('#theme-menu button:has-text("深色")').click();
    await page.waitForTimeout(300);

    const dragTarget=page.locator('#resource-browser-dock [data-dock-tab-item="pack"]');
    await dragTarget.waitFor();
    const dragStates=await dragTarget.evaluate(tile=>{
      const overlay=document.getElementById('drop-overlay');
      const fileTransfer=()=>{
        const transfer=new DataTransfer();
        transfer.items.add(new File(['fixture'],'fixture.zip',{type:'application/zip'}));
        return transfer;
      };
      const dispatch=(target,type,dataTransfer)=>target.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}));
      const internal=fileTransfer();
      const containsFile=internal.types.includes('Files')&&internal.files.length===1;
      dispatch(tile,'dragstart',internal);
      dispatch(window,'dragenter',internal);
      const internalHidden=overlay.hidden;
      dispatch(tile,'dragend',internal);
      const external=fileTransfer();
      dispatch(window,'dragenter',external);
      const externalVisible=!overlay.hidden;
      dispatch(window,'dragleave',external);
      return {containsFile,internalHidden,externalVisible,reset:overlay.hidden};
    });
    assert.deepEqual(dragStates,{containsFile:true,internalHidden:true,externalVisible:true,reset:true});
    assert.equal(await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));return document.querySelector('main').getAttribute('aria-busy');}),null);

    const packSelector='#resource-browser-dock [data-dock-panel="pack"]';
    const pack=page.locator(packSelector),filter=pack.locator('.rb-search');
    await pack.locator('.rb-tree button[data-directory="assets/minecraft"]').click();
    await page.waitForTimeout(150);
    await page.screenshot({path:path.join(shots,'02-all-resources-vector-icons.png')});

    await pack.locator('.resource-folder-card:has-text("textures")').click();
    await pack.locator('.resource-folder-card:has-text("gui")').click();
    await pack.locator('.resource-folder-card:has-text("sprites")').click();
    await pack.locator('.resource-folder-card:has-text("recipe_book")').click();
    await pack.locator('[data-resource-key="assets/minecraft/textures/gui/sprites/recipe_book/tab_selected.png"]').click();
    await page.waitForTimeout(150);
    await page.screenshot({path:path.join(shots,'01-all-resources-recipe-book.png')});

    const largeCardSelector=`${packSelector} [data-resource-key="${largeKey}"]`;
    const currentVersion=page.locator('#current-version');
    const selectVersion=async value=>{
      await currentVersion.click();
      assert.equal(await page.locator('#release-modes button[aria-pressed="true"]').textContent(),'已有');
      await page.locator('#release-search').fill(value);
      await page.locator(`#releases button[value="${value}"]`).click();
      await page.waitForFunction(next=>document.querySelector('#current-version').value===next,value);
    };
    const dimensions=element=>[element.naturalWidth,element.naturalHeight];
    const imageSize=async selector=>{
      await page.waitForFunction(target=>document.querySelector(target)?.naturalWidth>0,selector);
      return page.locator(selector).evaluate(dimensions);
    };
    const boundedThumbnail=async selector=>{
      const [width,height]=await imageSize(selector);
      assert.ok(width>0&&height>0&&Math.max(width,height)<=96,`缩略图尺寸：${width}×${height}`);
      assert.ok(Math.abs(width/height-largeWidth/largeHeight)<0.04,`缩略图比例：${width}×${height}`);
    };
    await filter.fill(longName);
    await boundedThumbnail(`${largeCardSelector} img`);
    assert.deepEqual(await page.locator(largeCardSelector).evaluate(card=>{
      const label=card.querySelector('.res-card-name');
      const cardBounds=card.getBoundingClientRect(),labelBounds=label.getBoundingClientRect();
      return {name:label.textContent,title:card.title,clipped:label.scrollWidth>label.clientWidth,
        contained:labelBounds.left>=cardBounds.left&&labelBounds.right<=cardBounds.right};
    }),{name:longName,title:largeKey,clipped:true,contained:true});
    assert.deepEqual(await pack.locator('.rb-tree button[data-directory="assets/minecraft/textures"]').evaluate(button=>{
      const badge=button.querySelector('.tree-cnt');
      const buttonBounds=button.getBoundingClientRect(),badgeBounds=badge.getBoundingClientRect();
      return {count:badge.textContent,contained:badgeBounds.width>0&&badgeBounds.left>=buttonBounds.left&&badgeBounds.right<=buttonBounds.right};
    }),{count:'10',contained:true});
    await page.locator(largeCardSelector).click();
    assert.deepEqual(await imageSize('#inspect-img'),[largeWidth,largeHeight]);
    await page.locator('#mode-draw').click();
    await page.locator('#draw-resource-mount #resource-browser-dock').waitFor();
    await filter.fill(longName);
    const workbenchTile=`#draw-resource-mount ${largeCardSelector}`;
    await boundedThumbnail(`${workbenchTile} img`);
    await page.locator(workbenchTile).dblclick();
    await page.locator('#ed-status').filter({hasText:/192\s*[×x]\s*128/}).waitFor({state:'visible'});
    await selectVersion(olderVersion);
    await page.locator('#mode-manage').click();
    await filter.fill(longName);
    assert.deepEqual(await imageSize(`${largeCardSelector} img`),[18,18]);
    await selectVersion(version);
    await page.locator('#mode-manage').click();
    await filter.fill(longName);
    await boundedThumbnail(`${largeCardSelector} img`);

    await filter.fill('frame.png.mcmeta');
    await pack.locator('[data-resource-key="assets/minecraft/textures/gui/sprites/tooltip/frame.png.mcmeta"]').dblclick();
    await page.locator('#resource-text-editor').waitFor({state:'visible'});
    assert.equal(await page.locator('#resource-text-preview-wrap').isHidden(),true);
    await page.screenshot({path:path.join(shots,'03-rich-code-editor.png')});

    const sprite=page.locator('#resource-text-editor [data-dock-root="layout:dock:mcmeta"]');
    await sprite.locator('[data-dock-split="x"] [data-dock-split="x"] > .wb-dock-boundary > [data-dock-collapse="first"]').click();
    await page.locator('#resource-text-code-pane').waitFor({state:'hidden'});
    assert.ok(await page.locator('#resource-text-visual-pane').isVisible());
    await page.screenshot({path:path.join(shots,'04-mcmeta-visual-config.png')});
    await page.locator('#resource-text-close').click();
    await filter.fill('');

    await page.locator('#mode-mc-lang').click();
    await page.locator('#mc-lang-update').click();
    await page.getByText('服务器地址',{exact:true}).waitFor();
    await page.locator('#mc-lang-fmt-toggle').click();
    const titleRow=page.locator('#mc-lang-rows tr').filter({has:page.getByText('accessibility.onboarding.screen.title',{exact:true})});
    await titleRow.locator('textarea').fill('\u00a76\u00a7lDessert UI\u00a7r \u00b7 欢迎进入 \u00a7bMinecraft\u00a7r！需要启用 %1$s 吗？');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(()=>!document.getElementById('mc-lang-save').disabled);
    await page.waitForTimeout(150);
    await page.screenshot({path:path.join(shots,'05-mc-lang-redesigned.png')});

    await page.locator('#mode-pack-info').click();
    await page.waitForTimeout(150);
    const coverDataUrl='data:image/png;base64,'+coverPng.toString('base64');
    await page.evaluate(async({rootPath,ver,dataUrl})=>{await window.studio['pack:saveCover']({root:rootPath,version:ver},dataUrl,64);},{rootPath:root,ver:version,dataUrl:coverDataUrl});
    await page.locator('#mode-manage').click();
    await page.locator('#mode-pack-info').click();
    const info=page.locator('[data-dock-root="layout:dock:pack-info"]');
    const infoTab=id=>info.locator(`[data-dock-tab="${id}"]`);
    await infoTab('identity').click();
    await page.locator('#pi-author').fill('Dessert Craft Team');
    await page.locator('#pi-desc-input').fill('\u00a76\u00a7lDessert UI \u00a77| \u00a7e烘焙风精致界面材质包\n\u00a7a资源包格式 18–46，1.21.4 覆盖层与原版九宫格');
    await infoTab('formats').click();
    await page.locator('#pi-sup-min').fill('18');
    await page.locator('#pi-sup-max').fill('46');
    await infoTab('overlays').click();
    await page.locator('#pi-add-overlay').click();
    const overlayFields=page.locator('#pi-overlays-list .pi-dyn-row input');
    await overlayFields.nth(0).fill(overlayDirectory);
    await overlayFields.nth(1).fill('46');
    await overlayFields.nth(2).fill('46');
    await infoTab('filter').click();
    await page.locator('#pi-add-filter').click();
    await page.locator('#pi-save-btn').click();
    await page.getByText('已保存资源包信息与多版本元数据').first().waitFor();
    await page.waitForTimeout(150);
    await page.screenshot({path:path.join(shots,'06-pack-info-studio.png')});
    const {packMeta}=await core.readPackInfo(root,version);
    assert.deepEqual(packMeta.pack.supported_formats,[18,46]);
    assert.deepEqual(packMeta.overlays.entries,[{directory:overlayDirectory,formats:46}]);

    const diag=await core.diagnose(root);
    assert.equal(diag.issues.filter(i=>i.severity==='error').length,0);
    assert.deepEqual(errors,{console:[],uncaught:[]});
    console.log('通过：M5 全量交互、缓存、防溢出、格式化、资源包信息与多版本覆盖层实机验证');
  }finally{
    try{if(app)await app.close();}finally{
      await new Promise(resolve=>server.close(resolve));
      const resolved=await fs.realpath(fixture);assert.equal(path.dirname(resolved).toLowerCase(),(await fs.realpath(temp)).toLowerCase());
      await fs.rm(resolved,{recursive:true,force:true});
    }
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
