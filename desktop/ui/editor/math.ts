namespace EditorCore{
  export const MIN_ZOOM=0.25,MAX_ZOOM=64;
  export function clampZoom(z:number):number{
    return Math.max(MIN_ZOOM,Math.min(MAX_ZOOM,Math.round(z*100)/100));
  }
  export function formatZoom(z:number):string{
    return `${Math.round(z*100)}%`;
  }
  export function parseZoomInput(raw:string):number|null{
    const s=raw.trim().toLowerCase();
    if(!s)return null;
    if(s.endsWith('x')||s.endsWith('×')){
      const n=parseFloat(s.slice(0,-1));
      return Number.isFinite(n)&&n>0?clampZoom(n):null;
    }
    const clean=s.endsWith('%')?s.slice(0,-1):s;
    const n=parseFloat(clean);
    if(!Number.isFinite(n)||n<=0)return null;
    return clampZoom(n/100);
  }
  export function clampMirrorBounds(r:Rect,width:number,height:number):Rect{
    const x=Math.max(0,Math.min(width-1,Math.round(r.x)||0));
    const y=Math.max(0,Math.min(height-1,Math.round(r.y)||0));
    const w=Math.max(1,Math.min(width-x,Math.round(r.w)||1));
    const h=Math.max(1,Math.min(height-y,Math.round(r.h)||1));
    return {x,y,w,h};
  }
  export function rgbToHsv(r:number,g:number,b:number){
    r/=255;g/=255;b/=255;
    const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;
    let h=0;
    if(d){
      if(max===r)h=((g-b)/d)%6;
      else if(max===g)h=(b-r)/d+2;
      else h=(r-g)/d+4;
      h=Math.round(h*60);if(h<0)h+=360;
    }
    return {h,s:max?d/max:0,v:max};
  }
  export function hsvToRgb(h:number,s:number,v:number):[number,number,number]{
    const c=v*s,x=c*(1-Math.abs(((h/60)%2)-1)),m=v-c;
    let r=0,g=0,b=0;
    if(h<60){r=c;g=x;}else if(h<120){r=x;g=c;}else if(h<180){g=c;b=x;}
    else if(h<240){g=x;b=c;}else if(h<300){r=x;b=c;}else{r=c;b=x;}
    return [Math.round((r+m)*255),Math.round((g+m)*255),Math.round((b+m)*255)];
  }
  export function contrastInk(hex:string){
    const [r,g,b]=hexToRgb(hex);
    return (0.299*r+0.587*g+0.114*b)>138?'#12151c':'#f4f6fa';
  }
  export function rgbToHsl(r:number,g:number,b:number){
    const rf=r/255,gf=g/255,bf=b/255,max=Math.max(rf,gf,bf),min=Math.min(rf,gf,bf),d=max-min;
    let h=0,s=0;const l=(max+min)/2;
    if(d!==0){
      s=d/(1-Math.abs(2*l-1));
      if(max===rf)h=60*(((gf-bf)/d)%6);
      else if(max===gf)h=60*((bf-rf)/d+2);
      else h=60*((rf-gf)/d+4);
      if(h<0)h+=360;
    }
    return {h:Math.round(h),s,l};
  }
  export function hslToRgb(h:number,s:number,l:number):[number,number,number]{
    const c=(1-Math.abs(2*l-1))*s,x=c*(1-Math.abs(((h/60)%2)-1)),m=l-c/2;
    let r=0,g=0,b=0;
    if(h<60){r=c;g=x;}else if(h<120){r=x;g=c;}else if(h<180){g=c;b=x;}
    else if(h<240){g=x;b=c;}else if(h<300){r=x;b=c;}else{r=c;b=x;}
    return [Math.round((r+m)*255),Math.round((g+m)*255),Math.round((b+m)*255)];
  }
  export function rybHueToRgbHue(h:number){
    const a=((h%360)+360)%360;
    if(a<120)return a*0.5;
    if(a<180)return 60+(a-120);
    if(a<240)return 120+(a-180)*2;
    return a;
  }
  export function rgbHueToRybHue(h:number){
    const a=((h%360)+360)%360;
    if(a<60)return a*2;
    if(a<120)return 120+(a-60);
    if(a<240)return 180+(a-120)*0.5;
    return a;
  }
  export const hexToRgb=(hex:string):[number,number,number]=>{
    const clean=hex.replace(/^#/,'');
    const full=clean.length===3?clean.split('').map(c=>c+c).join(''):clean.padEnd(6,'0');
    const num=parseInt(full.slice(0,6),16);
    return [(num>>16)&255,(num>>8)&255,num&255];
  };
  export const rgbToHex=(r:number,g:number,b:number)=>'#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('');
  export function plotLine(x0:number,y0:number,x1:number,y1:number,plot:(x:number,y:number)=>void){
    let dx=Math.abs(x1-x0),dy=Math.abs(y1-y0),sx=x0<x1?1:-1,sy=y0<y1?1:-1,err=dx-dy;
    while(true){
      plot(x0,y0);
      if(x0===x1&&y0===y1)break;
      const e2=2*err;
      if(e2>-dy){err-=dy;x0+=sx;}
      if(e2<dx){err+=dx;y0+=sy;}
    }
  }
  export function plotMirrors(x:number,y:number,mb:Rect,mirrorAxisX:number,mirrorAxisY:number,mirrorFlags:{x:boolean;y:boolean;d1:boolean;d2:boolean},plotOne:(x:number,y:number)=>void){
    const inMb=(px:number,py:number)=>px>=mb.x&&px<mb.x+mb.w&&py>=mb.y&&py<mb.y+mb.h;
    if(!inMb(x,y))return;
    const plotM=(px:number,py:number)=>{if(inMb(px,py))plotOne(px,py);};
    const mx=Math.round(2*mirrorAxisX-x-1);
    const my=Math.round(2*mirrorAxisY-y-1);
    if(mirrorFlags.x)plotM(mx,y);
    if(mirrorFlags.y)plotM(x,my);
    if(mirrorFlags.x&&mirrorFlags.y)plotM(mx,my);
    if(mirrorFlags.d1)plotM(Math.round(mirrorAxisX-mirrorAxisY+y),Math.round(mirrorAxisY-mirrorAxisX+x));
    if(mirrorFlags.d2)plotM(Math.round(mirrorAxisX+mirrorAxisY-1-y),Math.round(mirrorAxisX+mirrorAxisY-1-x));
  }
}
