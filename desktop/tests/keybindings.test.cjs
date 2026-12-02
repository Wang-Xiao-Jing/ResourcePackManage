const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {loadKeybindings,saveKeybindings,resetKeybindings,detectConflicts,normalizeCombo}=require('../keybindings.cjs');

test('快捷键缺失或损坏回退、补齐、持久化、冲突拒绝和恢复默认',async()=>{
  const root=path.resolve(os.tmpdir()),directory=await fs.mkdtemp(path.join(root,'rpm-keys-'));
  try{
    const initial=await loadKeybindings(directory);assert.equal(initial.bindings['tool.pencil'],'B');
    await fs.writeFile(initial.filePath,'{');assert.deepEqual((await loadKeybindings(directory)).bindings,initial.bindings);
    await fs.writeFile(initial.filePath,JSON.stringify({'tool.pencil':'t'}));
    const partial=await loadKeybindings(directory);assert.equal(partial.bindings['tool.pencil'],'T');assert.equal(partial.bindings['brush.wheelMod'],'Ctrl+Wheel');
    assert.equal((await saveKeybindings(directory,{'tool.pencil':'T','brush.wheelMod':'alt+wheel'})).ok,true);
    assert.equal((await loadKeybindings(directory)).bindings['brush.wheelMod'],'Alt+Wheel');
    assert.equal(normalizeCombo(' shift + ctrl + z '),'Ctrl+Shift+Z');
    assert.deepEqual(detectConflicts({first:'t',second:'T'}),[{combo:'T',ids:['first','second']}]);
    assert.equal((await saveKeybindings(directory,{'tool.pencil':'E'})).ok,false);
    assert.equal((await loadKeybindings(directory)).bindings['tool.pencil'],'T');
    await resetKeybindings(directory);assert.deepEqual((await loadKeybindings(directory)).bindings,initial.bindings);
  }finally{assert.equal(path.dirname(directory),root);await fs.rm(directory,{recursive:true,force:true});}
});

test('新版默认绑定升级时保留旧自定义键并留空冲突新项',async context=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-keys-upgrade-'));
  context.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const {filePath,bindings:defaults}=await loadKeybindings(directory);
  const tools=['pencil','eraser','eyedropper','fill','gradient','line','rect','ellipse','select','lasso','wand','move','smudge','blur','hand','zoom'];
  assert.deepEqual(tools.map(tool=>defaults[`tool.${tool}`]),['B','E','I','G','Shift+G','L','U','','M','Q','W','V','Shift+S','R','H','Z']);
  assert.deepEqual(['selectEllipse','curve','rectFilled','contour','polygonFill'].map(tool=>defaults[`tool.${tool}`]),['Shift+M','Shift+L','Shift+U','D','Shift+D']);
  assert.equal(defaults['edit.deselect'],'Ctrl+D');
  await fs.writeFile(filePath,JSON.stringify({'tool.pencil':'H','tool.fill':'Z','edit.hsl':'Ctrl+D','tool.ellipse':'Shift+U','tool.blur':'Shift+B','tool.lasso':'Shift+M'}));
  const {bindings}=await loadKeybindings(directory);
  assert.equal(bindings['tool.pencil'],'H');
  assert.equal(bindings['tool.fill'],'Z');
  assert.equal(bindings['edit.hsl'],'Ctrl+D');
  assert.deepEqual(['tool.hand','tool.zoom','edit.deselect'].map(id=>bindings[id]),['','','']);
  assert.deepEqual(['tool.ellipse','tool.blur','tool.lasso','tool.rectFilled','tool.selectEllipse'].map(id=>bindings[id]),['Shift+U','Shift+B','Shift+M','','']);
  assert.deepEqual(detectConflicts(bindings),[]);
  assert.equal((await saveKeybindings(directory,bindings)).ok,true);
  assert.equal((await loadKeybindings(directory)).bindings['tool.hand'],'');
  assert.equal((await saveKeybindings(directory,{...bindings,'tool.hand':'H'})).ok,false);
  assert.deepEqual((await resetKeybindings(directory)).bindings,defaults);
});
