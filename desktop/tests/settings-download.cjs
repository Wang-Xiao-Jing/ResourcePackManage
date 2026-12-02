const {_electron}=require('playwright-core');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {screenshotPath}=require('../scripts/release-paths.cjs');
async function main(){
 const profile=await fs.mkdtemp(path.join(os.tmpdir(),'工作台分栏设置-'));let app;
 try{
  app=await _electron.launch({executablePath:path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe'),args:['--user-data-dir='+profile]});const page=await app.firstWindow();await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,560));await page.click('#settings');await page.selectOption('#settings-theme','dark');await page.click('#nav-clients');await page.locator('#client-catalog').filter({hasText:'个正式版'}).waitFor();
  assert(await page.evaluate(()=>{const left=document.querySelector('#settings-layout nav').getBoundingClientRect(),right=document.querySelector('.settings-content');return left.right<=right.getBoundingClientRect().left&&right.scrollHeight>right.clientHeight&&right.getBoundingClientRect().bottom<=innerHeight;}));
  await page.selectOption('#client-family','1.12');await page.fill('#client-search','1.12.2');const row=page.locator('#available-list [data-id="1.12.2"]');await row.getByRole('button',{name:'下载',exact:true}).click();await page.click('#nav-sources');assert.equal(await page.inputValue('#download-source'),'官方');await page.click('#nav-clients');await row.filter({hasText:'已下载并校验'}).waitFor({timeout:180000});await page.click('#show-cached');await page.locator('#cached-list').filter({hasText:'1.12.2'}).waitFor();await page.click('#show-available');await page.fill('#client-search','');await page.screenshot({path:await screenshotPath('版本下载设置-800.png')});await page.click('#panel-close');await page.click('#download-tray');await page.locator('#job-list').filter({hasText:'完成'}).waitFor();console.log('通过：小窗口双栏和独立滚动、分组搜索、设置内官方下载、跨分类状态同步、下载清单与已下载列表');
 }finally{if(app)await app.close();await fs.rm(profile,{recursive:true,force:true,maxRetries:3});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
