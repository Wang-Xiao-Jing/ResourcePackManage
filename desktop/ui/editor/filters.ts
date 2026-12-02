namespace EditorCore{
  export function outline(source:Uint8ClampedArray,width:number,height:number,selection:Selection,color:readonly number[],radius:number,diagonal:boolean){
    const result=new Uint8ClampedArray(source);
    radius=Math.max(1,Math.min(4,Math.round(radius)||1));
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const offset=(y*width+x)*4;
      if(source[offset+3]||!EditorCore.contains(selection,x,y))continue;
      let found=false;
      for(let dy=-radius;dy<=radius&&!found;dy++)for(let dx=-radius;dx<=radius;dx++){
        if(!diagonal&&Math.abs(dx)+Math.abs(dy)>radius)continue;
        const col=x+dx,row=y+dy;
        if(col>=0&&row>=0&&col<width&&row<height&&source[(row*width+col)*4+3]){found=true;break;}
      }
      if(found)result.set(color,offset);
    }
    return result;
  }
  export function adjustColor(source:Uint8ClampedArray,width:number,height:number,selection:Selection,hue:number,saturation:number,lightness:number,mode:'hsl'|'hsv'){
    const result=new Uint8ClampedArray(source),clamp=(value:number)=>Math.max(0,Math.min(1,value));
    if(!hue&&!saturation&&!lightness)return result;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const offset=(y*width+x)*4;
      if(!source[offset+3]||!EditorCore.contains(selection,x,y))continue;
      const red=source[offset],green=source[offset+1],blue=source[offset+2];
      const value=mode==='hsv'?EditorCore.rgbToHsv(red,green,blue):EditorCore.rgbToHsl(red,green,blue);
      const angle=((value.h+hue)%360+360)%360,sat=clamp(value.s+saturation/100);
      result.set('v' in value?EditorCore.hsvToRgb(angle,sat,clamp(value.v+lightness/100)):EditorCore.hslToRgb(angle,sat,clamp(value.l+lightness/100)),offset);
    }
    return result;
  }
  export function bayerThreshold(x:number,y:number,size:2|4|8){
    let rank=0;
    for(let bit=1;bit<size;bit*=2){
      const col=(x&bit)!==0,row=(y&bit)!==0;
      rank=rank*4+(row?(col?1:3):(col?2:0));
    }
    return (rank+0.5)/(size*size);
  }
  export function bayerDither(source:Uint8ClampedArray,width:number,height:number,selection:Selection,palette:readonly number[][],size:2|4|8,strength:number,twoColor:boolean){
    const result=new Uint8ClampedArray(source);
    if(!palette.length)return result;
    const intensity=Math.max(0,Math.min(1,strength));
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const offset=(y*width+x)*4;
      if(!source[offset+3]||!EditorCore.contains(selection,x,y))continue;
      const threshold=bayerThreshold(x,y,size);
      if(twoColor&&palette.length>=2){
        const luminance=(0.299*source[offset]+0.587*source[offset+1]+0.114*source[offset+2])/255;
        result.set(palette[Number(luminance>=0.5+(threshold-0.5)*intensity)],offset);continue;
      }
      let best=palette[0],distance=Infinity;
      const bias=(threshold-0.5)*255*intensity;
      for(const color of palette){
        let candidate=0;
        for(let channel=0;channel<3;channel++)candidate+=(source[offset+channel]+bias-color[channel])**2;
        if(candidate<distance){distance=candidate;best=color;}
      }
      result.set(best,offset);
    }
    return result;
  }
  export function trimBounds(frames:readonly (readonly Layer[])[],width:number,height:number):Rect|null{
    let left=width,top=height,right=-1,bottom=-1;
    for(const frame of frames)for(const layer of frame){
      if(!layer.visible||layer.opacity<=0)continue;
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        if(!layer.pixels[(y*width+x)*4+3])continue;
        left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      }
    }
    return right<0?null:{x:left,y:top,w:right-left+1,h:bottom-top+1};
  }
  export function cropPixels(source:Uint8ClampedArray,width:number,bounds:Rect){
    const result=new Uint8ClampedArray(bounds.w*bounds.h*4);
    for(let row=0;row<bounds.h;row++){
      const offset=((row+bounds.y)*width+bounds.x)*4;
      result.set(source.subarray(offset,offset+bounds.w*4),row*bounds.w*4);
    }
    return result;
  }
  export function histogram(src:Uint8ClampedArray,width:number,height:number,inSelection:(x:number,y:number)=>boolean){
    const bins=new Uint32Array(256);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if(!inSelection(x,y))continue;
      const i=(y*width+x)*4;if(src[i+3]===0)continue;
      const lum=Math.round(0.299*src[i]+0.587*src[i+1]+0.114*src[i+2]);
      bins[lum]++;
    }
    let peak=1;for(let i=0;i<256;i++)if(bins[i]>peak)peak=bins[i];
    return {bins,peak};
  }
  export function recolorTargets(px:Uint8ClampedArray,width:number,height:number,[sr,sg,sb]:[number,number,number],inSelection:(x:number,y:number)=>boolean){
    const hits:number[]=[];
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if(!inSelection(x,y))continue;
      const i=(y*width+x)*4;
      if(px[i+3]>0&&px[i]===sr&&px[i+1]===sg&&px[i+2]===sb)hits.push(i);
    }
    return hits;
  }
  export function replaceColors(px:Uint8ClampedArray,hits:number[],[dr,dg,db]:[number,number,number]){
    for(const i of hits){px[i]=dr;px[i+1]=dg;px[i+2]=db;}
  }
  export function computeLevels(src:Uint8ClampedArray,width:number,height:number,inSelection:(x:number,y:number)=>boolean,{inB,inW,gamma,outB,outW}:{inB:number;inW:number;gamma:number;outB:number;outW:number}){
    const out=new Uint8ClampedArray(src);
    const invGamma=1/gamma,inSpan=inW-inB,outSpan=outW-outB;
    const map=(v:number)=>{
      const norm=Math.max(0,Math.min(1,(v-inB)/inSpan));
      return Math.max(0,Math.min(255,Math.round(outB+Math.pow(norm,invGamma)*outSpan)));
    };
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if(!inSelection(x,y))continue;
      const i=(y*width+x)*4;if(out[i+3]===0)continue;
      out[i]=map(out[i]);out[i+1]=map(out[i+1]);out[i+2]=map(out[i+2]);
    }
    return out;
  }
  export function mapPalette(px:Uint8ClampedArray,width:number,height:number,palColors:[number,number,number][],mode:string,inSelection:(x:number,y:number)=>boolean){
    const sortedByLuma=[...palColors].sort((a,b)=>(0.299*a[0]+0.587*a[1]+0.114*a[2])-(0.299*b[0]+0.587*b[1]+0.114*b[2]));
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if(!inSelection(x,y))continue;
      const i=(y*width+x)*4;if(px[i+3]===0)continue;
      let best:[number,number,number]=palColors[0];
      if(mode==='luma'){
        const lum=(0.299*px[i]+0.587*px[i+1]+0.114*px[i+2])/255;
        best=sortedByLuma[Math.min(sortedByLuma.length-1,Math.floor(lum*sortedByLuma.length))];
      }else{
        let minD=Infinity;
        for(const c of palColors){
          const dr=px[i]-c[0],dg=px[i+1]-c[1],db=px[i+2]-c[2];
          const d=dr*dr+dg*dg+db*db;
          if(d<minD){minD=d;best=c;}
        }
      }
      px[i]=best[0];px[i+1]=best[1];px[i+2]=best[2];
    }
  }
  export function computeColorMerge(src:Uint8ClampedArray,tol:number){
    const out=new Uint8ClampedArray(src);
    const freq=new Map<number,{r:number;g:number;b:number;count:number}>();
    for(let i=0;i<src.length;i+=4){
      if(src[i+3]===0)continue;
      const k=(src[i]<<16)|(src[i+1]<<8)|src[i+2];
      const cur=freq.get(k);
      if(cur)cur.count++;else freq.set(k,{r:src[i],g:src[i+1],b:src[i+2],count:1});
    }
    const sorted=Array.from(freq.entries()).sort((a,b)=>b[1].count-a[1].count);
    const centers:{r:number;g:number;b:number}[]=[];
    const remap=new Map<number,[number,number,number]>();
    const t2=tol*tol*3;
    for(const [k,info] of sorted){
      let found:[number,number,number]|null=null;
      for(const c of centers){
        const dr=info.r-c.r,dg=info.g-c.g,db=info.b-c.b;
        if(dr*dr+dg*dg+db*db<=t2){found=[c.r,c.g,c.b];break;}
      }
      if(!found){centers.push({r:info.r,g:info.g,b:info.b});found=[info.r,info.g,info.b];}
      remap.set(k,found);
    }
    for(let i=0;i<out.length;i+=4){
      if(out[i+3]===0)continue;
      const hit=remap.get((out[i]<<16)|(out[i+1]<<8)|out[i+2]);
      if(hit){out[i]=hit[0];out[i+1]=hit[1];out[i+2]=hit[2];}
    }
    return {out,before:freq.size,after:centers.length};
  }
}
