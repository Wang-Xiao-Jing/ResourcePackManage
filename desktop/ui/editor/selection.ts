namespace EditorCore{
  export type Selection={bbox:Rect;mask:Uint8Array}|null;
  export type SelectionMode='replace'|'add'|'subtract'|'intersect';
  export type MaskEdge={x1:number;y1:number;x2:number;y2:number};
  const outlines=new WeakMap<Uint8Array,{width:number;height:number;edges:MaskEdge[]}>();
  export function selectionEdges(mask:Uint8Array,width:number,height:number):readonly MaskEdge[]{
    const cached=outlines.get(mask);
    if(cached?.width===width&&cached.height===height)return cached.edges;
    const edges=traceMaskEdges({x:0,y:0,w:width,h:height},(x,y)=>x>=0&&y>=0&&x<width&&y<height&&Boolean(mask[y*width+x]));
    outlines.set(mask,{width,height,edges});
    return edges;
  }
  export function traceMaskEdges(bounds:Rect,marked:(x:number,y:number)=>boolean):MaskEdge[]{
    const edges:MaskEdge[]=[],right=bounds.x+bounds.w,bottom=bounds.y+bounds.h;
    for(let row=bounds.y;row<=bottom;row++){
      let start=bounds.x,direction=0;
      for(let col=bounds.x;col<=right;col++){
        const next=col===right?0:Number(marked(col,row))-Number(marked(col,row-1));
        if(next===direction)continue;
        if(direction)edges.push(direction>0?{x1:start,y1:row,x2:col,y2:row}:{x1:col,y1:row,x2:start,y2:row});
        start=col;direction=next;
      }
    }
    for(let col=bounds.x;col<=right;col++){
      let start=bounds.y,direction=0;
      for(let row=bounds.y;row<=bottom;row++){
        const next=row===bottom?0:Number(marked(col-1,row))-Number(marked(col,row));
        if(next===direction)continue;
        if(direction)edges.push(direction>0?{x1:col,y1:start,x2:col,y2:row}:{x1:col,y1:row,x2:col,y2:start});
        start=row;direction=next;
      }
    }
    return edges;
  }

  export function strokeMask(ctx:CanvasRenderingContext2D,selection:Selection,left:number,top:number,scaleX:number,scaleY:number,phase:number){
    if(!selection)return;
    const {bbox,mask}=selection;
    strokeMaskEdges(ctx,selectionEdges(mask,bbox.w,bbox.h),left+bbox.x*scaleX,top+bbox.y*scaleY,scaleX,scaleY,phase);
  }
  export function strokeMaskEdges(ctx:CanvasRenderingContext2D,edges:readonly MaskEdge[],x:number,y:number,scaleX:number,scaleY:number,phase:number){
    if(!edges.length)return;
    ctx.save();ctx.lineWidth=1.5;ctx.lineCap='butt';ctx.setLineDash([4,4]);ctx.beginPath();
    for(const edge of edges){
      ctx.moveTo(x+edge.x1*scaleX,y+edge.y1*scaleY);
      ctx.lineTo(x+edge.x2*scaleX,y+edge.y2*scaleY);
    }
    ctx.strokeStyle='#111';ctx.lineDashOffset=phase;ctx.stroke();
    ctx.strokeStyle='#fff';ctx.lineDashOffset=phase+4;ctx.stroke();
    ctx.restore();
  }
  export function createRectSelection(bbox:Rect):Selection{
    return bbox.w>0&&bbox.h>0?{bbox:{...bbox},mask:new Uint8Array(bbox.w*bbox.h).fill(1)}:null;
  }
  export function contains(selection:Selection,x:number,y:number):boolean{
    if(!selection)return true;
    const {bbox,mask}=selection;
    const col=x-bbox.x,row=y-bbox.y;
    return col>=0&&col<bbox.w&&row>=0&&row<bbox.h&&mask[row*bbox.w+col]===1;
  }
  const marked=(selection:Selection,x:number,y:number)=>selection!==null&&contains(selection,x,y);
  export function equalSelection(first:Selection,second:Selection){
    if(first===second)return true;
    if(!first||!second)return false;
    const {bbox,mask}=first,other=second.bbox;
    return bbox.x===other.x&&bbox.y===other.y&&bbox.w===other.w&&bbox.h===other.h&&mask.every((value,index)=>value===second.mask[index]);
  }
  export function ellipseSelection(bbox:Rect):Selection{
    const {w,h}=bbox,mask=new Uint8Array(w*h);
    for(let row=0;row<h;row++)for(let col=0;col<w;col++){
      mask[row*w+col]=Number(((2*col+1)/w-1)**2+((2*row+1)/h-1)**2<=1);
    }
    const result=compactMask(mask,w,h);
    if(result){result.bbox.x+=bbox.x;result.bbox.y+=bbox.y;}
    return result;
  }
  function selectionFrom(width:number,height:number,include:(x:number,y:number)=>boolean){
    const mask=new Uint8Array(width*height);
    for(let row=0;row<height;row++)for(let col=0;col<width;col++)mask[row*width+col]=Number(include(col,row));
    return compactMask(mask,width,height);
  }
  export function combineSelection(first:Selection,second:Selection,mode:SelectionMode,width:number,height:number):Selection{
    if(mode==='replace')return second;
    return selectionFrom(width,height,(x,y)=>{
      const left=marked(first,x,y),right=marked(second,x,y);
      if(mode==='add')return left||right;
      return left&&(mode==='intersect'?right:!right);
    });
  }
  export function invertSelection(selection:Selection,width:number,height:number){
    return selectionFrom(width,height,(x,y)=>!marked(selection,x,y));
  }
  export function modifySelection(selection:Selection,width:number,height:number,operation:'expand'|'contract'|'border'){
    if(!selection)return null;
    return selectionFrom(width,height,(x,y)=>{
      const center=marked(selection,x,y);
      const neighbors=[marked(selection,x-1,y),marked(selection,x+1,y),marked(selection,x,y-1),marked(selection,x,y+1)];
      if(operation==='expand')return center||neighbors.some(Boolean);
      return center&&(operation==='contract'?neighbors.every(Boolean):!neighbors.every(Boolean));
    });
  }
  function compactMask(mask:Uint8Array,width:number,height:number):Selection{
    let left=width,top=height,right=-1,bottom=-1;
    for(let row=0;row<height;row++)for(let col=0;col<width;col++){
      if(!mask[row*width+col])continue;
      left=Math.min(left,col);right=Math.max(right,col);
      top=Math.min(top,row);bottom=Math.max(bottom,row);
    }
    if(right<left)return null;
    const bbox={x:left,y:top,w:right-left+1,h:bottom-top+1};
    const result=new Uint8Array(bbox.w*bbox.h);
    for(let row=0;row<bbox.h;row++){
      const start=(row+top)*width+left;
      result.set(mask.subarray(start,start+bbox.w),row*bbox.w);
    }
    return {bbox,mask:result};
  }
  export function magicWandSelection(pixels:Uint8ClampedArray,width:number,height:number,x:number,y:number,tolerance:number,contiguous:boolean):Selection{
    if(x<0||x>=width||y<0||y>=height||!Number.isInteger(x)||!Number.isInteger(y))return null;
    const seed=y*width+x,offset=seed*4;
    const matches=(index:number)=>{
      const target=index*4;
      for(let channel=0;channel<4;channel++)if(Math.abs(pixels[target+channel]-pixels[offset+channel])>tolerance)return false;
      return true;
    };
    const mask=new Uint8Array(width*height);
    if(contiguous){
      const visited=new Uint8Array(mask.length),pending:number[]=[];
      const enqueue=(index:number)=>{
        if(visited[index])return;
        visited[index]=1;
        if(matches(index)){mask[index]=1;pending.push(index);}
      };
      enqueue(seed);
      while(pending.length){
        const index=pending.pop()!,col=index%width,row=Math.floor(index/width);
        if(col>0)enqueue(index-1);
        if(col+1<width)enqueue(index+1);
        if(row>0)enqueue(index-width);
        if(row+1<height)enqueue(index+width);
      }
    }else for(let index=0;index<mask.length;index++)if(matches(index))mask[index]=1;
    return compactMask(mask,width,height);
  }
  export function polygonSelection(points:readonly Point[],width:number,height:number,tileX=false,tileY=false):Selection{
    if(points.length<3)return null;
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const {x,y} of points){
      left=Math.min(left,x);right=Math.max(right,x+1);top=Math.min(top,y);bottom=Math.max(bottom,y+1);
    }
    if(!tileX){left=Math.max(0,left);right=Math.min(width,right);}
    if(!tileY){top=Math.max(0,top);bottom=Math.min(height,bottom);}
    if(left>=right||top>=bottom)return null;
    const area=lassoSelection(points.map(({x,y})=>({x:x-left+0.5,y:y-top+0.5})),right-left,bottom-top);
    if(!area)return null;
    const {bbox}=area;bbox.x+=left;bbox.y+=top;
    if(bbox.x>=0&&bbox.x+bbox.w<=width&&bbox.y>=0&&bbox.y+bbox.h<=height)return area;
    const mask=new Uint8Array(width*height);
    for(let row=0;row<bbox.h;row++)for(let col=0;col<bbox.w;col++)if(area.mask[row*bbox.w+col]){
      mask[((bbox.y+row)%height+height)%height*width+((bbox.x+col)%width+width)%width]=1;
    }
    return compactMask(mask,width,height);
  }
  export function lassoSelection(points:readonly Point[],width:number,height:number):Selection{
    if(points.length<3)return null;
    const mask=new Uint8Array(width*height);
    for(let row=0;row<height;row++){
      const scan=row+0.5,crossings:number[]=[];
      for(let index=0;index<points.length;index++){
        const first=points[index],second=points[(index+1)%points.length];
        if((first.y>scan)===(second.y>scan))continue;
        crossings.push(first.x+(scan-first.y)*(second.x-first.x)/(second.y-first.y));
      }
      crossings.sort((left,right)=>left-right);
      for(let index=0;index+1<crossings.length;index+=2){
        const start=Math.max(0,Math.ceil(crossings[index]-0.5));
        const end=Math.min(width,Math.ceil(crossings[index+1]-0.5));
        if(start<end)mask.fill(1,row*width+start,row*width+end);
      }
    }
    return compactMask(mask,width,height);
  }
}
