const {launchWorkbench,shots:verifyShots}=require('./electron-e2e.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict'),Zip=require('adm-zip');
const core=require('../project.cjs'),{encodePng}=require('../tools/codec.cjs');

const version='1.21.4';
const texture='assets/minecraft/textures/block/dock_sample.png';
const metadata=`${texture}.mcmeta`;
const templateKey='assets/minecraft/models/item/dock_template.json';
const importedKey='assets/minecraft/models/item/dock_imported.json';
const deepFolder='assets/minecraft/models/first-test-branch/second-test-branch/third-test-branch/final-test-branch';
const deepKey=`${deepFolder}/dock_deep.json`;
const externalName='assets/outside/models/dock_external.json';
const originalText='{"parent":"item/generated"}\n';
const templateText='{"parent":"item/handheld"}\n';
const metadataText='{"animation":{"frametime":2}}\n';
const raw=value=>JSON.stringify(value);

async function write(file,content){
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,content);
}

async function seed(fixture){
  const root=path.join(fixture,'Dock Fixture'),profile=path.join(fixture,'profile');
  const external=path.join(fixture,'Outside Fixture'),jarPath=path.join(fixture,'client.jar');
  await core.create({root,name:'Dock Fixture',version});
  const variant=path.join(root,await core.resolveDir(root,'versions'),version);
  await core.saveTexture(root,texture,encodePng(16,32,new Uint8Array(16*32*4).fill(255)));
  await write(path.join(variant,metadata),metadataText);
  await write(path.join(variant,deepKey),originalText);
  await write(path.join(external,externalName),originalText);
  await write(path.join(profile,'locale-pref.json'),raw({code:'zh-CN'}));
  await write(path.join(profile,'official-clients','mc-lang',version,'zh_cn.json'),raw({
    template:{'dock.entry':'原始译文'},format:'json',rev:'dock-fixture',source:'official',
    updatedAt:'2026-01-01T00:00:00Z',availableLangs:['zh_cn']
  }));
  const jar=new Zip();
  jar.addFile(templateKey,Buffer.from(templateText));
  jar.writeZip(jarPath);
  return {root,profile,external,variant,jarPath};
}

async function moveMouse(page,from,to){
  await page.mouse.move(from.x,from.y);
  await page.mouse.down();
  await page.mouse.move(to.x,to.y,{steps:12});
  await page.mouse.move(to.x+1,to.y);
  await page.mouse.move(to.x,to.y);
  await page.mouse.up();
}

async function point(locator,x=.5,y=.5){
  const box=await locator.boundingBox();
  assert.ok(box&&box.width>0&&box.height>0,`控件没有可拖动区域：${locator}`);
  return {x:box.x+box.width*x,y:box.y+box.height*y};
}

async function checkNativeHome(app,page,shot){
  const home=page.locator('[data-dock-root="layout:dock:home"]');
  await home.waitFor();
  const bounds=await app.evaluate(({BrowserWindow,screen})=>{
    const window=BrowserWindow.getAllWindows()[0];
    const {x,y,width,height}=screen.getPrimaryDisplay().workArea;
    window.unmaximize();
    window.setBounds({x,y,width:Math.max(800,Math.round(width*.72)),height:Math.max(560,Math.round(height*.72))});
    window.showInactive();
    return window.getContentBounds();
  });
  const check=async expected=>{
    await page.waitForFunction(size=>innerWidth===size.width&&innerHeight===size.height,expected);
    const dims=await home.evaluate(element=>{
      const content=element.closest('main').getBoundingClientRect();
      const bounds=element.getBoundingClientRect();
      return {width:bounds.width,height:bounds.height,
        differences:Object.fromEntries(['width','height','top','right','bottom','left'].map(edge=>[edge,bounds[edge]-content[edge]]))};
    });
    for(const [edge,difference] of Object.entries(dims.differences)){
      assert.ok(Math.abs(difference)<3,`首页与主内容区域的 ${edge} 相差 ${difference}`);
    }
    return dims;
  };
  const normal=await check(bounds);
  await shot('00-home-restored.png');
  await page.locator('#theme').click();
  await page.locator('#theme-menu').getByRole('button',{name:'深色',exact:true}).click();
  await page.locator('html[data-theme="dark"]').waitFor();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].maximize());
  const deadline=Date.now()+5000;
  let maximized;
  while(Date.now()<deadline&&!maximized){
    maximized=await app.evaluate(({BrowserWindow})=>{
      const window=BrowserWindow.getAllWindows()[0];
      return window.isMaximized()?window.getContentBounds():null;
    });
  }
  assert.ok(maximized,'原生窗口未进入最大化状态');
  const large=await check(maximized);
  assert.ok(large.width>normal.width||large.height>normal.height);
  await shot('00-home-maximized.png');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].unmaximize());
  await check(bounds);
}

