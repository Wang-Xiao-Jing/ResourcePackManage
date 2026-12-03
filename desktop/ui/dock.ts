namespace WorkbenchDock {
  export type Tab={id:string;kind:string;state?:any};
  export type Node={tabs:Tab[];active?:string}|{axis:'x'|'y';ratio:number;first:Node;second:Node};
  type Group={tabs:Tab[];active?:string;collapsed?:boolean};
  type Split={axis:'x'|'y';ratio:number;first:Layout;second:Layout;collapsed?:boolean};
  type Layout=Group|Split;
  type Zone='left'|'right'|'top'|'bottom'|'center';
  type Config={
    storageKey:string;initial:()=>Node;valid:(tab:Tab)=>boolean;title:(tab:Tab)=>string;
    content:(tab:Tab)=>HTMLElement;duplicate?:(tab:Tab)=>Tab|null;canDuplicate?:(tab:Tab)=>boolean;
    add?:(target:Tab)=>void;disposeTab?:(tab:Tab)=>void;onActivate?:(tab:Tab)=>void;canClose?:(tab:Tab)=>boolean;
    canAdd?:(tab:Tab)=>boolean;dirty?:(tab:Tab)=>boolean;
    onBeforeClose?:(tab:Tab)=>boolean|Promise<boolean>;replacementOnClose?:(tab:Tab)=>Tab|undefined;
    persist?:(layout:Node)=>Node;
    restore?:(stored:Node)=>Node;
    resetInitial?:()=>Node;
    onSave?:(tabs:Tab[])=>void;
    tabActions?:(tab:Tab)=>Array<{label:string;run:()=>void;disabled?:boolean}>;
    canDrop?:(tab:Tab,target:Tab[])=>boolean;
  };

  const maxTabs=40;
  const maxDepth=8;
  const maxStorage=512_000;
  let sequence=0;
  const isGroup=(layout:Layout):layout is Group=>'tabs' in layout;
  const message=(name:string)=>t(`dock.${name}`);
  const ratio=(value:number)=>Math.min(.9,Math.max(.1,value));

  function groups(layout:Layout):Group[]{
    return isGroup(layout)?[layout]:[...groups(layout.first),...groups(layout.second)];
  }

  function normalize(layout:Layout):Layout|null{
    if(isGroup(layout)){
      if(!layout.tabs.length)return null;
      if(!layout.tabs.some(tab=>tab.id===layout.active))layout.active=layout.tabs[0].id;
      return layout;
    }
    const first=normalize(layout.first),second=normalize(layout.second);
    if(!first||!second){
      const remaining=first??second;
      if(remaining&&layout.collapsed)remaining.collapsed=true;
      return remaining;
    }
    layout.first=first;
    layout.second=second;
    return layout;
  }

  function decode(value:unknown,valid:Config['valid']):Layout|null{
    const used=new Set<string>();
    function visit(candidate:unknown,depth:number):Layout|null{
      if(!candidate||typeof candidate!=='object'||depth>maxDepth||used.size>=maxTabs)return null;
      const node=candidate as Record<string,unknown>;
      const collapsed=node.collapsed===true;
      if(Array.isArray(node.tabs)){
        const tabs:Tab[]=[];
        for(const tab of node.tabs.slice(0,maxTabs)){
          if(used.size>=maxTabs)break;
          if(!tab||typeof tab.id!=='string'||!tab.id||tab.id.length>250||
            typeof tab.kind!=='string'||!tab.kind||used.has(tab.id)||!valid(tab))continue;
          used.add(tab.id);
          tabs.push({id:tab.id,kind:tab.kind,state:tab.state});
        }
        return tabs.length?normalize({tabs,active:typeof node.active==='string'?node.active:undefined,collapsed}):null;
      }
      if(node.axis!=='x'&&node.axis!=='y')return null;
      const first=visit(node.first,depth+1),second=visit(node.second,depth+1);
      if(!first||!second)return first??second;
      const weight=typeof node.ratio==='number'&&Number.isFinite(node.ratio)?ratio(node.ratio):.5;
      return {axis:node.axis,ratio:weight,first,second,collapsed};
    }
    return visit(value,0);
  }

  export function mount(host:HTMLElement,config:Config){
    const instance=`wb-dock-${++sequence}`;
    const events=new AbortController();
    const panelCache=new Map<string,HTMLElement>();
    const tabControls=new Map<string,HTMLButtonElement>();
    const closing=new Set<string>();
    let groupViews=new WeakMap<Group,HTMLElement>();
    const dragType=`application/x-${instance}`;
    let panelSequence=0;
    let dragged:Tab|null=null;
    let highlight:HTMLElement|null=null;
    let menu:HTMLElement|null=null;
    let menuAnchor:HTMLElement|null=null;
    const initial=()=>decode(config.initial(),config.valid)??{tabs:[]};
    let layout:Layout=initial();
    try{
      const stored=localStorage.getItem(config.storageKey);
      if(stored&&stored.length<=maxStorage){
        const parsed=JSON.parse(stored);
        layout=decode(config.restore?config.restore(parsed):parsed,config.valid)??layout;
      }
    }catch{}

    const root=document.createElement('div');
    root.className='wb-dock';
    root.dataset.dockRoot=config.storageKey;
    host.append(root);

    function element<K extends keyof HTMLElementTagNameMap>(tag:K,className:string,parent:HTMLElement){
      const node=document.createElement(tag);
      node.className=className;
      parent.append(node);
      return node;
    }

    function button(parent:HTMLElement,className:string,label:string,action:()=>void,symbol?:string){
      const control=element('button',className,parent);
      control.type='button';
      control.textContent=symbol??label;
      control.setAttribute('aria-label',label);
      if(symbol)control.title=label;
      control.onclick=action;
      return control;
    }

    const tabs=()=>groups(layout).flatMap(group=>group.tabs);
    const groupOf=(id:string)=>groups(layout).find(group=>group.tabs.some(tab=>tab.id===id));

    function save(){
      try{
        const encoded=JSON.stringify(config.persist?.(layout)??layout);
        if(encoded.length<=maxStorage)localStorage.setItem(config.storageKey,encoded);
      }catch{}
      config.onSave?.(tabs());
    }

    function content(tab:Tab){
      const cached=panelCache.get(tab.id);
      if(cached)return cached;
      const panel=document.createElement('div');
      panel.className='wb-dock-panel';
      panel.dataset.dockPanel=tab.id;
      panel.id=`${instance}-panel-${++panelSequence}`;
      panel.setAttribute('role','tabpanel');
      panel.append(config.content(tab));
      panelCache.set(tab.id,panel);
      return panel;
    }

    function dispose(tab:Tab){
      config.disposeTab?.(tab);
      panelCache.get(tab.id)?.remove();
      panelCache.delete(tab.id);
      tabControls.delete(tab.id);
    }

    const canClose=(tab:Tab)=>tabs().length>1&&(config.canClose?.(tab)??true);

    async function closeTab(tab:Tab,force=false){
      if(!canClose(tab)||closing.has(tab.id))return false;
      if(config.onBeforeClose&&!force){
        closing.add(tab.id);
        try{if(!await config.onBeforeClose(tab))return false;}
        finally{closing.delete(tab.id);}
      }
      const group=groupOf(tab.id);
      if(!group?.tabs.includes(tab))return false;
      const index=group.tabs.indexOf(tab);
      const replacement=config.replacementOnClose?.(tab);
      group.tabs.splice(index,1,...(replacement?[replacement]:[]));
      const wasActive=group.active===tab.id;
      if(wasActive)group.active=group.tabs[Math.min(index,group.tabs.length-1)]?.id;
      dispose(tab);
      layout=normalize(layout)??initial();
      refresh();
      save();
      if(wasActive){
        const active=tabs().find(entry=>entry.id===group.active)??tabs()[0];
        if(active){config.onActivate?.(active);focusTab(active.id);}
      }
      return true;
    }

    function focusTab(id:string){
      const control=tabControls.get(id);
      control?.focus({preventScroll:true});
      control?.scrollIntoView({block:'nearest',inline:'nearest'});
    }

    function select(group:Group,tab:Tab,focus=false){
      group.active=tab.id;
      const view=groupViews.get(group);
      if(view){
        const header=view.querySelector(':scope > .wb-dock-header');
        for(const item of Array.from(header?.querySelectorAll<HTMLElement>(':scope > .wb-dock-tabs > [data-dock-tab-item]')??[])){
          const active=item.dataset.dockTabItem===tab.id;
          item.dataset.dockActive=String(active);
          const control=item.querySelector<HTMLButtonElement>('[data-dock-tab]');
          if(control){
            control.tabIndex=active?0:-1;
            control.setAttribute('aria-selected',String(active));
          }
        }
        for(const entry of group.tabs){
          const panel=panelCache.get(entry.id);
          if(panel)panel.hidden=entry.id!==tab.id;
        }
        const plus=header?.querySelector<HTMLElement>(':scope > [data-dock-add]');
        if(plus){plus.dataset.dockAdd=tab.id;plus.hidden=!(config.canAdd?.(tab)??true);}
      }
      save();
      config.onActivate?.(tab);
      if(focus)focusTab(tab.id);
    }

    function reveal(node:Layout,target:Group):boolean{
      if(node!==target&&(isGroup(node)||(!reveal(node.first,target)&&!reveal(node.second,target))))return false;
      node.collapsed=false;
      return true;
    }

    function activate(id:string){
      const group=groupOf(id),tab=group?.tabs.find(entry=>entry.id===id);
      if(!group||!tab)return;
      const view=groupViews.get(group);
      if(view?.closest('[hidden]')){reveal(layout,group);refresh();}
      select(group,tab);
    }

    function add(tab:Tab,besideId?:string,splitRight=false){
      if(!tab.id||tab.id.length>250||tabs().length>=maxTabs||groupOf(tab.id)||!config.valid(tab))return false;
      const group=(besideId?groupOf(besideId):null)??groups(layout)[0];
      if(splitRight){
        const newGroup:Group={tabs:[tab],active:tab.id};
        layout={axis:'x',ratio:.73,first:layout,second:newGroup};
        refresh();select(newGroup,tab);
        return true;
      }
      const index=besideId?group.tabs.findIndex(entry=>entry.id===besideId):-1;
      group.tabs.splice(index<0?group.tabs.length:index+1,0,tab);
      group.active=tab.id;
      reveal(layout,group);
      refresh();
      select(group,tab);
      return true;
    }

    function replaceTab(id:string,tab:Tab){
      const group=groupOf(id);
      if(!group||!tab.id||tab.id.length>250||groupOf(tab.id)||!config.valid(tab))return false;
      const index=group.tabs.findIndex(entry=>entry.id===id);
      const previous=group.tabs[index];
      group.tabs[index]=tab;
      if(group.active===id)group.active=tab.id;
      dispose(previous);
      reveal(layout,group);
      refresh();
      select(group,tab);
      return true;
    }

    function updateTab(tab:Tab){
      const control=tabControls.get(tab.id);
      if(!control)return;
      const title=config.title(tab),dirty=config.dirty?.(tab)??false;
      if(control.title===title&&control.dataset.dockDirty===String(dirty))return;
      control.textContent=title;
      control.title=title;
      control.dataset.dockDirty=String(dirty);
      control.setAttribute('aria-label',dirty?`${title}${t('editor.status.unsaved')}`:title);
    }

    function reset(override?:Node){
      const previous=tabs();
      layout=(override&&decode(override,config.valid))||(config.resetInitial&&decode(config.resetInitial(),config.valid))||initial();
      const next=tabs();
      const byId=new Map(previous.map(tab=>[tab.id,tab]));
      for(const group of groups(layout)){
        group.tabs=group.tabs.map(tab=>{
          const existing=byId.get(tab.id);
          return existing?.kind===tab.kind?existing:tab;
        });
      }
      const keep=new Set(tabs());
      previous.filter(tab=>!keep.has(tab)).forEach(dispose);
      refresh();
      save();
      const first=groups(layout)[0];
      const active=next.find(tab=>tab.id===first.active);
      const retained=active&&tabs().find(tab=>tab.id===active.id);
      if(retained)config.onActivate?.(retained);
    }

    function closeMenu(focus=false){
      menu?.remove();
      menu=null;
      if(focus)menuAnchor?.focus({preventScroll:true});
      menuAnchor=null;
    }

    function openMenu(tab:Tab,anchor:HTMLElement,x:number,y:number){
      closeMenu();
      menuAnchor=anchor;
      const popup=element('div','ui-menu wb-dock-menu',root);
      menu=popup;
      popup.setAttribute('role','menu');
      popup.dataset.dockMenu=tab.id;
      const item=(label:string,action:()=>void,disabled=false)=>{
        const control=button(popup,'wb-dock-menu-item',label,()=>{closeMenu();action();});
        control.setAttribute('role','menuitem');
        control.disabled=disabled;
      };
      for(const action of config.tabActions?.(tab)??[])item(action.label,action.run,action.disabled);
      if(config.duplicate)item(message('duplicate'),()=>{
        const duplicate=config.duplicate?.(tab);
        if(duplicate)add(duplicate,tab.id);
      },tabs().length>=maxTabs||!(config.canDuplicate?.(tab)??true));
      item(message('close'),()=>closeTab(tab),!canClose(tab));
      item(message('reset'),()=>reset());
      popup.style.left=`${Math.max(4,Math.min(x,window.innerWidth-popup.offsetWidth-4))}px`;
      popup.style.top=`${Math.max(4,Math.min(y,window.innerHeight-popup.offsetHeight-4))}px`;
      const items=Array.from(popup.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      items[0]?.focus();
      popup.onkeydown=event=>{
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);return;}
        if(event.key==='Tab'){closeMenu();return;}
        const current=items.indexOf(document.activeElement as HTMLButtonElement);
        const index=event.key==='Home'?0:event.key==='End'?items.length-1:
          event.key==='ArrowDown'?(current+1)%items.length:
          event.key==='ArrowUp'?(current+items.length-1)%items.length:null;
        if(index!==null){event.preventDefault();items[index]?.focus();}
      };
    }

    function replace(target:Group,replacement:Layout,current:Layout):Layout{
      if(current===target)return replacement;
      if(!isGroup(current)){
        current.first=replace(target,replacement,current.first);
        current.second=replace(target,replacement,current.second);
      }
      return current;
    }

    function allowed(tab:Tab,source:Group,target:Group,zone:Zone,depth:number,copy:boolean){
      return (config.canDrop?.(tab,target.tabs)??true)&&(zone==='center'||(depth<maxDepth&&(copy||target!==source||source.tabs.length>1)));
    }

    function relocate(tab:Tab,target:Group,zone:Zone,depth:number,copy:boolean,before?:string){
      const source=groupOf(tab.id);
      if(!source||(!copy&&before===tab.id)||!allowed(tab,source,target,zone,depth,copy))return;
      if(copy){
        const clone=config.duplicate?.(tab);
        if(!clone||!clone.id||clone.id.length>250||groupOf(clone.id)||!config.valid(clone))return;
        tab=clone;
      }else source.tabs.splice(source.tabs.indexOf(tab),1);
      if(zone==='center'){
        const index=before?target.tabs.findIndex(entry=>entry.id===before):-1;
        target.tabs.splice(index<0?target.tabs.length:index,0,tab);
        target.active=tab.id;
      }else{
        const branch:Group={tabs:[tab],active:tab.id};
        const first=zone==='left'||zone==='top';
        layout=replace(target,{
          axis:zone==='left'||zone==='right'?'x':'y',ratio:.5,
          first:first?branch:target,second:first?target:branch
        },layout);
      }
      target.collapsed=false;
      layout=normalize(layout)??initial();
      refresh();
      save();
      config.onActivate?.(tab);
    }

    function clearHighlight(){
      if(highlight){delete highlight.dataset.dockDrop;delete highlight.dataset.dockDropBefore;}
      highlight=null;
    }

    function dropArea(area:HTMLElement,group:Group,depth:number,header:boolean){
      function destination(event:DragEvent):{zone:Zone;before?:string}{
        if(header){
          const item=(event.target as HTMLElement).closest<HTMLElement>('[data-dock-tab-item]');
          if(!item)return {zone:'center'};
          const bounds=item.getBoundingClientRect();
          return {zone:'center',before:event.clientX<bounds.left+bounds.width/2
            ?item.dataset.dockTabItem:(item.nextElementSibling as HTMLElement|null)?.dataset.dockTabItem};
        }
        const bounds=area.getBoundingClientRect();
        const x=(event.clientX-bounds.left)/bounds.width,y=(event.clientY-bounds.top)/bounds.height;
        const nearest=Math.min(x,1-x,y,1-y);
        if(nearest>.24)return {zone:'center'};
        return {zone:nearest===x?'left':nearest===1-x?'right':nearest===y?'top':'bottom'};
      }
      function candidate(event:DragEvent){
        if(!dragged||!event.dataTransfer?.types.includes(dragType))return null;
        const source=groupOf(dragged.id);
        const drop=destination(event);
        const copy=event.ctrlKey;
        if(copy&&(!config.duplicate||tabs().length>=maxTabs||!(config.canDuplicate?.(dragged)??true)))return null;
        return source&&(copy||drop.before!==dragged.id)&&allowed(dragged,source,group,drop.zone,depth,copy)?{...drop,copy}:null;
      }
      area.ondragover=event=>{
        const drop=candidate(event);
        if(!drop){clearHighlight();return;}
        event.preventDefault();
        event.dataTransfer!.dropEffect=drop.copy?'copy':'move';
        if(highlight!==area){clearHighlight();highlight=area;}
        area.dataset.dockDrop=drop.zone;
        if(drop.before)area.dataset.dockDropBefore=drop.before;
        else delete area.dataset.dockDropBefore;
        if(header){
          const before=Array.from(area.children).find(child=>(child as HTMLElement).dataset.dockTabItem===drop.before);
          const {left}=area.getBoundingClientRect();
          const edge=before?.getBoundingClientRect().left??area.lastElementChild?.getBoundingClientRect().right??left;
          const visibleOffset=Math.max(0,Math.min(area.clientWidth-2,edge-left-1));
          area.style.setProperty('--dock-drop-offset',`${area.scrollLeft+visibleOffset}px`);
        }
      };
      area.ondragleave=event=>{
        if(highlight===area&&!(event.relatedTarget instanceof globalThis.Node&&area.contains(event.relatedTarget)))clearHighlight();
      };
      area.ondrop=event=>{
        const drop=candidate(event);
        if(!drop||!dragged)return;
        event.preventDefault();
        event.stopPropagation();
        const tab=dragged;
        dragged=null;
        clearHighlight();
        relocate(tab,group,drop.zone,depth,drop.copy,drop.before);
      };
    }

    function drawGroup(group:Group,parent:HTMLElement,depth:number){
      const leaf=element('section','wb-dock-group',parent);
      leaf.dataset.dockGroup=group.tabs[0]?.id??'';
      groupViews.set(group,leaf);
      const header=element('div','wb-dock-header',leaf);
      const strip=element('div','wb-dock-tabs',header);
      strip.setAttribute('role','tablist');
      strip.setAttribute('aria-label',message('tabs'));
      const body=element('div','wb-dock-body',leaf);
      for(const [index,tab] of group.tabs.entries()){
        const active=tab.id===group.active;
        const panel=content(tab);
        const item=element('div','wb-dock-tab-item',strip);
        item.dataset.dockTabItem=tab.id;
        item.dataset.dockActive=String(active);
        const control=button(item,'wb-dock-tab',config.title(tab),()=>select(group,tab,true));
        control.title=config.title(tab);
        control.id=`${panel.id}-tab`;
        control.dataset.dockTab=tab.id;
        tabControls.set(tab.id,control);
        updateTab(tab);
        control.draggable=true;
        control.tabIndex=active?0:-1;
        control.setAttribute('role','tab');
        control.setAttribute('aria-selected',String(active));
        control.setAttribute('aria-controls',panel.id);
        control.onkeydown=event=>{
          if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){
            event.preventDefault();
            const bounds=control.getBoundingClientRect();
            openMenu(tab,control,bounds.left,bounds.bottom);
            return;
          }
          if(event.key==='Delete'){event.preventDefault();closeTab(tab);return;}
          const next=event.key==='Home'?0:event.key==='End'?group.tabs.length-1:
            event.key==='ArrowLeft'?(index+group.tabs.length-1)%group.tabs.length:
            event.key==='ArrowRight'?(index+1)%group.tabs.length:null;
          if(next!==null){event.preventDefault();select(group,group.tabs[next],true);}
        };
        control.oncontextmenu=event=>{event.preventDefault();openMenu(tab,control,event.clientX,event.clientY);};
        item.onmousedown=event=>{if(event.button===1)event.preventDefault();};
        item.onauxclick=event=>{if(event.button===1){event.preventDefault();void closeTab(tab);}};
        control.ondragstart=event=>{
          if(!event.dataTransfer)return;
          dragged=tab;
          event.dataTransfer.effectAllowed=config.duplicate&&(config.canDuplicate?.(tab)??true)?'copyMove':'move';
          event.dataTransfer.setData(dragType,tab.id);
        };
        control.ondragend=()=>{dragged=null;clearHighlight();};
        const close=button(item,'wb-dock-close',message('close'),()=>closeTab(tab),'×');
        close.dataset.dockClose=tab.id;
        close.disabled=!canClose(tab);
        close.tabIndex=-1;
        panel.setAttribute('aria-labelledby',control.id);
        panel.hidden=!active;
        const movable=body as HTMLElement & {moveBefore?:(node:globalThis.Node,reference:globalThis.Node|null)=>void};
        if(panel.isConnected&&movable.moveBefore)movable.moveBefore(panel,null);
        else body.append(panel);
      }
      const active=group.tabs.find(tab=>tab.id===group.active);
      if(active&&config.add){
        const plus=button(header,'wb-dock-add',message('add'),()=>{
          const target=group.tabs.find(tab=>tab.id===group.active);
          if(target)config.add?.(target);
        },'+');
        plus.dataset.dockAdd=active.id;
        plus.hidden=!(config.canAdd?.(active)??true);
      }
      if(active){
        const more=button(header,'wb-dock-more',message('options'),()=>{
          const bounds=more.getBoundingClientRect();
          const target=group.tabs.find(tab=>tab.id===group.active);
          if(target)openMenu(target,more,bounds.right,bounds.bottom);
        },'⋯');
        more.setAttribute('aria-haspopup','menu');
      }
      dropArea(strip,group,depth,true);
      dropArea(body,group,depth,false);
    }

    function toggle(control:HTMLElement,child:Layout){
      const label=message(child.collapsed?'expand':'collapse');
      const ordered=groups(child).flatMap(group=>{
        const selected=group.tabs.find(tab=>tab.id===group.active);
        return selected?[selected,...group.tabs.filter(tab=>tab!==selected)]:group.tabs;
      });
      const labels=ordered.map(config.title);
      const title=labels.length?`${label} · ${labels.join(' / ')}`:label;
      control.setAttribute('aria-label',title);
      control.title=title;
      control.setAttribute('aria-expanded',String(!child.collapsed));
      const caption=control.firstElementChild;
      if(caption)caption.textContent=child.collapsed&&labels.length
        ?labels[0]+(labels.length>1?` +${labels.length-1}`:''):'';
    }

    function collapseButton(parent:HTMLElement,className:string,action:()=>void){
      const control=button(parent,className,message('collapse'),action,'');
      const caption=element('span','wb-dock-collapse-caption',control);
      caption.setAttribute('aria-hidden','true');
      return control;
    }

    function drawSplit(branch:Split,parent:HTMLElement,depth:number){
      const split=element('div',`wb-dock-split wb-dock-axis-${branch.axis}`,parent);
      split.dataset.dockSplit=branch.axis;
      const first=element('div','wb-dock-cell',split);
      first.id=`${instance}-resize-${++panelSequence}`;
      const boundary=element('div','wb-dock-boundary',split);
      const second=element('div','wb-dock-cell',split);
      function apply(){
        if(branch.first.collapsed&&branch.second.collapsed)branch.second.collapsed=false;
        if(branch.first.collapsed||branch.second.collapsed)split.dataset.dockFolded=branch.first.collapsed?'first':'second';
        else delete split.dataset.dockFolded;
        split.style.setProperty('--dock-first',branch.first.collapsed?'0px':branch.second.collapsed?'minmax(0,1fr)':`minmax(0,${branch.ratio}fr)`);
        split.style.setProperty('--dock-second',branch.second.collapsed?'0px':branch.first.collapsed?'minmax(0,1fr)':`minmax(0,${1-branch.ratio}fr)`);
        first.hidden=Boolean(branch.first.collapsed);
        second.hidden=Boolean(branch.second.collapsed);
        gripResize.sync();
        toggle(firstControl,branch.first);
        toggle(secondControl,branch.second);
      }
      function switchChild(child:Layout){
        child.collapsed=!child.collapsed;
        if(child.collapsed)(child===branch.first?branch.second:branch.first).collapsed=false;
        apply();
        save();
      }
      const firstControl=collapseButton(boundary,'wb-dock-collapse',()=>switchChild(branch.first));
      firstControl.dataset.dockCollapse='first';
      const grip=element('div','wb-dock-grip',boundary);
      grip.dataset.dockResize=branch.axis;
      const secondControl=collapseButton(boundary,'wb-dock-collapse',()=>switchChild(branch.second));
      secondControl.dataset.dockCollapse='second';
      const gesture={
        axis:branch.axis,
        measure:()=>{
          if(branch.first.collapsed||branch.second.collapsed)return null;
          const bounds=split.getBoundingClientRect(),divider=boundary.getBoundingClientRect();
          const span=branch.axis==='x'?bounds.width-divider.width:bounds.height-divider.height;
          return {value:branch.ratio*100,min:10,max:90,unitsPerPixel:span>0?100/span:0};
        },
        resize:(value:number)=>{branch.ratio=ratio(value/100);apply();},
        commit:save
      };
      const gripResize=ResizeHandle.bind(grip,{...gesture,label:message('resize'),controls:first.id,step:5,
        valueText:value=>`${Math.round(value)}%`,reset:()=>{branch.ratio=.5;apply();save();}});
      for(const handle of [firstControl,secondControl])ResizeHandle.bindPointer(handle,{...gesture,allowClick:true});
      draw(branch.first,first,depth+1);
      draw(branch.second,second,depth+1);
      apply();
    }

    function draw(node:Layout,parent:HTMLElement,depth:number){
      if(isGroup(node))drawGroup(node,parent,depth);
      else drawSplit(node,parent,depth);
    }

    function refresh(){
      const focused=document.activeElement instanceof HTMLElement&&root.contains(document.activeElement)?document.activeElement:null;
      closeMenu();
      clearHighlight();
      groupViews=new WeakMap();
      tabControls.clear();
      const view=element('div','wb-dock-view',root);
      const body=element('div','wb-dock-root-body',view);
      draw(layout,body,0);
      const control=collapseButton(view,'wb-dock-collapse wb-dock-root-collapse',()=>{
        layout.collapsed=!layout.collapsed;
        body.hidden=Boolean(layout.collapsed);
        control.hidden=!isGroup(layout)&&!layout.collapsed;
        toggle(control,layout);
        save();
      });
      control.dataset.dockCollapse='root';
      control.hidden=!isGroup(layout)&&!layout.collapsed;
      body.hidden=Boolean(layout.collapsed);
      toggle(control,layout);
      for(const old of Array.from(root.children))if(old!==view)old.remove();
      if(focused?.isConnected&&document.activeElement!==focused)focused.focus({preventScroll:true});
    }

    document.addEventListener('pointerdown',event=>{
      if(menu&&event.target instanceof globalThis.Node&&!menu.contains(event.target))closeMenu();
    },{signal:events.signal});
    refresh();

    return {
      refresh,save,add,replaceTab,reset,tabs,activate,updateTab,snapshot:()=>config.persist?.(layout)??layout,close:(id:string,force=false)=>{
        const tab=tabs().find(entry=>entry.id===id);
        return tab?closeTab(tab,force):Promise.resolve(false);
      },sameGroup:(first:string,second:string)=>groupOf(first)===groupOf(second),
      destroy(){
        save();
        events.abort();
        tabs().forEach(dispose);
        root.remove();
      }
    };
  }
}
