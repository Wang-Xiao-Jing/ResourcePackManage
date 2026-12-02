namespace EditorCore {
  const tileSize=32;
  export type InkTool=Extract<Tool,'pencil'|'eraser'|'line'|'rect'|'ellipse'|'fill'|'gradient'|'blur'|'smudge'|'spray'|'curve'|'rectFilled'|'ellipseFilled'|'contour'|'polygonFill'|'jumble'>;
  export type InkTile={region:Rect;pixels:Uint8ClampedArray<ArrayBuffer>;mask:Uint8Array};
  export type InkCandidate={tiles:Map<number,InkTile>;width:number;height:number;changed:boolean};
  type ReadPixel=(x:number,y:number)=>ArrayLike<number>;
  type InkOptions={
    tool:InkTool;width:number;height:number;read:ReadPixel;start:Point;end:Point;points:readonly Point[];
    selection:Selection;alphaLock:boolean;perfect:boolean;filled?:boolean;palette:readonly number[][];shade:number;
    controls?:readonly Point[];sprayWidth?:number;sprayDensity?:number;seed?:number;
    foreground:readonly number[];background:readonly number[];tileX:boolean;tileY:boolean;
    stamp:(x:number,y:number,plot:(x:number,y:number)=>void)=>void;
  };
  type GradientOptions=Pick<InkOptions,'selection'|'read'|'foreground'|'background'|'start'|'end'|'alphaLock'|'shade'|'palette'>;
  export type GradientWorkspace=Map<Rect,{rgba:Uint8ClampedArray<ArrayBuffer>;composition:Map<string|null,Uint8ClampedArray<ArrayBuffer>>;before:Uint8ClampedArray<ArrayBuffer>}>;
  function gradientPixel(value:Uint8ClampedArray,options:GradientOptions,x:number,y:number){
    const {start,end,foreground,background}=options,amount=EditorCore.gradientAmount(start,end,x,y);
    for(let channel=0;channel<4;channel++)value[channel]=Math.round(foreground[channel]+(background[channel]-foreground[channel])*amount);
  }
  export function visibleSpriteRegions(view:Rect,screenWidth:number,screenHeight:number,width:number,height:number,cols=1,rows=1):Rect[]{
    function intervals(start:number,length:number,step:number,size:number,count:number){
      const spans:{start:number;end:number}[]=[];
      for(let index=0;index<count;index++){
        const first=Math.max(0,Math.floor((start-index*step)*size/step));
        const last=Math.min(size,Math.ceil((start+length-index*step)*size/step));
        if(first<last)spans.push({start:first,end:last});
      }
      spans.sort((first,second)=>first.start-second.start);
      const merged:typeof spans=[];
      for(const span of spans){
        const prior=merged.at(-1);
        if(prior&&span.start<=prior.end)prior.end=Math.max(prior.end,span.end);
        else merged.push(span);
      }
      return merged;
    }
    const horizontal=intervals(view.x,view.w,screenWidth,width,cols),vertical=intervals(view.y,view.h,screenHeight,height,rows);
    return vertical.flatMap(row=>horizontal.map(col=>({x:col.start,y:row.start,w:col.end-col.start,h:row.end-row.start})));
  }

  export function composeGradientPreview(doc:TimelineDoc,frameId:string,layerId:string,options:GradientOptions,workspace:GradientWorkspace){
    const tiles=new Map<Rect,Uint8ClampedArray<ArrayBuffer>>();
    const value=new Uint8ClampedArray(4);
    for(const [region,{rgba,composition,before}] of workspace){
      for(let row=0;row<region.h;row++)for(let col=0;col<region.w;col++){
        const x=region.x+col,y=region.y+row,index=row*region.w+col,offset=index*4;
        rgba.set(options.read(x,y),offset);
        if(EditorCore.contains(options.selection,x,y)){
          gradientPixel(value,options,x,y);
          EditorCore.applyInk(rgba,offset,value,options.alphaLock,options.palette,options.shade);
        }
      }
      const after=EditorCore.composeFrame(doc,frameId,'edit',region,{layerId,rgba},composition);
      for(let offset=0;offset<after.length;offset+=4){
        if(visiblePixelDiff(before,after,offset)){tiles.set(region,after);break;}
      }
    }
    const touches=(x:number,y:number)=>x>=0&&y>=0&&x<doc.width&&y<doc.height&&EditorCore.contains(options.selection,x,y);
    const edges=shouldOutlineInk('gradient',options.foreground[3],Boolean(tiles.size))
      ?Array.from(workspace.keys()).flatMap(region=>EditorCore.traceMaskEdges(region,touches)):[];
    return {tiles,edges};
  }
  const clearPixel=new Uint8ClampedArray(4);
  const tileKey=(x:number,y:number,width:number)=>Math.floor(y/tileSize)*Math.ceil(width/tileSize)+Math.floor(x/tileSize);
  export function visiblePixelDiff(first:ArrayLike<number>,second:ArrayLike<number>,offset=0){
    return first[offset+3]!==second[offset+3]||Boolean(first[offset+3]&&(first[offset]!==second[offset]||first[offset+1]!==second[offset+1]||first[offset+2]!==second[offset+2]));
  }
  export function shouldOutlineInk(tool:InkTool,alpha:number,changed:boolean){return tool==='eraser'||!alpha||!changed;}
  function tileOffset(tile:InkTile,x:number,y:number){return (y-tile.region.y)*tile.region.w+x-tile.region.x;}
  export function candidateTouches(candidate:InkCandidate,x:number,y:number){
    const tile=candidate.tiles.get(tileKey(x,y,candidate.width));
    return Boolean(tile?.mask[tileOffset(tile,x,y)]);
  }
  export function candidateOutline(candidate:InkCandidate):Selection{
    if(!candidate.tiles.size)return null;
    let left=candidate.width,top=candidate.height,right=0,bottom=0;
    for(const {region} of candidate.tiles.values()){
      left=Math.min(left,region.x);top=Math.min(top,region.y);right=Math.max(right,region.x+region.w);bottom=Math.max(bottom,region.y+region.h);
    }
    const bbox={x:left,y:top,w:right-left,h:bottom-top},mask=new Uint8Array(bbox.w*bbox.h);
    for(const {region,mask:tile} of candidate.tiles.values())for(let row=0;row<region.h;row++){
      mask.set(tile.subarray(row*region.w,(row+1)*region.w),(region.y+row-top)*bbox.w+region.x-left);
    }
    return {bbox,mask};
  }
  export function computeInkCandidate(options:InkOptions):InkCandidate{
    const {tool,width,height,selection,read,foreground,background,alphaLock,shade,palette,start,end,points,perfect,tileX,tileY,stamp}=options;
    const tiles=new Map<number,InkTile>(),scratch=new Uint8ClampedArray(4);
    let changed=false;
    const eligible=(x:number,y:number)=>x>=0&&y>=0&&x<width&&y<height&&EditorCore.contains(selection,x,y);
    const readPatch=(x:number,y:number)=>{
      const tile=tiles.get(tileKey(x,y,width));
      if(tile){
        const offset=tileOffset(tile,x,y);
        if(tile.mask[offset])return tile.pixels.subarray(offset*4,offset*4+4);
      }
      return read(x,y);
    };
    function plot(x:number,y:number,rgba:ArrayLike<number>){
      if(tileX)x=((x%width)+width)%width;
      if(tileY)y=((y%height)+height)%height;
      if(!eligible(x,y))return;
      const key=tileKey(x,y,width);
      let tile=tiles.get(key);
      if(!tile){
        const left=x-x%tileSize,top=y-y%tileSize,w=Math.min(tileSize,width-left),h=Math.min(tileSize,height-top);
        tile={region:{x:left,y:top,w,h},pixels:new Uint8ClampedArray(w*h*4),mask:new Uint8Array(w*h)};
        tiles.set(key,tile);
      }
      const offset=tileOffset(tile,x,y),before=tile.mask[offset]?tile.pixels.subarray(offset*4,offset*4+4):read(x,y);
      scratch.set(before);
      EditorCore.applyInk(scratch,0,rgba,alphaLock,palette,tool==='eraser'||tool==='fill'?0:shade);
      changed||=visiblePixelDiff(before,scratch);
      tile.mask[offset]=1;
      tile.pixels.set(scratch,offset*4);
    }
    if(tool==='fill'){
      const seeds:Point[]=[];
      stamp(start.x,start.y,(x,y)=>seeds.push({x,y}));
      let visited:Uint8Array|undefined;
      for(const seed of seeds){
        if(tileX)seed.x=((seed.x%width)+width)%width;
        if(tileY)seed.y=((seed.y%height)+height)%height;
        const tile=tiles.get(tileKey(seed.x,seed.y,width));
        if(!eligible(seed.x,seed.y)||tile?.mask[tileOffset(tile,seed.x,seed.y)])continue;
        if(visited)visited.fill(0);else visited=new Uint8Array(width*height);
        const seen=visited,original=read(seed.x,seed.y),pending=[seed.y*width+seed.x];
        seen[pending[0]]=1;
        function add(x:number,y:number){
          if(tileX)x=((x%width)+width)%width;
          if(tileY)y=((y%height)+height)%height;
          if(!eligible(x,y))return;
          const index=y*width+x;
          if(!seen[index]){seen[index]=1;pending.push(index);}
        }
        while(pending.length){
          const index=pending.pop()!,x=index%width,y=Math.floor(index/width);
          if(visiblePixelDiff(original,read(x,y)))continue;
          plot(x,y,foreground);
          add(x-1,y);add(x+1,y);add(x,y-1);add(x,y+1);
        }
      }
    }else if(tool==='gradient'){
      const bounds=selection?.bbox??{x:0,y:0,w:width,h:height},value=new Uint8ClampedArray(4);
      for(let row=bounds.y;row<bounds.y+bounds.h;row++)for(let col=bounds.x;col<bounds.x+bounds.w;col++){
        gradientPixel(value,options,col,row);
        plot(col,row,value);
      }
    }else if(tool==='line'||tool==='rect'||tool==='ellipse'||tool==='rectFilled'||tool==='ellipseFilled'){
      EditorCore.rasterShape(tool==='rectFilled'?'rect':tool==='ellipseFilled'?'ellipse':tool,start,end,tool==='rectFilled'||tool==='ellipseFilled'||Boolean(options.filled),(x,y)=>stamp(x,y,(col,row)=>plot(col,row,foreground)));
    }else if(tool==='curve'){
      const visited=new Set<string>();
      EditorCore.rasterCurve(start,end,options.controls??[],(x,y)=>stamp(x,y,(col,row)=>{
        const id=`${col},${row}`;
        if(!visited.has(id)){visited.add(id);plot(col,row,foreground);}
      }));
    }else if(tool==='contour'||tool==='polygonFill'){
      const area=EditorCore.polygonSelection(points,width,height,tileX,tileY);
      if(area){
        const {bbox,mask}=area;
        for(let row=0;row<bbox.h;row++)for(let col=0;col<bbox.w;col++)if(mask[row*bbox.w+col])stamp(bbox.x+col,bbox.y+row,(x,y)=>plot(x,y,foreground));
      }
    }else{
      let seed=options.seed??1;
      const random=()=>{
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        return seed/4294967296;
      };
      let previous:Point|null=null;
      for(const point of perfect?EditorCore.pixelPerfect(points):points){
        if(tool==='spray'){
          for(let sample=0;sample<(options.sprayDensity??8);sample++){
            const angle=random()*Math.PI*2,radius=Math.sqrt(random())*(options.sprayWidth??8)/2;
            stamp(point.x+Math.round(Math.cos(angle)*radius),point.y+Math.round(Math.sin(angle)*radius),(col,row)=>plot(col,row,foreground));
          }
          continue;
        }
        if(tool==='jumble'){
          stamp(point.x,point.y,(x,y)=>{
            const col=tileX?(x%width+width)%width:x,row=tileY?(y%height+height)%height:y;
            if(!eligible(col,row))return;
            const sample=Math.floor(random()*8),delta=sample>=4?sample+1:sample;
            const nextX=col+delta%3-1,nextY=row+Math.floor(delta/3)-1;
            const otherX=tileX?(nextX%width+width)%width:nextX,otherY=tileY?(nextY%height+height)%height:nextY;
            if(!eligible(otherX,otherY))return;
            const original=Array.from(readPatch(col,row)),other=Array.from(readPatch(otherX,otherY));
            plot(col,row,other);plot(otherX,otherY,original);
          });
          continue;
        }
        const rgba=tool==='eraser'?clearPixel:tool==='smudge'||tool==='blur'?EditorCore.sampleInkAt(readPatch,width,height,point.x,point.y,tool==='smudge'?previous??point:null):foreground;
        stamp(point.x,point.y,(col,row)=>plot(col,row,rgba));
        previous=point;
      }
    }
    return {tiles,width,height,changed};
  }
  export function applyInkCandidate(pixels:Uint8ClampedArray,candidate:InkCandidate){
    for(const {region,mask,pixels:tile} of candidate.tiles.values())for(let row=0;row<region.h;row++)for(let col=0;col<region.w;col++){
      const index=row*region.w+col;
      if(mask[index])pixels.set(tile.subarray(index*4,index*4+4),((region.y+row)*candidate.width+region.x+col)*4);
    }
  }
  export function composeInkCandidate(doc:TimelineDoc,frameId:string,layerId:string,read:ReadPixel,candidate:InkCandidate){
    let changed=false;
    const tiles=new Map<Rect,Uint8ClampedArray<ArrayBuffer>>();
    if(candidate.changed)for(const tile of candidate.tiles.values()){
      const {region,mask,pixels}=tile;
      const rgba=new Uint8ClampedArray(pixels);
      for(let row=0;row<region.h;row++)for(let col=0;col<region.w;col++){
        const index=row*region.w+col;
        if(!mask[index])rgba.set(read(region.x+col,region.y+row),index*4);
      }
      const after=EditorCore.composeFrame(doc,frameId,'edit',region,{layerId,rgba});
      const before=EditorCore.composeFrame(doc,frameId,'edit',region);
      let differs=false;
      for(let offset=0;offset<after.length;offset+=4){
        if(visiblePixelDiff(before,after,offset)){differs=true;break;}
      }
      if(differs){tiles.set(region,after);changed=true;}
    }
    return {tiles,changed};
  }
}
