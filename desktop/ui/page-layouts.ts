namespace StudioPages {
  type Part={id:string;label:string;elements:HTMLElement[]};
  const controllers=new Map<string,ReturnType<typeof WorkbenchDock.mount>>();
  const byId=(id:string)=>document.getElementById(id)!;
  const find=(selector:string)=>document.querySelector<HTMLElement>(selector)!;
  const group=(...ids:string[]):WorkbenchDock.Node=>({tabs:ids.map(id=>({id,kind:id}))});
  const split=(axis:'x'|'y',ratio:number,first:WorkbenchDock.Node,second:WorkbenchDock.Node):WorkbenchDock.Node=>({axis,ratio,first,second});
  const part=(id:string,label:string,...elements:HTMLElement[]):Part=>({id,label,elements});

  function mount(host:HTMLElement,page:string,parts:Part[],initial:()=>WorkbenchDock.Node){
    const modules=new Map(parts.map(definition=>{
      const panel=document.createElement('div');
      panel.className='studio-page-module';
      panel.dataset.pageModule=definition.id;
      panel.append(...definition.elements);
      return [definition.id,{panel,label:definition.label}] as const;
    }));
    host.replaceChildren();
    host.classList.add('studio-dock-host');
    const dock=WorkbenchDock.mount(host,{
      storageKey:`layout:dock:${page}`,
      initial,valid:tab=>tab.id===tab.kind&&modules.has(tab.kind),
      title:tab=>t(modules.get(tab.kind)!.label),content:tab=>modules.get(tab.kind)!.panel,
      canClose:()=>false,
    });
    if(dock.tabs().length!==parts.length)dock.reset();
    controllers.set(page,dock);
  }

  function mountTools(){
    const tools=find('#tools-view .tools-body');
    mount(tools,'tools',[
      part('parameters','studio.parameters',find('.tools-form')),
      part('results','tool.previewChanges',find('.tools-preview')),
    ],()=>split('x',.29,group('parameters'),group('results')));
  }

  function mountTranslations(){
    const languageHost=document.createElement('div');
    byId('mc-lang-table-wrap').before(languageHost);
    mount(languageHost,'translations',[
      part('language-controls','studio.languageControls',find('.mclang-toolbar'),byId('mc-lang-fmt-bar')),
      part('translations','mcLang.title',byId('mc-lang-table-wrap')),
    ],()=>split('y',.20,group('language-controls'),group('translations')));
  }

  function mountPackInfo(){
    const pack=find('.pack-info-shell');
    const card=(id:string)=>byId(id).closest<HTMLElement>('.pi-card')!;
    find('.studio-pack-actions .mclang-top-actions').append(byId('pi-raw-btn'),byId('pi-save-btn'));
    mount(pack,'pack-info',[
      part('preview','packInfo.livePreviewTitle',card('pi-preview-img')),
      part('cover','packInfo.coverTitle',card('pi-cover-pick')),
      part('features','packInfo.versionRulesTitle',card('pi-feature-list')),
      part('identity','studio.packIdentity',card('pi-name')),
      part('formats','studio.formats',card('pi-pack-format')),
      part('overlays','packInfo.overlaysTitle',card('pi-overlays-list')),
      part('filter','packInfo.filterTitle',card('pi-filter-list')),
      part('language','packInfo.langRegTitle',card('pi-lang-list')),
    ],()=>split('x',.34,split('y',.44,group('preview'),group('cover','features')),group('identity','formats','overlays','filter','language')));
  }

  function mountHome(){
    mount(find('.landing-shell'),'home',[
      part('actions','home.projectActions',find('.landing-hero')),
      part('projects','projectsTitle',find('.project-list')),
    ],()=>split('x',.32,group('actions'),group('projects')));
  }

  function mountSettings(){
    mount(byId('settings-layout'),'settings',[
      part('categories','settings.categories',find('#settings-layout > nav')),
      part('preferences','settings',find('#settings-layout > .settings-content')),
    ],()=>split('x',.23,group('categories'),group('preferences')));
  }

  const layouts={landing:mountHome,tools:mountTools,'mc-lang':mountTranslations,'pack-info':mountPackInfo,settings:mountSettings,
    'format-code':()=>FormatCodePage.mount(document.getElementById('format-code-view')!)};
  const initialized=new WeakSet<HTMLElement>();
  export function init(root:HTMLElement,page?:keyof typeof layouts){
    if(initialized.has(root))return;
    if(page)layouts[page]();
    window.uiDropdown.enhanceAll(root);
    initialized.add(root);
  }
  window.addEventListener('localechange',()=>controllers.forEach(controller=>controller.refresh()));
}
