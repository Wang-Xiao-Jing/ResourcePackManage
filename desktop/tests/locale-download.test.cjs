const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createServer}=require('node:http'),{createHash}=require('node:crypto'),{once}=require('node:events');
const {createLocaleStore}=require('../locale-store.cjs'),{loadLocales}=require('../locales.cjs');
const metadata={code:'fr',name:'French',nativeName:'Français',revision:'1'};
const pack=home=>Buffer.from(JSON.stringify({_meta:metadata,home}));
const describe=bytes=>({...metadata,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});

test('回环下载、镜像回退、更新、重载、手工优先和内置保护',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-locales-'));
  let bytes=pack('Accueil'),offer=describe(bytes),mode='mirror';
  const server=createServer((request,response)=>{
    if(request.url==='/primary/manifest.json'){response.end(JSON.stringify({schemaVersion:1,packs:[offer]}));return;}
    if(mode==='redirect'){response.writeHead(302,{Location:'http://localhost:1/'}).end();return;}
    if(mode==='stall')return;
    if(mode==='large'){response.write(Buffer.alloc(1024*1024));response.end('x');return;}
    if(mode==='mirror'&&request.url.startsWith('/primary/')){response.writeHead(404).end();return;}
    response.end(bytes);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const base=`http://127.0.0.1:${server.address().port}`,store=createLocaleStore(dir,{allowLoopback:true,timeout:300});
    assert.deepEqual((await store.catalog(true)).packs,[]);
    await assert.rejects(createLocaleStore(dir).setSource({primary:base,mirrors:[]}),/HTTPS/);
    await store.setSource({primary:base+'/primary',mirrors:[base+'/mirror']});
    assert.equal((await store.catalog(true)).packs[0].code,'fr');await store.install('fr');
    assert.equal((await createLocaleStore(dir).catalog()).list.find(item=>item.code==='fr').source,'downloaded');
    mode='ok';bytes=pack('Nouveau');offer=describe(bytes);await store.install('fr');
    const locales=path.join(dir,'locales'),downloaded=path.join(locales,'downloaded');
    const installed=await fs.readFile(path.join(downloaded,'fr.json'));
    for(const [next,pattern] of [['stall',/timeout|aborted/i],['large',/上限/],['redirect',/跨源/]]){
      mode=next;const pending=store.install('fr');await assert.rejects(store.remove('fr'),/正在处理/);await assert.rejects(pending,pattern);
    }
    mode='ok';offer={...describe(bytes),sha256:'0'.repeat(64)};await assert.rejects(store.install('fr'),/摘要/);
    bytes=Buffer.from('{');offer=describe(bytes);await assert.rejects(store.install('fr'),SyntaxError);
    await assert.rejects(store.install('../fr'),/语言码/);await assert.rejects(store.remove('zh-CN'),/语言码/);
    assert.deepEqual(await fs.readdir(downloaded),['fr.json']);assert.deepEqual(await fs.readFile(path.join(downloaded,'fr.json')),installed);
    await fs.writeFile(path.join(locales,'bad.json'),JSON.stringify({_meta:{code:'../bad'}}));
    await fs.writeFile(path.join(locales,'fr.json'),pack('Manuel'));
    assert.equal((await loadLocales(locales)).messages.fr.home,'Manuel');await store.remove('fr');
    assert.deepEqual(await fs.readdir(downloaded),[]);assert.equal((await loadLocales(locales)).messages.fr.home,'Manuel');
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));await fs.rm(dir,{recursive:true,force:true});}
});
