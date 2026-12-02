namespace McmetaPreview {
  type Edge = 'left' | 'right' | 'top' | 'bottom';
  type Rect = {x:number,y:number,width:number,height:number};
  type Callbacks = {border:(edge:Edge,value:number)=>void,pick:()=>void,reset:()=>void};

  const edges:Edge[]=['left','right','top','bottom'];
  const targetLimit=1024;
  const sourceLimit=2048;
  const key='rce.mcmeta.preview.';

  function integer(value:unknown,fallback:number,min:number,max:number) {
    return typeof value==='number'&&Number.isFinite(value)
      ? Math.min(max,Math.max(min,Math.round(value))) : fallback;
  }

  function canvasSize(canvas:HTMLCanvasElement,width:number,height:number) {
    if(canvas.width!==width)canvas.width=width;
    if(canvas.height!==height)canvas.height=height;
  }

  function paint(ctx:CanvasRenderingContext2D,bitmap:CanvasImageSource,source:Rect,dest:Rect) {
    if(source.width>0&&source.height>0&&dest.width>0&&dest.height>0){
      ctx.drawImage(bitmap,source.x,source.y,source.width,source.height,dest.x,dest.y,dest.width,dest.height);
    }
  }

  export function create(host:HTMLElement,callbacks:Callbacks) {
    const events=new AbortController();
    let image:HTMLImageElement|null=null;
    let meta:any;
    let valid=false;
    let active:Rect|null=null;
    let nextFrame:Rect|null=null;
    let blend=0;
    let targetWidth=64;
    let targetHeight=64;
    let zoom=1;
    let automaticZoom=true;
    let targetEdited=false;
    let sourceDrag:{edge:Edge,pointer:number}|null=null;
    let resizeDrag:{pointer:number,x:number,y:number,width:number,height:number}|null=null;

    function node<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,className?:string) {
      const result=document.createElement(tag);
      if(className)result.className=className;
      parent.append(result);
      return result;
    }

    function label(parent:HTMLElement,tag:'span'|'h3'|'p',message:string,className?:string) {
      const result=node(parent,tag,className);
      result.textContent=t(key+message);
      return result;
    }

    function button(parent:HTMLElement,text:string,action:()=>void) {
      const result=node(parent,'button');
      result.type='button';
      result.textContent=t(key+text);
      result.addEventListener('click',action,{signal:events.signal});
      return result;
    }

    const root=node(host,'section','mcmp');
    const sourceHeading=node(root,'div','mcmp-heading');
    label(sourceHeading,'h3','source');
    const sourceInfo=node(sourceHeading,'span');
    const actions=node(root,'div','mcmp-actions');
    button(actions,'pick',callbacks.pick);
    button(actions,'reset',callbacks.reset);
    const empty=label(root,'p','empty','mcmp-empty');
    const sourceViewport=node(root,'div','mcmp-source-viewport');
    const sourceStage=node(sourceViewport,'div','mcmp-source');
    const sourceCanvas=node(sourceStage,'canvas');
    const outline=node(sourceStage,'div','mcmp-outline');
    const guides=new Map<Edge,HTMLButtonElement>();
    const edgeMessages={left:'borderLeft',right:'borderRight',top:'borderTop',bottom:'borderBottom'};

    const targetHeading=node(root,'div','mcmp-heading');
    label(targetHeading,'h3','target');
    const targetInfo=node(targetHeading,'span');
    const controls=node(root,'div','mcmp-controls');

    function numberInput(message:string,min:number,max:number,step:number,value:number,change:(value:number)=>void) {
      const field=node(controls,'label');
      label(field,'span',message);
      const input=node(field,'input');
      input.type='number';
      input.min=String(min);
      input.max=String(max);
      input.step=String(step);
      input.value=String(value);
      input.addEventListener('change',()=>change(input.valueAsNumber),{signal:events.signal});
      return input;
    }

    const widthInput=numberInput('width',1,targetLimit,1,targetWidth,value=>resize(value,targetHeight));
    const heightInput=numberInput('height',1,targetLimit,1,targetHeight,value=>resize(targetWidth,value));
    const zoomInput=numberInput('zoom',0.25,8,0.25,zoom,value=>{
      automaticZoom=false;
      if(Number.isFinite(value))zoom=Math.min(8,Math.max(0.25,value));
      renderTarget();
    });
    const targetViewport=node(root,'div','mcmp-target-viewport');
    const targetStage=node(targetViewport,'div','mcmp-target');
    const targetCanvas=node(targetStage,'canvas');
    const resizeHandle=node(targetStage,'button','mcmp-size-handle');
    resizeHandle.type='button';
    resizeHandle.setAttribute('aria-label',t(key+'resize'));
    resizeHandle.title=t(key+'resize');
    const mixed=document.createElement('canvas');
    const tile=document.createElement('canvas');

    function scaling() {
      const settings=valid?meta?.gui?.scaling:null;
      const type=typeof settings?.type==='string'?settings.type.replace(/^minecraft:/,''):'stretch';
      const width=integer(settings?.width,16,1,sourceLimit);
      const height=integer(settings?.height,16,1,sourceLimit);
      const border=(edge:Edge,max:number)=>integer(
        typeof settings?.border==='number'?settings.border:settings?.border?.[edge],0,0,max
      );
      const left=border('left',width-1);
      const top=border('top',height-1);
      return {
        type,width,height,stretchInner:settings?.stretch_inner===true,
        border:{left,right:border('right',width-left-1),top,bottom:border('bottom',height-top-1)}
      };
    }

    function sourceRect() {
      if(!image)return null;
      return active??{x:0,y:0,width:image.naturalWidth,height:image.naturalHeight};
    }

    function limitRect(rect:Rect):Rect|null {
      if(!image||![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite))return null;
      if(rect.x<0||rect.y<0||rect.width<1||rect.height<1||
        rect.x+rect.width>image.naturalWidth||rect.y+rect.height>image.naturalHeight)return null;
      return rect;
    }

    function renderGuides() {
      const rect=sourceRect();
      if(!image||!rect)return;
      const x=rect.x/image.naturalWidth;
      const y=rect.y/image.naturalHeight;
      const width=rect.width/image.naturalWidth;
      const height=rect.height/image.naturalHeight;
      const percent=(fraction:number)=>`${fraction*100}%`;
      outline.hidden=!active;
      Object.assign(outline.style,{left:percent(x),top:percent(y),width:percent(width),height:percent(height)});
      const settings=scaling();
      for(const [edge,guide] of guides){
        guide.hidden=settings.type!=='nine_slice';
        const value=settings.border[edge];
        const vertical=edge==='left'||edge==='right';
        const position={
          left:x+width*value/settings.width,right:x+width*(1-value/settings.width),
          top:y+height*value/settings.height,bottom:y+height*(1-value/settings.height)
        }[edge];
        Object.assign(guide.style,{
          left:percent(vertical?position:x),top:percent(vertical?y:position),
          width:vertical?'':percent(width),height:vertical?percent(height):''
        });
        guide.setAttribute('aria-valuenow',String(value));
        guide.setAttribute('aria-valuemax',String(maxBorder(edge)));
        guide.title=`${t('rce.mcmeta.'+edgeMessages[edge])} · ${value}`;
      }
    }

    function maxBorder(edge:Edge) {
      const settings=scaling();
      switch(edge){
        case 'left':return settings.width-settings.border.right-1;
        case 'right':return settings.width-settings.border.left-1;
        case 'top':return settings.height-settings.border.bottom-1;
        case 'bottom':return settings.height-settings.border.top-1;
      }
    }

    function setBorder(edge:Edge,value:number) {
      const current=scaling().border[edge];
      const bounded=integer(value,current,0,maxBorder(edge));
      if(bounded!==current)callbacks.border(edge,bounded);
    }

    for(const edge of edges){
      const guide=node(sourceStage,'button',`mcmp-guide mcmp-guide-${edge}`);
      guide.type='button';
      guide.setAttribute('role','slider');
      guide.setAttribute('aria-label',t('rce.mcmeta.'+edgeMessages[edge]));
      guide.setAttribute('aria-valuemin','0');
      const vertical=edge==='left'||edge==='right';
      guide.setAttribute('aria-orientation',vertical?'horizontal':'vertical');
      guides.set(edge,guide);
      guide.addEventListener('keydown',event=>{
        const directions:Partial<Record<string,number>>={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1};
        const delta=directions[event.key];
        if(delta===undefined&&event.key!=='Home'&&event.key!=='End')return;
        event.preventDefault();
        setBorder(edge,event.key==='Home'?0:event.key==='End'?maxBorder(edge):scaling().border[edge]+(delta??0));
      },{signal:events.signal});
      guide.addEventListener('pointerdown',event=>{
        if(event.button!==0)return;
        sourceDrag={edge,pointer:event.pointerId};
        guide.setPointerCapture(event.pointerId);
      },{signal:events.signal});
      guide.addEventListener('pointermove',event=>{
        const rect=sourceRect();
        if(!image||!rect||sourceDrag?.edge!==edge||sourceDrag.pointer!==event.pointerId)return;
        const bounds=sourceCanvas.getBoundingClientRect();
        const settings=scaling();
        if(!bounds.width||!bounds.height)return;
        const fraction=vertical
          ? ((event.clientX-bounds.left)*image.naturalWidth/bounds.width-rect.x)/rect.width
          : ((event.clientY-bounds.top)*image.naturalHeight/bounds.height-rect.y)/rect.height;
        setBorder(edge,(edge==='right'||edge==='bottom'?1-fraction:fraction)*(vertical?settings.width:settings.height));
      },{signal:events.signal});
      guide.addEventListener('lostpointercapture',()=>{sourceDrag=null;},{signal:events.signal});
    }

    function resize(width:number,height:number) {
      automaticZoom=false;
      targetEdited=true;
      targetWidth=integer(width,targetWidth,1,targetLimit);
      targetHeight=integer(height,targetHeight,1,targetLimit);
      renderTarget();
    }

    resizeHandle.addEventListener('pointerdown',event=>{
      if(event.button!==0)return;
      resizeDrag={pointer:event.pointerId,x:event.clientX,y:event.clientY,width:targetWidth,height:targetHeight};
      resizeHandle.setPointerCapture(event.pointerId);
    },{signal:events.signal});
    resizeHandle.addEventListener('pointermove',event=>{
      const drag=resizeDrag;
      if(!drag||drag.pointer!==event.pointerId)return;
      resize(drag.width+(event.clientX-drag.x)/zoom,drag.height+(event.clientY-drag.y)/zoom);
    },{signal:events.signal});
    resizeHandle.addEventListener('lostpointercapture',()=>{resizeDrag=null;},{signal:events.signal});
    resizeHandle.addEventListener('keydown',event=>{
      const directions:Partial<Record<string,[number,number]>>={
        ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]
      };
      const delta=directions[event.key];
      if(!delta)return;
      event.preventDefault();
      const step=event.shiftKey?10:1;
      resize(targetWidth+delta[0]*step,targetHeight+delta[1]*step);
    },{signal:events.signal});

    function tiled(ctx:CanvasRenderingContext2D,bitmap:CanvasImageSource,source:Rect,dest:Rect,periodWidth:number,periodHeight:number) {
      if(dest.width<=0||dest.height<=0||source.width<=0||source.height<=0||periodWidth<=0||periodHeight<=0)return;
      const width=Math.min(periodWidth,dest.width);
      const height=Math.min(periodHeight,dest.height);
      canvasSize(tile,width,height);
      const tileCtx=tile.getContext('2d');
      if(!tileCtx)return;
      tileCtx.clearRect(0,0,width,height);
      tileCtx.imageSmoothingEnabled=false;
      paint(tileCtx,bitmap,{...source,width:source.width*width/periodWidth,height:source.height*height/periodHeight},
        {x:0,y:0,width,height});
      const pattern=ctx.createPattern(tile,'repeat');
      if(!pattern)return;
      ctx.save();
      ctx.translate(dest.x,dest.y);
      ctx.fillStyle=pattern;
      ctx.fillRect(0,0,dest.width,dest.height);
      ctx.restore();
    }

    function nineSlice(ctx:CanvasRenderingContext2D,bitmap:CanvasImageSource,source:Rect,settings:ReturnType<typeof scaling>) {
      const {border,width,height,stretchInner}=settings;
      const left=Math.min(border.left,Math.floor(targetWidth/2));
      const right=Math.min(border.right,Math.floor(targetWidth/2));
      const top=Math.min(border.top,Math.floor(targetHeight/2));
      const bottom=Math.min(border.bottom,Math.floor(targetHeight/2));
      const srcX=[0,left,width-right,width],srcY=[0,top,height-bottom,height];
      const dstX=[0,left,targetWidth-right,targetWidth],dstY=[0,top,targetHeight-bottom,targetHeight];
      for(let row=0;row<3;row++){
        for(let column=0;column<3;column++){
          const srcWidth=srcX[column+1]-srcX[column],srcHeight=srcY[row+1]-srcY[row];
          const from={
            x:source.x+srcX[column]*source.width/width,y:source.y+srcY[row]*source.height/height,
            width:srcWidth*source.width/width,height:srcHeight*source.height/height
          };
          const to={x:dstX[column],y:dstY[row],width:dstX[column+1]-dstX[column],height:dstY[row+1]-dstY[row]};
          if(stretchInner||(row!==1&&column!==1))paint(ctx,bitmap,from,to);
          else tiled(ctx,bitmap,from,to,srcWidth,srcHeight);
        }
      }
    }

    function renderTarget() {
      if(automaticZoom)zoom=Math.max(1,Math.min(8,Math.floor(Math.min(196/targetWidth,120/targetHeight))));
      widthInput.value=String(targetWidth);
      heightInput.value=String(targetHeight);
      zoomInput.value=String(zoom);
      targetInfo.textContent=`${targetWidth} × ${targetHeight}`;
      const source=sourceRect();
      if(!image||!source)return;
      canvasSize(targetCanvas,targetWidth,targetHeight);
      targetCanvas.style.width=`${targetWidth*zoom}px`;
      targetCanvas.style.height=`${targetHeight*zoom}px`;
      const ctx=targetCanvas.getContext('2d');
      if(!ctx)return;
      ctx.clearRect(0,0,targetWidth,targetHeight);
      ctx.imageSmoothingEnabled=false;
      let bitmap:CanvasImageSource=image;
      let rect=source;
      if(nextFrame&&blend>0){
        const scale=Math.min(1,sourceLimit/Math.max(source.width,source.height));
        const size={x:0,y:0,width:Math.max(1,Math.round(source.width*scale)),height:Math.max(1,Math.round(source.height*scale))};
        canvasSize(mixed,size.width,size.height);
        const mixCtx=mixed.getContext('2d');
        if(mixCtx){
          mixCtx.clearRect(0,0,size.width,size.height);
          mixCtx.imageSmoothingEnabled=false;
          mixCtx.save();
          mixCtx.globalAlpha=1-blend;
          paint(mixCtx,image,source,size);
          mixCtx.globalCompositeOperation='lighter';
          mixCtx.globalAlpha=blend;
          paint(mixCtx,image,nextFrame,size);
          mixCtx.restore();
          bitmap=mixed;
          rect=size;
        }
      }
      const settings=scaling();
      const dest={x:0,y:0,width:targetWidth,height:targetHeight};
      if(settings.type==='nine_slice')nineSlice(ctx,bitmap,rect,settings);
      else if(settings.type==='tile')tiled(ctx,bitmap,rect,dest,settings.width,settings.height);
      else paint(ctx,bitmap,rect,dest);
    }

    function update(newMeta:any,newImage:HTMLImageElement|null,origin:string,isValid:boolean) {
      meta=newMeta;
      valid=isValid;
      root.classList.toggle('animated-sprite',Boolean(newImage&&newMeta?.animation));
      const ready=newImage?.naturalWidth&&newImage.naturalHeight?newImage:null;
      if(image!==ready){
        image=ready;
        active=null;
        nextFrame=null;
        blend=0;
        if(image){
          const scale=Math.min(1,sourceLimit/Math.max(image.naturalWidth,image.naturalHeight));
          const width=Math.max(1,Math.round(image.naturalWidth*scale));
          const height=Math.max(1,Math.round(image.naturalHeight*scale));
          canvasSize(sourceCanvas,width,height);
          sourceStage.style.width=`${Math.max(1,width*Math.min(16,360/width,240/height))}px`;
          const ctx=sourceCanvas.getContext('2d');
          if(ctx){
            ctx.clearRect(0,0,width,height);
            ctx.imageSmoothingEnabled=false;
            ctx.drawImage(image,0,0,width,height);
          }
        }
      }
      empty.hidden=Boolean(image);
      sourceViewport.hidden=!image;
      targetHeading.hidden=!image;
      controls.hidden=!image;
      targetViewport.hidden=!image;
      sourceInfo.textContent=image?[`${image.naturalWidth} × ${image.naturalHeight}`,origin].filter(Boolean).join(' · '):origin;
      if(image&&!targetEdited){
        const settings=scaling();
        const scaled=settings.type==='tile'||settings.type==='nine_slice';
        targetWidth=integer(scaled?settings.width*2:active?.width??image.naturalWidth,64,1,targetLimit);
        targetHeight=integer(scaled?settings.height*2:active?.height??image.naturalHeight,64,1,targetLimit);
      }
      renderGuides();
      renderTarget();
    }

    return {
      update,
      frame(rect:Rect,next:Rect|null,fraction:number) {
        active=limitRect(rect);
        nextFrame=active&&next?limitRect(next):null;
        blend=Number.isFinite(fraction)?Math.min(1,Math.max(0,fraction)):0;
        const settings=scaling();
        if(active&&!targetEdited&&settings.type!=='tile'&&settings.type!=='nine_slice'){
          targetWidth=integer(active.width,64,1,targetLimit);
          targetHeight=integer(active.height,64,1,targetLimit);
        }
        renderGuides();
        renderTarget();
      },
      close() {
        events.abort();
        root.remove();
        image=null;
        canvasSize(sourceCanvas,1,1);
        canvasSize(targetCanvas,1,1);
        canvasSize(mixed,1,1);
        canvasSize(tile,1,1);
      }
    };
  }
}
