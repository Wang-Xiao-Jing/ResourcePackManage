const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto'),{catalog}=require('../official.cjs');
test('共享任务、源切换、进度、失败重试、取消和本地缓存管理',async context=>{
 const cache=await fs.mkdtemp(path.join(os.tmpdir(),'工作台队列-'));context.after(()=>fs.rm(cache,{recursive:true,force:true}));
 const id='1.12.2',bytes=Buffer.from('example-client'),sha=data=>createHash('sha1').update(data).digest('hex');const meta=JSON.stringify({id,downloads:{client:{url:'https://official.test/client',size:bytes.length,sha1:sha(bytes)}}});const manifest=JSON.stringify({latest:{release:id},versions:[{type:'release',id,url:'https://official.test/meta',sha1:sha(meta)}]});
 let downloads=0,bad=true,seen,release,started;
 const fetcher=async url=>{if(url.endsWith('manifest_v2.json'))return new Response(manifest);if(url.endsWith('/meta'))return new Response(meta);seen=url;downloads++;return new Response(new ReadableStream({async start(controller){controller.enqueue(bytes.subarray(0,3));started();await new Promise(done=>{release=done;});controller.enqueue(bad?Buffer.alloc(bytes.length-3):bytes.subarray(3));controller.close();}}));};
 const api=catalog(cache,fetcher);await api.save({source:'自定义',custom:'https://mirror.test/{version}'});
 async function begin(mode){let signal;const reached=new Promise(done=>{signal=done;});started=signal;await api.manage(mode,id);const waiter=api.client(id);await reached;await new Promise(done=>setTimeout(done,25));return {waiter};}
 const first=await begin('normal');assert.equal((await api.status()).jobs[0].done,3);release();await assert.rejects(first.waiter,/校验/);assert.equal(downloads,1);assert.equal((await api.status()).local.length,0);
 bad=false;const retry=await begin('normal');release();await retry.waiter;assert.equal(seen,'https://mirror.test/1.12.2');assert.equal((await api.status()).local[0].status,'已校验');await api.client(id);assert.equal(downloads,2);
 const forced=await begin('force');await api.manage('cancel',id);release();await assert.rejects(forced.waiter);assert.equal((await api.status()).jobs[0].state,'已取消');assert.deepEqual(await fs.readFile(path.join(cache,id+'.jar')),bytes);
 const restored=catalog(cache,fetcher);assert.equal((await restored.status()).local[0].status,'已校验');assert.equal((await restored.status()).settings.source,'自定义');await restored.manage('verify',id);await restored.client(id);await restored.manage('delete',id);assert.equal((await restored.status()).local.length,0);assert(!(await fs.readdir(cache)).some(name=>name.endsWith('.part')));
});
