const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const context=vm.createContext({Uint8Array,Uint8ClampedArray});
for(const name of ['math','selection','filters']){
  const source=readFileSync(join(__dirname,'../ui/editor',`${name}.ts`),'utf8');
  vm.runInContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
}
const core=context.EditorCore;
test('描边区分四向和八向，只采原图并限制写入选区',()=>{
  const source=new Uint8ClampedArray(25*4);source[51]=255;
  const ink=[255,0,0,255];
  const four=core.outline(source,5,5,null,ink,1,false),eight=core.outline(source,5,5,null,ink,1,true);
  assert.equal(four[27],0);assert.equal(eight[27],255);assert.equal(eight[3],0);
  const selected=core.createRectSelection({x:1,y:1,w:1,h:1});
  const clipped=core.outline(source,5,5,selected,ink,1,true);
  assert.deepEqual([...clipped].filter((alpha,index)=>index%4===3&&alpha),[255,255]);
});
test('HSL 和 HSV 旋转色相，保留 Alpha 与选区外像素',()=>{
  const source=Uint8ClampedArray.of(255,0,0,81,255,0,0,82);
  for(const mode of ['hsl','hsv'])assert.deepEqual([...core.adjustColor(source,2,1,core.createRectSelection({x:0,y:0,w:1,h:1}),120,0,0,mode)],[0,255,0,81,255,0,0,82]);
});
test('各 Bayer 矩阵阈值唯一且周期稳定，选区量化锚定画布',()=>{
  const source=new Uint8ClampedArray(64*4).fill(128),palette=[[0,0,0],[255,255,255]];
  for(const size of [2,4,8]){
    const values=new Set();
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const value=core.bayerThreshold(x,y,size);values.add(value);
      assert.equal(value,core.bayerThreshold(x+size,y+size,size));
    }
    assert.equal(values.size,size*size);
    const all=core.bayerDither(source,8,8,null,palette,size,1,false);
    const cropped=core.bayerDither(source,8,8,core.createRectSelection({x:1,y:1,w:1,h:1}),palette,size,1,false);
    assert.equal(cropped[36],all[36]);assert.ok([0,255].includes(all[36]));assert.equal(cropped[0],128);assert.equal(cropped[39],128);
  }
});
test('修剪取多帧可见图层并集，全透明返回空',()=>{
  const layer=(x,y,visible=true)=>{const pixels=new Uint8ClampedArray(16*4);if(x>=0)pixels[(y*4+x)*4+3]=255;return {pixels,visible,opacity:1};};
  const first=layer(1,1),second=layer(2,2);
  const bounds=core.trimBounds([[first,layer(0,0,false)],[second]],4,4);
  assert.deepEqual({...bounds},{x:1,y:1,w:2,h:2});
  assert.equal(core.cropPixels(second.pixels,4,bounds)[15],255);
  assert.equal(core.trimBounds([[layer(-1,0),layer(0,0,false)]],4,4),null);
});
