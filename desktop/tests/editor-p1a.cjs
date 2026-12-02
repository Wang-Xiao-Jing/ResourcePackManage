const {_electron}=require('playwright-core');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const core=require('../project.cjs');
const Zip=require('adm-zip');

const PNG_RED=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFElEQVR42mP8z8AARAwMjDAGACcBAv8R6q8AAAAASUVORK5CYII=','base64');

async function main(){
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'工作台P1A验证-'));
  const dataDir=path.join(fixture,'data');
  const packRoot=path.join(fixture,'测试包');
  const shots=path.join(os.tmpdir(),'rpm-aseprite-verify');
  const errors=[];
  let app;
  try{
    await fs.mkdir(packRoot,{recursive:true});
    await fs.mkdir(shots,{recursive:true});
    await core.create({name:'测试包',root:packRoot,version:'1.21.3',description:'P1A测试'});
    await core.saveTexture(packRoot,'assets/minecraft/textures/block/stone.png',PNG_RED);
    const tplZip=new Zip();
    tplZip.addFile('assets/minecraft/textures/block/stone.png',PNG_RED);
    tplZip.addFile('assets/minecraft/textures/block/dirt.png',PNG_RED);
    const tplPath=path.join(fixture,'tpl.jar');
    tplZip.writeZip(tplPath);
    await core.template(packRoot,tplPath);

    const exe=path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe');
    app=await _electron.launch({executablePath:exe,args:['--silent-test','--skip-close-guard','--user-data-dir='+dataDir]});
    const page=await app.firstWindow();
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
    await page.setViewportSize({width:1180,height:760});
    await page.locator('#landing:visible').waitFor();
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},packRoot);
    await page.click('#open');await page.click('#open-folder');
    await page.locator('#library:visible').waitFor();
    // Verify present thumbnail loads immediately (not stuck hidden/empty)
    await page.waitForFunction(()=>{
      const img=document.querySelector('#textures .tile .thumb img');
      return img&&img.complete&&img.naturalWidth>0&&!img.classList.contains('loading');
    });

    await page.locator('#textures .tile').first().dblclick();
    await page.locator('#draw-workbench:visible').waitFor();
    await page.locator('#wb-canvas-wrap:visible').waitFor();

    const box=await page.locator('#ed-canvas').boundingBox();
    assert(box&&box.width>0);
    await page.mouse.click(box.x+box.width*0.25,box.y+box.height*0.25);
    const recolorDetails=page.locator('details:has(#ed-recolor-pick)');
    if(await recolorDetails.count() && !(await recolorDetails.evaluate(el=>el.open))){
      await recolorDetails.locator('summary').click();
    }
    await page.click('#ed-recolor-pick');
    await page.fill('#ed-recolor-dst','#22c55e');
    const countText=await page.innerText('#ed-recolor-count');
    assert.match(countText,/影响 [1-9]\d* 像素/);
    await page.click('#ed-recolor-apply');

    const levelsDetails=page.locator('details:has(#ed-levels-apply)');
    if(await levelsDetails.count() && !(await levelsDetails.evaluate(el=>el.open))){
      await levelsDetails.locator('summary').click();
    }
    await page.locator('#ed-lv-gamma').evaluate(el=>{el.value='1.6';el.dispatchEvent(new Event('input'));});
    await page.click('#ed-levels-apply');
    assert.equal(await page.locator('#ed-undo').isDisabled(),false);
    await page.click('#ed-undo');

    await page.screenshot({path:path.join(shots,'像素编辑器-浅色.png')});
    await page.click('#ed-save');
    await page.waitForFunction(()=>!document.getElementById('ed-status')?.textContent?.includes('未保存'));
    await page.click('#ed-close');
    await page.locator('#manage-view:visible').waitFor();

    await page.click('#theme');await page.click('#theme-menu button:has-text("深色")');
    await page.locator('#textures .tile').first().click();
    await page.screenshot({path:path.join(shots,'工作区-深色.png')});
    await page.click('#inspect-zoom');
    await page.locator('#compare-dialog[open]').waitFor();
    await page.screenshot({path:path.join(shots,'放大对比-深色.png')});
    await page.click('#cmp-mode-split');
    await page.click('#cmp-close');
    await page.click('#inspect-pixel');
    await page.locator('#draw-workbench:visible').waitFor();
    // Test layer add & middle-mouse pan doesn't draw
    await page.click('#ed-layer-add');
    assert.equal(await page.locator('#ed-layers .layer-item').count(),2);
    const imgBefore=await page.locator('#ed-canvas').evaluate(c=>c.toDataURL());
    const cbox=await page.locator('#ed-canvas').boundingBox();
    await page.mouse.move(cbox.x+cbox.width/2,cbox.y+cbox.height/2);
    await page.mouse.down({button:'middle'});
    await page.mouse.move(cbox.x+cbox.width/2+24,cbox.y+cbox.height/2+12);
    await page.mouse.up({button:'middle'});
    const imgAfter=await page.locator('#ed-canvas').evaluate(c=>c.toDataURL());
    assert.equal(imgAfter,imgBefore);
    await page.click('#ed-fit');
    await page.evaluate(()=>{
      const side=document.querySelector('#draw-workbench .wb-right');
      if(side)side.scrollTop=0;
      for(const d of document.querySelectorAll('#draw-workbench .wb-right details'))d.open=false;
    });
    await page.waitForTimeout(100);
    await page.screenshot({path:path.join(shots,'像素编辑器-深色.png')});
    await page.click('#ed-layer-del');
    await page.click('#ed-close');
    await page.locator('#unsaved-dialog[open]').waitFor();
    await page.click('#unsaved-cancel');
    await page.locator('#draw-workbench:visible').waitFor();
    await page.click('#ed-close');
    await page.locator('#unsaved-dialog[open]').waitFor();
    await page.click('#unsaved-discard');
    await page.locator('#manage-view:visible').waitFor();

    await page.click('#missing');
    await page.locator('#textures .tile').first().click();
    await page.click('#inspect-draft-blank');
    await page.locator('#draw-workbench:visible').waitFor();
    const box2=await page.locator('#ed-canvas').boundingBox();
    await page.mouse.click(box2.x+10,box2.y+10);
    await page.click('#ed-save');
    await page.waitForFunction(()=>!document.getElementById('ed-status')?.textContent?.includes('未保存'));
    await page.click('#ed-close');
    await page.locator('#manage-view:visible').waitFor();

    assert.equal(await page.locator('#textures .tile').count(),0);
    await page.click('#present');
    assert.equal(await page.locator('#textures .tile').count(),2);

    // Verify Tools view (Phase 1)
    await page.click('#mode-tools');
    await page.locator('#tools-view:visible').waitFor();
    await page.fill('#tr-prefix','test_');
    await page.click('#tool-preview-btn');
    await page.waitForFunction(()=>(document.querySelectorAll('#tool-preview-body tr').length>=1)&&!(document.getElementById('tool-exec-btn')?.disabled));
    await page.click('#mode-manage');
    await page.locator('#manage-view:visible').waitFor();
    assert.deepEqual(errors,[]);
    console.log('通过：像素绘制、精确换色、色阶与撤销、未绘制起稿保存消缺、深浅色截图，控制台错误和未捕获异常均为 0');
  }finally{
    if(app)await app.close();
    assert.equal(path.dirname(fixture),path.resolve(os.tmpdir()));
    await fs.rm(fixture,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
