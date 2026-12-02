const {launchWorkbench,shots:verifyShots}=require('./electron-e2e.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict'),Zip=require('adm-zip');
const {createHash}=require('node:crypto');
const core=require('../project.cjs'),{encodePng}=require('../tools/codec.cjs');

const version='1.21.4';
const guiKey='assets/minecraft/textures/gui/sprites/layout_gui.png';
const animationKey='assets/minecraft/textures/block/layout_animation.png';
const templateKey='assets/minecraft/textures/gui/sprites/layout_template.png';
const newKey='assets/minecraft/textures/gui/sprites/layout_new.png';
const fuelKey='assets/minecraft/textures/gui/sprites/container/brewing_stand/fuel_length.png';
const longTranslation='第一行带有颜色 §b示例§r。\n第二行需要在完整译文中查看和编辑。'.repeat(5);

async function write(file,content){
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,content);
}
const json=value=>JSON.stringify(value,null,2)+'\n';
function samplePng(width,height){
  const pixels=new Uint8Array(width*height*4);
  for(let offset=0;offset<pixels.length;offset+=4){
    const column=offset/4%width,row=Math.floor(offset/4/width);
    const frame=height===48?Math.floor(row/16):0;
    const localY=height===48?row%16:row,localHeight=height===48?16:height;
    const edge=Math.min(column,width-1-column,localY,localHeight-1-localY);
    const tones=frame===0?[[81,54,49],[164,111,74],[228,177,109],[246,220,157]]:
      frame===1?[[37,64,70],[58,125,130],[99,188,177],[180,224,199]]:[[70,46,81],[139,88,149],[209,150,189],[246,206,217]];
    pixels.set([...tones[Math.min(edge,3)],255],offset);
  }
  return encodePng(width,height,pixels);
}
async function seed(fixture){
  const root=path.join(fixture,'Layout Pack'),profile=path.join(fixture,'profile');
  const cache=path.join(profile,'official-clients');
  await fs.mkdir(root);
  await core.create({root,name:'Layout Pack',version});
  const variant=path.join(root,await core.resolveDir(root,'versions'),version);
  const gui={gui:{scaling:{type:'nine_slice',width:19,height:20,border:{left:8,right:9,top:9,bottom:10}}}};
  await write(path.join(variant,guiKey),samplePng(19,20));
  await write(path.join(variant,fuelKey),samplePng(18,4));
  await write(path.join(variant,guiKey+'.mcmeta'),json(gui));
  await write(path.join(variant,newKey),samplePng(16,16));
  await write(path.join(variant,animationKey),samplePng(16,48));
  await write(path.join(variant,animationKey+'.mcmeta'),json({animation:{frametime:3,frames:[2,0,1]}}));
  await write(path.join(variant,templateKey+'.mcmeta'),json(gui));
  const reference=path.join(fixture,'reference.png');
  await write(reference,samplePng(32,16));
  const jar=new Zip();
  jar.addFile(fuelKey,samplePng(9,3));
  jar.addFile(templateKey,samplePng(16,16));
  const jarBytes=jar.toBuffer(),sha1=contents=>createHash('sha1').update(contents).digest('hex');
  const descriptor=json({id:version,downloads:{client:{size:jarBytes.length,sha1:sha1(jarBytes),url:'https://fixture.invalid/client'}}});
  await write(path.join(cache,`${version}.jar`),jarBytes);
  await write(path.join(cache,`${sha1(descriptor)}.json`),descriptor);
  await write(path.join(cache,'manifest.json'),json({latest:{release:version},versions:[{id:version,type:'release',url:'https://fixture.invalid/version',sha1:sha1(descriptor)}]}));
  await write(path.join(profile,'locale-pref.json'),json({code:'zh-CN'}));
  const template=Object.fromEntries(Array.from({length:60},(_,index)=>[`layout.entry.${String(index).padStart(2,'0')}`,`译文 ${index}`]));
  template['layout.entry.00']=longTranslation;
  for(const lang of ['zh_cn','en_us','fr_test']){
    await write(path.join(cache,'mc-lang',version,`${lang}.json`),json({template,format:'json',rev:`fixture-${lang}`,source:'official',updatedAt:'2026-01-01T00:00:00Z',availableLangs:['zh_cn','en_us']}));
  }
  return {root,profile,reference,variant};
}

