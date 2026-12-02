const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {loadLocales}=require('../locales.cjs');
test('语言包可新增和逐键覆盖，缺省翻译回退到简体中文',async context=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workbench-locales-'));context.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const builtin=await loadLocales(path.join(dir,'empty'));assert.equal(builtin.list.length,2);assert.equal(builtin.messages['en-US'].home,'Home');
  await fs.writeFile(path.join(dir,'en-US.json'),JSON.stringify({home:'Dashboard'}));
  await fs.writeFile(path.join(dir,'zh-CN.json'),JSON.stringify({fallback:'补充翻译'}));
  await fs.writeFile(path.join(dir,'extra.json'),JSON.stringify({_meta:{code:'fr',name:'French',nativeName:'Français'},home:'Accueil'}));
  const {list,messages,userDir}=await loadLocales(dir);assert.equal(userDir,dir);assert.equal(list.find(item=>item.code==='fr').nativeName,'Français');assert.equal(list.find(item=>item.code==='en-US').custom,true);assert.equal(messages['en-US'].home,'Dashboard');assert.equal(messages['en-US'].close,'Close');assert.equal(messages.fr.home,'Accueil');assert.equal(messages.fr.close,'关闭');assert.equal(messages.fr.fallback,'补充翻译');
});
