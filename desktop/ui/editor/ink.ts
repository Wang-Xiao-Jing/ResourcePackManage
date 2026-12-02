namespace EditorCore{
  export type Point={x:number;y:number};
  const stamps=new Map<string,Point[]>();
  export function brushStamp(size:number,shape:string):readonly Point[]{
    size=Math.max(1,Math.min(64,Math.round(size)||1));
    const key=`${shape}:${size}`,cached=stamps.get(key);
    if(cached)return cached;
    const points:Point[]=[],half=size/2,origin=Math.floor(size/2);
    for(let row=0;row<size;row++)for(let col=0;col<size;col++){
      if(shape==='circle'&&Math.hypot(col+0.5-half,row+0.5-half)>half)continue;
      points.push({x:col-origin,y:row-origin});
    }
    stamps.set(key,points);return points;
  }
  export function pixelPerfect(points:readonly Point[]):Point[]{
    const result:Point[]=[];
    for(const point of points){
      const middle=result.at(-1),first=result.at(-2);
      if(middle&&middle.x===point.x&&middle.y===point.y)continue;
      if(first&&middle&&Math.abs(first.x-point.x)===1&&Math.abs(first.y-point.y)===1&&
          Math.abs(first.x-middle.x)+Math.abs(first.y-middle.y)===1&&Math.abs(point.x-middle.x)+Math.abs(point.y-middle.y)===1)result.pop();
      result.push(point);
    }
    return result;
  }
  export function applyInk(pixels:Uint8ClampedArray,index:number,rgba:ArrayLike<number>,alphaLock:boolean,palette:readonly number[][]=[],shade=0){
    if(alphaLock&&!pixels[index+3])return;
    if(shade){
      if(!pixels[index+3])return;
      const current=palette.findIndex(color=>color[0]===pixels[index]&&color[1]===pixels[index+1]&&color[2]===pixels[index+2]);
      if(current<0)return;
      const next=palette[Math.max(0,Math.min(palette.length-1,current+shade))];
      pixels.set(next,index);return;
    }
    if(alphaLock&&!rgba[3])return;
    for(let channel=0;channel<(alphaLock?3:4);channel++)pixels[index+channel]=rgba[channel];
  }
}
