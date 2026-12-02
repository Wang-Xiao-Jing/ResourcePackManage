namespace EditorCore{
  export type FloatingSelection={source:NonNullable<Selection>|null;pixels:Uint8ClampedArray;mask:Uint8Array;width:number;height:number;x:number;y:number;scale:number;flipX:boolean;flipY:boolean;angle:number};
  function floatingGeometry(item:FloatingSelection){
    const radians=item.angle*Math.PI/180,cos=Math.cos(radians),sin=Math.sin(radians);
    const scaledW=Math.max(1,Math.round(item.width*item.scale)),scaledH=Math.max(1,Math.round(item.height*item.scale));
    const rotatedW=Math.ceil(Math.abs(cos)*scaledW+Math.abs(sin)*scaledH-1e-9),rotatedH=Math.ceil(Math.abs(sin)*scaledW+Math.abs(cos)*scaledH-1e-9);
    return {cos,sin,scaledW,scaledH,rotatedW,rotatedH};
  }
  export function floatingContains(item:FloatingSelection,x:number,y:number){
    const {rotatedW,rotatedH}=floatingGeometry(item);
    return x>=item.x&&y>=item.y&&x<item.x+rotatedW&&y<item.y+rotatedH;
  }
  export function liftSelection(pixels:Uint8ClampedArray,width:number,selection:NonNullable<Selection>):FloatingSelection{
    const {bbox,mask}=selection,data=new Uint8ClampedArray(mask.length*4);
    for(let row=0;row<bbox.h;row++)for(let col=0;col<bbox.w;col++){
      const index=row*bbox.w+col,start=((row+bbox.y)*width+col+bbox.x)*4;
      if(mask[index])data.set(pixels.subarray(start,start+4),index*4);
    }
    return {source:selection,pixels:data,mask,width:bbox.w,height:bbox.h,x:bbox.x,y:bbox.y,scale:1,flipX:false,flipY:false,angle:0};
  }
  export function discardFloatingPixels(base:Uint8ClampedArray,width:number,source:NonNullable<Selection>){
    const result=new Uint8ClampedArray(base),{bbox,mask}=source;
    for(let row=0;row<bbox.h;row++)for(let col=0;col<bbox.w;col++){
      if(!mask[row*bbox.w+col])continue;
      const offset=((row+bbox.y)*width+col+bbox.x)*4;
      result.fill(0,offset,offset+4);
    }
    return result;
  }
  function forFloatingSamples(bounds:Rect,geometry:ReturnType<typeof floatingGeometry>,floating:FloatingSelection,visit:(x:number,y:number,index:number)=>void){
    const {cos,sin,scaledW,scaledH,rotatedW,rotatedH}=geometry;
    const factor=floating.angle%90===0?1:8;
    const keys=new Map<number,number>();
    let samples=new Uint32Array(floating.mask.length),sampleWidth=floating.width,sampleHeight=floating.height;
    for(let index=0;index<samples.length;index++){
      if(!floating.mask[index])continue;
      const offset=index*4;
      const key=floating.pixels[offset]*16777216+floating.pixels[offset+1]*65536+floating.pixels[offset+2]*256+floating.pixels[offset+3];
      if(!keys.has(key))keys.set(key,index+1);
      samples[index]=keys.get(key)!;
    }
    for(let scale=1;scale<factor;scale*=2){
      const stride=sampleWidth*2,next=new Uint32Array(samples.length*4);
      for(let row=0;row<sampleHeight;row++)for(let col=0;col<sampleWidth;col++){
        const index=row*sampleWidth+col,center=samples[index];
        const north=row>0?samples[index-sampleWidth]:center,south=row+1<sampleHeight?samples[index+sampleWidth]:center;
        const west=col>0?samples[index-1]:center,east=col+1<sampleWidth?samples[index+1]:center;
        const target=row*2*stride+col*2,edge=north!==south&&west!==east;
        next[target]=edge&&west===north?west:center;
        next[target+1]=edge&&north===east?east:center;
        next[target+stride]=edge&&west===south?west:center;
        next[target+stride+1]=edge&&south===east?east:center;
      }
      samples=next;sampleWidth*=2;sampleHeight*=2;
    }
    for(let y=bounds.y;y<bounds.y+bounds.h;y++)for(let x=bounds.x;x<bounds.x+bounds.w;x++){
      const dx=x-floating.x+0.5-rotatedW/2,dy=y-floating.y+0.5-rotatedH/2;
      const sampleX=(cos*dx+sin*dy+scaledW/2)*sampleWidth/scaledW;
      const sampleY=(-sin*dx+cos*dy+scaledH/2)*sampleHeight/scaledH;
      let col=Math.floor(sampleX),row=Math.floor(sampleY);
      if(col<0||row<0||col>=sampleWidth||row>=sampleHeight)continue;
      if(floating.flipX)col=sampleWidth-col-1;
      if(floating.flipY)row=sampleHeight-row-1;
      const index=samples[row*sampleWidth+col]-1;
      if(index>=0)visit(x,y,index);
    }
  }
  export function renderFloating(base:Uint8ClampedArray,width:number,height:number,floating:FloatingSelection,onSelection?:(selection:Selection)=>void){
    const source=floating.source,geometry=floatingGeometry(floating);
    const result=source?discardFloatingPixels(base,width,source):new Uint8ClampedArray(base);
    const x=Math.max(0,floating.x),y=Math.max(0,floating.y);
    const bbox={x,y,w:Math.max(0,Math.min(width,floating.x+geometry.rotatedW)-x),h:Math.max(0,Math.min(height,floating.y+geometry.rotatedH)-y)};
    const mask=onSelection&&bbox.w&&bbox.h?new Uint8Array(bbox.w*bbox.h):null;
    let sampled=false;
    if(bbox.w&&bbox.h)forFloatingSamples(bbox,geometry,floating,(col,row,index)=>{
      result.set(floating.pixels.subarray(index*4,index*4+4),(row*width+col)*4);
      if(mask)mask[(row-y)*bbox.w+col-x]=1;
      sampled=true;
    });
    onSelection?.(sampled&&mask?{bbox,mask}:null);
    return result;
  }
  export function finishFloatingEdit(base:Uint8ClampedArray<ArrayBuffer>,width:number,height:number,floating:FloatingSelection,commit:boolean,saveUndo:()=>void){
    if(!commit)return base;
    const result=renderFloating(base,width,height,floating);
    saveUndo();return result;
  }
}
