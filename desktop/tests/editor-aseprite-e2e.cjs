const {launchWorkbench,shots:verifyShots}=require('./electron-e2e.cjs');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');

async function main(){
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-m3-'));
  const shots=path.join(os.tmpdir(),'rpm-aseprite-verify');
  const errors=[];
  let app;
  try{
    await fs.mkdir(shots,{recursive:true});
    await fs.mkdir(verifyShots,{recursive:true});
    await fs.writeFile(path.join(fixture,'locale-pref.json'),'{"code":"zh-CN"}');
    app=await launchWorkbench(fixture);
    const page=await app.firstWindow();page.setDefaultTimeout(5000);
    page.on('pageerror',error=>errors.push(error.message));page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
    await page.setViewportSize({width:1440,height:950});
    await page.waitForFunction(()=>Boolean(window.pixelEditor));
    const pack=path.join(fixture,'pack-project');await fs.mkdir(pack);
    const core=require('../project.cjs');await core.create({name:'测试包',root:pack,version:'1.21.3',description:'实机测试'});
    const {encodePng}=require('../tools/codec.cjs');
    await core.saveTexture(pack,'assets/minecraft/textures/block/stone.png',encodePng(16,16,new Uint8Array(16*16*4)));
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},pack);
    await page.click('#open');await page.click('#open-folder');
    const resources=page.locator('#resource-browser-dock [data-dock-panel="pack"]');
    await resources.locator('.rb-search').fill('assets/minecraft/textures/block/stone.png');
    await resources.locator('[data-resource-key="assets/minecraft/textures/block/stone.png"]').dblclick();
    const click=id=>page.locator(`#${id}`).click();
    const tool=async name=>{
      const button=page.locator(`#ed-tools [data-tool="${name}"]`);
      if(await button.count())return button.click();
      const slots={select:0,selectEllipse:0,lasso:0,polygonLasso:0,wand:0,pencil:4,spray:4,fill:6,gradient:6,line:7,curve:7,rect:8,rectFilled:8,ellipse:8,ellipseFilled:8,contour:9,polygonFill:9,blur:10,smudge:10,jumble:10};
      await page.locator(`#ed-tools [data-slot="${slots[name]}"] [aria-expanded]`).click();
      await page.locator(`.ed-tool-drawer [data-tool="${name}"]`).click();
    };
    const set=(id,value)=>page.locator(`#${id}`).evaluate((control,next)=>{control.value=next;control.dispatchEvent(new Event('input',{bubbles:true}));control.dispatchEvent(new Event('change',{bubbles:true}));},value);
    const drag=async(x,y,endX=x,endY=y)=>{
      await page.locator('#ed-canvas').scrollIntoViewIfNeeded();
      const box=await page.locator('#ed-canvas').boundingBox();assert(box);
      const point=(col,row)=>[box.x+(col+.5)*box.width/16,box.y+(row+.5)*box.height/16];
      await page.mouse.move(...point(x,y));await page.mouse.down();await page.mouse.move(...point(endX,endY),{steps:4});await page.mouse.up();
    };
    const canvasImage=()=>page.locator('#ed-canvas').evaluate(canvas=>canvas.toDataURL());
    const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const image=async()=>{await page.mouse.move(1,1);await settle();return canvasImage();};
    for(const name of ['line','rect','ellipse','wand','lasso','move'])await tool(name);
    await set('ed-brush-size','2');await set('ed-brush-shape','circle');await set('ed-shade','1');await set('ed-shade','0');
    for(const id of ['ed-perfect','ed-alpha-lock']){await page.check(`#${id}`);await page.uncheck(`#${id}`);}
    await tool('line');const blank=await image();await drag(3,3,9,7);assert.notEqual(await image(),blank);
    await click('ed-undo');assert.equal(await image(),blank);await click('ed-redo');
    const drawn=await image();assert.notEqual(drawn,blank,'重做必须恢复绘制');
    await click('theme');await page.locator('#theme-menu button:has-text("深色")').click();
    await page.locator('#draw-dock [data-dock-add^="doc-"]').click();await page.locator('#new-texture-dialog[open]').waitFor();
    const layout=await page.locator('#new-texture-dialog').evaluate(dialog=>({
      padding:parseFloat(getComputedStyle(dialog.querySelector('#new-texture-dialog .dialog-body')).paddingLeft),
      fields:['nt-ns','nt-dir','nt-name'].map(id=>{const {left,right}=document.getElementById(id).getBoundingClientRect();return [left,right];})
    }));
    assert.ok(layout.padding>0);assert.ok(layout.fields.every(([left,right])=>Math.abs(left-layout.fields[0][0])<1&&Math.abs(right-layout.fields[0][1])<1));
    await page.screenshot({path:path.join(shots,'03-new-texture-modal-dark.png')});await click('nt-cancel');
    await page.waitForFunction(()=>document.querySelectorAll('#ed-tools [data-tool] svg, #ed-flip-x svg, #ed-flip-y svg').length===14);
    assert.deepEqual(await page.locator('#ed-tools [data-tool]').evaluateAll(items=>items.map(item=>item.dataset.tool)),['select','eyedropper','zoom','move','pencil','eraser','fill','line','rect','contour','blur','hand']);
    assert.equal(await page.locator('#app-version').innerText(),`· ${require('../package.json').version}`);
    await page.screenshot({path:path.join(shots,'06-icons-topbar-v030.png')});
    await tool('pencil');await click('ed-preview-toggle');
    const mirror=enabled=>page.locator('#ed-mir-x').evaluate((input,value)=>{input.checked=value;input.dispatchEvent(new Event('change',{bubbles:true}));},enabled);
    await mirror(true);
    const preview=()=>page.locator('#ed-preview-canvas').evaluate(canvas=>canvas.toDataURL());
    const original=await preview(),beforeHover=await image();
    await set('ed-brush-size','3');await page.locator('#ed-canvas').hover({position:{x:42,y:24}});
    await settle();
    assert.ok(await canvasImage()!==beforeHover,'悬停必须改变画布覆盖层');assert.equal(await preview(),original);
    await page.keyboard.down('Shift');await page.screenshot({path:path.join(shots,'04-drawing-preview.png')});await page.keyboard.up('Shift');
    assert.equal(await preview(),original);await image();assert.ok(await canvasImage()===beforeHover,'离开后应恢复无覆盖层画布');
    await drag(12,2);assert.ok(await preview()!==original,'落笔后单帧浮窗必须更新');
    await click('ed-undo');assert.equal(await preview(),original,'撤销后浮窗必须恢复');
    await click('ed-preview-close');await mirror(false);await set('ed-brush-size','2');
    const snapshot=await image();
    console.log('通过：深色新建弹窗对齐、单帧悬停预览不写入底图');
    await tool('select');assert.equal(await page.locator('[data-tool="select"]').getAttribute('aria-pressed'),'true');
    await drag(1,1,11,10);assert.deepEqual(errors,[]);
    assert.match(await page.locator('#ed-status').innerText(),/选区 11×10/);
    await set('ed-rotate','90');await click('ed-transform-ok');
    assert.notEqual(await image(),snapshot,'浮层提交必须改变像素');await click('ed-undo');assert.equal(await image(),snapshot,'浮层撤销必须保留绘制');
    console.log('通过：M1 工具、笔刷、绘制及浮层撤销');
    const openFilter=async kind=>{await page.locator('#ed-filter-panel').evaluate(panel=>{panel.open=true;document.getElementById('ed-filter-selection').checked=false;});await set('ed-filter-kind',kind);};
    const beforeOutline=await image();await openFilter('outline');const outlinePreview=await image();
    assert.notEqual(outlinePreview,beforeOutline,'描边预览必须改变画布');await click('ed-filter-apply');
    assert.equal(await image(),outlinePreview,'应用后必须保留描边');await click('ed-undo');assert.equal(await image(),beforeOutline);
    await page.keyboard.press('Control+u');assert.equal(await page.locator('#ed-filter-panel').evaluate(panel=>panel.open),true);
    await set('ed-filter-hue','45');await click('ed-filter-cancel');
    await openFilter('dither');await set('ed-filter-matrix','8');await click('ed-filter-apply');await click('ed-undo');
    await openFilter('trim');await click('ed-filter-apply');assert.match(await page.locator('#ed-status').innerText(),/裁|×/);await click('ed-undo');
    console.log('通过：M2 描边、颜色、抖动、修剪');
    await click('ed-layer-group');await click('ed-layer-add');await set('ed-layer-blend','multiply');
    await click('ed-layer-lock');await tool('pencil');await drag(4,4);assert.match(await page.locator('#ed-status').innerText(),/锁定/);await click('ed-layer-lock');
    await click('ed-layer-reference');await click('ed-layer-reference');await drag(4,4);
    await click('ed-anim-add');await click('ed-anim-del');await click('ed-anim-link-copy');
    assert.equal(await page.locator('[data-cel="linked"]').count(),4);
    const selected=()=>page.locator('#ed-frames tbody button[aria-pressed=true]');
    const frame=async index=>selected().evaluate((button,position)=>button.closest('tr').cells[position].querySelector('button').click(),index);
    await set('ed-anim-ms','75');assert.equal(await page.inputValue('#ed-anim-ft'),'2');
    await drag(12,12);const linked=await image();await frame(1);assert.equal(await image(),linked);
    await frame(2);await click('ed-anim-unlink');await drag(13,13);await frame(1);assert.equal(await image(),linked);await click('ed-undo');assert.equal(await image(),linked);
    await page.locator('.ed-tag-tools summary').click();await set('ed-tag-name','测试标签');await set('ed-tag-end','2');await set('ed-tag-direction','pingpong');await click('ed-tag-add');
    await page.locator('.ed-tag-tools summary').click();await click('ed-anim-onion');await click('ed-preview-toggle');await click('ed-anim-play');
    assert.equal(await page.locator('#ed-preview-canvas').isVisible(),true);
    await page.screenshot({path:path.join(shots,'01-workbench-timeline.png')});
    await click('ed-anim-play');await click('ed-preview-close');await openFilter('outline');
    await page.screenshot({path:path.join(shots,'02-filters-layers.png')});
    await app.evaluate(({dialog})=>{dialog.showSaveDialog=async()=>({canceled:true});dialog.showOpenDialog=async()=>({canceled:true});});
    await page.locator('.ed-format summary').click();
    for(const id of ['ed-ase-import','ed-ase-export','ed-sheet-import','ed-sheet-export']){await click(id);await page.waitForFunction(key=>!document.getElementById(key).disabled,id);}
    assert.deepEqual(errors,[]);
    await page.keyboard.press('Escape');await page.keyboard.press('Control+k');
    await page.locator('[data-binding="tool.pencil"]').click();await page.keyboard.press('t');await click('ed-keybindings-save');
    await page.getByText('已保存并生效。',{exact:true}).waitFor();
    const config=await app.evaluate(({app})=>app.getPath('userData'));
    assert.equal(JSON.parse(await fs.readFile(path.join(config,'keybindings.json'),'utf8'))['tool.pencil'],'T');
    await page.screenshot({path:path.join(shots,'05-keybindings-modal.png')});await click('ed-keybindings-close');
    await tool('eraser');await page.keyboard.press('t');assert.equal(await page.locator('[data-tool="pencil"]').getAttribute('aria-pressed'),'true');
    await click('ed-keybindings-btn');await click('ed-keybindings-reset');await page.getByText('已恢复默认。',{exact:true}).waitFor();await click('ed-keybindings-close');
    const size=Number(await page.inputValue('#ed-brush-size'));await page.keyboard.press(']');assert.equal(Number(await page.inputValue('#ed-brush-size')),size+1);await page.keyboard.press('[');
    await page.locator('#ed-canvas').evaluate(canvas=>canvas.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,deltaY:-100})));assert.equal(Number(await page.inputValue('#ed-brush-size')),size+1);
    await page.evaluate(()=>window.pixelEditor.open({key:'bench.png',srcUrl:null,refUrl:null,initWidth:256,initHeight:256,onSave:async()=>{}}));
    for(let index=1;index<=6;index++){await page.keyboard.press(String(index));assert.equal(await page.inputValue('#ed-zoom-input'),`${100*2**(index-1)}%`);}
    await page.keyboard.press('Control+0');assert.notEqual(await page.inputValue('#ed-zoom-input'),'3200%');
    for(const zoom of [3200,6400]){
      const reading=await page.evaluate(async zoom=>{
        const input=document.querySelector('#ed-zoom-input'),canvas=document.querySelector('#ed-canvas');
        input.value=`${zoom}%`;const start=performance.now();input.dispatchEvent(new Event('change'));const renderMs=performance.now()-start;
        await new Promise(requestAnimationFrame);const rect=canvas.getBoundingClientRect();let total=0;
        for(let index=0;index<30;index++){
          const tick=performance.now();canvas.dispatchEvent(new PointerEvent('pointermove',{clientX:rect.left+10+(index%5)*67,clientY:rect.top+10+Math.floor(index/5)*65}));
          await new Promise(requestAnimationFrame);total+=performance.now()-tick;
        }
        return {zoom,width:canvas.width,height:canvas.height,renderMs,hoverMeanMs:total/30};
      },zoom);
      assert.ok(reading.width>1&&reading.height>1&&reading.width<=4096&&reading.height<=4096);console.log('256×256',reading);
    }
    const pixels=new Uint8Array(16*16*4);
    for(let row=3;row<13;row++)for(let col=2;col<14;col++){
      if(row>6&&row<10&&(col<6||col>9))continue;
      pixels.set([139+row*4,105+col*5,51+row*7,255],(row*16+col)*4);
    }
    const sample='data:image/png;base64,'+encodePng(16,16,pixels).toString('base64');
    await page.evaluate(srcUrl=>window.pixelEditor.open({key:'anvil.png',srcUrl,refUrl:null,onSave:async()=>{}}),sample);
    const drawDock=page.locator('#draw-dock');
    const docTab=name=>drawDock.getByRole('tab',{name:new RegExp(`^${name}\\.png`)});
    const stone=docTab('stone'),anvil=docTab('anvil');
    const group=drawDock.locator('.wb-dock-group').filter({has:stone});
    const body=group.locator('.wb-dock-body');
    const header=await anvil.boundingBox(),target=await body.boundingBox();
    assert.ok(header&&target);
    await page.mouse.move(header.x+header.width/2,header.y+header.height/2);
    await page.mouse.down();
    await page.mouse.move(target.x+target.width*.9,target.y+target.height*.5,{steps:12});
    await page.mouse.move(target.x+target.width*.91,target.y+target.height*.5);
    await page.mouse.up();
    const visible=drawDock.locator('[data-editor-viewport]:visible');
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-editor-viewport]')).filter(node=>node.getClientRects().length).length===2);
    const stoneId=await stone.getAttribute('data-dock-tab'),anvilId=await anvil.getAttribute('data-dock-tab');
    const surface=id=>drawDock.locator(`[data-dock-panel="${id}"] [data-viewport-control="ed-canvas"]`);
    const stoneSurface=surface(stoneId),anvilSurface=surface(anvilId);
    await stone.click();await page.keyboard.press('4');
    await anvil.click();await page.keyboard.press('4');
    assert.equal(await visible.count(),2);
    const left=await stoneSurface.boundingBox(),right=await anvilSurface.boundingBox();
    assert.ok(left&&right&&left.x<right.x);
    assert.equal(await page.locator('.ed-tool-options .c-select').count(),2);
    assert.equal(await page.locator('#ed-perfect').evaluate(input=>getComputedStyle(input).appearance),'none');
    assert.match(await page.locator('#ed-layer-opacity').evaluate(input=>input.style.getPropertyValue('--range-progress')),/%$/);
    await page.screenshot({path:path.join(verifyShots,'04-editor-split-unified.png')});
    const canvasData=locator=>locator.evaluate(canvas=>canvas.toDataURL());
    await page.mouse.move(1,1);await settle();
    const anvilBefore=await canvasData(anvilSurface),stoneBefore=await canvasData(stoneSurface);
    await page.keyboard.press('b');
    await stoneSurface.click({position:{x:12,y:12}});
    await page.mouse.move(1,1);await settle();
    assert.equal(await page.evaluate(()=>window.pixelEditor.activeKey()),'assets/minecraft/textures/block/stone.png');
    assert.notEqual(await canvasData(stoneSurface),stoneBefore);
    assert.equal(await canvasData(anvilSurface),anvilBefore);
    assert.equal(await stone.getAttribute('data-dock-dirty'),'true');
    await drawDock.locator(`[data-dock-close="${stoneId}"]`).click();
    await page.locator('#unsaved-dialog[open]').waitFor();await click('unsaved-cancel');
    assert.equal(await stone.getAttribute('data-dock-dirty'),'true');
    await anvil.click();
    await page.keyboard.press('h');assert.equal(await page.locator('[data-tool="hand"]').getAttribute('aria-pressed'),'true');
    await page.keyboard.press('z');assert.equal(await page.locator('[data-tool="zoom"]').getAttribute('aria-pressed'),'true');
    await anvilSurface.click({position:{x:60,y:52}});assert.equal(await page.inputValue('#ed-zoom-input'),'1000%');
    await anvilSurface.click({button:'right',position:{x:60,y:52}});assert.equal(await page.inputValue('#ed-zoom-input'),'800%');
    await page.keyboard.press('b');
    const position=await anvilSurface.boundingBox();
    assert.ok(position);
    const cursor=drawDock.locator(`[data-dock-panel="${anvilId}"] .ed-viewport-cursor`);
    await page.mouse.move(position.x+55,position.y+32);
    await cursor.waitFor();
    const cursorBefore=await cursor.evaluate(node=>node.style.transform);
    await page.mouse.move(position.x+56,position.y+32);await settle();
    assert.notEqual(await cursor.evaluate(node=>node.style.transform),cursorBefore);
    await page.keyboard.down('Alt');await settle();
    assert.equal(await cursor.locator('svg').evaluate(svg=>svg.outerHTML),await page.locator('[data-tool="eyedropper"] svg').evaluate(svg=>svg.outerHTML));
    await page.mouse.down();await page.mouse.move(position.x+64,position.y+32,{steps:3});await page.mouse.up();
    await page.keyboard.up('Alt');await page.mouse.move(1,1);await settle();
    assert.match(await page.inputValue('#ed-hex'),/^#[a-f0-9]{6}$/i);
    assert.equal(await canvasData(anvilSurface),anvilBefore);
    await anvilSurface.evaluate(canvas=>{
      const context=canvas.getContext('2d'),stroke=context.stroke.bind(context),line=context.lineTo.bind(context),begin=context.beginPath.bind(context);
      let lines=0,maximum=0;
      context.beginPath=()=>{lines=0;begin();};
      context.lineTo=(...args)=>{lines++;line(...args);};
      context.stroke=(...args)=>{if(context.getLineDash().length)maximum=Math.max(maximum,lines);stroke(...args);};
      canvas.dataset.readContour='0';
      Object.defineProperty(canvas,'contourLines',{get:()=>maximum});
    });
    await page.keyboard.press('q');
    const corner=await anvilSurface.boundingBox();
    await page.mouse.move(corner.x+24,corner.y+24);await page.mouse.down();
    await page.mouse.move(corner.x+108,corner.y+32,{steps:12});await page.mouse.move(corner.x+47,corner.y+106,{steps:12});
    await page.mouse.move(corner.x+24,corner.y+24,{steps:12});await page.mouse.up();await settle();
    assert.ok(await anvilSurface.evaluate(canvas=>canvas.contourLines)>4);
    await page.keyboard.press('e');
    await anvilSurface.hover({position:{x:50,y:46}});await settle();
    await cursor.waitFor();
    await page.screenshot({path:path.join(verifyShots,'05-editor-lasso-preview-cursor.png')});
    await page.keyboard.press('Control+d');await page.mouse.move(1,1);await settle();
    assert.doesNotMatch(await page.locator('#ed-status').innerText(),/选区/);
    assert.deepEqual(errors,[]);
    console.log('通过：M3 图层、Cel、逐帧时长、标签、洋葱皮、播放与格式入口；控制台错误和未捕获异常均为 0');
    console.log(path.join(shots,'01-workbench-timeline.png'),path.join(shots,'02-filters-layers.png'));
  }finally{
    try{if(app)await app.close();}finally{assert.equal(path.dirname(fixture),path.resolve(os.tmpdir()));await fs.rm(fixture,{recursive:true,force:true,maxRetries:3});}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
