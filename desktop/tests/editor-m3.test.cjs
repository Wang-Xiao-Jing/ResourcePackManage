const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const context=vm.createContext({Uint8ClampedArray,structuredClone});
for(const name of ['blend','timeline','transform']){
  const source=readFileSync(join(__dirname,'../ui/editor',`${name}.ts`),'utf8');
  vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
}
const core=context.EditorCore,timeline=core.Timeline;
const makeDoc=(frames=['first'],width=1)=>({width,height:1,layers:[],frames:frames.map(id=>({id,durationMs:100})),cels:[],buffers:[],tags:[]});
const layer=(doc,id,options={})=>timeline.addLayer(doc,{id,name:id,parentId:null,kind:'layer',visible:true,locked:false,opacity:1,blend:'normal',...options});
const buffer=(doc,id)=>doc.buffers.find(item=>item.id===id);
const cel=(doc,layerId,frameId,rgba)=>{
  const result=timeline.createCel(doc,layerId,frameId,`${layerId}-${frameId}`);
  buffer(doc,result.bufferId).rgba.set(rgba);
  return result;
};
const pixels=(doc,frame='first',purpose='export')=>[...core.composeFrame(doc,frame,purpose)];

test('选区历史按文档隔离并复制掩码，裁剪不复制像素且恢复偏移与选区',()=>{
  const first=makeDoc(['first'],4),second=makeDoc(),firstHistory=new timeline.History(),secondHistory=new timeline.History();
  layer(first,'paint');const source=cel(first,'paint','first',[1,2,3,255]);
  const original={bbox:{x:1,y:0,w:2,h:1},mask:Uint8Array.of(1,0)};
  const secondBefore=structuredClone(second);
  firstHistory.push({kind:'selection',before:null,after:original});
  secondHistory.push({kind:'selection',before:null,after:{bbox:{x:0,y:0,w:1,h:1},mask:Uint8Array.of(1)}});
  const before=timeline.canvasGeometry(first),originalBuffer=buffer(first,source.bufferId).rgba;
  first.width=2;source.x=-1;
  firstHistory.push({kind:'canvas',before,after:timeline.canvasGeometry(first),selection:{before:original,after:null}});
  original.mask.fill(0);
  assert.equal(firstHistory.canUndo,true);assert.equal(firstHistory.canRedo,false);
  secondHistory.undo(second,(kind,mask)=>{assert.equal(kind,'selection');assert.equal(mask,null);});
  secondHistory.redo(second,(kind,mask)=>{assert.equal(kind,'selection');assert.deepEqual([...mask.mask],[1]);});
  assert.deepEqual(second,secondBefore);
  firstHistory.undo(first,(kind,mask)=>{
    assert.equal(kind,'canvas');assert.deepEqual([...mask.mask],[1,0]);mask.mask.fill(0);
  });
  assert.equal(first.width,4);assert.equal(first.cels[0].x,0);
  firstHistory.undo(first,(kind,mask)=>{assert.equal(kind,'selection');assert.equal(mask,null);});
  assert.equal(firstHistory.canUndo,false);assert.equal(firstHistory.canRedo,true);
  firstHistory.redo(first,(kind,mask)=>{assert.equal(kind,'selection');assert.deepEqual([...mask.mask],[1,0]);});
  firstHistory.redo(first,(kind,mask)=>{assert.equal(kind,'canvas');assert.equal(mask,null);});
  assert.equal(first.width,2);assert.equal(first.cels[0].x,-1);
  assert.equal(buffer(first,source.bufferId).rgba,originalBuffer);
  const activeBuffer=buffer(first,source.bufferId);
  const beforePixel=activeBuffer.rgba.slice(0,4),afterPixel=Uint8ClampedArray.of(10,20,30,255);
  activeBuffer.rgba.set(afterPixel);
  firstHistory.push({kind:'pixels',bufferId:source.bufferId,dirtyRect:{x:0,y:0,w:1,h:1},before:beforePixel,after:afterPixel});
  firstHistory.undo(first,(kind,mask)=>{assert.equal(kind,'pixels');assert.equal(mask,undefined);});
  assert.deepEqual(activeBuffer.rgba.slice(0,4),beforePixel);
  const limited=new timeline.History(1);
  limited.push({kind:'selection',before:null,after:original});assert.equal(limited.canUndo,false);
});

