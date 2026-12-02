const {_electron}=require('playwright-core');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const core=require('../project.cjs');
const {screenshotPath}=require('../scripts/release-paths.cjs');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');

async function main(){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'工作台P0验证-'));
  const userData=path.join(temp,'data'),proj=path.join(temp,'测试包');
  await fs.mkdir(proj,{recursive:true});
  await core.create({root:proj,name:'测试包',version:'1.21.3',description:'P0验证'});
  const vdir=path.join(proj,'版本','1.21.3');
  await fs.mkdir(path.join(vdir,'assets','minecraft','textures','block'),{recursive:true});
  await fs.mkdir(path.join(vdir,'assets','minecraft','textures','item'),{recursive:true});
  await fs.mkdir(path.join(vdir,'assets','minecraft','models','item'),{recursive:true});
  await fs.writeFile(path.join(vdir,'assets','minecraft','textures','block','stone.png'),png);
  await fs.writeFile(path.join(vdir,'assets','minecraft','textures','item','apple.png'),png);
  await fs.writeFile(path.join(vdir,'assets','minecraft','textures','item','apple.png.mcmeta'),'{bad json');
  await fs.writeFile(path.join(vdir,'assets','minecraft','models','item','apple.json'),JSON.stringify({textures:{layer0:'minecraft:item/missing_tex'}}));
  const exe=path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe');
  let app;
  try{
    app=await _electron.launch({executablePath:exe,args:[proj],env:{...process.env,WORKBENCH_DATA:userData}});
    const page=await app.firstWindow();
    await page.locator('#library:visible').waitFor();
    const pack=page.locator('#resource-browser-dock [data-dock-panel="pack"]');
    const tree=pack.locator('.rb-tree');
    await tree.locator('button[data-directory="assets/minecraft/textures"]').click();
    const block='assets/minecraft/textures/block',item='assets/minecraft/textures/item';
    await tree.locator(`button[data-directory="${block}"]`).waitFor();
    await tree.locator(`button[data-directory="${item}"]`).waitFor();
    await tree.locator(`button[data-directory="${block}"]`).click();
    const cards=pack.locator('[data-resource-key]');
    assert.equal(await cards.count(),1);
    await cards.first().click();
    await page.locator('#inspector:visible').waitFor();
    assert.equal(await page.innerText('#inspect-name'),'stone.png');
    await page.click('#theme');await page.locator('#theme-menu').getByRole('button',{name:'浅色',exact:true}).click();
    await page.screenshot({path:await screenshotPath('工作区-浅色.png')});
    await page.click('#theme');await page.locator('#theme-menu').getByRole('button',{name:'深色',exact:true}).click();
    await page.screenshot({path:await screenshotPath('工作区-深色.png')});
    await page.setViewportSize({width:800,height:560});
    await page.screenshot({path:await screenshotPath('工作区-800.png')});
    await page.click('#diagnose');
    await page.locator('#panel[open]').waitFor();
    const report=await page.innerText('#panel-body');
    assert.match(report,/附属 JSON 格式错误/);
    assert.match(report,/missing_tex/);
    await page.click('#panel-close');
    console.log('通过：资源树筛选、右侧原版对照详情、资源包检查、浅色/深色/800px 截图');
  }finally{
    if(app)await app.close();
    await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
