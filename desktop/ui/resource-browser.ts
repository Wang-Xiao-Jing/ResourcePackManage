namespace ResourceBrowser {
  export type Kind='texture'|'text'|'audio'|'binary';
  export type Entry={key:string;kind:Kind;namespace?:string|null;overlay?:string|null;icon?:string;directory?:boolean;size?:number};
  export type State={folder?:string;query?:string;kind?:string;namespace?:string;overlay?:string;expanded?:string[];selected?:string;scroll?:number;treeScroll?:number;treeWidth?:number;limit?:number;id?:string;title?:string;path?:string};
  export type Snapshot={entries:Entry[];available?:boolean;message?:string;rootPath:string;pathSource?:string;directoryOnly?:boolean;namespaces?:string[];overlays?:string[];revision?:string};
  type Options={
    label:(key:string,values?:Record<string,string|number>)=>string;icon:(key:string)=>string;
    change:()=>void;navigate:(folder:string)=>void;select:(entry:Entry)=>void;open:(entry:Entry)=>void;
    menu:(event:MouseEvent,entry:Entry)=>void;newTab:(folder:string)=>void;
    directoryMenu?:(event:MouseEvent,folder:string)=>void;
    thumbnail:(key:string)=>Promise<string|null>;cached?:(key:string)=>string|undefined;badge?:(key:string)=>HTMLElement|null;
  };
  export const kindFor=(key:string):Kind=>/\.png$/i.test(key)?'texture':/\.(ogg|wav|mp3)$/i.test(key)?'audio':/\.(json|mcmeta|fsh|vsh|glsl|properties|txt|jem|jpm|lang|cfg|toml|yml|yaml|csv|xml)$/i.test(key)?'text':'binary';
  const pathParent=(key:string)=>key.includes('/')?key.slice(0,key.lastIndexOf('/')):'';
  const pathName=(key:string)=>key.split('/').at(-1)||key;
  const namespaceRoot=(key:string)=>/^(?:[^/]+\/)?assets\/[^/]+(?=\/|$)/.exec(key)?.[0]??'';
  const namespaceOf=(entry:Entry)=>entry.namespace??pathName(namespaceRoot(entry.key));
  const kinds:Kind[]=['texture','text','audio','binary'];
  const suffixOf=(key:string)=>/(\.[^.]+)$/.exec(pathName(key))?.[1].toLowerCase()??'';
  const batchSize=72;
  let treeSequence=0;

  export function filteredListing(snapshot:Snapshot,state:State,resolveFolder=true){
    const query=(state.query??'').trim().toLowerCase();
    const overlays=snapshot.overlays??[];
    const overlayOf=(entry:Entry)=>entry.overlay||overlays.find(value=>entry.key===value||entry.key.startsWith(`${value}/`))||'';
    const scoped=snapshot.entries.filter(entry=>
      (entry.directory?!query:entry.key.toLowerCase().includes(query))&&
      (!state.namespace||namespaceOf(entry)===state.namespace||entry.directory&&!namespaceOf(entry))&&
      (!state.overlay||(state.overlay==='__main__'?!overlayOf(entry):overlayOf(entry)===state.overlay)));
    const scopeTree=DirectoryControls.index(scoped,entry=>entry.directory?entry.key:pathParent(entry.key),entry=>entry.directory?0:1);
    let folder=state.folder??'';
    if(resolveFolder&&!snapshot.directoryOnly&&state.namespace&&folder&&!scopeTree.byPath.get(folder)?.count){
      const roots=[...new Set(scoped.filter(entry=>!entry.directory).map(entry=>namespaceRoot(entry.key)))];
      if(!roots.length&&scopeTree.byPath.has(folder))roots.push(namespaceRoot(folder));
      folder=roots.shift()??'';
      while(folder&&roots.some(root=>root!==folder&&!root.startsWith(`${folder}/`)))folder=pathParent(folder);
    }
    const suffixes=new Map<string,number>();
    for(const entry of scoped){
      if(entry.directory||!query&&folder&&!entry.key.startsWith(`${folder}/`))continue;
      const suffix=suffixOf(entry.key);
      if(suffix)suffixes.set(suffix,(suffixes.get(suffix)??0)+1);
    }
    const exact=state.kind?.startsWith('ext:'),suffix=exact?state.kind?.slice(4):undefined;
    const kind=suffix&&!suffixes.has(suffix)?'':state.kind??'';
    const entries=scoped.filter(entry=>entry.directory||!kind||(exact?suffixOf(entry.key)===suffix:entry.kind===kind));
    const directories=DirectoryControls.index(entries,entry=>entry.directory?entry.key:pathParent(entry.key),entry=>entry.directory?0:1);
    const shown=entries.filter(entry=>!entry.directory&&(snapshot.directoryOnly||query||pathParent(entry.key)===folder));
    return {folder,query,directories,shown,kind,suffixes:[...suffixes].sort(([left],[right])=>left.localeCompare(right)),count:snapshot.directoryOnly?shown.length:directories.root.count};
  }

  export function create(host:HTMLElement,state:State,options:Options){
    const root=document.createElement('section');root.className='resource-browser';
    const controls=document.createElement('div');controls.className='rb-controls';
    const breadcrumbRow=document.createElement('div');breadcrumbRow.className='rb-breadcrumbs';
    const breadcrumbs=PathBreadcrumb.mount(breadcrumbRow,navigate);
    const pathActions=document.createElement('div');pathActions.className='rb-path-actions';
    const reveal=document.createElement('button'),separate=document.createElement('button');
    reveal.type=separate.type='button';
    reveal.className='rb-show-path icon-btn sm';
    separate.className='rb-open-tab icon-btn sm';
    reveal.innerHTML=options.icon('logs');
    separate.innerHTML=options.icon('external');
    reveal.setAttribute('aria-expanded','false');
    pathActions.append(reveal,separate);
    breadcrumbRow.append(pathActions);
    const fullPath=document.createElement('output');fullPath.className='rb-path';fullPath.hidden=true;
    const pathValue=document.createElement('span'),pathSource=document.createElement('small');
    pathValue.className='rb-path-value';
    pathSource.className='rb-path-source';
    fullPath.append(pathValue,pathSource);
    reveal.onclick=()=>{
      fullPath.hidden=!fullPath.hidden;
      reveal.setAttribute('aria-expanded',String(!fullPath.hidden));
    };
    separate.onclick=()=>options.newTab(state.folder??'');
    const search=document.createElement('input');search.type='search';search.className='rb-search';
    const namespace=document.createElement('select'),kind=document.createElement('select'),overlay=document.createElement('select');
    namespace.className='rb-namespace';kind.className='rb-kind';overlay.className='rb-overlay';
    const count=document.createElement('span');count.className='count-pill rb-count';
    controls.append(search,namespace,kind,overlay,count);
    window.uiDropdown.enhanceAll(controls);
    const body=document.createElement('div');body.className='rb-body';
    const tree=document.createElement('nav');tree.className='rb-tree';tree.id=`rb-tree-${++treeSequence}`;
    const separator=document.createElement('div');separator.className='rb-tree-resizer';
    const pane=document.createElement('div');pane.className='rb-pane';
    const cards=document.createElement('div');cards.className='rb-cards';
    pane.oncontextmenu=event=>{
      if(event.defaultPrevented||(event.target as HTMLElement).closest('button'))return;
      event.preventDefault();options.directoryMenu?.(event,state.folder??'');
    };
    const more=document.createElement('button');more.type='button';more.className='btn-sm rb-more';
    const warning=document.createElement('p');warning.className='rb-source-warning';warning.setAttribute('role','status');warning.hidden=true;
    pane.append(cards,more);body.append(tree,separator,pane);root.append(controls,breadcrumbRow,fullPath,warning,body);host.append(root);
    const treeResize=ResizeHandle.width(separator,body,{
      label:options.label('resource.resizeTreeHint'),controls:tree.id,preferred:state.treeWidth,
      initial:available=>Math.min(234,Math.round(available*.29)),minimum:88,maximum:460,reserve:148,
      apply:width=>body.style.setProperty('--rb-tree-width',`${width}px`),
      save:width=>{if(width===undefined)delete state.treeWidth;else state.treeWidth=width;options.change();}
    });
    let snapshot:Snapshot={entries:[],rootPath:''},frame=0,paintedState='',paintedNamespace:string|undefined;
    const expanded=new Set(state.expanded??['assets','assets/minecraft']);
    const displayState=()=>JSON.stringify([state.folder,state.query,state.kind,state.namespace,state.overlay,state.limit,state.expanded]);
    let pendingImages=new WeakMap<Element,string>();
    const images=new IntersectionObserver(entries=>{
      for(const {isIntersecting,target} of entries){
        if(!isIntersecting)continue;
        images.unobserve(target);
        const key=pendingImages.get(target);
        if(key)void options.thumbnail(key).then(url=>{if(url&&target.isConnected)(target as HTMLImageElement).src=url;}).catch(()=>{});
      }
    },{root:pane,rootMargin:'160px'});
    const moreObserver=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)&&!more.hidden)more.click();
    },{root:pane,rootMargin:'100px'});
    moreObserver.observe(more);
    const button=(label:string,action:()=>void,className='btn-sm')=>{
      const item=document.createElement('button');item.type='button';item.className=className;item.textContent=label;item.onclick=action;return item;
    };
    function save(){
      state.expanded=[...expanded];
      options.change();
    }
    function navigate(folder:string){
      if(state.folder!==folder)state.query='';
      state.folder=folder;state.scroll=0;state.limit=batchSize;
      DirectoryControls.expandPath(folder,expanded);
      save();options.navigate(folder);paint();
    }
    function choose(entry:Entry){
      if(entry.directory){navigate(entry.key);return;}
      state.selected=entry.key;
      syncSelection();save();options.select(entry);
    }
    function syncSelection(){
      for(const card of Array.from(cards.querySelectorAll<HTMLElement>('[data-resource-key]'))){
        const selected=card.dataset.resourceKey===state.selected;
        card.classList.toggle('active',selected);card.setAttribute('aria-pressed',String(selected));
      }
    }
    function selectOptions(select:HTMLSelectElement,values:[string,string][],value:string){
      select.replaceChildren(...values.map(([id,label])=>new Option(label,id)));
      select.value=value;
      window.uiDropdown?.sync(select);
    }
    function paint(){
      treeResize.label(options.label('resource.resizeTreeHint'));
      const focused=document.activeElement instanceof HTMLElement&&root.contains(document.activeElement)?document.activeElement:null;
      const focusKey=focused?.dataset.resourceKey,focusFolder=focused?.dataset.folderTarget,focusDirectory=focused?.dataset.directory;
      const namespaces=[...new Set([...(snapshot.namespaces??[]),...snapshot.entries.map(namespaceOf).filter(Boolean)])].sort();
      const overlays=[...new Set([...(snapshot.overlays??[]),...snapshot.entries.map(entry=>entry.overlay).filter((value):value is string=>!!value)])].sort();
      if(state.namespace&&!namespaces.includes(state.namespace))state.namespace='';
      if(state.overlay&&state.overlay!=='__main__'&&!overlays.includes(state.overlay))state.overlay='';
      const {folder,query,directories,shown,kind:activeKind,suffixes,count:total}=filteredListing(snapshot,state,state.namespace!==paintedNamespace);
      if(activeKind!==(state.kind??'')){state.kind=activeKind;state.limit=batchSize;save();}
      if(folder!==(state.folder??'')){
        state.folder=folder;state.scroll=0;state.limit=batchSize;
        DirectoryControls.expandPath(folder,expanded);
        save();
      }
      search.placeholder=options.label('resource.pathFilter');
      search.setAttribute('aria-label',search.placeholder);
      if(search.value!==(state.query??''))search.value=state.query??'';
      namespace.setAttribute('aria-label',options.label('resource.namespace'));
      kind.setAttribute('aria-label',options.label('resource.fileType'));
      overlay.setAttribute('aria-label',options.label('packInfo.overlaysTitle'));
      selectOptions(namespace,[['',options.label('resource.allNamespaces')],...namespaces.map(value=>[value,value] as [string,string])],state.namespace??'');
      selectOptions(kind,[['',options.label('resource.all')],...kinds.map(value=>[value,options.label(`resource.kind.${value}`)] as [string,string]),
        ...suffixes.map(([extension,count])=>[`ext:${extension}`,`${extension} (${count})`] as [string,string])],activeKind);
      selectOptions(overlay,[['',options.label('packInfo.allLayers')],['__main__',options.label('packInfo.mainLayer')],...overlays.map(value=>[value,value] as [string,string])],state.overlay??'');
      namespace.hidden=!namespaces.length;overlay.hidden=!overlays.length;
      if(namespace.parentElement?.classList.contains('c-select'))namespace.parentElement.hidden=!namespaces.length;
      if(overlay.parentElement?.classList.contains('c-select'))overlay.parentElement.hidden=!overlays.length;
      const separator=snapshot.rootPath.includes('\\')?'\\':'/';
      const pathTitle=(relative:string)=>{
        if(!snapshot.directoryOnly)return `/${relative}`;
        if(!snapshot.rootPath||!relative)return snapshot.rootPath||relative;
        return snapshot.rootPath+(snapshot.rootPath.endsWith(separator)?'':separator)+relative.replaceAll('/',separator);
      };
      const source=snapshot.pathSource??(snapshot.directoryOnly?options.label('resource.browserLocalSource'):'');
      const tooltip=(relative:string)=>[source,pathTitle(relative)].filter(Boolean).join(' · ');
      const segments=[{key:'',label:options.label('resource.browserRoot'),title:tooltip('')}];
      let trail='';
      for(const part of folder.split('/').filter(Boolean)){
        trail=trail?`${trail}/${part}`:part;
        segments.push({key:trail,label:part,title:tooltip(trail)});
      }
      breadcrumbs.update(segments,options.label('nav.breadcrumbs'),options.label('nav.breadcrumbOverflow'));
      pathValue.textContent=pathTitle(folder);
      pathSource.textContent=source;
      pathSource.hidden=!source;
      fullPath.title=tooltip(folder);
      reveal.title=options.label('resource.browserFullPath');
      separate.title=options.label('resource.browserDirectoryTab');
      reveal.setAttribute('aria-label',reveal.title);
      separate.setAttribute('aria-label',separate.title);
      tree.setAttribute('aria-label',options.label('resource.directoryTree'));
      const rootDirectory=DirectoryControls.item('',options.label('resource.root'),directories.root.count,folder,navigate);
      rootDirectory.oncontextmenu=event=>{event.preventDefault();options.directoryMenu?.(event,'');};
      tree.replaceChildren(rootDirectory,DirectoryControls.tree(directories.root.children,{
        selected:folder,expanded,choose:navigate,changed:save,
        toggleLabel:open=>options.label(open?'resource.collapse':'resource.expand'),menu:options.directoryMenu
      }));
      tree.scrollTop=state.treeScroll??0;
      images.disconnect();pendingImages=new WeakMap();cards.replaceChildren();
      if(!query){
        for(const directory of directories.byPath.get(folder)?.children??[]){
          const icon=options.icon(overlays.includes(directory.path)?'folderOverlay':'folder');
          const item=DirectoryControls.folderCard(directory.path,directory.name,icon,navigate,directory.count);
          item.oncontextmenu=event=>{event.preventDefault();options.directoryMenu?.(event,directory.path);};
          cards.append(item);
        }
      }
      for(const entry of shown.slice(0,state.limit??batchSize)){
        const card=button('',()=>choose(entry),'generic-resource-card');
        card.dataset.resourceKey=entry.key;card.title=entry.key;
        card.ondblclick=()=>options.open(entry);
        card.oncontextmenu=event=>{event.preventDefault();choose(entry);options.menu(event,entry);};
        const stage=document.createElement('div');stage.className=`res-card-stage${entry.kind==='texture'?' is-tex':''}`;
        if(entry.kind==='texture'){
          const image=document.createElement('img');image.alt='';image.draggable=false;
          const cached=options.cached?.(entry.key);
          if(cached)image.src=cached;
          else{pendingImages.set(image,entry.key);images.observe(image);}
          stage.append(image);
        }else{
          const icon=document.createElement('span');icon.className='res-card-vec';
          const iconName=entry.icon??(entry.kind==='audio'?'fileAudio':'fileText');
          icon.dataset.ico=iconName;icon.setAttribute('aria-hidden','true');
          icon.innerHTML=options.icon(iconName)||options.icon('fileText');stage.append(icon);
        }
        const tag=document.createElement('span');tag.className='res-card-kind-tag';tag.textContent=options.label(`resource.kind.${entry.kind}`);stage.append(tag);
        if(entry.overlay){const label=document.createElement('span');label.className='res-card-overlay-tag';label.textContent=entry.overlay;stage.append(label);}
        const meta=document.createElement('div');meta.className='res-card-meta';
        const name=document.createElement('strong');name.className='res-card-name';name.textContent=pathName(entry.key);
        const location=document.createElement('span');location.className='res-card-sub';location.textContent=entry.overlay||pathParent(entry.key);
        meta.append(name,location);
        const badge=options.badge?.(entry.key);if(badge)meta.append(badge);
        card.append(stage,meta);cards.append(card);
      }
      syncSelection();
      warning.textContent=snapshot.message??'';warning.hidden=!snapshot.message;
      const message=!snapshot.message&&snapshot.available===false?options.label('resource.requireVanillaJar'):'';
      if(message&&!cards.childElementCount){const status=document.createElement('p');status.className='rb-empty';status.textContent=message;cards.append(status);}
      count.textContent=options.label('resource.itemCount',{count:total});
      more.hidden=shown.length<=(state.limit??batchSize);more.textContent=options.label('resource.browserMore');
      pane.scrollTop=state.scroll??0;
      paintedState=displayState();
      paintedNamespace=state.namespace;
      if(focused&&!focused.isConnected){
        const replacement=focusKey?Array.from(cards.querySelectorAll<HTMLElement>('[data-resource-key]')).find(node=>node.dataset.resourceKey===focusKey):
          focusFolder?Array.from(cards.querySelectorAll<HTMLElement>('[data-folder-target]')).find(node=>node.dataset.folderTarget===focusFolder):
          focusDirectory?Array.from(tree.querySelectorAll<HTMLElement>('[data-directory]')).find(node=>node.dataset.directory===focusDirectory):null;
        replacement?.focus({preventScroll:true});
      }
    }
    const filter=(key:'query'|'namespace'|'kind'|'overlay',value:string)=>{
      state[key]=value;state.scroll=0;state.limit=batchSize;save();paint();
    };
    search.oninput=()=>filter('query',search.value);
    namespace.onchange=()=>filter('namespace',namespace.value);
    kind.onchange=()=>filter('kind',kind.value);
    overlay.onchange=()=>filter('overlay',overlay.value);
    more.onclick=()=>{state.limit=(state.limit??batchSize)+batchSize;save();paint();};
    pane.onscroll=()=>{state.scroll=pane.scrollTop;cancelAnimationFrame(frame);frame=requestAnimationFrame(save);};
    tree.onscroll=()=>{state.treeScroll=tree.scrollTop;cancelAnimationFrame(frame);frame=requestAnimationFrame(save);};
    return {update(next:Snapshot){
      const equivalent=next.revision!==undefined&&next.revision===snapshot.revision;
      snapshot=next;
      if(!equivalent||paintedState!==displayState())paint();
      else syncSelection();
    },navigate,select:syncSelection,dispose(){
      cancelAnimationFrame(frame);images.disconnect();moreObserver.disconnect();treeResize.dispose();breadcrumbs.dispose();
      for(const select of [namespace,kind,overlay])window.uiDropdown.dispose(select);
      root.remove();
    }};
  }
}