test('3000×3000 画布修改一个像素只存局部补丁，撤销与重做保留像素',()=>{
  const size=3000,doc=makeDoc(['first'],size);
  doc.height=size;layer(doc,'paint');const source=cel(doc,'paint','first',[]);
  const active=buffer(doc,source.bufferId),before=active.rgba.slice();
  const left=1789,top=2201,offset=(top*size+left)*4,history=new timeline.History();
  active.rgba.set([34,56,78,255],offset);
  const patch=timeline.pixelChange(active,before);
  assert.deepEqual({...patch.dirtyRect},{x:left,y:top,w:1,h:1});
  assert.equal(patch.before.byteLength+patch.after.byteLength,8);
  history.push(patch);
  assert.equal(history.canUndo,true);
  assert.equal(history.undo(doc),true);
  assert.deepEqual([...active.rgba.subarray(offset,offset+4)],[0,0,0,0]);
  assert.equal(history.redo(doc),true);
  assert.deepEqual([...active.rgba.subarray(offset,offset+4)],[34,56,78,255]);
});

test('删除粘贴浮层可撤销恢复浮层，删除提起的浮层可撤销恢复原像素',()=>{
  const doc=makeDoc(['first'],2);
  layer(doc,'paint');const source=cel(doc,'paint','first',[11,22,33,255,44,55,66,255]);
  const active=buffer(doc,source.bufferId),selection={bbox:{x:0,y:0,w:1,h:1},mask:Uint8Array.of(1)};
  const lifted=core.liftSelection(active.rgba,2,selection),history=new timeline.History();
  const clipped={...lifted,source:null,x:1};
  history.push({kind:'floating',before:clipped,after:null});
  let floating=null;
  const restore=(_,__,value)=>{floating=value;};
  assert.equal(history.undo(doc,restore),true);
  assert.equal(floating.x,1);
  assert.deepEqual([...floating.pixels],[11,22,33,255]);
  assert.equal(history.redo(doc,restore),true);
  assert.equal(floating,null);
  const before=active.rgba.slice();
  active.rgba.set(core.discardFloatingPixels(before,2,lifted.source));
  history.push(timeline.pixelChange(active,before));
  assert.deepEqual([...active.rgba],[0,0,0,0,44,55,66,255]);
  assert.equal(history.undo(doc),true);
  assert.deepEqual([...active.rgba],[...before]);
});

test('3000×3000 已有底图时空图层首笔可撤销移除 Cel 并重做',()=>{
  const size=3000,doc=makeDoc(['first'],size),history=new timeline.History();
  doc.height=size;
  layer(doc,'background');const original=cel(doc,'background','first',[12,34,56,255]);
  layer(doc,'new-layer');
  const first=cel(doc,'new-layer','first',[]),offset=(2100*size+1200)*4;
  buffer(doc,first.bufferId).rgba.set([99,87,65,255],offset);
  const entry=timeline.newCelChange(doc,first);
  assert.equal(entry.after.byteLength,4);
  history.push(entry);
  assert.equal(history.canUndo,true);
  history.undo(doc);
  assert.equal(timeline.findCel(doc,first.layerId,first.frameId),undefined);
  assert.equal(buffer(doc,first.bufferId),undefined);
  assert.deepEqual([...buffer(doc,original.bufferId).rgba.subarray(0,4)],[12,34,56,255]);
  history.redo(doc);
  assert.equal(timeline.findCel(doc,first.layerId,first.frameId).bufferId,first.bufferId);
  assert.deepEqual([...buffer(doc,first.bufferId).rgba.subarray(offset,offset+4)],[99,87,65,255]);
});

