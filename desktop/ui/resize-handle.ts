namespace ResizeHandle {
  type Axis='x'|'y';
  type Range={value:number;min:number;max:number;unitsPerPixel?:number};
  type Gesture={axis:Axis;measure:()=>Range|null;resize:(value:number)=>void;commit:()=>void;allowClick?:boolean};
  type Separator=Gesture&{label:string;controls?:string;step:number;reset:()=>void;valueText?:(value:number)=>string};
  const clamp=(value:number,{min,max}:Range)=>Math.max(min,Math.min(max,value));

  export function bindPointer(handle:HTMLElement,options:Gesture){
    const events=new AbortController();
    const settings={signal:events.signal};
    let drag:{id:number;start:number;range:Range;moved:boolean;events:AbortController}|null=null;
    let suppressClick=false;
    const position=(event:PointerEvent)=>options.axis==='x'?event.clientX:event.clientY;
    handle.dataset.resizeAxis=options.axis;
    function finish(id:number){
      if(drag?.id!==id)return;
      const {moved,events:dragEvents}=drag;
      drag=null;handle.classList.remove('is-resizing');
      dragEvents.abort();
      if(handle.hasPointerCapture(id))handle.releasePointerCapture(id);
      suppressClick=moved;
      if(moved)options.commit();
    }
    function move(event:PointerEvent){
      if(drag?.id!==event.pointerId)return;
      if(event.pointerType==='mouse'&&(event.buttons&1)===0){finish(event.pointerId);return;}
      const delta=position(event)-drag.start;
      if(!drag.moved&&Math.abs(delta)<4)return;
      const range=options.measure();
      if(!range)return;
      drag.moved=true;handle.classList.add('is-resizing');
      event.preventDefault();
      options.resize(clamp(drag.range.value+delta*(drag.range.unitsPerPixel??1),range));
    }
    handle.addEventListener('pointerdown',event=>{
      if(event.button!==0||!event.isPrimary||drag&&drag.id!==event.pointerId)return;
      if(drag)finish(event.pointerId);
      suppressClick=false;
      const range=options.measure();
      if(!range||range.max<=range.min)return;
      if(!options.allowClick)event.preventDefault();
      const dragEvents=new AbortController(),tracking={signal:dragEvents.signal,capture:true};
      drag={id:event.pointerId,start:position(event),range,moved:false,events:dragEvents};
      window.addEventListener('pointermove',move,tracking);
      const finishPointer=(pointer:PointerEvent)=>finish(pointer.pointerId);
      window.addEventListener('pointerup',finishPointer,tracking);
      window.addEventListener('pointercancel',finishPointer,tracking);
      window.addEventListener('lostpointercapture',pointer=>{
        if(!pointer.buttons)finishPointer(pointer);
      },tracking);
      window.addEventListener('blur',()=>finish(event.pointerId),{signal:dragEvents.signal});
      try{handle.setPointerCapture(event.pointerId);}
      catch(error){if(!(error instanceof DOMException)||error.name!=='NotFoundError')throw error;}
      handle.focus({preventScroll:true});
    },settings);
    handle.addEventListener('click',event=>{
      if(!suppressClick||event.detail===0)return;
      suppressClick=false;
      event.preventDefault();event.stopImmediatePropagation();
    },{...settings,capture:true});
    return ()=>{
      const id=drag?.id;
      drag?.events.abort();
      drag=null;handle.classList.remove('is-resizing');events.abort();
      if(id!==undefined&&handle.hasPointerCapture(id))handle.releasePointerCapture(id);
    };
  }

  export function bind(handle:HTMLElement,options:Separator){
    const stopPointer=bindPointer(handle,options),events=new AbortController();
    handle.classList.add('resize-handle');
    handle.setAttribute('role','separator');
    handle.setAttribute('aria-orientation',options.axis==='x'?'vertical':'horizontal');
    handle.setAttribute('aria-keyshortcuts',options.axis==='x'?'ArrowLeft ArrowRight Home End Enter':'ArrowUp ArrowDown Home End Enter');
    if(options.controls)handle.setAttribute('aria-controls',options.controls);
    function sync(){
      const range=options.measure();
      handle.setAttribute('aria-label',options.label);
      handle.tabIndex=range&&range.max>range.min?0:-1;
      handle.setAttribute('aria-disabled',String(handle.tabIndex<0));
      if(!range)return;
      handle.setAttribute('aria-valuemin',String(Math.round(range.min)));
      handle.setAttribute('aria-valuemax',String(Math.round(range.max)));
      handle.setAttribute('aria-valuenow',String(Math.round(range.value)));
      if(options.valueText)handle.setAttribute('aria-valuetext',options.valueText(range.value));
    }
    function reset(){options.reset();sync();}
    handle.addEventListener('keydown',event=>{
      const range=options.measure();
      if(!range||event.ctrlKey||event.metaKey||event.altKey)return;
      const previous=options.axis==='x'?'ArrowLeft':'ArrowUp',next=options.axis==='x'?'ArrowRight':'ArrowDown';
      if(![previous,next,'Home','End','Enter'].includes(event.key))return;
      event.preventDefault();
      if(event.key==='Enter'){reset();return;}
      const step=options.step*(event.shiftKey?3:1);
      options.resize(clamp(event.key==='Home'?range.min:event.key==='End'?range.max:range.value+(event.key===next?step:-step),range));
      options.commit();sync();
    },{signal:events.signal});
    handle.addEventListener('dblclick',reset,{signal:events.signal});
    sync();
    return {sync,label(value:string){options.label=value;sync();},dispose(){stopPointer();events.abort();}};
  }

  type WidthOptions={
    label:string;controls?:string;preferred?:number;initial:(available:number)=>number;
    minimum:number;maximum:number;reserve:number;apply:(width:number)=>void;save:(preferred?:number)=>void;
  };
  export function width(handle:HTMLElement,container:HTMLElement,options:WidthOptions){
    let preferred=typeof options.preferred==='number'&&Number.isFinite(options.preferred)&&options.preferred>0?options.preferred:undefined;
    function measure():Range|null{
      const available=container.clientWidth-handle.offsetWidth;
      if(available<=0)return null;
      const max=Math.max(0,Math.min(options.maximum,available-Math.min(options.reserve,Math.ceil(available*.55))));
      const min=Math.min(options.minimum,max);
      return {min,max,value:Math.min(max,Math.max(min,preferred??options.initial(available)))};
    }
    const binding=bind(handle,{
      axis:'x',label:options.label,controls:options.controls,step:12,measure,
      resize:value=>{preferred=Math.round(value);apply();},
      commit:()=>options.save(preferred),
      reset:()=>{preferred=undefined;apply();options.save();}
    });
    function apply(){
      const range=measure();
      if(range)options.apply(range.value);
      binding.sync();
    }
    const observer=new ResizeObserver(apply);
    observer.observe(container);apply();
    return {label:binding.label,dispose(){observer.disconnect();binding.dispose();}};
  }
}
