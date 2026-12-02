const {_electron}=require('playwright-core');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const core=require('../project.cjs'),{encodePng}=require('../tools/codec.cjs');

async function main(){
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-en-ui-'));
  const root=path.join(fixture,'project'),profile=path.join(fixture,'profile'),shots=path.join(os.tmpdir(),'rpm-aseprite-verify');
  const key='assets/minecraft/textures/gui/widgets/sample.png',errors=[],leaks=[];
  let app;
  try{
    await fs.mkdir(shots,{recursive:true});await fs.mkdir(profile);
    await fs.writeFile(path.join(profile,'locale-pref.json'),JSON.stringify({code:'en-US'}));
    await core.create({root,name:'English Fixture',version:'1.21.3'});
    await core.saveTexture(root,key,encodePng(16,16,new Uint8Array(16*16*4)));
    app=await _electron.launch({executablePath:path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe'),args:['--silent-test','--skip-close-guard','--user-data-dir='+profile,root]});
    const page=await app.firstWindow();await page.setViewportSize({width:1440,height:950});
    page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
    const click=id=>page.locator('#'+id).click();
    const scan=async name=>{
      assert.equal(await page.locator('html').getAttribute('lang'),'en-US');
      const found=await page.evaluate(()=>{
        const values=[];
        const check=(node,value)=>{if(/\p{Script=Han}/u.test(value.replaceAll('简体中文','')))values.push(`${node.id||node.tagName}: ${value.trim()}`);};
        for(const node of document.querySelectorAll('body *')){
          if(!node.checkVisibility({visibilityProperty:true,opacityProperty:true}))continue;
          for(const attribute of ['aria-label','title','placeholder'])check(node,node.getAttribute(attribute)||'');
          for(const child of node.childNodes)if(child.nodeType===Node.TEXT_NODE)check(node,child.textContent||'');
        }
        return [...new Set(values)];
      });
      leaks.push(...found.map(value=>`${name}: ${value}`));console.log(`${name}: Han=${found.length}`);
    };
    const shot=name=>page.screenshot({path:path.join(shots,name)});
    const pack=page.locator('#resource-browser-dock [data-dock-panel="pack"]');
    const tile=pack.locator(`[data-resource-key="${key}"]`);
    await pack.locator('.rb-search').fill(key);
    await tile.waitFor();await click('home');await page.locator('#landing').waitFor();await scan('home');
    await click('settings');await page.locator('#locale-download summary').click();await page.locator('#locale-status').waitFor();assert.equal(await page.locator('#panel-close').textContent(),'Close');await scan('settings');await shot('15-en-settings.png');await click('panel-close');
    await page.locator('.entry-main').filter({hasText:'English Fixture'}).click();await tile.waitFor();await tile.click({button:'right'});await page.locator('#texture-menu').waitFor();await scan('resource manager and context menu');await shot('16-en-resource-manager.png');
    await page.keyboard.press('Escape');await tile.dblclick();
    const canvas=page.locator('#ed-canvas');await canvas.waitFor();
    const pixels=()=>canvas.evaluate(node=>node.toDataURL());
    const blank=await pixels();await canvas.click({position:{x:40,y:40}});await page.mouse.move(2,2);
    const painted=await pixels();assert.notEqual(painted,blank);
    assert.equal(await page.evaluate(()=>window.pixelEditor.hasDirty()),true);
    await click('wb-dock-tab-res');await scan('editor and resource picker');await shot('17-en-editor.png');
    await click('ed-keybindings-btn');await page.locator('#ed-keybindings-list button').first().waitFor();await scan('shortcuts');await click('ed-keybindings-close');
    await canvas.evaluate(node=>{window.testCanvas=node;});
    for(const locale of ['zh-CN','en-US']){
      await page.evaluate(code=>window.i18n.setLocale(code),locale);
      assert.equal(await page.locator('html').getAttribute('lang'),locale);
      assert.equal(await pixels(),painted);
      assert.equal(await canvas.evaluate(node=>window.testCanvas===node&&window.pixelEditor.hasDirty()),true);
    }
    await scan('editor after locale switch');
    console.log(`Han=${leaks.length}; errors=${errors.length}; canvas and unsaved pixels preserved`);
    assert.deepEqual({leaks,errors},{leaks:[],errors:[]});
  }finally{if(app)await app.close();await fs.rm(fixture,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
