namespace PathBreadcrumb {
  type Segment={key:string;label:string;title?:string};
  let sequence=0;

  export function mount(host:HTMLElement,navigate:(key:string)=>void){
    const nav=document.createElement('nav');
    nav.className='path-breadcrumb';
    const trail=document.createElement('ol');
    trail.className='path-breadcrumb-trail';
    const gap=document.createElement('li');
    gap.className='path-breadcrumb-item path-breadcrumb-gap';
    gap.hidden=true;
    const more=document.createElement('button');
    more.type='button';
    more.textContent='…';
    more.dataset.pathOverflow='';
    more.setAttribute('aria-expanded','false');
    more.setAttribute('aria-haspopup','menu');
    const popup=document.createElement('div');
    popup.className='ui-menu path-breadcrumb-menu';
    popup.id=`path-breadcrumb-menu-${++sequence}`;
    popup.hidden=true;
    popup.setAttribute('role','menu');
    more.setAttribute('aria-controls',popup.id);
    gap.append(more);
    nav.append(trail);
    host.append(nav);
    let segments:Segment[]=[];
    let items:HTMLLIElement[]=[];
    let signature='',hiddenKeys='';
    let positionFrame=0,anchorGeometry='',positioning=false;
    const events=new AbortController();

    function close(restore=false){
      cancelAnimationFrame(positionFrame);
      if(popup.hidden)return;
      popup.hidden=true;
      more.setAttribute('aria-expanded','false');
      if(restore&&!gap.hidden)more.focus();
    }

    function trackPosition(){
      if(popup.hidden)return;
      if(!more.getClientRects().length||more.closest('[hidden]')){close();return;}
      const {left,top,width,height}=more.getBoundingClientRect();
      const geometry=[left,top,width,height,innerWidth,innerHeight].join(',');
      if(geometry!==anchorGeometry||popup.parentElement!==(more.closest('dialog')??document.body)){
        anchorGeometry=geometry;
        const focused=document.activeElement;
        positioning=true;
        window.uiDropdown.placePopup(popup,more);
        if(focused instanceof HTMLElement&&popup.contains(focused)&&document.activeElement!==focused)focused.focus({preventScroll:true});
        positioning=false;
      }
      positionFrame=requestAnimationFrame(trackPosition);
    }

    function fit(){
      if(!trail.clientWidth)return;
      const focused=document.activeElement;
      trail.classList.add('path-breadcrumb-measuring');
      gap.hidden=true;
      for(const item of items)item.hidden=false;
      const omitted:number[]=[];
      for(let index=1;index<items.length-1&&trail.scrollWidth>trail.clientWidth;index++){
        items[index].hidden=true;
        gap.hidden=false;
        omitted.push(index);
      }
      trail.classList.remove('path-breadcrumb-measuring');
      const key=omitted.join(',');
      if(key!==hiddenKeys){
        const restore=popup.contains(focused);
        close(restore);
        hiddenKeys=key;
        popup.replaceChildren(...omitted.map(index=>{
          const {key,label,title}=segments[index];
          const button=document.createElement('button');
          button.type='button';button.textContent=label;button.title=title??label;
          button.setAttribute('role','menuitem');
          button.tabIndex=-1;
          button.dataset.pathTarget=key;
          button.onclick=()=>{close();navigate(key);focusCurrent();};
          return button;
        }));
      }
      if(items.some(item=>item.hidden&&item.contains(focused)))more.focus();
    }

    function focusCurrent(){
      items.at(-1)?.querySelector<HTMLElement>('[aria-current]')?.focus({preventScroll:true});
    }

    function open(last=false){
      popup.hidden=false;
      anchorGeometry='';
      trackPosition();
      more.setAttribute('aria-expanded','true');
      const buttons=popup.querySelectorAll('button');
      buttons[last?buttons.length-1:0]?.focus();
    }
    more.onclick=()=>{
      if(popup.hidden)open();
      else close(true);
    };
    more.onkeydown=event=>{
      if(popup.hidden&&event.target===more&&(event.key==='ArrowDown'||event.key==='ArrowUp')){
        event.preventDefault();open(event.key==='ArrowUp');return;
      }
      if(event.key==='Escape'&&!popup.hidden){event.preventDefault();event.stopPropagation();close(true);}
    };
    popup.onkeydown=event=>{
      if(popup.hidden)return;
      if(event.key==='Tab'){close(true);return;}
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);return;}
      const buttons=Array.from(popup.querySelectorAll('button'));
      const current=buttons.findIndex(button=>button===document.activeElement);
      const next=event.key==='ArrowDown'?(current+1)%buttons.length:
        event.key==='ArrowUp'?(current<0?buttons.length-1:(current+buttons.length-1)%buttons.length):
        event.key==='Home'?0:event.key==='End'?buttons.length-1:null;
      if(next!==null){event.preventDefault();buttons[next]?.focus();}
    };
    function closeOnBlur(event:FocusEvent){
      if(!positioning&&event.relatedTarget!==more&&(!(event.relatedTarget instanceof Node)||!popup.contains(event.relatedTarget)))close();
    }
    nav.addEventListener('focusout',closeOnBlur);
    popup.addEventListener('focusout',closeOnBlur);
    document.addEventListener('pointerdown',event=>{
      if(event.target instanceof Node&&!more.contains(event.target)&&!popup.contains(event.target))close();
    },{signal:events.signal});
    const size=new ResizeObserver(fit);
    size.observe(trail);

    return {
      update(next:Segment[],label:string,overflowLabel:string){
        nav.setAttribute('aria-label',label);
        popup.setAttribute('aria-label',overflowLabel);
        more.setAttribute('aria-label',overflowLabel);
        more.title=overflowLabel;
        const changed=JSON.stringify(next);
        if(changed===signature)return;
        signature=changed;
        close();
        hiddenKeys='';
        popup.replaceChildren();
        segments=next;
        items=segments.map((segment,index)=>{
          const item=document.createElement('li');
          item.className='path-breadcrumb-item';
          const current=index===segments.length-1;
          const node=document.createElement(current?'span':'button');
          node.className='path-breadcrumb-segment';
          node.textContent=segment.label;
          node.title=segment.title??segment.label;
          node.dataset.pathTarget=segment.key;
          if(node instanceof HTMLButtonElement){
            node.type='button';
            node.onclick=()=>{navigate(segment.key);focusCurrent();};
          }else{
            node.setAttribute('aria-current','location');
            node.tabIndex=-1;
          }
          item.append(node);
          return item;
        });
        trail.replaceChildren(...items);
        if(items.length>2)items[0].after(gap);
        fit();
      },
      dispose(){close();events.abort();size.disconnect();popup.remove();nav.remove();}
    };
  }
}