test('切到其他帧和图层后撤销删除，将浮层恢复到原单元格再提交',()=>{
  const doc=makeDoc(['first','second']);
  layer(doc,'paint');layer(doc,'other');
  const source=cel(doc,'paint','first',[0,0,0,0]),other=cel(doc,'other','second',[0,0,0,0]);
  const history=new timeline.History(),ink=Uint8ClampedArray.of(77,88,99,255);
  const floating={source:null,pixels:ink,mask:Uint8Array.of(1),width:1,height:1,x:0,y:0,scale:1,flipX:false,flipY:false,angle:0};
  history.push({kind:'floating',before:floating,after:null,cell:{layerId:source.layerId,frameId:source.frameId}});
  let active=timeline.historyCell(doc,other),restored;
  assert.equal(history.undo(doc,(_kind,_selection,item,cell)=>{
    active=timeline.historyCell(doc,cell);
    restored=item;
  }),true);
  assert.deepEqual({...active},{layerId:'paint',frameIndex:0});
  const destination=timeline.findCel(doc,active.layerId,doc.frames[active.frameIndex].id);
  const pixels=buffer(doc,destination.bufferId).rgba;
  pixels.set(core.finishFloatingEdit(pixels,doc.width,doc.height,restored,true,()=>{}));
  assert.deepEqual([...buffer(doc,source.bufferId).rgba],[77,88,99,255]);
  assert.deepEqual([...buffer(doc,other.bufferId).rgba],[0,0,0,0]);
});

test('八种 RGBA 混合模式及半透明源覆盖',()=>{
  const doc=makeDoc();layer(doc,'below');const above=layer(doc,'above');
  cel(doc,'below','first',[64,64,64,255]);const source=cel(doc,'above','first',[192,192,192,255]);
  const expected={normal:192,multiply:48,screen:208,overlay:96,'soft-light':96,darken:64,lighten:192,difference:128};
  for(const [blend,value] of Object.entries(expected)){
    above.blend=blend;assert.deepEqual(pixels(doc),[value,value,value,255],blend);
  }
  above.blend='normal';source.opacity=0.5;assert.deepEqual(pixels(doc),[128,128,128,255]);
});

test('嵌套组离屏合成后应用组透明度与混合，隐藏和锁定向下继承',()=>{
  const doc=makeDoc();layer(doc,'below');
  const group=layer(doc,'group',{kind:'group',opacity:0.5,blend:'multiply'});
  layer(doc,'nested',{kind:'group',parentId:'group'});
  layer(doc,'cover',{parentId:'nested'});layer(doc,'top',{parentId:'nested'});
  cel(doc,'below','first',[128,128,128,255]);cel(doc,'cover','first',[255,255,255,255]);cel(doc,'top','first',[0,128,255,255]);
  assert.deepEqual(pixels(doc),[64,96,128,255]);
  timeline.setLayerLocked(doc,'group',true);assert.equal(timeline.isLayerEffectivelyLocked(doc,'top'),true);
  assert.deepEqual(pixels(doc),[64,96,128,255]);
  group.visible=false;assert.deepEqual(pixels(doc),[128,128,128,255]);
  timeline.setLayerLocked(doc,'group',false);assert.equal(timeline.isLayerEffectivelyLocked(doc,'top'),false);
});

test('参考层仅编辑可见，Cel 偏移被裁剪至画布',()=>{
  const doc=makeDoc(['first'],2);layer(doc,'reference',{kind:'reference'});
  cel(doc,'reference','first',[0,255,0,255,255,0,0,255]).x=-1;
  assert.deepEqual(pixels(doc,'first','edit'),[255,0,0,255,0,0,0,0]);
  assert.deepEqual(pixels(doc),[0,0,0,0,0,0,0,0]);
});