async function settings(page,shots){
  const dialog=page.locator('#panel.settings-dialog');
  await page.locator('#settings').click();
  await dialog.waitFor({state:'visible'});
  const measure=()=>dialog.evaluate(node=>[node.clientWidth,node.clientHeight]);
  const dimensions=await measure();
  for(const [button,section] of [['nav-clients','clients'],['nav-sources','download-settings'],['nav-appearance','appearance']]){
    await page.locator(`#${button}`).click();
    await page.locator(`#${section}`).waitFor({state:'visible'});
    assert.deepEqual(await measure(),dimensions);
  }
  await dialog.locator('.c-select[data-for="settings-theme"] .c-select-trigger').click();
  await dialog.getByRole('listbox').getByRole('option',{name:'深色',exact:true}).click();
  await page.screenshot({path:path.join(shots,'01-settings-motion.png')});
  await page.locator('#locale-download summary').click();
  const style=await page.locator('#locale-mirrors').evaluate(textarea=>{
    const mirror=getComputedStyle(textarea),primary=getComputedStyle(document.querySelector('#locale-primary'));
    const label=document.querySelector('#motion-setting span').getBoundingClientRect();
    const toggle=document.querySelector('#motion').getBoundingClientRect();
    return {sameTheme:mirror.backgroundColor===primary.backgroundColor&&mirror.color===primary.color,
      close:toggle.left-label.right>=0&&toggle.left-label.right<=12,aligned:Math.abs(toggle.top+toggle.height/2-label.top-label.height/2)<2};
  });
  assert.deepEqual(style,{sameTheme:true,close:true,aligned:true});
  await page.screenshot({path:path.join(shots,'01-settings.png')});
  await page.setViewportSize({width:640,height:460});
  const compact=await measure();
  assert.ok(compact[0]<dimensions[0]&&compact[1]<dimensions[1]);
  await page.locator('#nav-sources').click();
  assert.deepEqual(await measure(),compact);
  await page.locator('#panel-close').click();
  await page.setViewportSize({width:1240,height:860});
}

