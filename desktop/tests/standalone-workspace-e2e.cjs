const {launchWorkbench}=require('./electron-e2e.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const core=require('../project.cjs');
const {decodePng}=require('../tools/codec.cjs');

async function main(){
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-standalone-'));
  let app;
  try{
    const profile=path.join(fixture,'profile'),pack=path.join(fixture,'pack'),file=path.join(fixture,'Local sample.png');
    await fs.mkdir(profile);
    await core.create({root:pack,name:'Fixture',version:'1.21.3'});
    const language=path.join(pack,await core.resolveDir(pack,'resources'),'assets','fixture','lang');
    await fs.mkdir(language,{recursive:true});
    await fs.writeFile(path.join(language,'zh_cn.json'),JSON.stringify({'fixture.sample':'Plain'}));
    app=await launchWorkbench(profile);
    const page=await app.firstWindow(),click=id=>page.locator(`#${id}`).click();
    page.setDefaultTimeout(6000);
    await page.locator('#landing').waitFor();
    assert.equal(await page.locator('#mode-mc-lang').isHidden(),true);
    await click('mode-tools');
    assert.equal(await page.locator('#tool-target-dir').inputValue(),'');
    assert.equal(await page.locator('#tool-preview-btn').isDisabled(),true);
    await app.evaluate(({dialog},directory)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});},fixture);
    await click('tool-pick-dir');
    await page.waitForFunction(()=>!document.getElementById('tool-preview-btn').disabled);
    assert.equal(await page.locator('#tool-target-dir').inputValue(),fixture);
    await click('mode-draw');
    await click('wb-empty-new');
    assert.equal(await page.locator('#nt-dir').isHidden(),true);
    await page.locator('#nt-name').fill('Local sample');
    await click('nt-ok');
    await page.locator('#ed-canvas').waitFor();
    const key=await page.evaluate(()=>window.pixelEditor.activeKey());
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    await click('ed-save');
    await page.waitForFunction(()=>!window.pixelEditor.hasDirty());
    assert.equal(decodePng(await fs.readFile(file)).width,16);
    await click('home');
    await app.evaluate(({dialog},directory)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});},pack);
    await click('open');await click('open-folder');
    await page.locator('#mode-mc-lang').waitFor();
    await page.locator('#ed-canvas').waitFor();
    assert.equal(await page.evaluate(()=>window.pixelEditor.activeKey()),key);
    await click('mode-format-code');
    const formatted='§lBold §x§F§F§0§0§0§0Red';
    await page.locator('#format-input').fill(formatted);
    const standalonePreview=await page.locator('#format-preview').textContent();
    assert.equal(standalonePreview,'Bold Red');
    await click('mode-mc-lang');await page.locator('#mc-lang-view').waitFor();
    await page.locator('#mc-lang-namespace').selectOption('fixture');
    const row=page.locator('[data-lang-key="fixture.sample"]');
    await row.locator('textarea').fill(formatted);
    assert.equal(await row.locator('.mclang-inline-preview').textContent(),standalonePreview);
    await page.locator('#project-more summary').click();
    await click('close-project');
    await page.locator('#ed-canvas').waitFor();
    assert.equal(await page.locator('#mode-mc-lang').isHidden(),true);
    assert.equal(await page.evaluate(()=>window.pixelEditor.activeKey()),key);
  }finally{
    if(app)await app.close();
    await fs.rm(fixture,{recursive:true,force:true});
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
