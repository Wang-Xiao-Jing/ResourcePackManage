const {test}=require('node:test');
const assert=require('node:assert/strict');
const {decodeAse,encodeAse,importSpriteSheet,exportSpriteSheet}=require('../tools/aseprite.cjs');
const {parseAnimationMcmeta,mergeAnimationMcmeta}=require('../tools/mcmeta.cjs');
const pixels=Uint8Array.of(255,10,20,180);
const layers=[{name:'组',type:1,childLevel:0,blendMode:2,opacity:185,visible:true,locked:true},{name:'画面',type:0,childLevel:1,blendMode:1,opacity:192,visible:false,locked:false,reference:true}];
const cel={layerIndex:1,width:1,height:1,x:-1,y:2,opacity:211,zIndex:-2,bufferId:'共享',pixels};
const palette=[{name:'红',rgba:[255,10,20,180]}];
const tags=[{name:'往返',from:0,to:1,direction:2,repeat:3,color:[0,0,0]}];
const document={width:3,height:3,layers,frames:[{durationMs:75,cels:[cel]},{durationMs:125,cels:[{...cel,x:1}]}],palette,tags};

test('ASE 往返保留图层层级、帧时长、共享像素、标签和色板',()=>{
  const bytes=encodeAse(document),{doc,warnings}=decodeAse(bytes);
  assert.deepEqual(warnings,[]);
  assert.deepEqual(doc.layers.map(({flags,...layer})=>layer),layers.map(layer=>({reference:false,...layer})));
  assert.deepEqual(doc.tags,tags);assert.deepEqual(doc.palette,palette);
  assert.deepEqual(doc.frames.map(frame=>frame.durationMs),[75,125]);
  const [first,second]=doc.frames.map(frame=>frame.cels[0]);
  assert.equal(first.bufferId,second.bufferId);assert.equal(first.pixels,second.pixels);
  assert.deepEqual({...first,bufferId:cel.bufferId},cel);assert.equal(second.x,1);
});

test('ASE 拒绝坏魔数、超限尺寸和解压总量，记录未知块',()=>{
  const raw=encodeAse(document),invalid=Buffer.from(raw);invalid.writeUInt16LE(0,4);
  assert.throws(()=>decodeAse(invalid),/魔数/);
  assert.throws(()=>decodeAse(raw,{maxWidth:2}),/宽度超限/);
  assert.throws(()=>decodeAse(raw,{maxDecodedBytes:3}),/累计解压/);
  const empty=encodeAse({width:1,height:1,layers:[],frames:[{cels:[]}]});
  const unknown=Buffer.concat([empty,Buffer.from([6,0,0,0,0x34,0x12])]);
  unknown.writeUInt32LE(unknown.length,0);unknown.writeUInt32LE(22,128);unknown.writeUInt16LE(1,134);unknown.writeUInt32LE(1,140);
  assert.deepEqual(decodeAse(unknown).warnings,['未支持的块 0x1234']);
});

test('精灵表按行或列排列往返，并保留透明填充帧',()=>{
  const frames=Array.from({length:3},(_,index)=>Uint8Array.of(index+1,0,0,255));
  for(const order of ['row-major','column-major']){
    const png=exportSpriteSheet(frames,1,1,{columns:2,order});
    const imported=importSpriteSheet(png,{cellW:1,cellH:1,order});
    assert.deepEqual(imported.frames.slice(0,3).map(frame=>frame.data),frames);
    assert.match(imported.warnings[0],/尾部 1 帧全透明/);
    const reverse=importSpriteSheet(png,{cellW:1,cellH:1,order:order==='row-major'?'column-major':'row-major'});
    assert.deepEqual(reverse.frames.map(frame=>frame.data[0]),[1,3,2,0]);
  }
});

test('逐帧元数据保留未知字段、舍入告警，并清除普通单帧动画',()=>{
  const old={custom:{keep:true},animation:{frametime:3,width:16,frames:[1,{index:0,time:2}]}};
  const parsed=parseAnimationMcmeta(JSON.stringify(old),2);
  assert.deepEqual(parsed,{frameDurationsMs:[150,100],frameOrder:[1,0],interpolate:false,frametimeTicks:3,extraMeta:{custom:{keep:true},animation:{width:16}}});
  const merged=mergeAnimationMcmeta(old,[74,126],{frameOrder:[1,0],interpolate:true});
  assert.deepEqual(JSON.parse(merged.jsonText),{custom:{keep:true},animation:{width:16,interpolate:true,frames:[{index:1,time:1},{index:0,time:3}]}});
  assert.equal(merged.warnings.length,2);
  assert.deepEqual(JSON.parse(mergeAnimationMcmeta({custom:1,animation:{frametime:3}},[50]).jsonText),{custom:1});
  assert.deepEqual(JSON.parse(mergeAnimationMcmeta(null,[100,100]).jsonText),{animation:{frametime:2}});
});