async function translations(page,shots,variant){
  await page.locator('#mode-mc-lang').click();
  const rows=page.locator('#mc-lang-rows tr');
  const first=rows.filter({hasText:'layout.entry.00'});
  const next=page.locator('#mc-lang-next'),prev=page.locator('#mc-lang-prev');
  const checkNoScroll=()=>page.locator('#mc-lang-table-wrap').evaluate(wrap=>{
    const table=wrap.querySelector('table'),view=wrap.closest('#mc-lang-view'),viewport=document.scrollingElement;
    return {table:table.getBoundingClientRect().bottom<=wrap.getBoundingClientRect().bottom,
      view:view.scrollHeight<=view.clientHeight,page:viewport.scrollHeight<=viewport.clientHeight,scrollTop:wrap.scrollTop};
  });
  await first.waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('#mc-lang-rows tr').length>2);
  const roomyCount=await rows.count();
  assert.ok(roomyCount<60);
  assert.deepEqual(await checkNoScroll(),{table:true,view:true,page:true,scrollTop:0});
  await first.locator('.mclang-value-summary').click();
  const editor=page.locator('#mc-lang-edit-value');
  assert.equal(await editor.inputValue(),longTranslation);
  const draft=longTranslation+'\n分页回归草稿';
  await editor.fill(draft);
  await page.locator('#mc-lang-edit-close').click();
  await next.click();
  assert.equal(await first.count(),0);
  await prev.click();
  assert.equal(await first.locator('textarea').inputValue(),draft);
  await page.locator('#mc-lang-search').fill('layout.entry.01');
  assert.equal(await rows.count(),1);
  await page.locator('#mc-lang-search').clear();
  await page.setViewportSize({width:800,height:560});
  await page.waitForFunction(count=>{
    const size=document.querySelectorAll('#mc-lang-rows tr').length;
    return size>0&&size<count;
  },roomyCount);
  assert.equal(await first.locator('textarea').inputValue(),draft);
  assert.deepEqual(await checkNoScroll(),{table:true,view:true,page:true,scrollTop:0});
  await page.setViewportSize({width:1240,height:860});
  await page.locator('#mc-lang-save').click();
  await page.waitForFunction(()=>!document.querySelector('#mc-lang-save').disabled);
  const persisted=JSON.parse(await fs.readFile(path.join(variant,'assets/minecraft/lang/zh_cn.json'),'utf8'));
  assert.equal(persisted['layout.entry.00'],draft);

  const language=page.locator('#mc-lang-code'),namespace=page.locator('#mc-lang-namespace');
  const languageMenu=page.locator('#mc-lang-code-suggestions');
  await language.press('ArrowDown');
  await languageMenu.waitFor({state:'visible'});
  await page.screenshot({path:path.join(shots,'02-language-dropdown.png')});
  await language.press('Escape');
  await languageMenu.waitFor({state:'hidden'});
  await language.press('ArrowDown');
  await language.press('ArrowDown');
  await language.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#mc-lang-code').value==='en_us'&&!document.querySelector('#mc-lang-code').disabled);
  await language.fill('fr_test');
  await language.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#mc-lang-code').value==='fr_test'&&!document.querySelector('#mc-lang-code').disabled);
  await namespace.fill('layout_custom');
  await namespace.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#mc-lang-namespace').value==='layout_custom'&&!document.querySelector('#mc-lang-namespace').disabled);
  await page.locator('#mc-lang-code + .c-combo-trigger').click();
  await languageMenu.getByRole('option',{name:'zh_cn',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#mc-lang-code').value==='zh_cn'&&!document.querySelector('#mc-lang-code').disabled);
  await namespace.fill('minecraft');
  await namespace.press('Enter');
  await page.waitForFunction(()=>!document.querySelector('#mc-lang-namespace').disabled);
  await page.screenshot({path:path.join(shots,'02-translations.png')});
  await namespace.fill('layout_fixture');
  await namespace.press('Enter');
  await rows.filter({hasText:'fixture.translation'}).waitFor();
  assert.equal(await rows.filter({hasText:'layout.entry.00'}).count(),0);
  assert.equal(await page.locator('#mc-lang-update').isVisible(),false);
  assert.equal(await page.locator('#mc-lang-export').isEnabled(),true);
  await page.screenshot({path:path.join(verifyShots,'03-translation-keys.png')});
}

async function drag(page,x,y,targetX,targetY){
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(targetX,targetY,{steps:5});
  await page.mouse.up();
}

async function spriteInspector(page,shots,variant,reference){
  await page.locator('#mode-manage').click();
  const pack=page.locator('#resource-browser-dock [data-dock-panel="pack"]');
  const dialog=page.locator('#resource-text-editor');
  const code=dialog.locator('#resource-text-input'),codePane=dialog.locator('#resource-text-code-pane');
  const image=dialog.locator('#sprite-inspector-image'),visual=dialog.locator('#resource-text-visual-pane');
  const sourceInfo=image.locator('.mcmp-heading span').first();
  const readDraft=async()=>JSON.parse(await code.inputValue());
  const waitForSource=(width,height)=>sourceInfo.filter({hasText:new RegExp(`${width}\\s*×\\s*${height}`)}).waitFor();
  const close=async()=>{
    await dialog.locator('#resource-text-close').click();
    await dialog.waitFor({state:'hidden'});
  };
  const resource=async key=>{
    await pack.locator('.rb-search').fill(key);
    return pack.locator(`[data-resource-key="${key}"]`);
  };
  const openImage=async(key,label)=>{
    await (await resource(key)).click();
    await page.locator('#inspector').getByRole('button',{name:label,exact:true}).click();
    await dialog.waitFor();
    assert.equal(await dialog.locator('#resource-text-path').innerText(),`${key}.mcmeta`);
  };
  await openImage(guiKey,'打开 .mcmeta');
  await Promise.all([image.waitFor(),codePane.waitFor(),visual.waitFor()]);
  await waitForSource(19,20);
  const panels=[image,codePane,visual];
  const panelBoxes=await Promise.all(panels.map(panel=>panel.boundingBox()));
  assert.ok(panelBoxes[0].x+panelBoxes[0].width<=panelBoxes[1].x&&panelBoxes[1].x+panelBoxes[1].width<=panelBoxes[2].x);
  assert.ok(panelBoxes.every(box=>box.width>80&&Math.abs(box.y-panelBoxes[0].y)<2));
  const sprite=dialog.locator('[data-dock-root="layout:dock:mcmeta"]');
  const firstSplit=sprite.locator('.wb-dock-root-body > [data-dock-split="x"]');
  const secondSplit=firstSplit.locator('[data-dock-split="x"]');
  for(const [split,side,panel] of [[firstSplit,'first',image],[secondSplit,'first',codePane],[secondSplit,'second',visual]]){
    const button=split.locator(`:scope > .wb-dock-boundary > [data-dock-collapse="${side}"]`);
    await button.click();
    await panel.waitFor({state:'hidden'});
    await button.click();
    await panel.waitFor({state:'visible'});
  }
  for(const [split,panel] of [[firstSplit,image],[secondSplit,codePane]]){
    const width=(await panel.boundingBox()).width;
    const bounds=await split.locator(':scope > .wb-dock-boundary > [data-dock-resize="x"]').boundingBox();
    const x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
    await drag(page,x,y,x+28,y);
    assert.ok((await panel.boundingBox()).width>width+2);
  }
  const baseline=await code.inputValue();
  const targetWidth=image.getByRole('spinbutton',{name:'目标宽',exact:true});
  await targetWidth.fill('53');
  await targetWidth.press('Tab');
  await image.locator('.mcmp-heading span').last().filter({hasText:/^53\s*×/}).waitFor();
  assert.equal(await code.inputValue(),baseline);
  await code.fill('{');
  await dialog.locator('#resource-text-status.is-error').waitFor();
  assert.equal(await visual.locator('#rce-gui-w').isDisabled(),true);
  assert.equal(await code.inputValue(),'{');
  await code.fill(baseline);
  const guide=image.locator('.mcmp-guide-left');
  await guide.scrollIntoViewIfNeeded();
  const guideBox=await guide.boundingBox(),sourceBox=await image.locator('.mcmp-source canvas').boundingBox();
  const guideX=guideBox.x+guideBox.width/2,guideY=guideBox.y+guideBox.height/4;
  await drag(page,guideX,guideY,sourceBox.x+5*sourceBox.width/19,guideY);
  assert.equal((await readDraft()).gui.scaling.border.left,5);
  await page.screenshot({path:path.join(shots,'03-sprite-inspector.png')});
  await dialog.locator('#resource-text-save').click();
  await dialog.locator('#resource-text-status.is-ok').waitFor();
  assert.equal(JSON.parse(await fs.readFile(path.join(variant,`${guiKey}.mcmeta`),'utf8')).gui.scaling.border.left,5);
  await close();

  await assert.rejects(fs.access(path.join(variant,`${newKey}.mcmeta`)),{code:'ENOENT'});
  await openImage(newKey,'新建 .mcmeta');
  assert.deepEqual(await readDraft(),{});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(variant,`${newKey}.mcmeta`),'utf8')),{});
  await close();

  await (await resource(`${templateKey}.mcmeta`)).dblclick();
  await dialog.waitFor();
  await waitForSource(16,16);
  const automatic=await sourceInfo.innerText(),templateDraft=await code.inputValue();
  await dialog.locator('#rce-reference-file').setInputFiles(reference);
  await waitForSource(32,16);
  assert.equal(await code.inputValue(),templateDraft);
  await image.getByRole('button',{name:'恢复自动来源',exact:true}).click();
  await waitForSource(16,16);
  assert.equal(await sourceInfo.innerText(),automatic);
  await close();

  await openImage(animationKey,'打开 .mcmeta');
  await waitForSource(16,48);
  const timeline=dialog.locator('.rce-timeline');
  const source=timeline.getByRole('spinbutton',{name:'来源索引',exact:true});
  const duration=timeline.getByRole('spinbutton',{name:'本帧时长（刻）',exact:true});
  const frame=position=>timeline.locator(`[data-frame="${position}"]`);
  const beforePlayback=await code.inputValue();
  const implicit=json({animation:{width:8,height:16,frametime:2}});
  await code.fill(implicit);
  await frame(5).click();
  assert.equal(await source.inputValue(),'5');
  assert.equal(await code.inputValue(),implicit);
  await code.fill(beforePlayback);await frame(0).click();
  await timeline.getByRole('button',{name:'播放',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.rce-timeline-frame[aria-pressed="true"]')?.getAttribute('data-frame')!=='0');
  await timeline.getByRole('button',{name:'暂停',exact:true}).click();
  assert.equal(await code.inputValue(),beforePlayback);
  await frame(1).click();
  assert.equal(await frame(1).getAttribute('aria-pressed'),'true');
  assert.equal(await source.inputValue(),'0');
  await source.fill('1');
  await source.press('Tab');
  await duration.fill('7');
  await duration.press('Tab');
  assert.deepEqual((await readDraft()).animation,{frametime:3,frames:[2,{index:1,time:7},1]});
  await timeline.getByRole('button',{name:'插入帧',exact:true}).click();
  assert.equal(await frame(2).getAttribute('aria-pressed'),'true');
  assert.deepEqual((await readDraft()).animation.frames,[2,{index:1,time:7},2,1]);
  await timeline.getByRole('button',{name:'移除帧',exact:true}).click();
  const animationDraft=await readDraft();
  assert.deepEqual(animationDraft.animation.frames,[2,{index:1,time:7},1]);
  animationDraft.animation.frames[0]={index:0,time:4};
  await code.fill(json(animationDraft));
  await frame(0).click();
  assert.equal(await source.inputValue(),'0');
  assert.equal(await duration.inputValue(),'4');
  await timeline.getByRole('button',{name:'复制帧',exact:true}).click();
  await frame(1).dragTo(frame(3));
  assert.deepEqual((await readDraft()).animation.frames,[...animationDraft.animation.frames,animationDraft.animation.frames[0]]);
  await frame(3).click();
  await timeline.getByRole('button',{name:'移除帧',exact:true}).click();
  await frame(0).click();
  await page.screenshot({path:path.join(shots,'04-animation-timeline.png')});
  await dialog.locator('#resource-text-save').click();
  await dialog.locator('#resource-text-status.is-ok').waitFor();
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(variant,`${animationKey}.mcmeta`),'utf8')),animationDraft);
  await close();
}