async function sizeResourceWindow(app,page,width,height){
  const actual=await app.evaluate(({BrowserWindow,screen},requested)=>{
    const window=BrowserWindow.getAllWindows()[0];
    const {width,height}=screen.getPrimaryDisplay().workArea;
    const [windowWidth,windowHeight]=window.getSize();
    const [contentWidth,contentHeight]=window.getContentSize();
    window.setContentSize(Math.min(requested.width,width-windowWidth+contentWidth),
      Math.min(requested.height,height-windowHeight+contentHeight));
    return window.getContentSize();
  },{width,height});
  await page.waitForFunction(([width,height])=>innerWidth===width&&innerHeight===height,actual);
  const stable=await page.evaluate(()=>new Promise(resolve=>
    requestAnimationFrame(()=>requestAnimationFrame(()=>resolve([innerWidth,innerHeight])))));
  assert.deepEqual(stable,actual);
}

async function main(){
  assert.equal(process.env.WORKBENCH_SILENT_TEST,'1');
  const temp=path.resolve(os.tmpdir()),fixture=await fs.mkdtemp(path.join(temp,'rpm-dock-e2e-'));
  const shots=path.join(temp,'rpm-dock-shots');
  let app;
  try{
    const {root,profile,external,variant,jarPath}=await seed(fixture);
    await fs.mkdir(shots,{recursive:true});
    await fs.mkdir(verifyShots,{recursive:true});
    const homeProfile=path.join(fixture,'home-profile');
    await write(path.join(homeProfile,'locale-pref.json'),raw({code:'zh-CN'}));
    const started=performance.now();
    const homeApp=await launchWorkbench(homeProfile);
    try{
      const homePage=await homeApp.firstWindow();
      homePage.setDefaultTimeout(12000);
      await homeApp.evaluate(async({BrowserWindow})=>{
        const window=BrowserWindow.getAllWindows()[0];
        if(!window.isVisible())await new Promise(resolve=>window.once('show',resolve));
      });
      const visible=Math.round(performance.now()-started);
      await homePage.locator('[data-dock-root="layout:dock:home"] #open:enabled').waitFor();
      const interactive=Math.round(performance.now()-started);
      const menuState=()=>homeApp.evaluate(({Menu,BrowserWindow})=>{
        const window=BrowserWindow.getAllWindows()[0];
        return {noMenu:Menu.getApplicationMenu()===null,menuBarVisible:window.isMenuBarVisible(),height:window.getContentBounds().height};
      });
      const before=await menuState();
      await homePage.keyboard.press('Alt');
      assert.deepEqual(await menuState(),{noMenu:true,menuBarVisible:false,height:before.height});
      await homePage.screenshot({path:path.join(verifyShots,'01-home-after-alt.png')});
      console.log(`源码冷启动：首窗可见 ${visible} ms，首页可操作 ${interactive} ms`);
      await checkNativeHome(homeApp,homePage,name=>homePage.screenshot({path:path.join(shots,name)}));
    }finally{
      await homeApp.close();
    }
    app=await launchWorkbench(profile,root);
    const page=await app.firstWindow();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(12000);
    await app.evaluate(({dialog,net},files)=>{
      dialog.showOpenDialog=async(_window,options)=>({
        canceled:false,filePaths:[options.properties.includes('openDirectory')?files.external:files.jarPath]
      });
      net.fetch=async()=>{throw new Error('dock fixture is offline');};
    },{external,jarPath});

    const dock=page.locator('#resource-browser-dock');
    const axis=name=>dock.locator(`[data-dock-split="${name}"]`);
    const tabSelector=id=>`[data-dock-tab="${id}"]`;
    const tab=id=>dock.locator(tabSelector(id));
    const panel=id=>dock.locator(`[data-dock-panel="${id}"]`);
    const groupIn=(area,id)=>area.locator('.wb-dock-group').filter({has:page.locator(tabSelector(id))});
    const group=id=>groupIn(dock,id);
    const body=id=>group(id).locator('.wb-dock-body');
    const filter=id=>panel(id).locator('.rb-search');
    const card=(id,key)=>panel(id).locator(`[data-resource-key="${key}"]`);
    const treeGrip=id=>panel(id).locator('.rb-tree-resizer[role="separator"][aria-orientation="vertical"]');
    const treeWidth=id=>panel(id).locator('.rb-tree').evaluate(node=>node.getBoundingClientRect().width);
    const changeTree=async(id,direction,checkLostButton=false)=>{
      const grip=treeGrip(id);
      await grip.click({trial:true});
      const before=await treeWidth(id),start=await point(grip);
      if(checkLostButton){
        const tracking=await grip.evaluateHandle(node=>{
          const state={pointerId:null};
          node.addEventListener('pointerdown',event=>{
            if(event.isTrusted)state.pointerId=event.pointerId;
          },{once:true});
          return state;
        });
        await page.mouse.move(start.x,start.y);
        await page.mouse.down();
        try{
          await page.mouse.move(start.x+direction*24,start.y,{steps:4});
          const legalWidth=await treeWidth(id);
          assert.ok(direction*(legalWidth-before)>1);
          const pointerId=await tracking.evaluate(state=>state.pointerId);
          assert.ok(Number.isInteger(pointerId));
          await page.evaluate(({pointerId,y})=>{
            window.dispatchEvent(new PointerEvent('pointermove',{
              pointerId,pointerType:'mouse',isPrimary:true,buttons:0,clientX:-10000,clientY:y
            }));
          },{pointerId,y:start.y});
          assert.equal(await treeWidth(id),legalWidth);
        }finally{
          await page.mouse.up();
          await tracking.dispose();
        }
        const nextBefore=await treeWidth(id),nextStart=await point(grip);
        await moveMouse(page,nextStart,{x:nextStart.x+direction*12,y:nextStart.y});
        assert.ok(direction*((await treeWidth(id))-nextBefore)>1);
      }else{
        await moveMouse(page,start,{x:start.x+direction*36,y:start.y});
      }
      const dragged=await treeWidth(id);
      assert.ok(direction*(dragged-before)>1,`${id}: ${before} → ${dragged}`);
      await grip.press(direction>0?'ArrowLeft':'ArrowRight');
      const keyboard=await treeWidth(id);
      assert.ok(direction*(dragged-keyboard)>1,`${id}: ${dragged} → ${keyboard}`);
      return keyboard;
    };
    const option=(id,label)=>tab(id).click({button:'right'}).then(()=>
      dock.getByRole('menuitem',{name:label,exact:true}).click());
    const dragTab=async(id,target,x,y)=>moveMouse(page,await point(tab(id)),await point(target,x,y));
    const tabOrder=id=>group(id).locator(':scope > .wb-dock-header > .wb-dock-tabs [data-dock-tab]').evaluateAll(nodes=>nodes.map(node=>node.dataset.dockTab));
    const shot=name=>page.screenshot({path:path.join(shots,name)});
    const click=id=>page.locator(`#${id}`).click();
    const inspector=page.locator('#generic-actions');
    const copyIntoPack=async target=>{
      await inspector.getByRole('button',{name:'复制到资源包',exact:true}).click();
      await page.locator('#resource-source-target').fill(target);
      await page.locator('#resource-source-form button[type="submit"]').click();
      await page.locator('#resource-source-import').waitFor({state:'hidden'});
    };

    await tab('pack').waitFor();
    await sizeResourceWindow(app,page,1440,920);
    await page.locator('#theme').click();
    await page.locator('#theme-menu').getByRole('button',{name:'深色',exact:true}).click();
    await page.locator('html[data-theme="dark"]').waitFor();
    await axis('x').waitFor();
    const left=await panel('pack').boundingBox(),right=await panel('template').boundingBox();
    assert.ok(left&&right&&left.x+left.width<=right.x&&Math.abs(left.y-right.y)<2);
    await shot('01-default.png');
    const namespace=panel('pack').locator('select.rb-namespace');
    await namespace.selectOption('minecraft',{force:true});
    const filteredPack=await core.inspect(root);
    const expected=filteredPack.entries.filter(entry=>entry.namespace==='minecraft').length;
    assert.match(await panel('pack').locator('.rb-count').innerText(),new RegExp(`^${expected}\\D*$`));
    const namespaceTree=panel('pack').locator('[data-directory="assets/minecraft"]');
    await panel('pack').locator('[data-directory="assets"]').click();
    assert.equal(await namespaceTree.locator('.tree-cnt').innerText(),String(expected));
    await page.screenshot({path:path.join(verifyShots,'02-resource-namespace.png')});
    await namespace.selectOption('',{force:true});
    const defaultTemplateWidth=await treeWidth('template');
    const widePack=await changeTree('pack',1,true);
    assert.equal(await treeWidth('template'),defaultTemplateWidth);
    const wideTemplate=await changeTree('template',1);
    assert.equal(await treeWidth('pack'),widePack);
    const fileType=panel('pack').locator('.c-select').filter({has:page.locator('select.rb-kind')});
    const fileTypeButton=fileType.locator('.c-select-trigger');
    const previousFilter=panel('pack').locator('.c-select').filter({has:page.locator('select.rb-namespace')}).locator('.c-select-trigger');
    const nextFilter=panel('pack').locator('.rb-show-path');
    const fileTypes=page.getByRole('listbox').filter({has:page.locator('[data-value="text"]')});
    const hasFocus=locator=>locator.evaluate(node=>document.activeElement===node);
    await fileTypeButton.press('ArrowDown');
    await fileTypes.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal(await hasFocus(fileTypes.locator('[data-value="text"]')),true);
    await page.keyboard.press('Enter');
    await fileTypes.waitFor({state:'hidden'});
    assert.equal(await fileType.locator('select').inputValue(),'text');
    for(const [key,expected] of [['Tab',nextFilter],['Shift+Tab',previousFilter],['Escape',fileTypeButton]]){
      await fileTypeButton.press('ArrowDown');
      await fileTypes.waitFor();
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press(key);
      await fileTypes.waitFor({state:'hidden'});
      assert.equal(await hasFocus(expected),true,`${key} 后焦点应回到预期控件`);
      assert.equal(await fileType.locator('select').inputValue(),'text');
    }
    await fileTypeButton.press('ArrowDown');
    await fileTypes.locator('[data-value=""]').click();
    await shot('01-trees-resized.png');

    assert.equal(await tab('inspector').count(),0);
    await filter('pack').fill(metadata);
    await card('pack',metadata).dblclick();
    await page.locator('#resource-text-editor').waitFor();
    assert.equal(await page.locator('#resource-text-path').textContent(),metadata);
    await click('resource-text-close');
    await page.locator('#resource-text-editor').waitFor({state:'hidden'});
    await dock.locator('[data-dock-close="inspector"]').click();
    await tab('inspector').waitFor({state:'detached'});
    await filter('pack').clear();

    await option('pack','复制标签');
    const duplicate=group('pack').locator('[data-dock-tab]:not([data-dock-tab="pack"])');
    const clone=await duplicate.getAttribute('data-dock-tab');
    assert.ok(clone);
    await dragTab(clone,body('template'),.5,.12);
    await axis('x').locator('[data-dock-split="y"]').waitFor();
    const upper=await group(clone).boundingBox(),lower=await group('template').boundingBox();
    assert.ok(upper&&lower&&upper.y+upper.height<=lower.y);
    await dragTab('pack',body(clone),.88,.5);
    await axis('y').locator('[data-dock-split="x"]').waitFor();
    const nestedLeft=await group(clone).boundingBox(),nestedRight=await group('pack').boundingBox();
    assert.ok(nestedLeft&&nestedRight&&nestedLeft.x+nestedLeft.width<=nestedRight.x);
    await shot('02-nested.png');

    await filter('pack').fill('dock_sample.png.mcmeta');
    await card('pack',metadata).waitFor();
    assert.equal(await card('pack',texture).count(),0);
    await filter(clone).fill('textures/block');
    await card(clone,texture).waitFor();
    assert.equal(await filter('pack').inputValue(),'dock_sample.png.mcmeta');
    await dragTab(clone,body('pack'),.5,.5);
    assert.deepEqual(await tabOrder('pack'),['pack',clone]);
    await dragTab(clone,tab('pack'),.1,.5);
    assert.deepEqual(await tabOrder('pack'),[clone,'pack']);
    assert.equal(await filter(clone).inputValue(),'textures/block');
    await tab('pack').click();
    assert.equal(await filter('pack').inputValue(),'dock_sample.png.mcmeta');

    const grip=axis('y').locator(':scope > .wb-dock-boundary > [data-dock-resize="y"]');
    const start=await point(grip),before=Number(await grip.getAttribute('aria-valuenow'));
    await moveMouse(page,start,{x:start.x,y:start.y+70});
    assert.ok(Number(await grip.getAttribute('aria-valuenow'))>before);
    const collapse=axis('y').locator(':scope > .wb-dock-boundary > [data-dock-collapse="first"]');
    await collapse.click();
    await tab('pack').waitFor({state:'hidden'});
    assert.equal(await collapse.getAttribute('aria-expanded'),'false');
    await collapse.click();
    await tab('pack').waitFor();
    assert.equal(await collapse.getAttribute('aria-expanded'),'true');
    await click('mode-draw');
    await tab('pack').click();await filter('pack').fill('');
    const drawingGrip=panel('pack').locator('.rb-tree-resizer[role="separator"]');
    const pickerWidth=()=>treeWidth('pack');
    const drawingBefore=await pickerWidth(),drawingStart=await point(drawingGrip);
    await moveMouse(page,drawingStart,{x:drawingStart.x+36,y:drawingStart.y});
    const drawingAfter=await pickerWidth();
    assert.ok(drawingAfter>drawingBefore+1);
    await drawingGrip.press('ArrowLeft');
    const drawingSaved=await pickerWidth();
    assert.ok(drawingSaved<drawingAfter-1);
    const drawingBlock=panel('pack').locator('[data-directory="assets/minecraft/textures/block"]');
    await drawingBlock.click();
    assert.equal(await drawingBlock.getAttribute('aria-pressed'),'true');
    await card('pack',texture).waitFor();
    await shot('02-drawing-resource-tree.png');
    await click('mode-manage');
    assert.deepEqual(await tabOrder('pack'),[clone,'pack']);
    await click('home');
    const home=page.locator('[data-dock-root="layout:dock:home"]');
    await home.locator('[data-dock-tab="actions"]').waitFor();
    await home.locator('[data-dock-tab="projects"]').waitFor();
    await home.locator('.entry-main').filter({hasText:'Dock Fixture'}).click();
    await tab('pack').waitFor();
    assert.deepEqual(await tabOrder('pack'),[clone,'pack']);
    await tab('pack').click();
    assert.equal(await filter('pack').inputValue(),'');
    await option('pack','恢复默认布局');
    await axis('x').waitFor();
    assert.equal(await tab(clone).count(),0);
    assert.equal(await axis('y').count(),0);
    assert.equal(await filter('pack').inputValue(),'');
    assert.equal(await treeWidth('pack'),drawingSaved);
    assert.equal(await treeWidth('template'),wideTemplate);

    await page.keyboard.down('Control');
    try{
      await dragTab('pack',body('template'),.5,.5);
    }finally{
      await page.keyboard.up('Control');
    }
    const copiedTab=group('template').locator('[data-dock-tab]:not([data-dock-tab="template"]):not([data-dock-tab="template-full"])');
    const copiedId=await copiedTab.getAttribute('data-dock-tab');
    assert.ok(copiedId&&copiedId!=='pack');
    assert.deepEqual(await tabOrder('pack'),['pack']);
    assert.ok((await tabOrder('template')).includes(copiedId));
    assert.equal(await filter(copiedId).inputValue(),'');
    await group('template').locator(`[data-dock-close="${copiedId}"]`).click();
    await tab(copiedId).waitFor({state:'detached'});

    await option('template-full','模板设置');await click('template-add-directory');await click('template-settings-save');
    const externalTab=tab('template-full');
    const externalId=await externalTab.getAttribute('data-dock-tab');
    const wideExternal=await changeTree(externalId,1);
    await tab('pack').click();
    assert.equal(await treeWidth('pack'),drawingSaved);
    assert.equal(await treeWidth('template'),wideTemplate);
    await click('mode-draw');
    await drawingGrip.waitFor();
    assert.equal(await pickerWidth(),drawingSaved);
    await click('mode-manage');
    await externalTab.click();
    await option(externalId,'模板设置');
    assert.ok(await page.locator('#template-settings-sources').getByText(external,{exact:false}).isVisible());
    await page.locator('#template-settings-dialog').getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await treeWidth(externalId),wideExternal);
    await shot('03-local-tree-resized.png');
    await page.reload();
    await externalTab.waitFor();
    await externalTab.click();
    assert.equal(await treeWidth(externalId),wideExternal);
    await tab('pack').click();
    assert.equal(await treeWidth('pack'),drawingSaved);
    assert.equal(await treeWidth('template'),wideTemplate);
    await externalTab.click();
    await filter(externalId).fill(externalName);
    await card(externalId,externalName).click();
    await page.locator('#resource-source-text').waitFor();
    assert.equal(await page.locator('#resource-source-text').textContent(),originalText);
    assert.equal(await page.locator('#resource-text-editor').isHidden(),true);
    assert.deepEqual(await inspector.getByRole('button').allTextContents(),['复制并修改','复制到资源包']);
    await inspector.getByRole('button',{name:'复制到资源包',exact:true}).click();
    await page.locator('#resource-source-target').fill(importedKey);
    await click('resource-source-cancel');
    await assert.rejects(fs.access(path.join(variant,importedKey)),{code:'ENOENT'});
    await copyIntoPack(importedKey);
    assert.equal(await fs.readFile(path.join(variant,importedKey),'utf8'),originalText);
    assert.equal(await fs.readFile(path.join(external,externalName),'utf8'),originalText);
    await shot('03-local-copy.png');

    await option('template','模板设置');await click('template-add-archive');await click('template-settings-save');
    await tab('template').click();
    await filter('template').fill(templateKey);
    await card('template',templateKey).click();
    await page.locator('#resource-source-text').filter({hasText:'item/handheld'}).waitFor();
    await copyIntoPack(templateKey);
    assert.equal(await fs.readFile(path.join(variant,templateKey),'utf8'),templateText);
    await tab('template').click();
    await card('template',templateKey).waitFor({state:'detached'});

    await tab('pack').click();
    await filter('pack').fill(metadata);
    await card('pack',metadata).dblclick();
    const textEditor=page.locator('#resource-text-input');
    const metadataDraft='{"animation":{"frametime":5}}\n';
    await textEditor.fill(metadataDraft);
    const sprite=page.locator('#resource-text-editor [data-dock-root="layout:dock:mcmeta"]');
    const codeTab=sprite.locator('[data-dock-tab="code"]'),visualTab=sprite.locator('[data-dock-tab="visual"]');
    const visualBody=groupIn(sprite,'visual').locator('.wb-dock-body');
    await moveMouse(page,await point(codeTab),await point(visualBody,.5,.1));
    const split=sprite.locator('[data-dock-split="y"]');
    await split.waitFor();
    const movedCode=await codeTab.boundingBox(),visualView=await visualTab.boundingBox();
    assert.ok(movedCode&&visualView&&movedCode.y+movedCode.height<visualView.y);
    assert.equal(await textEditor.inputValue(),metadataDraft);
    const spriteGrip=split.locator('[data-dock-resize="y"]');
    const spriteRatio=Number(await spriteGrip.getAttribute('aria-valuenow'));
    const separator=await point(spriteGrip);
    await moveMouse(page,separator,{x:separator.x,y:separator.y+55});
    assert.ok(Number(await spriteGrip.getAttribute('aria-valuenow'))>spriteRatio);
    assert.equal(await textEditor.inputValue(),metadataDraft);
    assert.equal(await fs.readFile(path.join(variant,metadata),'utf8'),metadataText);
    await click('resource-text-save');
    await page.locator('#resource-text-status.is-ok').waitFor();
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(variant,metadata),'utf8')),JSON.parse(metadataDraft));
    await click('resource-text-close');

    await filter('pack').clear();
    const segments=deepFolder.split('/');
    for(const [index] of segments.entries()){
      const child=segments.slice(0,index+1).join('/');
      await panel('pack').locator(`[data-folder-target="${child}"]`).click();
    }
    await card('pack',deepKey).waitFor();
    const packGrip=dock.locator('.wb-dock-root-body > [data-dock-split="x"] > .wb-dock-boundary > [data-dock-resize="x"]');
    const gripPosition=await point(packGrip),packBounds=await panel('pack').boundingBox();
    await moveMouse(page,gripPosition,{x:gripPosition.x-packBounds.width*.52,y:gripPosition.y});
    const previousTabs=await tabOrder('pack');
    await option('pack','复制标签');
    const addedTabs=(await tabOrder('pack')).filter(id=>!previousTabs.includes(id));
    assert.equal(addedTabs.length,1);
    const [narrowId]=addedTabs;
    await dragTab(narrowId,body('pack'),.5,.88);
    const packVerticalSplit=group('pack').locator('xpath=ancestor::*[@data-dock-split="y"][1]');
    const heightGrip=packVerticalSplit.locator(':scope > .wb-dock-boundary > [data-dock-resize="y"]');
    const heightPosition=await point(heightGrip);
    const heightBefore=(await panel('pack').boundingBox()).height;
    await moveMouse(page,heightPosition,{x:heightPosition.x,y:heightPosition.y-packBounds.height*.22});
    assert.ok((await panel('pack').boundingBox()).height<heightBefore);
    const crumbs=panel('pack').locator('nav.path-breadcrumb');
    const actions=panel('pack').locator('.rb-path-actions');
    const separate=actions.getByRole('button',{name:'在新标签打开目录',exact:true});
    assert.equal(await crumbs.locator('.rb-show-path,.rb-open-tab').count(),0);
    await separate.waitFor();
    const fullPath=actions.getByRole('button',{name:'完整路径',exact:true});
    await fullPath.click();
    const shownPath=panel('pack').locator('.rb-path');
    await shownPath.waitFor();
    const displayedPath=await shownPath.locator('.rb-path-value').textContent();
    assert.equal(path.posix.resolve('/',displayedPath),`/${deepFolder}`);
    const pathSource=await shownPath.locator('.rb-path-source').textContent();
    assert.ok(pathSource.includes(root)&&pathSource.includes(version),pathSource);
    await fullPath.click();
    await shownPath.waitFor({state:'hidden'});
    const omitted=crumbs.locator('[data-path-overflow]');
    await omitted.click();
    const menu=page.locator(`[role="menu"][id="${await omitted.getAttribute('aria-controls')}"]`);
    await menu.waitFor();
    const menuItems=menu.getByRole('menuitem');
    assert.ok(await menuItems.count()>1);
    for(const item of [menuItems.first(),menuItems.last()]){
      await item.scrollIntoViewIfNeeded();
      assert.equal(await item.evaluate(node=>{
        const {left,right,top,bottom}=node.getBoundingClientRect();
        return left>=0&&right<=innerWidth&&top>=0&&bottom<=innerHeight&&
          node.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2));
      }),true,`路径菜单项不可点击：${await item.textContent()}`);
    }
    await shot('04-narrow-breadcrumbs-menu.png');
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    await omitted.click();
    await menu.getByRole('menuitem',{name:'first-test-branch',exact:true}).click();
    assert.equal(await crumbs.locator('[aria-current="location"]').textContent(),'first-test-branch');
    await card('pack',deepKey).waitFor({state:'detached'});
    await shot('04-narrow-breadcrumbs-parent.png');
    await option('pack','恢复默认布局');

    await click('mode-mc-lang');
    const translation=page.locator('#mc-lang-rows tr').filter({hasText:'dock.entry'}).locator('textarea');
    await translation.fill('保留中的草稿');
    await click('mode-manage');
    await dragTab('template',body('pack'),.5,.1);
    await axis('y').waitFor();
    await click('mode-mc-lang');
    assert.equal(await translation.inputValue(),'保留中的草稿');
    const languageDock=page.locator('[data-dock-root="layout:dock:translations"]');
    const controls=languageDock.locator('[data-dock-tab="language-controls"]');
    const rowsBody=groupIn(languageDock,'translations').locator('.wb-dock-body');
    await moveMouse(page,await point(controls),await point(rowsBody,.1,.5));
    await languageDock.locator('[data-dock-split="x"]').waitFor();
    assert.equal(await translation.inputValue(),'保留中的草稿');
    await click('mc-lang-save');
    await page.waitForFunction(()=>!document.querySelector('#mc-lang-save').disabled);
    const saved=JSON.parse(await fs.readFile(path.join(variant,'assets/minecraft/lang/zh_cn.json'),'utf8'));
    assert.equal(saved['dock.entry'],'保留中的草稿');

    await click('mode-tools');
    const tools=page.locator('[data-dock-root="layout:dock:tools"]');
    const results=tools.locator('[data-dock-tab="results"]');
    const target=groupIn(tools,'parameters').locator('.wb-dock-body');
    await moveMouse(page,await point(results),await point(target,.5,.88));
    await tools.locator('[data-dock-split="y"]').waitFor();
    await tools.locator('[data-page-module="parameters"] .tools-form').waitFor();
    await tools.locator('[data-page-module="results"] .tools-preview').waitFor();
    await click('mode-pack-info');
    const info=page.locator('[data-dock-root="layout:dock:pack-info"]');
    await info.locator('[data-dock-tab="formats"]').click();
    await info.locator('[data-page-module="formats"]').waitFor();
    await info.locator('[data-dock-tab="language"]').click();
    await info.locator('[data-page-module="language"]').waitFor();
    await info.locator('[data-page-module="formats"]').waitFor({state:'hidden'});
    await click('settings');
    const settings=page.locator('#panel [data-dock-root="layout:dock:settings"]');
    await settings.locator('[data-dock-tab="categories"]').waitFor();
    await settings.locator('[data-dock-tab="preferences"]').waitFor();
    await click('nav-appearance');
    await settings.locator('#appearance').waitFor();
    await click('panel-close');
    assert.deepEqual(errors,[]);
    console.log('通过：首页还原与最大化、独立目录树宽度和键盘调整、共享筛选、窄面包屑、停靠拖放、布局恢复、来源导入及跨页面草稿保留。');
  }finally{
    if(app)await app.close();
    assert.equal(path.dirname(fixture),temp);
    await fs.rm(fixture,{recursive:true,force:true});
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
