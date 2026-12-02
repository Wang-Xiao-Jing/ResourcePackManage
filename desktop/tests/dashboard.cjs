const {_electron}=require('playwright-core');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const core=require('../project.cjs');
const zhCN=require('../locales/zh-CN.json');
const {screenshotPath,version}=require('../scripts/release-paths.cjs');
async function main(){
  const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'工作台首页-')),root=path.join(fixture,'示例项目');
  const launch=()=>_electron.launch({executablePath:path.resolve(process.env.WORKBENCH_EXE||path.join(__dirname,'../../run/ResourcePackWorkbench.exe')),args:['--silent-test','--user-data-dir='+path.join(fixture,'profile')]});
  let app;
  try{
    await core.create({root,name:'示例项目',version:'1.21.3'});app=await launch();let page=await app.firstWindow();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,560));
    await page.click('#open');await app.evaluate(({dialog},root)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[root]});},root);await page.click('#open-folder');await page.locator('#library:visible').waitFor();
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>{await new Promise(resolve=>setTimeout(resolve,600));return {filePath:file,canceled:false};};},path.join(fixture,'导出.zip'));await page.click('#export');await page.locator('#notice.progress').getByText('正在导出资源包…',{exact:true}).waitFor();await page.locator('#notice:not(.progress)').filter({hasText:'已导出'}).waitFor();
    await page.click('#home');await page.locator('#entries .entry-main').waitFor();
    assert.equal(await page.locator('#app-version').innerText(),`· ${version}`);
    for(const [name,label] of [['浅色','浅色'],['深色','深色']]){await page.click('#theme');await page.locator('#theme-menu').getByRole('button',{name:label,exact:true}).click();await page.screenshot({path:await screenshotPath(`${name}项目首页.png`)});}
    await app.close();app=await launch();page=await app.firstWindow();await page.locator('#entries .entry-main').waitFor();await page.click('#all');assert.match(await page.innerText('#entries'),/示例项目/);await page.click('#entries .entry-main');await page.locator('#library:visible').waitFor();assert.equal(await page.innerText('#crumb'),zhCN.textures);await page.click('#home');await fs.rename(root,root+'-移动');await page.click('#entries .entry-main');await page.locator('#problem:visible').waitFor();await page.click('#error-log');assert.match(await page.innerText('#panel-body'),/示例项目/);await page.click('#panel-close');await page.click('#dismiss');await page.click('#about');assert.match(await page.innerText('#panel-body'),new RegExp(require('../package.json').version));console.log('通过：首页、列表重启恢复、重新打开、三类提示、日志、关于');
  }finally{if(app)await app.close();await fs.rm(fixture,{recursive:true,force:true,maxRetries:3});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