async function checkZoomCompare(page,shots){
  await page.locator('#inspect-zoom').click();
  const dialog=page.locator('#compare-dialog[open]');
  await dialog.waitFor();
  const dimensions=selector=>page.locator(selector).evaluate(image=>{
    const {width,height}=image.getBoundingClientRect();
    return [width,height];
  });
  for(const scale of [1,16]){
    await dialog.locator('[data-for="cmp-zoom"] .c-select-trigger').click();
    await dialog.getByRole('option',{name:`${scale}×`,exact:true}).click();
    assert.deepEqual(await dimensions('#cmp-cur-image'),[18*scale,4*scale]);
    assert.deepEqual(await dimensions('#cmp-ref-image'),[9*scale,3*scale]);
  }
  await page.screenshot({path:path.join(shots,'05-zoom-compare.png')});
  for(const mode of ['overlay','split']){
    await page.locator(`#cmp-mode-${mode}`).click();
    assert.deepEqual(await dimensions('#cmp-mix-cur-image'),[288,64]);
    assert.deepEqual(await dimensions('#cmp-mix-ref-image'),[144,48]);
    const origins=await page.locator('#cmp-mix-scene img').evaluateAll(images=>images.map(image=>{
      const {x,y}=image.getBoundingClientRect();return [x,y];
    }));
    assert.deepEqual(origins[0],origins[1]);
  }
  await page.locator('#cmp-close').click();
}