test('Cel 创建、替换、链接、深拷贝和清理共享缓冲',()=>{
  const doc=makeDoc(['first','second']);layer(doc,'paint');
  const first=cel(doc,'paint','first',[1,2,3,255]);cel(doc,'paint','second',[4,5,6,255]);
  const second=timeline.linkCel(doc,first,'second');
  assert.equal(first.bufferId,second.bufferId);assert.equal(doc.buffers.length,1);
  assert.equal(timeline.getCel(doc,'paint','second'),second);
  assert.throws(()=>timeline.copyCel(doc,first,'second',first.bufferId),{message:'editor.timeline.invalidBuffer'});
  assert.equal(timeline.getCel(doc,'paint','second'),second);
  timeline.unlinkCel(doc,second,'separate');buffer(doc,second.bufferId).rgba[0]=19;
  assert.equal(buffer(doc,first.bufferId).rgba[0],1);
  const replaced=timeline.setCel(doc,{...second,bufferId:first.bufferId,x:1});
  assert.equal(replaced.x,1);assert.equal(buffer(doc,'separate'),undefined);
  timeline.clearCel(doc,'paint','first');assert.equal(doc.buffers.length,1);
  timeline.clearCel(doc,'paint','second');assert.equal(doc.buffers.length,0);
});

test('复制帧保留独立时长，支持独立或链接像素，删除帧清理 Cel',()=>{
  const doc=makeDoc();layer(doc,'paint');const source=cel(doc,'paint','first',[1,2,3,255]);
  const copy=timeline.duplicateFrame(doc,'first','copy');copy.durationMs=230;
  assert.equal(doc.frames[0].durationMs,100);
  const copied=timeline.getCel(doc,'paint','copy');assert.notEqual(copied.bufferId,source.bufferId);
  assert.deepEqual(pixels(doc,'copy'),pixels(doc));
  timeline.duplicateFrame(doc,'first','link',true);assert.equal(timeline.getCel(doc,'paint','link').bufferId,source.bufferId);
  timeline.addFrame(doc,{id:'blank',durationMs:50});assert.deepEqual(pixels(doc,'blank'),[0,0,0,0]);
  assert.equal(timeline.removeFrame(doc,'copy'),true);assert.equal(buffer(doc,copied.bufferId),undefined);
  assert.equal(timeline.getCel(doc,'paint','copy'),undefined);
});

test('调整兄弟层顺序、移动入组、拒绝循环并递归删除组',()=>{
  const doc=makeDoc();layer(doc,'red');layer(doc,'blue');layer(doc,'group',{kind:'group'});layer(doc,'nested',{kind:'group',parentId:'group'});
  cel(doc,'red','first',[255,0,0,255]);cel(doc,'blue','first',[0,0,255,255]);
  assert.deepEqual(pixels(doc),[0,0,255,255]);
  timeline.moveLayer(doc,'blue',null,0);assert.deepEqual(pixels(doc),[255,0,0,255]);
  timeline.moveLayer(doc,'blue','nested');assert.deepEqual(pixels(doc),[0,0,255,255]);
  assert.throws(()=>timeline.moveLayer(doc,'group','nested'),{message:'editor.timeline.cyclicGroup'});
  timeline.removeLayer(doc,'group');assert.deepEqual(doc.layers.map(item=>item.id),['red']);
  assert.equal(doc.buffers.length,1);
});

test('标签三种播放方向及插入、删除帧时区间更新',()=>{
  const doc=makeDoc(['one','two','three','four']);
  const tag={id:'tag',name:'标签',fromFrameIndex:1,toFrameIndex:3,direction:'forward'};
  const order=()=>[...timeline.getTagPlaybackOrder(doc,'tag')];
  timeline.setTag(doc,tag);assert.deepEqual(order(),['two','three','four']);
  timeline.setTag(doc,{...tag,direction:'reverse'});assert.deepEqual(order(),['four','three','two']);
  timeline.setTag(doc,{...tag,direction:'pingpong'});assert.deepEqual(order(),['two','three','four','three']);
  timeline.addFrame(doc,{id:'inserted',durationMs:10},1);timeline.removeFrame(doc,'three');assert.deepEqual(order(),['two','four']);
  timeline.removeFrame(doc,'two');assert.deepEqual(order(),['four']);
  timeline.removeFrame(doc,'four');assert.deepEqual(order(),[]);
  timeline.setTag(doc,{...tag,toFrameIndex:1});timeline.removeTag(doc,'tag');assert.deepEqual(order(),[]);
  assert.deepEqual([...timeline.getTagPlaybackOrder(doc)],['one','inserted']);
});

