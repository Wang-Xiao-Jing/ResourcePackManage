const fs=require('node:fs/promises');
const path=require('node:path');

const DEFAULT_KEYBINDINGS=Object.freeze(Object.entries({
  tools:[['tool.select','M'],['tool.selectEllipse','Shift+M'],['tool.lasso','Q'],['tool.polygonLasso',''],['tool.wand','W'],['tool.eyedropper','I'],['tool.zoom','Z'],['tool.move','V'],['tool.pencil','B'],['tool.spray',''],['tool.eraser','E'],['tool.fill','G'],['tool.gradient','Shift+G'],['tool.line','L'],['tool.curve','Shift+L'],['tool.rect','U'],['tool.rectFilled','Shift+U'],['tool.ellipse',''],['tool.ellipseFilled',''],['tool.contour','D'],['tool.polygonFill','Shift+D'],['tool.blur','R'],['tool.smudge','Shift+S'],['tool.jumble',''],['tool.hand','H']],
  brush:[['brush.dec','['],['brush.inc',']'],['brush.wheelMod','Ctrl+Wheel'],['size.sprite','Ctrl+Alt+I'],['size.canvas','C']],
  view:[['view.fit','Ctrl+0'],...[100,200,400,800,1600,3200].map((percent,index)=>[`view.zoom${index+1}`,String(index+1),'keybind.view.zoom',{percent}]),['view.grid',"Ctrl+'"],['view.pan','Space']],
  edit:[['edit.undo','Ctrl+Z','undo'],['edit.redo','Ctrl+Y','redo'],['edit.selectAll','Ctrl+A'],['edit.deselect','Ctrl+D'],['edit.invertSelection','Ctrl+Shift+I'],['edit.eraseSelection','Delete'],['edit.swapColors','X'],['edit.hsl','Ctrl+U'],['edit.copy','Ctrl+C'],['edit.cut','Ctrl+X'],['edit.paste','Ctrl+V'],['edit.keybindings','Ctrl+K'],['file.new','Ctrl+N'],['file.save','Ctrl+S','save']]
}).flatMap(([groupId,rows])=>rows.map(([id,combo,labelKey=`keybind.${id}`,labelVars])=>Object.freeze({id,groupId,groupKey:`keybind.group.${groupId}`,labelKey,labelVars,combo}))));

function normalizeCombo(combo){
  if(typeof combo!=='string')return null;
  const parts=combo.trim().split('+').map(part=>part.trim().toUpperCase());
  const key=parts.pop(),modifiers=['CTRL','ALT','SHIFT','META'];
  if(!key||!(/^[A-Z0-9\[\]'.,;=\/`\\-]$/.test(key)||/^(WHEEL|SPACE|ENTER|TAB|BACKSPACE|DELETE|HOME|END|PAGEUP|PAGEDOWN|ARROW(?:UP|DOWN|LEFT|RIGHT)|F(?:[1-9]|1[0-2]))$/.test(key)))return null;
  if(parts.some(part=>!modifiers.includes(part))||new Set(parts).size!==parts.length)return null;
  const normalized=key.length===1?key:key[0]+key.slice(1).toLowerCase();
  return [...modifiers.filter(modifier=>parts.includes(modifier)).map(part=>part[0]+part.slice(1).toLowerCase()),normalized].join('+');
}
const addedBindings=new Set(['tool.hand','tool.zoom','edit.deselect','tool.selectEllipse','tool.curve','tool.rectFilled','tool.contour','tool.polygonFill','tool.blur','edit.selectAll','edit.invertSelection','edit.eraseSelection']);
function merge(overrides){
  const bindings=Object.fromEntries(DEFAULT_KEYBINDINGS.map(({id,combo})=>{
    const value=normalizeCombo(overrides?.[id]);
    const valid=value&&(id==='brush.wheelMod'?/^(Ctrl|Alt|Shift)\+Wheel$/.test(value):!value.endsWith('Wheel'));
    return [id,valid?value:addedBindings.has(id)&&overrides?.[id]===''?'':combo];
  }));
  for(const id of addedBindings){
    if(bindings[id]&&!Object.hasOwn(overrides??{},id)&&Object.entries(bindings).some(([other,combo])=>other!==id&&combo===bindings[id]))bindings[id]='';
  }
  return bindings;
}
function detectConflicts(map){
  const groups=new Map();
  for(const [id,value] of Object.entries(map)){
    const combo=normalizeCombo(value);if(!combo)continue;
    const ids=groups.get(combo)??[];ids.push(id);groups.set(combo,ids);
  }
  return [...groups].filter(([,ids])=>ids.length>1).map(([combo,ids])=>({combo,ids}));
}
async function loadKeybindings(userDir){
  const filePath=path.join(userDir,'keybindings.json');let overrides;
  try{overrides=JSON.parse(await fs.readFile(filePath,'utf8'));}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  return {bindings:merge(overrides),defaults:DEFAULT_KEYBINDINGS,filePath};
}
async function saveKeybindings(userDir,overrides){
  const bindings=merge(overrides),conflicts=detectConflicts(bindings),filePath=path.join(userDir,'keybindings.json');
  if(conflicts.length)return {ok:false,bindings,conflicts,filePath};
  await fs.mkdir(userDir,{recursive:true});await fs.writeFile(filePath,JSON.stringify(bindings,null,2)+'\n','utf8');
  return {ok:true,bindings,conflicts,filePath};
}
const resetKeybindings=userDir=>saveKeybindings(userDir,{});
module.exports={DEFAULT_KEYBINDINGS,normalizeCombo,loadKeybindings,saveKeybindings,resetKeybindings,detectConflicts};