async function pageSpacing(page,pack){
  const assertControls=async(selector,container)=>{
    const layout=await page.locator(selector).evaluateAll((controls,container)=>{
      const frame=document.querySelector(container).getBoundingClientRect();
      return controls.filter(control=>control.getClientRects().length).map(control=>{
        const box=control.getBoundingClientRect();
        return {height:box.height,inside:box.left>=frame.left&&box.right<=frame.right&&
          box.top>=frame.top&&box.bottom<=frame.bottom&&box.right<=innerWidth&&box.bottom<=innerHeight};
      });
    },container);
    assert.ok(layout.length>0&&layout.every(({height,inside})=>inside&&height>=30&&height<=32),`${selector}: ${JSON.stringify(layout)}`);
  };
  for(const viewport of [{width:1240,height:860},{width:640,height:560}]){
    await page.setViewportSize(viewport);
    for(const [mode,view] of [['mode-mc-lang','mc-lang-view'],['mode-pack-info','pack-info-view'],['mode-tools','tools-view'],['mode-format-code','format-code-view']]){
      await page.locator(`#${mode}`).click();
      const selector=`#${view} .mclang-header`;
      const header=page.locator(selector);
      await header.waitFor();
      assert.deepEqual(await header.evaluate(node=>{
        const shell=getComputedStyle(node.parentElement),head=getComputedStyle(node);
        const icon=node.querySelector('.mclang-hero-ico').getBoundingClientRect();
        return [shell.paddingTop,shell.paddingLeft,head.paddingTop,head.paddingLeft,icon.width,icon.height,getComputedStyle(node.querySelector('h2')).fontSize];
      }),['14px','16px','10px','14px',34,34,'15px']);
      await assertControls(`${selector} .mclang-top-actions button,${selector} input[type=text]`,selector);
    }
    await page.locator('#mode-manage').click();
    await assertControls('.workspace-toolbar button,.workspace-toolbar .c-select-trigger','.workspace-toolbar');
    const filters='#resource-browser-dock [data-dock-panel="pack"] .rb-controls';
    await assertControls(`${filters} .rb-search,${filters} .c-select-trigger,${filters} .rb-count`,filters);
  }
  await pack.locator(`[data-resource-key="${fuelKey}"]`).dblclick();
  const stage=page.locator('#wb-stage');
  await stage.waitFor();
  for(const viewport of [{width:640,height:560},{width:1240,height:860}]){
    await page.setViewportSize(viewport);
    const available=await stage.evaluate(node=>{
      const box=node.getBoundingClientRect(),parent=node.parentElement.getBoundingClientRect();
      const css=getComputedStyle(node),rail=document.querySelector('#ed-tools');
      return {width:box.width,parentWidth:parent.width,height:box.height,padding:css.padding,
        slots:rail.querySelectorAll('[data-slot]').length,toolSize:rail.querySelector('[data-tool]').getBoundingClientRect().height};
    });
    assert.equal(available.width,available.parentWidth);
    assert.equal(available.padding,'0px');
    assert.ok(available.width>=viewport.width*.28&&available.height>=viewport.height*.22,JSON.stringify(available));
    assert.equal(available.slots,12);
    assert.equal(available.toolSize,28);
  }
}

