const {_electron}=require('playwright-core');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
async function main(){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'工作台目录判断-'));let app;
 try{
  const empty=path.join(base,'新项目'),pack=path.join(base,'原包'),target=path.join(base,'导入结果'),other=path.join(base,'其他文件');
  for(const folder of [empty,pack,target,other])await fs.mkdir(folder);
  const original='{"pack":{"pack_format":46,"description":"原包描述"}}';await fs.writeFile(path.join(pack,'pack.mcmeta'),original);await fs.writeFile(path.join(other,'保留.txt'),'保留');
  app=await _electron.launch({executablePath:path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe'),args:['--silent-test','--user-data-dir='+path.join(base,'profile')]});const page=await app.firstWindow();
  async function dialogs(folder){await app.evaluate(({dialog},target)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[target]});dialog.showMessageBox=async()=>{throw new Error('Ready window should use the renderer confirmation');};},folder);}
  async function answer(response){await page.locator('#wb-confirm-dialog[open]').waitFor();await page.click(response?'#wb-confirm-cancel':'#wb-confirm-accept');}
  async function open(folder,response){await dialogs(folder);for(const id of ['home','open','open-folder']){await page.locator('main[aria-busy]').waitFor({state:'hidden'});await page.click('#'+id);}if(response!==null)await answer(response);await page.locator('main[aria-busy]').waitFor({state:'hidden'});}
  await open(empty,1);assert.deepEqual(await fs.readdir(empty),[]);assert(await page.isVisible('#opening'));
  await open(empty,0);assert.equal(await page.inputValue('#name'),'新项目');assert.equal(await page.innerText('#target'),empty);assert.deepEqual(await fs.readdir(empty),[]);await page.click('button[type=submit]');await page.locator('#library:visible').waitFor();
  await fs.rename(path.join(empty,'resourcepack.project.json'),path.join(empty,'留存.json'));await page.click('#home');await dialogs(empty);await page.click('#entries .entry-main');await answer(0);await page.locator('#draft:visible').waitFor();assert.equal(await page.innerText('#target'),'尚未选择');
  await open(other,0);assert.deepEqual(await fs.readdir(other),['保留.txt']);assert.equal(await page.innerText('#target'),'尚未选择');
  await open(pack,0);assert.equal(await page.innerText('#source-info'),pack);assert.equal(await page.inputValue('#description'),'原包描述');await dialogs(target);await page.click('#location');await page.click('button[type=submit]');await page.locator('#library:visible').waitFor();assert.equal(await fs.readFile(path.join(target,'versions','1.21.4','pack.mcmeta'),'utf8'),original);assert.deepEqual(await fs.readdir(pack),['pack.mcmeta']);
  await fs.writeFile(path.join(other,'resourcepack.project.json'),'{');await open(other,null);await page.locator('#problem:visible').waitFor();assert.equal(await fs.readFile(path.join(other,'resourcepack.project.json'),'utf8'),'{');console.log('通过：取消、预填创建、列表重开、非空目录保护、导入、损坏项目报错');
 }finally{if(app)await app.close();await fs.rm(base,{recursive:true,force:true,maxRetries:3});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
