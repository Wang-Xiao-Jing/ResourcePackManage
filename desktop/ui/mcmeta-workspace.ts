namespace McmetaWorkspace {
  type Source={kind:'project'|'overlay'|'localTemplate'|'template';dataUrl:string;layer?:string};
  type Options={
    version:string;
    load:()=>Promise<Source|null>;
    mutate:(change:(draft:Record<string,any>)=>void)=>void;
  };
  const element=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;

  function dockView(signal:AbortSignal){
    const host=element('rce-panes');
    const entries=new Map([
      ['image',{node:element('sprite-inspector-image'),title:'rce.panes.image'}],
      ['code',{node:element('resource-text-code-pane'),title:'rce.tabCode'}],
      ['visual',{node:element('resource-text-visual-pane'),title:'rce.tabVisual'}],
    ]);
    const group=(id:string):WorkbenchDock.Node=>({tabs:[{id,kind:id}],active:id});
    const dock=WorkbenchDock.mount(host,{
      storageKey:'layout:dock:mcmeta',
      initial:()=>({axis:'x',ratio:.37,first:group('image'),
        second:{axis:'x',ratio:.52,first:group('code'),second:group('visual')},
      }),
      valid:tab=>tab.id===tab.kind&&entries.has(tab.id),
      title:tab=>t(entries.get(tab.id)!.title),
      content:tab=>{
        const node=entries.get(tab.id)!.node;
        node.hidden=false;
        return node;
      },
      canClose:()=>false,
    });
    if(dock.tabs().length!==entries.size)dock.reset();
    window.addEventListener('localechange',dock.refresh,{signal});
    return ()=>{
      for(const [id,{node}] of entries){
        node.hidden=id!=='code';
        host.append(node);
      }
      dock.destroy();
    };
  }

  async function decodeImage(url:string){
    const bitmap=new Image();
    bitmap.src=url;
    await bitmap.decode();
    if(!bitmap.naturalWidth||!bitmap.naturalHeight)throw new Error(t('resource.error.type'));
    return bitmap;
  }

  export function create(options:Options){
    const events=new AbortController();
    const resetLayout=dockView(events.signal);
    const input=element<HTMLInputElement>('rce-reference-file');
    let requestId=0,image:HTMLImageElement|null=null,origin='',meta:Record<string,any>|null=null;
    let referenceUrl='',lastText:string|undefined;
    function releaseReference(){
      if(referenceUrl)URL.revokeObjectURL(referenceUrl);
      referenceUrl='';
    }
    function refresh(){
      preview.update(meta,image,origin,meta!==null);
      timeline.update(meta,image,meta!==null);
      element('rce-timeline').hidden=meta?.animation===undefined;
    }
    async function load(file?:File){
      const token=++requestId;
      let localUrl='';
      try{
        let bitmap:HTMLImageElement|null=null,caption='';
        if(file){
          if(file.size>16*1024*1024)throw new Error(t('resource.error.size',{limit:16*1024*1024}));
          const signature=new Uint8Array(await file.slice(0,24).arrayBuffer());
          if(signature.length!==24||![137,80,78,71,13,10,26,10].every((byte,index)=>signature[index]===byte))
            throw new Error(t('resource.error.type'));
          const header=new DataView(signature.buffer);
          if(header.getUint32(16)*header.getUint32(20)>16*1024*1024)throw new Error(t('main.error.pngData'));
          localUrl=URL.createObjectURL(file);
          bitmap=await decodeImage(localUrl);caption=t('rce.panes.manual',{name:file.name});
        }else{
          const source=await options.load();
          if(source){
            bitmap=await decodeImage(source.dataUrl);
            caption=source.kind==='template'?t('rce.panes.template',{version:options.version}):
              source.kind==='localTemplate'?t('rce.panes.localTemplate',{version:options.version}):
              source.kind==='overlay'?t('rce.panes.overlay',{name:source.layer??''}):t('rce.panes.project');
          }
        }
        if(token!==requestId)return;
        releaseReference();referenceUrl=localUrl;localUrl='';
        image=bitmap;origin=caption;refresh();
      }catch(error){
        if(token===requestId){
          element('resource-text-status').textContent=error instanceof Error?error.message:String(error);
          if(!file){image=null;origin='';refresh();}
        }
      }finally{if(localUrl)URL.revokeObjectURL(localUrl);}
    }
    const preview=McmetaPreview.create(element('rce-image-preview'),{
      pick:()=>input.click(),reset:()=>void load(),
      border:(edge,value)=>options.mutate(draft=>{
        const scaling=draft.gui?.scaling;
        if(!scaling||!['nine_slice','minecraft:nine_slice'].includes(scaling.type))return;
        const previous=scaling.border;
        const border=typeof previous==='number'?{left:previous,right:previous,top:previous,bottom:previous}:{...previous};
        scaling.border={...border,[edge]:value};
      }),
    });
    const timeline=McmetaTimeline.create(element('rce-timeline'),{edit:options.mutate,frame:preview.frame});
    input.addEventListener('change',()=>{
      const file=input.files?.[0];input.value='';
      if(file)void load(file);
    },{signal:events.signal});
    void load();
    return {
      update(raw:string){
        if(lastText===raw)return;
        lastText=raw;
        try{const value=JSON.parse(raw);meta=value&&typeof value==='object'&&!Array.isArray(value)?value:null;}
        catch{meta=null;}
        refresh();
      },
      close(){
        requestId++;events.abort();timeline.close();preview.close();releaseReference();resetLayout();
      },
    };
  }
}