async function main(){
  assert.equal(process.env.WORKBENCH_SILENT_TEST,'1');
  const temp=path.resolve(os.tmpdir()),fixture=await fs.mkdtemp(path.join(temp,'rpm-layout-'));
  const shots=path.join(temp,'rpm-layout-shots');
  let app;
  try{
    const {root,profile,variant,reference}=await seed(fixture);
    await fs.mkdir(shots,{recursive:true});
    await fs.mkdir(verifyShots,{recursive:true});
    await write(path.join(variant,'assets/layout_fixture/lang/zh_cn.json'),json({'fixture.translation':'工作台样式核验','fixture.secondary':'资源包自定义翻译'}));
    app=await launchWorkbench(profile,root);
    const page=await app.firstWindow();
    await app.evaluate(({net})=>{net.fetch=async()=>{throw new Error('layout fixture is offline');};});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.setViewportSize({width:1240,height:860});
    await page.locator('#mode-manage').waitFor({state:'visible'});
    await settings(page,shots);
    await translations(page,shots,variant);
    await spriteInspector(page,shots,variant,reference);
    await page.locator('#mode-manage').click();
    const pack=page.locator('#resource-browser-dock [data-dock-panel="pack"]');
    await pack.locator('.rb-search').fill(fuelKey);
    await pack.locator(`[data-resource-key="${fuelKey}"]`).click();
    await page.waitForFunction(()=>document.querySelector('#inspect-img').naturalWidth===18&&document.querySelector('#inspect-ref').naturalWidth===9);
    await checkZoomCompare(page,shots);
    await pageSpacing(page,pack);
    assert.deepEqual(errors,[]);
    console.log('通过：设置尺寸、翻译分页、贴图元数据、动画时间线与宽窄窗口排版');
  }finally{
    try{if(app)await app.close();}finally{
      const resolved=await fs.realpath(fixture);
      assert.equal(path.dirname(resolved).toLowerCase(),(await fs.realpath(temp)).toLowerCase());
      await fs.rm(resolved,{recursive:true,force:true});
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
