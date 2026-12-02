namespace McmetaTimeline {
  type Rect={x:number;y:number;width:number;height:number};
  type Callbacks={edit:(mutate:(draft:any)=>void)=>void;frame:(rect:Rect,next:Rect|null,blend:number)=>void};
  type Frame={index:number;time:number;custom:boolean;valid:boolean};
  const maxTick=0x7fffffff, materializeLimit=65535, visibleFrames=41;
  const integer=(value:unknown,min:number):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>=min&&value<=maxTick;
  const message=(key:string,vars?:Record<string,string|number>)=>window.i18n.t(key,vars);

  export function create(host:HTMLElement,callbacks:Callbacks){
    const status=document.createElement('p'),bar=document.createElement('div'),strip=document.createElement('div'),fields=document.createElement('div');
    const layout=document.createElement('div');
    layout.className='rce-timeline';
    status.className='rce-timeline-status';status.setAttribute('role','status');
    bar.className='rce-timeline-controls';fields.className=bar.className;
    strip.className='rce-timeline-frames';strip.setAttribute('role','group');
    const scrub=document.createElement('input');scrub.type='range';scrub.min='0';scrub.step='1';
    const source=document.createElement('input');source.type='number';source.min='0';source.step='1';
    const duration=document.createElement('input');duration.type='number';duration.min='1';duration.max=String(maxTick);duration.step='1';
    const loop=document.createElement('input');loop.type='checkbox';loop.checked=true;
    const sourceLabel=document.createElement('label'),durationLabel=document.createElement('label'),loopLabel=document.createElement('label');
    const sourceCaption=document.createTextNode(''),durationCaption=document.createTextNode(''),loopCaption=document.createTextNode('');
    sourceLabel.append(sourceCaption,source);durationLabel.append(durationCaption,duration);loopLabel.append(loop,loopCaption);
    const makeButton=(action:()=>void)=>{
      const button=document.createElement('button');button.type='button';button.className='btn-sm';button.onclick=action;return button;
    };
    const previous=makeButton(()=>select(Math.max(0,selected-1))),next=makeButton(()=>select(Math.min(count-1,selected+1)));
    const playback=makeButton(()=>playing?pause():play());
    const insert=makeButton(()=>{
      const index=Math.min(tiles-1,Math.max(0,current().index+1));
      changeFrames((list,position)=>list.splice(position+1,0,index),selected+1);
    });
    const duplicate=makeButton(()=>changeFrames((list,position)=>list.splice(position+1,0,structuredClone(list[position])),selected+1));
    const remove=makeButton(()=>changeFrames((list,position)=>list.splice(position,1),Math.min(selected,count-2)));
    const movePrevious=makeButton(()=>move(selected,selected-1)),moveNext=makeButton(()=>move(selected,selected+1));
    bar.append(previous,playback,next,loopLabel,scrub);
    fields.append(sourceLabel,durationLabel,insert,duplicate,remove,movePrevious,moveNext);
    layout.append(status,bar,strip,fields);host.replaceChildren(layout);

    let image:HTMLImageElement|null=null, animation:any=null, explicit:any[]|null=null;
    let width=0,height=0,columns=0,tiles=0,count=0,defaultTime=1,selected=0;
    let frameStart=0,frameEnd=0,animationFrame=0,lastTime=0,ticks=0,dragFrom=-1;
    let playing=false,closed=false,renderedImage:HTMLImageElement|null=null,lastEmitted=-1,lastBlend=-1;

    function labels(){
      previous.textContent=message('rce.timeline.previous');
      next.textContent=message('rce.timeline.next');
      playback.textContent=message(playing?'rce.timeline.pause':'rce.timeline.play');
      playback.setAttribute('aria-pressed',String(playing));
      loopCaption.data=message('rce.timeline.loop');
      sourceCaption.data=message('rce.timeline.source');
      durationCaption.data=message('rce.timeline.duration');
      duration.placeholder=message('rce.timeline.defaultDuration');
      insert.textContent=message('rce.timeline.insert');
      duplicate.textContent=message('rce.timeline.duplicate');
      remove.textContent=message('rce.timeline.remove');
      movePrevious.textContent=message('rce.timeline.movePrevious');
      moveNext.textContent=message('rce.timeline.moveNext');
      const title=message('rce.timeline.title');
      scrub.setAttribute('aria-label',title);strip.setAttribute('aria-label',title);
    }
    function frameAt(position:number):Frame{
      if(!explicit)return {index:position,time:defaultTime,custom:false,valid:position>=0&&position<tiles};
      const raw=explicit[position], object=raw&&typeof raw==='object'&&!Array.isArray(raw);
      const index=object?raw.index:raw;
      const custom=Boolean(object&&Object.hasOwn(raw,'time'));
      const time=custom?raw.time:defaultTime;
      return {index:integer(index,0)?index:-1,time:integer(time,1)?time:defaultTime,custom,
        valid:integer(index,0)&&index<tiles&&integer(time,1)};
    }
    const current=()=>frameAt(selected);
    function rect(index:number):Rect{
      return {x:(index%columns)*width,y:Math.floor(index/columns)*height,width,height};
    }
    function following(position:number,wrap:boolean):number{
      for(let offset=1;offset<=count;offset++){
        const index=position+offset;
        if(index>=count&&!wrap)return -1;
        const candidate=index%count;
        if(frameAt(candidate).valid)return candidate;
      }
      return -1;
    }
    function emit(blend=0){
      if(!image||!count)return;
      const frame=current();
      if(frame.index<0||frame.index>=tiles)return;
      const target=playing&&animation.interpolate===true?following(selected,loop.checked):-1;
      callbacks.frame(rect(frame.index),target>=0&&target!==selected?rect(frameAt(target).index):null,target>=0&&target!==selected?blend:0);
      lastEmitted=selected;
      lastBlend=blend;
    }
    function thumbnail(frame:Frame):HTMLCanvasElement{
      const canvas=document.createElement('canvas');
      const scale=Math.min(42/width,42/height);
      canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
      const context=canvas.getContext('2d');
      if(frame.valid&&image&&context){
        const crop=rect(frame.index);
        context.imageSmoothingEnabled=false;
        context.drawImage(image,crop.x,crop.y,crop.width,crop.height,0,0,canvas.width,canvas.height);
      }
      return canvas;
    }
    function renderStrip(force=false){
      if(!force&&renderedImage===image&&selected>=frameStart&&selected<frameEnd){
        for(const child of Array.from(strip.children)){
          const button=child as HTMLButtonElement;
          button.setAttribute('aria-pressed',String(Number(button.dataset.frame)===selected));
        }
        return;
      }
      renderedImage=image;
      frameStart=Math.min(Math.max(0,selected-Math.floor(visibleFrames/2)),Math.max(0,count-visibleFrames));
      frameEnd=Math.min(count,frameStart+visibleFrames);
      const items=document.createDocumentFragment();
      for(let position=frameStart;position<frameEnd;position++){
        const frame=frameAt(position),button=makeButton(()=>select(position));
        button.dataset.frame=String(position);button.className='rce-timeline-frame';button.draggable=canEdit();
        button.setAttribute('aria-pressed',String(position===selected));
        button.classList.toggle('is-invalid',!frame.valid);
        const label=message(frame.valid?'rce.timeline.frameLabel':'rce.timeline.invalidFrame',{position:position+1,index:frame.index,ticks:frame.time});
        button.title=label;button.setAttribute('aria-label',label);
        const number=document.createElement('span');number.textContent=String(position+1);
        button.append(thumbnail(frame),number);
        button.ondragstart=event=>{
          if(!event.dataTransfer)return;
          dragFrom=position;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',String(position));
        };
        button.ondragend=()=>{dragFrom=-1;};
        button.ondragover=event=>{if(dragFrom>=0&&canEdit()){event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='move';}};
        button.ondrop=event=>{
          if(dragFrom<0||!canEdit())return;
          event.preventDefault();
          const from=dragFrom;dragFrom=-1;move(from,position);
        };
        items.append(button);
      }
      strip.replaceChildren(items);
    }
    function renderSelection(force=false){
      labels();
      scrub.max=String(count-1);scrub.value=String(selected);scrub.disabled=count<=1;
      const frame=current();
      const caption=message(frame.valid?'rce.timeline.frameLabel':'rce.timeline.invalidFrame',{position:selected+1,index:frame.index,ticks:frame.time});
      status.textContent=frame.valid
        ?`${message(!canEdit()?'rce.timeline.largeDefault':explicit?'rce.timeline.explicit':'rce.timeline.implicit',{count})} · ${caption} (${frame.time*50} ms)`
        :caption;
      scrub.setAttribute('aria-valuetext',caption);
      source.value=frame.index>=0?String(frame.index):'';source.max=String(tiles-1);
      duration.value=frame.custom?String(explicit?.[selected]?.time??''):'';
      previous.disabled=selected<=0;next.disabled=selected>=count-1;
      playback.disabled=count<=1;
      const editable=canEdit();
      source.disabled=!editable;duration.disabled=!editable;insert.disabled=!editable;duplicate.disabled=!editable;
      remove.disabled=!editable||count<=1;movePrevious.disabled=!editable||selected===0;moveNext.disabled=!editable||selected>=count-1;
      renderStrip(force);
      const active=strip.querySelector<HTMLElement>(`[data-frame="${selected}"]`);
      if(active&&(active.offsetLeft<strip.scrollLeft||active.offsetLeft+active.offsetWidth>strip.scrollLeft+strip.clientWidth))
        strip.scrollLeft=active.offsetLeft-(strip.clientWidth-active.offsetWidth)/2;
    }
    const canEdit=()=>count>0&&(!!explicit||count<=materializeLimit);
    function select(position:number){
      if(position<0||position>=count)return;
      pause(false);selected=position;ticks=0;renderSelection();emit();
    }
    scrub.oninput=()=>select(Number(scrub.value));
    function changeFrames(change:(list:any[],previousPosition:number)=>void,position=selected){
      if(!canEdit())return;
      pause(false);
      const previousPosition=selected,tileCount=tiles;
      selected=position;
      callbacks.edit(draft=>{
        if(!draft.animation||typeof draft.animation!=='object'||Array.isArray(draft.animation))return;
        const list=Array.isArray(draft.animation.frames)&&draft.animation.frames.length?draft.animation.frames:
          Array.from({length:tileCount},(_,index)=>index);
        change(list,previousPosition);
        draft.animation.frames=list;
      });
    }
    function move(from:number,to:number){
      if(from<0||from>=count||to<0||to>=count||from===to)return;
      changeFrames(list=>{const [entry]=list.splice(from,1);list.splice(to,0,entry);},to);
    }
    source.onchange=()=>{
      const index=source.valueAsNumber;
      if(!integer(index,0)||index>=tiles){renderSelection();return;}
      if(index===current().index)return;
      changeFrames(list=>{
        const raw=list[selected];
        list[selected]=raw&&typeof raw==='object'&&!Array.isArray(raw)?{...raw,index}:index;
      });
    };
    duration.onchange=()=>{
      const value=duration.value===''?null:duration.valueAsNumber;
      if(value!==null&&!integer(value,1)){renderSelection();return;}
      const frame=current();
      if(value===null&&!frame.custom||value!==null&&frame.custom&&value===explicit?.[selected]?.time)return;
      changeFrames(list=>{
        const raw=list[selected], entry=raw&&typeof raw==='object'&&!Array.isArray(raw)?{...raw}:{index:frame.index};
        if(value===null)delete entry.time;else entry.time=value;
        list[selected]=entry;
      });
    };

    function pause(refresh=true){
      if(animationFrame)cancelAnimationFrame(animationFrame);
      animationFrame=0;playing=false;lastTime=0;ticks=0;lastEmitted=-1;lastBlend=-1;
      if(refresh){labels();emit();}
    }
    function play(){
      if(playing||count<=1)return;
      if(!current().valid){
        const first=following(selected,loop.checked);
        if(first<0)return;
        selected=first;
      }
      ticks=0;playing=true;lastTime=0;
      renderSelection();emit();
      animationFrame=requestAnimationFrame(step);
    }
    function step(now:number){
      if(!playing||closed)return;
      if(lastTime)ticks+=(now-lastTime)/50;
      lastTime=now;
      let moved=false,frame=current();
      if(!explicit&&loop.checked&&ticks>=frame.time){
        const advances=Math.floor(ticks/frame.time);
        selected=(selected+advances)%count;ticks%=frame.time;moved=true;
      }else{
        while(ticks>=frame.time){
          const upcoming=following(selected,loop.checked);
          if(upcoming<0||upcoming===selected){pause();return;}
          ticks-=frame.time;selected=upcoming;moved=true;frame=current();
        }
      }
      if(moved)renderSelection();
      const blend=animation.interpolate===true?Math.floor(ticks)/current().time:0;
      if(moved||lastEmitted!==selected||lastBlend!==blend)emit(blend);
      animationFrame=requestAnimationFrame(step);
    }
    function showControls(show:boolean){
      for(const node of [bar,strip,fields])node.hidden=!show;
    }
    function update(meta:any,nextImage:HTMLImageElement|null,valid:boolean){
      if(closed)return;
      const previousImage=image,previousAnimation=animation;
      image=nextImage;animation=meta?.animation;
      if(previousImage!==image)selected=0;
      if(previousImage!==image||previousAnimation!==animation)pause(false);
      labels();showControls(false);
      if(!valid){pause(false);status.textContent=message('rce.timeline.invalidJson');return;}
      if(!image||!image.naturalWidth||!image.naturalHeight){pause(false);status.textContent=message('rce.timeline.noImage');return;}
      if(animation===undefined){
        pause(false);count=0;status.textContent=message('rce.timeline.static');
        callbacks.frame({x:0,y:0,width:image.naturalWidth,height:image.naturalHeight},null,0);
        return;
      }
      if(!animation||typeof animation!=='object'||Array.isArray(animation)||
        animation.frames!==undefined&&!Array.isArray(animation.frames)||
        ['width','height','frametime'].some(key=>animation[key]!==undefined&&!integer(animation[key],1))){
        pause(false);status.textContent=message('rce.timeline.invalidAnimation');return;
      }
      const imageWidth=image.naturalWidth,imageHeight=image.naturalHeight;
      const square=Math.min(imageWidth,imageHeight);
      width=animation.width??(animation.height===undefined?square:imageWidth);
      height=animation.height??(animation.width===undefined?square:imageHeight);
      if(imageWidth%width!==0||imageHeight%height!==0){
        pause(false);status.textContent=message('rce.timeline.invalidDimensions');return;
      }
      columns=imageWidth/width;tiles=columns*(imageHeight/height);
      explicit=animation.frames?.length?animation.frames:null;
      count=explicit?.length??tiles;defaultTime=animation.frametime??1;
      selected=Math.min(count-1,Math.max(0,selected));
      showControls(true);renderSelection(true);emit();
    }
    function close(){
      closed=true;pause(false);image=null;animation=null;explicit=null;renderedImage=null;host.replaceChildren();
    }
    showControls(false);
    return {update,close};
  }
}