test('多帧洋葱皮前红后蓝、距离衰减、不含当前帧与参考层',()=>{
  const doc=makeDoc(['far','near','current','next'],4);layer(doc,'paint');layer(doc,'ref',{kind:'reference'});
  cel(doc,'paint','far',[7,7,7,255]);cel(doc,'paint','near',[7,7,7,255]).x=1;
  cel(doc,'paint','next',[7,7,7,255]).x=2;cel(doc,'paint','current',[7,7,7,255]).x=3;
  cel(doc,'ref','near',[7,7,7,255]).x=3;
  assert.deepEqual([...timeline.computeOnionSkin(doc,2,2,1,0.5)],[255,0,0,64,255,0,0,128,0,0,255,128,0,0,0,0]);
});

test('像素历史稳定绑定缓冲，结构撤销解除链接后恢复共享',()=>{
  const doc=makeDoc(['first','linked','other'],2);layer(doc,'paint');
  const first=cel(doc,'paint','first',[1,2,3,255]),linked=timeline.linkCel(doc,first,'linked');
  const other=cel(doc,'paint','other',[9,9,9,255]);const history=new timeline.History();
  const before=Uint8ClampedArray.of(0,0,0,0),after=Uint8ClampedArray.of(4,5,6,255);
  buffer(doc,first.bufferId).rgba.set(after,4);
  history.push({kind:'pixels',bufferId:first.bufferId,dirtyRect:{x:1,y:0,w:1,h:1},before,after});
  const structureBefore=timeline.snapshot(doc);timeline.unlinkCel(doc,linked,'separate');
  history.push({kind:'structure',before:structureBefore,after:timeline.snapshot(doc)});
  assert.equal(history.undo(doc),true);assert.equal(timeline.getCel(doc,'paint','linked').bufferId,first.bufferId);
  assert.equal(history.undo(doc),true);assert.deepEqual(pixels(doc,'linked'),[1,2,3,255,0,0,0,0]);
  assert.equal(buffer(doc,other.bufferId).rgba[0],9);
  assert.equal(history.redo(doc),true);assert.deepEqual(pixels(doc,'linked'),[1,2,3,255,4,5,6,255]);
  assert.equal(history.redo(doc),true);assert.equal(timeline.getCel(doc,'paint','linked').bufferId,'separate');
});

test('撤销历史同时执行 40 步与字节上限，分支编辑清除重做',()=>{
  const doc=makeDoc();layer(doc,'paint');const {bufferId}=cel(doc,'paint','first',[0,0,0,255]);
  const entry={kind:'pixels',bufferId,dirtyRect:{x:0,y:0,w:1,h:1},before:Uint8ClampedArray.of(0,0,0,255),after:Uint8ClampedArray.of(1,0,0,255)};
  const full=new timeline.History();for(let count=0;count<41;count++)full.push(entry);
  for(let count=0;count<40;count++)assert.equal(full.undo(doc),true);
  assert.equal(full.undo(doc),false);
  const limited=new timeline.History(8);limited.push(entry);limited.push(entry);
  assert.equal(limited.undo(doc),true);assert.equal(limited.undo(doc),false);
  limited.push(entry);assert.equal(limited.redo(doc),false);
  const oversized=new timeline.History(7);oversized.push(entry);assert.equal(oversized.undo(doc),false);
});
