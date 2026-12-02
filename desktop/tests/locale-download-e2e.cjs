const {_electron}=require('playwright-core'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {createServer}=require('node:http'),{createHash}=require('node:crypto'),{once}=require('node:events');
async function main(){
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-locale-ui-'));
  const marker='<img src=x onerror=alert(1)>',meta={code:'fr',name:'French',nativeName:'Français',revision:'1'};
  const bytes=Buffer.from(JSON.stringify({_meta:meta,save:marker,appearance:marker}));
  const manifest=JSON.stringify({schemaVersion:1,packs:[{...meta,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}]});
  const server=createServer((request,response)=>{if(request.url==='/manifest.json')response.end(manifest);else if(request.url==='/locales/fr.json')response.end(bytes);else response.writeHead(404).end();});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  let app;const errors=[];
  const launch=async()=>{
    app=await _electron.launch({executablePath:path.resolve(__dirname,'../../run/ResourcePackWorkbench.exe'),args:['--silent-test','--user-data-dir='+profile],env:{...process.env,WORKBENCH_ALLOW_LOOPBACK_LOCALE_HTTP:'1'}});
    const page=await app.firstWindow();page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});return page;
  };
  try{
    const page=await launch();await page.click('#settings');await page.locator('#locale-download summary').click();await page.locator('#locale-catalog li').first().waitFor();await page.getByText('未配置翻译源',{exact:true}).waitFor();
    await page.fill('#locale-primary',`http://127.0.0.1:${server.address().port}`);await page.click('#locale-source-save');await page.getByText('翻译源已保存',{exact:true}).waitFor();
    await page.click('#locale-check');await page.locator('[data-locale-code="fr"][data-locale-action="install"]').click();
    await page.waitForFunction(()=>window.i18n.locale()==='fr');assert.equal(await page.locator('#appearance h2').textContent(),marker);
    assert.equal(await page.locator('#ed-save span').textContent(),marker);assert.equal(await page.locator('#appearance h2 img, #ed-save img').count(),0);
    const shots=path.join(os.tmpdir(),'rpm-aseprite-verify');await fs.mkdir(shots,{recursive:true});await page.screenshot({path:path.join(shots,'07-locale-download.png')});
    await page.locator('[data-locale-code="fr"][data-locale-action="remove"]').click();await page.getByText('语言包已删除',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>localStorage.getItem('locale')),'zh-CN');await app.close();app=null;
    const restarted=await launch();await restarted.waitForFunction(()=>window.i18n?.locale()==='zh-CN');assert.deepEqual(errors,[]);
    console.log('通过：回环下载、即时切换、图标译文纯文本、删除回退及重启；错误数 0');console.log(path.join(shots,'07-locale-download.png'));
  }finally{if(app)await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));assert.equal(path.dirname(profile),path.resolve(os.tmpdir()));await fs.rm(profile,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
