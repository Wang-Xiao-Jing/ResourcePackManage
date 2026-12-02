type ResourceEntry={key:string;namespace?:string|null;category?:string;overlay?:string|null;icon?:string;kind:'texture'|'text'|'audio'|'binary';size:number;revision:string;capabilities:Record<string,boolean>};
type OverlaySpec={directory:string;formats?:unknown;min_format?:unknown;max_format?:unknown};
type PackView={root:string;name:string;author?:string;hasCover?:boolean;overlays?:OverlaySpec[];version:string;versionIds:string[];legacy:boolean;scope:string;present:string[];missing:string[];template:boolean;namespaces?:string[];folders?:string[];entries:ResourceEntry[]};
type SourceView={path:string;count:number;format:number|number[];description:string;rawDescription?:unknown};
type VersionFeatures={major:number;minor:number;lowercasePaths:boolean;flattenedTextures:boolean;langFormat:'json'|'lang';legacyMixedCaseLang:boolean;jsonTextDescription:boolean;hexTextColors:boolean;packFilter:boolean;atlases:boolean;packOverlays:boolean;guiSprites:boolean;postEffect:boolean;clientItemsAndEquipment:boolean;shadowColorComponent:boolean;majorMinorFormat:boolean};
type PackInfoData={name:string;author:string;version:string;legacy:boolean;hasCover:boolean;packMetaRev:string|null;packMeta:Record<string,any>;versionFeatures:VersionFeatures};
type PackCoverData={dataUrl:string;width:number;height:number;size:number;origin:string}|null;
interface Window {studio:Record<string,(...args:unknown[])=>Promise<{ok:boolean;value:unknown;error?:string}>> & {filePath?:(file:File)=>string;openDroppedTexture?:(file:File)=>Promise<LocalTexture>|null;onBeforeClose?:(callback:()=>Promise<void>)=>void}}
(() => {
const element=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const field=(id:string)=>element<HTMLInputElement>(id);
let noticeTimer=0;const journal:string[]=[];
type UiText=string|(()=>string);
const liveText=new Map<string,()=>string>();
const resolveText=(value:UiText)=>typeof value==='string'?value:value();
function record(message:string){journal.unshift(`${new Date().toLocaleTimeString()}　${message}`);if(journal.length>200)journal.pop();}
const text=(id:string,value:UiText,progress=false)=>{const node=document.getElementById(id);if(!node)return;const label=resolveText(value);node.textContent=label;if(typeof value==='function')liveText.set(id,value);else liveText.delete(id);if(id==='notice'){clearTimeout(noticeTimer);node.classList.toggle('progress',progress);if(label&&!progress){record(label);noticeTimer=window.setTimeout(()=>text(id,''),4500);}}};
const operationNames:Record<string,string>={open:'openProject',reopen:'openProject',create:'project.createAction',download:'project.downloadAction',convert:'project.convertAction',export:'project.exportAction',template:'project.indexTemplate',officialTemplate:'getTemplate',scope:'project.saveScopeAction'};
async function request<T>(action:string,...args:unknown[]):Promise<T>{const key=operationNames[action];if(key)text('notice',()=>t('status.operationRunning',{action:t(key)}),true);const result=await window.studio[action](...args);if(!result.ok)throw new Error(result.error);if(key&&result.value!==null)record(t('status.operationCompleted',{action:t(key)}));return result.value as T;}
let current:PackView|null=null, importing=false, busy=false;
window.studio?.onBeforeClose?.(async()=>{
  let approved=false;
  try{approved=!busy&&await confirmDocumentClose({key:'dialog.unsaved.quit'});}
  finally{await request('finishClose',approved);}
});
let wbObserver:IntersectionObserver|undefined;
const thumbCache=new Map<string,string>();
const thumbnailLimit=600,thumbnailBatchSize=24;
const thumbnailIndex=new WeakMap<PackView,Map<string,string>>();
type ThumbnailJob={id:string;key:string;revision:string;background:boolean;promise:Promise<string>;resolve:(url:string)=>void;reject:(error:unknown)=>void};
const thumbInflight=new Map<string,ThumbnailJob>(),batchPending=new Map<string,ThumbnailJob>();
let batchQueueTimer=0,thumbnailBatchActive=false;
let prewarmToken=0;
function cacheKeyFor(view:PackView|null,key:string):string|undefined{
  const revision=view&&thumbnailIndex.get(view)?.get(key);
  if(view&&revision)return JSON.stringify([view.root,view.version,key,revision]);
}
function getCachedThumb(key:string,view:PackView|null=current):string|undefined{
  const id=cacheKeyFor(view,key);
  if(!id)return;
  const url=thumbCache.get(id);
  if(url){thumbCache.delete(id);thumbCache.set(id,url);}
  return url;
}
function invalidateThumb(key:string,view:Pick<PackView,'root'|'version'>|null=current):void{
  if(current?.root!==view?.root||current?.version!==view?.version)return;
  const id=cacheKeyFor(current,key);
  if(id)thumbCache.delete(id);
}
function scheduleThumbnailBatch():void{
  if(!thumbnailBatchActive&&!batchQueueTimer&&batchPending.size)batchQueueTimer=window.setTimeout(()=>void flushBatchThumbnails(),12);
}
async function flushBatchThumbnails():Promise<void>{
  batchQueueTimer=0;
  const view=current,visible:ThumbnailJob[]=[],background:ThumbnailJob[]=[];
  for(const job of batchPending.values()){
    if(cacheKeyFor(view,job.key)!==job.id){
      batchPending.delete(job.id);
      job.reject(new Error(t('project.contextChanged')));
    }else (job.background?background:visible).push(job);
  }
  const jobs=visible.concat(background).slice(0,thumbnailBatchSize);
  if(!view||!jobs.length)return;
  for(const job of jobs)batchPending.delete(job.id);
  thumbnailBatchActive=true;
  try{
    const expected=Object.fromEntries(jobs.map(job=>[job.key,job.revision]));
    const urls=await request<Record<string,string|null>>('resource:thumbnails',{root:view.root,version:view.version},jobs.map(job=>job.key),expected);
    for(const job of jobs){
      const url=cacheKeyFor(current,job.key)===job.id?urls[job.key]:null;
      if(!url){job.reject(new Error('empty'));continue;}
      thumbCache.set(job.id,url);
      if(thumbCache.size>thumbnailLimit){
        const oldest=thumbCache.keys().next().value;
        if(oldest)thumbCache.delete(oldest);
      }
      job.resolve(url);
    }
  }catch(error){
    for(const job of jobs)job.reject(error);
  }finally{
    thumbnailBatchActive=false;
    scheduleThumbnailBatch();
  }
}
function loadThumbnail(key:string,view:PackView|null=current,background=false):Promise<string>{
  const id=cacheKeyFor(view,key),revision=view&&thumbnailIndex.get(view)?.get(key);
  if(!id||!revision||cacheKeyFor(current,key)!==id)return Promise.reject(new Error('empty'));
  const hit=getCachedThumb(key,view);
  if(hit)return Promise.resolve(hit);
  const pending=thumbInflight.get(id);
  if(pending){
    if(!background)pending.background=false;
    return pending.promise;
  }
  let resolve!:(url:string)=>void,reject!:(error:unknown)=>void;
  const promise=new Promise<string>((accept,fail)=>{resolve=accept;reject=fail;}).finally(()=>{thumbInflight.delete(id);});
  const job={id,key,revision,background,promise,resolve,reject};
  thumbInflight.set(id,job);
  batchPending.set(id,job);
  scheduleThumbnailBatch();
  return promise;
}
function updateBgCacheIndicator(done:number,total:number,active:boolean):void{
  const pill=document.getElementById('bg-cache-pill');
  if(!pill)return;
  if(!active||total<=0){
    pill.hidden=true;
    return;
  }
  pill.hidden=false;
  pill.textContent=t('status.bgPrewarming',{done,total});
}
function startSilentPrewarm(view:PackView):void{
  const token=++prewarmToken;
  const pngKeys=[...(thumbnailIndex.get(view)?.keys()||[])].slice(0,thumbnailLimit);
  const uncached=pngKeys.filter(k=>!getCachedThumb(k,view));
  if(!uncached.length){updateBgCacheIndicator(0,0,false);return;}
  let cursor=0;
  const total=pngKeys.length;
  let doneCount=total-uncached.length;
  const step=async()=>{
    if(token!==prewarmToken||current!==view)return;
    const slice=uncached.slice(cursor,cursor+thumbnailBatchSize);
    cursor+=slice.length;
    if(!slice.length){
      updateBgCacheIndicator(0,0,false);
      return;
    }
    updateBgCacheIndicator(doneCount,total,true);
    await Promise.allSettled(slice.map(key=>loadThumbnail(key,view,true)));
    if(token!==prewarmToken)return;
    doneCount+=slice.length;
    updateBgCacheIndicator(doneCount,total,cursor<uncached.length);
    if(cursor<uncached.length)window.setTimeout(()=>void step(),45);
  };
  window.setTimeout(()=>void step(),120);
}
let currentScreenId='landing';
const workspaceModes={manage:{view:'manage-view',title:'textures',project:true},draw:{view:'draw-workbench',title:'nav.draw',project:false},
  tools:{view:'tools-view',title:'nav.tools',project:false},'format-code':{view:'format-code-view',title:'formatCode.title',project:false},
  'mc-lang':{view:'mc-lang-view',title:'mcLang.title',project:true},'pack-info':{view:'pack-info-view',title:'packInfo.nav',project:true}};
let currentWorkspaceMode:keyof typeof workspaceModes='manage';
function syncStatusHint():void{
  const hintEl=document.getElementById('status-hint');
  if(!hintEl)return;
  let key='status.homeReady';
  if(currentScreenId==='library'){
    if(currentWorkspaceMode==='draw')key='status.editorReady';
    else if(currentWorkspaceMode==='mc-lang')key='status.langReady';
    else if(currentWorkspaceMode==='tools')key='status.toolsReady';
    else if(currentWorkspaceMode==='pack-info')key='status.packInfoReady';
    else key='status.manageReady';
  }
  hintEl.dataset.i18n=key;
  hintEl.textContent=t(key);
}
type Catalog={ids:string[];latest:string;offline:boolean;convertible:string[]};
let choices:string[]=[];
type ReleaseProfile={id:string;format:number|number[];features:VersionFeatures};
let builtInVersions:ReleaseProfile[]=[];
const theme=element<HTMLButtonElement>('theme'),menu=element('theme-menu'),systemTheme=matchMedia('(prefers-color-scheme: dark)');
const themeKeys:Record<string,string>={system:'themeSystem',light:'themeLight',dark:'themeDark'};
const themes:Record<string,string>={system:'system',light:'light',dark:'dark'};
const themeName=(id:string)=>themeKeys[id]?t(themeKeys[id]):themes[id]||id;
let themeDefs:Record<string,{base:'light'|'dark';tokens:Record<string,string>}>={};
let appliedThemeKeys:string[]=[];
theme.value=localStorage.getItem('theme')||'system';
function closeTheme(){menu.hidden=true;theme.setAttribute('aria-expanded','false');}
function applyTheme(){
  const chosen=themes[theme.value]?theme.value:'system';
  theme.value=chosen;
  const resolvedId=chosen==='system'?(systemTheme.matches?'dark':'light'):chosen;
  const def=themeDefs[resolvedId];
  const base=def?def.base:(resolvedId==='dark'?'dark':'light');
  document.documentElement.dataset.theme=base;
  document.documentElement.dataset.themeId=resolvedId;
  for(const k of appliedThemeKeys)document.documentElement.style.removeProperty(k);
  appliedThemeKeys=[];
  if(def?.tokens){
    for(const [k,v] of Object.entries(def.tokens)){
      document.documentElement.style.setProperty(k,v);
      appliedThemeKeys.push(k);
    }
  }
  theme.textContent=themeName(chosen)+' ▾';
  menu.replaceChildren(...Object.keys(themes).map(key=>option(themeName(key),key===chosen,()=>{theme.value=key;localStorage.setItem('theme',key);applyTheme();closeTheme();theme.focus();})));
}
theme.onclick=()=>{if(!menu.hidden){closeTheme();return;}menu.hidden=false;theme.setAttribute('aria-expanded','true');menu.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();};menu.onkeydown=event=>{const button=event.target as HTMLElement;if(event.key==='Escape'){closeTheme();theme.focus();}if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();((event.key==='ArrowDown'?button.nextElementSibling:button.previousElementSibling) as HTMLElement|null)?.focus();}};document.addEventListener('pointerdown',event=>{if(!theme.parentElement?.contains(event.target as Node))closeTheme();});theme.parentElement?.addEventListener('focusout',event=>{if(event.relatedTarget&&!theme.parentElement?.contains(event.relatedTarget as Node))closeTheme();});systemTheme.addEventListener('change',applyTheme);applyTheme();
type Entry={name:string;root:string;version:string;versions?:number;time:number};let entries:Entry[]=[],all=false;
function drawEntries(){
  const list=element('entries');element('all').setAttribute('aria-pressed',String(all));element('recent').setAttribute('aria-pressed',String(!all));
  const items=all?[...entries].sort((left,right)=>left.name.localeCompare(right.name,'zh-CN')):entries.slice(0,8);
  list.replaceChildren();
  for(const item of items){
    const wrap=document.createElement('div');wrap.className='entry-row';
    const row=document.createElement('button');row.className='entry-main';
    const name=document.createElement('strong'),detail=document.createElement('small');
    name.textContent=item.name;
    const verCount=item.versions&&item.versions>1?t('home.versionCount',{count:item.versions}):'';
    detail.textContent=`Java ${item.version}${verCount} · ${item.root}`;
    row.append(name,detail);row.onclick=()=>void task(()=>openResult('reopen',item.root));
    const ops=document.createElement('div');ops.className='entry-ops';
    const openDir=document.createElement('button');openDir.type='button';openDir.textContent=t('dialog.texture.directory');openDir.title=t('home.openProjectDirectory');
    openDir.onclick=e=>{e.stopPropagation();void task(async()=>{await request('revealPath',item.root);});};
    const remove=document.createElement('button');remove.type='button';remove.textContent=t('home.removeEntry');remove.title=t('home.removeEntryHint');
    remove.onclick=e=>{e.stopPropagation();void task(async()=>{entries=await request<Entry[]>('removeRecord',item.root);drawEntries();text('notice',t('home.entryRemoved'));});};
    ops.append(openDir,remove);wrap.append(row,ops);list.append(wrap);
  }
  if(!items.length){const empty=document.createElement('p');empty.className='empty-hint';empty.textContent=all?t('home.emptyAll'):t('home.emptyRecent');list.append(empty);}
}
async function dashboard(){const data=await request<{version:string;projects:Entry[]}>('dashboard');entries=data.projects;text('app-version','· '+data.version);drawEntries();}
element('recent').onclick=()=>{all=false;drawEntries();};element('all').onclick=()=>{all=true;drawEntries();};
const motion=field('motion');motion.checked=localStorage.getItem('motion')!=='off';
function applyMotion(){document.documentElement.dataset.motion=motion.checked?'on':'off';}
applyMotion();motion.onchange=()=>{applyMotion();localStorage.setItem('motion',document.documentElement.dataset.motion!);};
const panel=element<HTMLDialogElement>('panel');
type ReleaseNotes={version:string;date:string|null;summary:string;sections:{title:string;items:string[]}[]};
let releaseRequest=0;
async function showReleaseNotes(){
 const generation=++releaseRequest,notes=element('about-release-notes'),version=element('about-release-version'),date=element<HTMLTimeElement>('about-release-date'),empty=element('about-release-empty');
 notes.replaceChildren();notes.hidden=true;version.hidden=true;date.hidden=true;empty.hidden=true;
 const release=await request<ReleaseNotes|null>('app:releaseNotes').catch(()=>null);
 if(generation!==releaseRequest||!panel.open||!panel.classList.contains('about-dialog'))return;
 if(!release){empty.hidden=false;return;}
 const append=(parent:HTMLElement,tag:string,value:string)=>{
  const entry=document.createElement(tag);entry.textContent=value;parent.append(entry);
 };
 version.textContent=release.version;version.hidden=false;
 date.textContent=release.date??'';date.dateTime=release.date??'';date.hidden=!release.date;
 if(release.summary)append(notes,'p',release.summary);
 for(const section of release.sections){
  if(!section.items.length)continue;
  append(notes,'h4',section.title);
  const list=document.createElement('ul');
  for(const item of section.items)append(list,'li',item);
  notes.append(list);
 }
 notes.scrollTop=0;notes.hidden=false;
}
function showPanel(kind:'logs'|'about'|'settings'|'downloads'|'check',body?:UiText){
 const logs=kind==='logs',settings=kind==='settings',check=kind==='check';text('panel-title',()=>logs?t('nav.runtimeLog'):check?t('dialog.packCheck.title'):t(kind));element('settings-layout').hidden=!settings;panel.classList.toggle('settings-dialog',settings);
 const about=kind==='about';panel.classList.toggle('about-dialog',about);element('about-release').hidden=!about;
 const downloads=kind==='downloads';element('job-list').hidden=!downloads;element('panel-body').hidden=settings||downloads;text('download-message','');text('panel-body',()=>logs?(journal.join('\n\n')||t('dialog.logs.empty')):check?resolveText(body??''):settings||downloads?'':`${t('dialog.about.description',{version:element('app-version').textContent})}\n${t('dialog.about.credit')}`);panel.classList.toggle('drawer',logs||downloads||check);if(!panel.open)panel.showModal();if(settings){StudioPages.init(element('settings-layout'),'settings');setCategory(category);}if(settings||downloads)void syncDownloads(settings);
 if(about)void showReleaseNotes();
}
let category='appearance',cachedOnly=false,catalogBusy=false,clientIds:string[]=[];
function setCategory(key:string){category=key;for(const [section,tab] of [['appearance','appearance'],['clients','clients'],['download-settings','sources']]){element(section).hidden=key!==tab;element('nav-'+tab).setAttribute('aria-pressed',String(key===tab));}field('settings-theme').value=theme.value;field('settings-locale').value=window.i18n.locale();window.uiDropdown.sync(element<HTMLSelectElement>('settings-theme'));window.uiDropdown.sync(element<HTMLSelectElement>('settings-locale'));if(key==='clients'){showClients(cachedOnly);if(!clientIds.length&&!cachedOnly)void refreshClients();}}
for(const key of ['appearance','clients','sources'])element('nav-'+key).onclick=()=>setCategory(key);
field('settings-theme').onchange=()=>{theme.value=field('settings-theme').value;localStorage.setItem('theme',theme.value);applyTheme();};
field('settings-locale').onchange=()=>{void window.i18n.setLocale(field('settings-locale').value).catch(error=>text('notice',String(error)));};
element('open-locales-dir').onclick=()=>void request<string>('openLocalesDir').then(path=>text('notice',()=>t('settings.locale.directoryNotice',{path}))).catch(err=>text('notice',String(err)));
element('open-themes-dir').onclick=()=>void request<string>('openThemesDir').then(path=>text('notice',()=>t('settings.themeDirectoryNotice',{path}))).catch(err=>text('notice',String(err)));
element('open-icons-dir').onclick=()=>void request<string>('openIconsDir').then(path=>text('notice',()=>t('settings.iconDirectoryNotice',{path}))).catch(err=>text('notice',String(err)));
type LocalLanguage={code:string;name:string;nativeName:string;source:'builtin'|'manual'|'downloaded';removable:boolean;downloadedSha256?:string};
type LanguageSnapshot=I18nSnapshot&{list:LocalLanguage[]};
type LanguageCatalog={source:{primary:string;mirrors:string[]};list:LocalLanguage[];packs:{code:string;nativeName:string;sha256:string}[]};
function applyLanguages(data:LanguageSnapshot){
  window.i18n.load(data);
  const select=element<HTMLSelectElement>('settings-locale');
  select.replaceChildren(...data.list.map(item=>new Option(item.nativeName||item.name||item.code,item.code)));
  select.value=window.i18n.locale();window.uiDropdown.sync(select);
}
let remoteLanguages:LanguageCatalog['packs']=[],localeBusy=false,languageCatalog:LanguageCatalog|undefined;
async function localeTask(action:()=>Promise<void>){
  if(localeBusy)return;localeBusy=true;
  try{await action();}catch(error){text('locale-status',String(error));}finally{localeBusy=false;}
}
function renderLocaleCatalog(data:LanguageCatalog){
  languageCatalog=data;
  const local=new Map(data.list.map(item=>[item.code,item])),remote=new Map(remoteLanguages.map(item=>[item.code,item]));
  const list=element('locale-catalog');list.replaceChildren();
  for(const code of new Set([...local.keys(),...remote.keys()])){
    const installed=local.get(code),offer=remote.get(code),update=Boolean(offer&&installed?.downloadedSha256&&installed.downloadedSha256!==offer.sha256);
    const row=document.createElement('li'),label=document.createElement('span');
    const state=installed?.source==='manual'?t('settings.locale.manual'):installed?.source==='builtin'?t('settings.locale.builtin'):update?t('settings.locale.updateAvailable'):installed?t('downloaded'):t('settings.locale.notInstalled');
    label.textContent=`${installed?.nativeName??offer?.nativeName??code} · ${code} · ${state}`;row.append(label);
    const add=(operation:'install'|'remove',caption:string)=>{
      const button=document.createElement('button');button.type='button';button.dataset.localeCode=code;button.dataset.localeAction=operation;button.textContent=caption;
      button.onclick=()=>void localeTask(async()=>{
        await request(`locale:${operation}`,code);
        const snapshot=await request<LanguageSnapshot>('locales',true);applyLanguages(snapshot);
        if(operation==='install'&&snapshot.list.some(item=>item.code===code)){await window.i18n.setLocale(code);field('settings-locale').value=code;window.uiDropdown.sync(element<HTMLSelectElement>('settings-locale'));}
        renderLocaleCatalog(await request<LanguageCatalog>('locale:catalog'));
        text('locale-status',operation==='install'?t('settings.locale.installed'):t('settings.locale.removed'));
      });row.append(button);
    };
    if(offer&&(!installed?.downloadedSha256||update))add('install',update?t('settings.locale.update'):t('settings.clients.download'));
    if(installed?.downloadedSha256)add('remove',t('resource.delete'));
    list.append(row);
  }
}
(element('locale-download') as HTMLDetailsElement).ontoggle=()=>{
  if(!(element('locale-download') as HTMLDetailsElement).open)return;
  void localeTask(async()=>{const data=await request<LanguageCatalog>('locale:catalog');field('locale-primary').value=data.source.primary;field('locale-mirrors').value=data.source.mirrors.join('\n');renderLocaleCatalog(data);text('locale-status',data.source.primary?t('settings.locale.checkHint'):t('settings.locale.noSource'));});
};
element('locale-source-save').onclick=()=>void localeTask(async()=>{
  await request('locale:set-source',{primary:field('locale-primary').value,mirrors:field('locale-mirrors').value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)});
  remoteLanguages=[];const data=await request<LanguageCatalog>('locale:catalog');renderLocaleCatalog(data);text('locale-status',data.source.primary?t('settings.locale.sourceSaved'):t('settings.locale.noSource'));
});
element('locale-check').onclick=()=>void localeTask(async()=>{
  applyLanguages(await request<LanguageSnapshot>('locales'));
  const data=await request<LanguageCatalog>('locale:catalog',true);remoteLanguages=data.packs;renderLocaleCatalog(data);text('locale-status',data.source.primary?t('settings.locale.catalogCount',{count:data.packs.length}):t('settings.locale.noSource'));
});
async function initAssets(){
  const [iconRes,themeRes,localeRes,palRes]=await Promise.allSettled([
    request<{icons:Record<string,string>;userDir:string}>('icons'),
    request<{list:{id:string;name:string;base:'light'|'dark';custom:boolean}[];themes:Record<string,{base:'light'|'dark';tokens:Record<string,string>}>;userDir:string}>('themes'),
    request<LanguageSnapshot>('locales',true),
    request<{list:{id:string;name:string;colors:string[]}[];userDir:string}>('palettes'),
  ]);
  if(iconRes.status==='fulfilled'){
    window.i18n.loadIcons(iconRes.value.icons);
  }
  if(themeRes.status==='fulfilled'){
    const themeData=themeRes.value;
    themeDefs=themeData.themes||{};
    for(const key of Object.keys(themes)){if(key!=='system')delete themes[key];}
    for(const item of themeData.list)themes[item.id]=item.name;
    const select=element<HTMLSelectElement>('settings-theme');
    select.replaceChildren(new Option(t('themeSystem'),'system'),...themeData.list.map(item=>new Option(item.name,item.id)));
    applyTheme();
    select.value=theme.value;
    window.uiDropdown.sync(select);
  }
  if(localeRes.status==='fulfilled'){
    const data=localeRes.value,old=localStorage.getItem('locale');applyLanguages(data);
    if(!data.hasPreference&&old&&data.list.some(item=>item.code===old)){await window.i18n.setLocale(old,true).catch(error=>text('notice',String(error)));field('settings-locale').value=window.i18n.locale();window.uiDropdown.sync(element<HTMLSelectElement>('settings-locale'));}
  }
  if(palRes.status==='fulfilled'){
    window.pixelEditor?.setPalettes(palRes.value.list||[],()=>void request<string>('openPalettesDir').then(path=>text('notice',()=>t('editor.palette.directoryNotice',{path}))).catch(err=>text('notice',String(err))));
  }
}
async function confirmDocumentClose(message:MessageRef,projectOnly=false){
  return (await window.pixelEditor?.confirmCloseAll(message,false,projectOnly))??true;
}
window.i18n.apply();
for(const select of Array.from(document.querySelectorAll<HTMLSelectElement>('select'))){
  if(!select.closest('[hidden],dialog:not([open]),details:not([open])'))window.uiDropdown.enhance(select);
}
document.addEventListener('toggle',event=>{
  const dialog=event.target;
  if(dialog instanceof HTMLDialogElement&&dialog.open&&dialog!==panel)StudioPages.init(dialog);
},true);
void initAssets();
async function refreshClients(){if(catalogBusy)return;catalogBusy=true;text('client-catalog',t('settings.clients.fetching'));try{const result=await request<Catalog>('releases');clientIds=result.ids;const select=element<HTMLSelectElement>('client-family'),prior=select.value;select.replaceChildren(new Option(t('allFamilies'),''),...[...new Set(clientIds.map(group))].map(name=>new Option(name,name)));if(Array.from(select.options).some(item=>item.value===prior))select.value=prior;text('client-catalog',t('settings.clients.releaseCount',{source:result.offline?t('settings.clients.offlineCatalog'):t('settings.clients.officialCatalog'),count:clientIds.length}));drawAvailable();}catch(error){text('client-catalog',String(error));}finally{catalogBusy=false;}}
function showClients(cached:boolean){cachedOnly=cached;element('available-tools').hidden=cached;element('available-list').hidden=cached;element('cached-list').hidden=!cached;element('show-available').setAttribute('aria-pressed',String(!cached));element('show-cached').setAttribute('aria-pressed',String(cached));if(!cached)drawAvailable();}
element('show-available').onclick=()=>{showClients(false);if(!clientIds.length)void refreshClients();};element('show-cached').onclick=()=>showClients(true);element('reload-clients').onclick=()=>void refreshClients();field('client-search').oninput=()=>drawAvailable();field('client-family').onchange=()=>drawAvailable();
function drawAvailable(){if(category!=='clients'||cachedOnly||!panel.open||element('settings-layout').hidden)return;const family=field('client-family').value,query=field('client-search').value.trim(),list=element('available-list');const downloadedIds=new Set(downloads.local.filter(item=>item.status==='verified').map(item=>item.id));const matches=clientIds.filter(id=>!downloadedIds.has(id)&&(!family||family===group(id))&&id.includes(query));const nodes=new Map(Array.from(list.children).map(node=>[(node as HTMLElement).dataset.id,node as HTMLElement]));for(const id of matches){const job=downloads.jobs.find(item=>item.id===id),active=job&&activeJob(job);const detail=active?t('settings.clients.progress',{source:downloadState(job.state),done:megabytes(job.done),total:job.total?megabytes(job.total):t('status.unknown'),error:''}):availability(id)||t('settings.clients.notDownloaded');const action=active?'cancel':'normal',label=active?t('dialog.cancel'):job?.state==='failed'?t('settings.clients.retry'):t('settings.clients.download');const old=nodes.get(id);nodes.delete(id);if(old&&old.dataset.detail===detail&&old.dataset.action===action&&old.dataset.label===label)continue;const box=row(id,detail,[[label,action]],id);box.dataset.id=id;box.dataset.detail=detail;box.dataset.action=action;box.dataset.label=label;if(old)old.replaceWith(box);else list.append(box);}for(const node of nodes.values())node.remove();if(!matches.length&&clientIds.length){list.textContent=t('settings.clients.noMatches');}else if(list.firstChild?.nodeType===Node.TEXT_NODE)list.firstChild.remove();}
type Job={id:string;state:string;done:number;total:number;source:string;error:string};type Cached={id:string;size:number;status:string};type Downloads={settings:{source:string;custom:string};jobs:Job[];local:Cached[]};
const downloadState=(code:string)=>({verified:t('settings.clients.verified'),queued:t('settings.clients.queued'),downloading:t('settings.clients.downloading'),verifying:t('settings.clients.verifying'),failed:t('settings.clients.failed'),complete:t('settings.clients.complete'),cancelled:t('settings.clients.cancelled'),unverified:t('settings.clients.unverified'),'verification-failed':t('settings.clients.verificationFailed')} as Record<string,string>)[code]??code;
const downloadSource=(code:string)=>code==='official'?t('settings.officialSource'):code==='custom'?t('editor.mirror.custom'):code==='bmclapi'?'BMCLAPI':code;
let downloads:Downloads={settings:{source:'official',custom:''},jobs:[],local:[]};
const activeJob=(job:Job)=>['queued','downloading','verifying'].includes(job.state),megabytes=(bytes:number)=>(bytes/1048576).toFixed(1)+' MB';
function availability(id:string){if(downloads.local.some(item=>item.id===id&&item.status==='verified'))return '';const job=downloads.jobs.find(item=>item.id===id),local=downloads.local.find(item=>item.id===id);return job?(job.error&&job.state==='failed'?t('settings.clients.failure',{detail:job.error}):downloadState(job.state)):local?downloadState(local.status):t('settings.clients.notDownloaded');}
async function downloadControl(action:string,id:string){try{await request('downloadAction',action,id);await syncDownloads();drawAvailable();}catch(error){text('download-message',String(error));}}
function row(title:string,detail:string,commands:[string,string][],id:string){const box=document.createElement('div'),name=document.createElement('strong'),info=document.createElement('p');box.className='download-row';name.textContent=title;info.textContent=detail;box.append(name,info);for(const [label,action] of commands){const button=document.createElement('button');button.textContent=label;button.onclick=()=>void downloadControl(action,id);box.append(button);}return box;}
function renderDownloads(){
 const {jobs,local}=downloads,active=jobs.filter(activeJob),first=active.find(job=>job.total>0);
 text('download-tray-label',active.length?(first?`${Math.floor(100*first.done/first.total)}%`:String(active.length)):'');
 const jobList=element('job-list');jobList.replaceChildren(...jobs.map(job=>{
   const detail=t('settings.clients.progress',{source:job.source?downloadSource(job.source):t('settings.clients.unassigned'),done:megabytes(job.done),total:job.total?megabytes(job.total):t('status.unknown'),error:job.error}).trimEnd();
   const box=row(t('settings.clients.jobTitle',{id:job.id,status:downloadState(job.state)}),detail,activeJob(job)?[[t('dialog.cancel'),'cancel']]:job.state==='complete'?[]:[[t('settings.clients.retry'),'normal']],job.id);
   if(activeJob(job)){const bar=document.createElement('progress');if(job.total){bar.max=job.total;bar.value=job.done;}box.append(bar);}return box;
 }));if(!jobs.length)jobList.textContent=t('settings.clients.noJobs');
 const cached=element('cached-list');cached.replaceChildren(...local.map(item=>row(item.id,t('settings.clients.cachedDetail',{size:megabytes(item.size),status:downloadState(item.status)}),[[t('settings.clients.verify'),'verify'],[t('settings.clients.redownload'),'force'],[t('resource.delete'),'delete']],item.id)));
 if(!local.length)cached.textContent=t('settings.clients.noCached');
 if(!picker.hidden)for(const button of Array.from(versions.querySelectorAll<HTMLButtonElement>('button')))markVersion(button,button.value);
}
const downloadSourceSelect=element<HTMLSelectElement>('download-source');
for(const option of Array.from(downloadSourceSelect.options))option.value=option.dataset.i18n==='settings.officialSource'?'official':option.dataset.i18n==='editor.mirror.custom'?'custom':'bmclapi';
window.uiDropdown.sync(downloadSourceSelect);
const sourceCode=()=>downloadSourceSelect.value;
async function syncDownloads(init=false){try{const next=await request<Downloads>('downloads');const changed=JSON.stringify(next)!==JSON.stringify(downloads);downloads=next;if(init){downloadSourceSelect.value=next.settings.source;window.uiDropdown.sync(downloadSourceSelect);field('custom-source').value=next.settings.custom;element('custom-label').hidden=next.settings.source!=='custom';}if(changed||init||!element('job-list').hasChildNodes())renderDownloads();}catch(error){if(panel.open)text('download-message',String(error));}}
async function saveDownloadSourceAuto(){try{const code=sourceCode(),custom=field('custom-source').value.trim();if(code==='custom'&&!custom){text('download-message',()=>t('settings.clients.customRequired'));return;}await request('downloadSource',{source:code,custom});text('download-message',()=>t('settings.clients.sourceChanged',{source:downloadSource(code)}));await syncDownloads();}catch(error){text('download-message',String(error));}}
element('download-tray').onclick=()=>showPanel('downloads');
element('download-source').onchange=()=>{const isCustom=sourceCode()==='custom';element('custom-label').hidden=!isCustom;if(!isCustom)void saveDownloadSourceAuto();else field('custom-source').focus();};
field('custom-source').addEventListener('change',()=>{if(sourceCode()==='custom')void saveDownloadSourceAuto();});
field('custom-source').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();if(sourceCode()==='custom')void saveDownloadSourceAuto();}});
function markVersion(button:HTMLButtonElement,id:string){const reason=availability(id);button.classList.toggle('uncached',!!reason);button.title=reason||t('settings.clients.verified');let hint=button.querySelector('small');if(!hint){hint=document.createElement('small');button.append(hint);}hint.textContent=reason;}
element('settings').onclick=()=>showPanel('settings');element('logs').onclick=()=>showPanel('logs');element('about').onclick=()=>showPanel('about');element('panel-close').onclick=()=>panel.close();element('error-log').onclick=()=>showPanel('logs');element('dismiss').onclick=()=>{element('problem').hidden=true;};
const picker=element('release-picker'),search=field('release-search'),families=element('families'),versions=element('releases');let trigger=element<HTMLButtonElement>('version');document.body.append(picker);
let ids:string[]=[],family='',latest='',timer=0,exitTimer=0,lastPoint={x:0,y:0};
const registryReady=request<{versions:ReleaseProfile[];convertible:string[]}>('version:rules').then(registry=>{
  builtInVersions=registry.versions;
  choices=registry.convertible;
  if(!ids.length)ids=registry.versions.map(profile=>profile.id).reverse();
  targets();
}).catch(error=>text('catalog-status',String(error)));
function group(id:string){const parts=id.split('.');return Number(parts[0])>=26?parts[0]:parts.slice(0,2).join('.');}
function selected(id:string,button=element<HTMLButtonElement>('version')){button.value=id;button.textContent=id+' ▾';}
function closePicker(){clearTimeout(timer);clearTimeout(exitTimer);picker.hidden=true;trigger.setAttribute('aria-expanded','false');}
function place(){if(picker.hidden)return;const rect=trigger.getBoundingClientRect(),below=innerHeight-rect.bottom-12,above=rect.top-12,up=below<200&&above>below;picker.style.maxHeight=Math.min(320,Math.max(80,up?above:below))+'px';picker.style.left=Math.max(8,Math.min(rect.right-picker.offsetWidth,innerWidth-picker.offsetWidth-8))+'px';picker.style.top=(up?Math.max(8,rect.top-picker.offsetHeight-4):rect.bottom+4)+'px';}
function option(label:string,active:boolean,action:()=>void){const button=document.createElement('button');button.type='button';button.textContent=label;button.setAttribute('aria-pressed',String(active));button.onclick=action;return button;}
function renderPicker(){const matches=ids.filter(id=>id.startsWith(search.value.trim()));const groups=[...new Set(matches.map(group))];if(!groups.includes(family))family=groups[0]||'';
 function right(){versions.replaceChildren(...matches.filter(id=>group(id)===family).map(id=>{const button=option(id+(id===latest?t('project.latestBadge'):''),id===trigger.value,()=>{selected(id,trigger);closePicker();trigger.focus();});button.value=id;markVersion(button,id);return button;}));versions.scrollTop=0;if(!matches.length)versions.textContent=t('project.noMatchingVersions');}
 families.replaceChildren(...groups.map(name=>{const activate=()=>{clearTimeout(timer);family=name;for(const child of Array.from(families.children))child.setAttribute('aria-pressed',String(child.textContent===name));right();};const button=option(name,name===family,activate);button.onpointerenter=event=>{clearTimeout(timer);const edge=versions.getBoundingClientRect(),distance=edge.left-lastPoint.x,progress=distance>0?(event.clientX-lastPoint.x)/distance:0;const safe=progress>0&&progress<=1&&event.clientY>=lastPoint.y+(edge.top-lastPoint.y)*progress&&event.clientY<=lastPoint.y+(edge.bottom-lastPoint.y)*progress;timer=window.setTimeout(activate,safe?350:100);};return button;}));right();place();}
for(const id of ['version','new-version'])element(id).onclick=()=>{if(!picker.hidden){closePicker();return;}trigger=element<HTMLButtonElement>(id);if(id==='new-version'&&!latest)void loadVersions().catch(error=>text('notice',String(error)));picker.hidden=false;trigger.setAttribute('aria-expanded','true');search.value='';family=group(trigger.value);renderPicker();families.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});search.focus({preventScroll:true});};
search.oninput=renderPicker;picker.onpointermove=event=>{lastPoint={x:event.clientX,y:event.clientY};};versions.onpointerenter=()=>clearTimeout(timer);picker.onpointerleave=()=>{clearTimeout(timer);exitTimer=window.setTimeout(closePicker,450);};picker.onpointerenter=()=>clearTimeout(exitTimer);
document.addEventListener('pointerdown',event=>{if(!picker.contains(event.target as Node)&&event.target!==trigger)closePicker();});picker.addEventListener('focusout',event=>{if(event.relatedTarget&&!picker.contains(event.relatedTarget as Node))closePicker();});
picker.onkeydown=event=>{const target=event.target as HTMLElement;if(event.key==='Escape'){closePicker();trigger.focus();}else if(event.key==='Enter'&&target===search){event.preventDefault();versions.querySelector('button')?.click();}else if(event.key==='ArrowRight'&&families.contains(target)){target.click();versions.querySelector('button')?.focus();}else if(event.key==='ArrowLeft'&&versions.contains(target)){families.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();}else if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const next=target===search?versions.firstElementChild:event.key==='ArrowDown'?target.nextElementSibling:target.previousElementSibling;if(next instanceof HTMLButtonElement)next.focus();}};
window.addEventListener('resize',place);window.addEventListener('scroll',place);
function targets(){
  const select=element<HTMLSelectElement>('convert-target'),previous=select.value;
  const available=choices.filter(id=>id!==current?.version);
  if(select.options.length!==available.length||available.some((id,index)=>id!==select.options[index]?.value)){
    select.replaceChildren(...available.map(id=>new Option(id,id)));
    if(available.includes(previous))select.value=previous;
    window.uiDropdown.sync(select);
  }
  element<HTMLButtonElement>('convert').disabled=!available.length||!choices.includes(current?.version||'');
}
async function loadVersions(){const data=await request<Catalog>('releases');choices=data.convertible;ids=data.ids;latest=data.latest;if(!picker.hidden)renderPicker();targets();text('catalog-status',t('project.releaseCatalog',{source:data.offline?t('settings.clients.offlineCatalog'):t('settings.clients.officialCatalog'),version:data.latest,suffix:choices.includes(data.latest)?'':t('project.conversionUnverified')}));}
element('new').addEventListener('click',()=>{void loadVersions().catch(error=>text('catalog-status',String(error)));});element('import').addEventListener('click',()=>{void loadVersions().catch(error=>text('catalog-status',String(error)));});
click('versions',loadVersions);click('download',async()=>{const id=await request<string>('download',field('version').value);text('notice',t('settings.clients.queuedVersion',{version:id}));await syncDownloads();});void syncDownloads();window.setInterval(()=>{if(panel.open||downloads.jobs.some(activeJob))void syncDownloads().then(drawAvailable);},1000);
click('official-template',async()=>{const data=await request<PackView>('officialTemplate');refreshTemplateBrowser(data,true);showPack(data,false);});
click('convert',async()=>{const result=await request<{destination:string;review:number}|null>('convert',field('convert-target').value,field('conversion-mode').value);if(result)text('notice',t('project.conversionReview',{count:result.review,path:result.destination}));});
const draftTitle=()=>importing?t('project.createFromPack'):t('project.createNewPack');
function screen(id:string){currentScreenId=id;if(id!=='library')clearResourcePreview();closePicker();for(const view of ['landing','opening','draft','library'])element(view).hidden=view!==id;
  syncWorkspaceNavigation();
  syncDrawingPage();
  if(id==='library'){if(current)StudioPages.init(document.querySelector<HTMLElement>('#library .project-head')!);initWorkspaceMode(currentWorkspaceMode);}
  else if(id==='draft')StudioPages.init(element(id));
  text('crumb',()=>id==='draft'?draftTitle():id==='library'?t(workspaceModes[currentWorkspaceMode].title):id==='opening'?t('openProject'):t('home'));syncStatusHint();window.scrollTo(0,0);}
async function task(work:()=>Promise<void>){if(busy)return;busy=true;document.querySelector('main')!.setAttribute('aria-busy','true');text('notice',()=>t('status.working'),true);element('problem').hidden=true;try{await work();if(element('notice').classList.contains('progress'))text('notice','');}catch(error){const problem=element('problem'),message=error instanceof Error?error.message:String(error);record(message);text('reason',message);text('error-summary',message.split('\n')[0]);problem.hidden=false;element('retry-location').hidden=element('draft').hidden;text('notice','');problem.focus({preventScroll:true});}finally{busy=false;document.querySelector('main')!.removeAttribute('aria-busy');}}
function click(id:string,work:()=>Promise<void>){element(id).addEventListener('click',()=>void task(work));}
let activeKey='';
function keyNamespace(key:string){return /^(?:[^/]+\/)?assets\/([^/]+)\//.exec(key)?.[1]??'';}
function keyTextureFolder(key:string){return /^assets\/[^/]+\/textures\/(.+)\/[^/]+$/.exec(key)?.[1]??'';}
function renderPickerDirectories(tree:HTMLElement,root:DirectoryControls.Directory,selected:string,choose:(folder:string)=>void){
  const scroll=tree.scrollTop;
  tree.replaceChildren(DirectoryControls.item('',t('resource.all'),root.count,selected,choose),
    DirectoryControls.tree(root.children,{selected,expanded:wbExpandedFolders,choose,toggleLabel:open=>t(open?'resource.collapse':'resource.expand')}));
  const rootFiles=root.count-root.children.reduce((sum,child)=>sum+child.count,0);
  if(rootFiles)tree.append(DirectoryControls.item('__other__',t('resource.root'),rootFiles,selected,choose));
  tree.scrollTop=scroll;
}
function folderAvailable(keys:string[],folder:string){return !folder||keys.some(key=>{const value=keyTextureFolder(key);return folder==='__other__'?!value:value===folder||value.startsWith(folder+'/');});}
function textureMatches(key:string,folder:string,query:string){return query?key.toLowerCase().includes(query):!folder||keyTextureFolder(key)===(folder==='__other__'?'':folder);}
function syncTileSelection(){
  for(const browser of resourceBrowsers.values())browser.browser.select();
}
let treeCreate:{mode:'ns'|'folder';tab?:WorkbenchDock.Tab;view:PackView;namespace:string;folder:string}|null=null;
function openTreeCreate(mode:'ns'|'folder'){
  if(!current)return;
  const tab=activePackBrowser(),{namespace,folder}=packBrowserLocation(tab);
  treeCreate={mode,tab,view:current,namespace,folder};
  const box=element('tree-create-box'),inp=field('tree-create-input');
  text('tree-create-label',mode==='ns'?t('resource.newNamespaceHint'):t('resource.newFolderUnder',{namespace,folder:folder?folder+'/':''}));
  inp.placeholder=mode==='ns'?t('resource.namespaceExample'):t('resource.folderExample');
  inp.value='';
  box.hidden=false;
  inp.focus();
}
element('ns-add-btn').onclick=()=>openTreeCreate('ns');
element('folder-add-btn').onclick=()=>openTreeCreate('folder');
element('tree-create-cancel').onclick=()=>{element('tree-create-box').hidden=true;};
element('tree-create-ok').onclick=()=>void task(async()=>{
  const target=treeCreate;
  if(!target||!current||current.root!==target.view.root||current.version!==target.view.version)return;
  const raw=field('tree-create-input').value.trim();
  if(!raw)throw new Error(t('resource.nameRequired'));
  if(target.mode==='ns'){
    const updated=await request<PackView>('createNamespace',raw);
    if(current?.root!==target.view.root||current.version!==target.view.version)return;
    if(target.tab){target.tab.state.namespace=raw;target.tab.state.folder=`assets/${raw}`;}
    element('tree-create-box').hidden=true;
    showPack(updated,false);
    text('notice',t('resource.namespaceCreated',{name:raw}));
  }else{
    const {namespace,folder}=target,base=folder?`${folder}/${raw}`:raw;
    const updated=await request<PackView>('createTextureFolder',namespace,base);
    if(current?.root!==target.view.root||current.version!==target.view.version)return;
    if(target.tab){target.tab.state.namespace=namespace;target.tab.state.folder=`assets/${namespace}/textures/${base}`;}
    element('tree-create-box').hidden=true;
    showPack(updated,false);
    text('notice',t('resource.folderCreated',{namespace,folder:base}));
  }
  resourceDock?.save();
});
field('tree-create-input').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();element('tree-create-ok').click();}else if(e.key==='Escape'){element('tree-create-box').hidden=true;}});
let inspectorTemplateSource:ResourceSource|null=null;
async function inspectTexture(key:string,isMissing:boolean,source:ResourceSource|null=null){
  clearResourcePreview();activeKey=key;syncTileSelection();element('inspect-empty').hidden=true;element('inspect-detail').hidden=false;
  const sequence=resourcePreviewSequence;
  inspectorTemplateSource=source;
  text('inspect-name',key.split('/').pop()||key);text('inspect-path',key);text('inspect-namespace',t('resource.namespaceSummary',{name:keyNamespace(key)}));
  for(const id of ['rename','move','duplicate','delete'])element(`inspect-${id}`).hidden=isMissing||Boolean(current?.legacy);
  syncProjectInspector(key);
  const img=element<HTMLImageElement>('inspect-img'),ref=element<HTMLImageElement>('inspect-ref');
  img.removeAttribute('src');ref.removeAttribute('src');
  element<HTMLButtonElement>('inspect-edit').disabled=isMissing;
  element<HTMLButtonElement>('inspect-reveal').disabled=isMissing;
  element('inspect-pixel').hidden=isMissing;
  syncTextureMcmetaButton('inspect-edit-mcmeta',isMissing?null:current,key);
  element('inspect-draft-blank').hidden=!isMissing;
  element('inspect-draft-ref').hidden=!isMissing;
  img.hidden=isMissing;ref.hidden=true;
  const view=current;
  const active=()=>view&&current?.root===view.root&&current.version===view.version&&sequence===resourcePreviewSequence&&activeKey===key;
  if(!isMissing&&view){void request<string|null>('resource:preview',{root:view.root,version:view.version},key).then(data=>{if(data&&active()){img.src=data;img.hidden=false;}}).catch(()=>{});}
  text('inspect-ref-label',()=>t('resource.loadingVanillaRef'));
  element<HTMLButtonElement>('inspect-draft-ref').disabled=!source;
  const reference=source&&view?request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),source,key).then(result=>result.dataUrl??null):request<string|null>('reference',key);
  void reference.then(data=>{
    if(!active()||inspectorTemplateSource!==source)return;
    if(data){ref.src=data;ref.hidden=false;element<HTMLButtonElement>('inspect-draft-ref').disabled=false;text('inspect-ref-label',()=>t('vanillaRef'));}
    else text('inspect-ref-label',()=>t('noVanillaRef'));
  }).catch(()=>{if(active()&&inspectorTemplateSource===source)text('inspect-ref-label',()=>t('resource.vanillaRefError'));});
}
let resourceAudio='',resourceSelection='',resourcePreviewSequence=0;
const resourceKinds={texture:'resource.kind.texture',text:'resource.kind.text',audio:'resource.kind.audio',binary:'resource.kind.binary'};
function formatBytesShort(bytes:number):string{
  if(bytes<1024)return `${bytes} B`;
  if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;
  return `${(bytes/(1024*1024)).toFixed(2)} MB`;
}
function clearResourcePreview(){
  resourcePreviewSequence++;resourceSelection='';element('generic-detail').hidden=true;
  const audio=element<HTMLAudioElement>('resource-audio');audio.pause();audio.removeAttribute('src');audio.hidden=true;
  const sourceText=element('resource-source-text');sourceText.hidden=true;sourceText.textContent='';
  if(resourceAudio){URL.revokeObjectURL(resourceAudio);resourceAudio='';audio.load();}
}
function textureMcmetaAction(view:PackView,key:string){
  const image=view.entries.find(entry=>entry.key===key);
  if(image?.kind!=='texture'||!(/\.png$/i.test(key)&&(key.startsWith('assets/')||image.overlay)))return null;
  const sidecar=key+'.mcmeta';
  const exists=view.entries.some(entry=>entry.key===sidecar);
  return {sidecar,exists,label:exists?'resource.openTextureMcmeta':'resource.createTextureMcmeta'};
}
function syncTextureMcmetaButton(id:string,view:PackView|null|undefined,key:string){
  const action=view?textureMcmetaAction(view,key):null;
  const button=element<HTMLButtonElement>(id);
  button.hidden=!action;
  if(action)text(id,()=>t(action.label));
}
const openingTextureMcmeta=new Set<string>();
async function openTextureMcmeta(view:PackView,key:string){
  const sameView=(other:PackView|null|undefined)=>other?.root===view.root&&other.version===view.version;
  if(!sameView(current)||!current||element<HTMLDialogElement>('resource-text-editor').open)return;
  const action=textureMcmetaAction(current,key);
  if(!action)return;
  const {sidecar,exists}=action;
  if(exists){await editResourceText(current,sidecar);return;}
  const pending=JSON.stringify([view.root,view.version,sidecar]);
  if(openingTextureMcmeta.has(pending))return;
  openingTextureMcmeta.add(pending);
  try{
    const ctx={root:view.root,version:view.version};
    const result=await window.studio['resource:writeText'](ctx,sidecar,'{}\n',undefined,{createIfMissing:true}) as
      {ok:boolean;code?:string;messageKey?:string;error?:string};
    if(!sameView(current))return;
    const conflict=result.code==='EEXIST'||result.code==='resource.error.conflict'||result.messageKey==='resource.error.conflict';
    if(!result.ok&&!conflict)throw new Error(result.error);
    const next=await request<PackView>('refresh');
    if(!sameView(current)||!sameView(next))return;
    if(!next.entries.some(entry=>entry.key===sidecar))throw new Error(result.error??t('resource.error.conflict'));
    showPack(next,false);
    if(resourceSelection===key&&!element('generic-detail').hidden){
      const item=next.entries.find(entry=>entry.key===key);
      if(item)appendResourceActions(element('generic-actions'),next,item);
    }
    await editResourceText(next,sidecar);
  }catch(error){
    if(sameView(current))text('notice',String(error));
  }finally{openingTextureMcmeta.delete(pending);}
}
function resourceActions(view:PackView,item:ResourceEntry){
  const items:Array<[string,()=>void]>=[];
  if(item.kind==='texture'&&item.overlay)items.push(['resource.enlargeComparison',()=>void openResourceCompare(view,item.key,item.overlay)]);
  if(item.capabilities.textEdit)items.push(['resource.editText',()=>void editResourceText(view,item.key)]);
  if(item.capabilities.pixelEdit)items.push(['editInternal',()=>void openPixelEditor(item.key,false,false)]);
  const sidecar=textureMcmetaAction(view,item.key);
  if(sidecar)items.push([sidecar.label,()=>void openTextureMcmeta(view,item.key)]);
  items.push(
    ['revealFile',()=>{void request<string>('resource:locate',view,item.key).then(file=>request('revealPath',file.replace(/[\\/][^\\/]+$/,''))).catch(err=>text('notice',String(err)));}],
    ['copyPath',()=>{void request('copy',item.key).then(()=>text('notice',t('resource.pathCopied'))).catch(err=>text('notice',String(err)));}]
  );
  for(const operation of ['rename','move','duplicate','delete'] as const)if(item.capabilities[operation])items.push([textureActions[operation],()=>void openResourceOperation(view,item,operation)]);
  return items;
}
function appendResourceActions(container:HTMLElement,view:PackView,item:ResourceEntry,menu=false){
  container.replaceChildren();
  for(const [key,action] of resourceActions(view,item)){const button=document.createElement('button');button.type='button';button.textContent=t(key);if(menu)button.setAttribute('role','menuitem');button.onclick=()=>{if(menu)container.hidden=true;action();};container.append(button);}
}
async function showResourceDetail(view:PackView,item:ResourceEntry){
  clearResourcePreview();const sequence=resourcePreviewSequence;resourceSelection=item.key;
  const active=()=>current?.root===view.root&&current.version===view.version&&sequence===resourcePreviewSequence;
  element('inspect-empty').hidden=true;element('inspect-detail').hidden=true;element('generic-detail').hidden=false;
  text('inspect-name',item.key.split('/').at(-1)!);text('generic-path',item.key);text('generic-meta',()=>t('resource.fileSummary',{kind:t(resourceKinds[item.kind]),size:item.size}));text('generic-status','');
  const image=element<HTMLImageElement>('resource-image');image.hidden=true;image.removeAttribute('src');
  appendResourceActions(element('generic-actions'),view,item);
  try{
    if(item.kind==='texture'){const url=await request<string|null>('resource:preview',{root:view.root,version:view.version},item.key);if(url&&active()){image.src=url;image.hidden=false;}}
    if(item.capabilities.textEdit){
      const result=await request<{text:string}>('resource:readText',{root:view.root,version:view.version},item.key);
      if(!active())return;
      const preview=element('resource-source-text');preview.textContent=result.text;preview.hidden=false;
    }
    if(item.capabilities.audioPreview){const raw=await request<{data:number[]}>('resource:readAudio',view,item.key);if(!active())return;
      resourceAudio=URL.createObjectURL(new Blob([Uint8Array.from(raw.data??raw as unknown as Uint8Array)],{type:'audio/ogg'}));
      const audio=element<HTMLAudioElement>('resource-audio');audio.src=resourceAudio;audio.hidden=false;}
  }catch(error){if(sequence===resourcePreviewSequence)text('generic-status',String(error));}
}
async function openResourceOperation(view:PackView,item:ResourceEntry,operation:TextureAction){
  if(current?.root!==view.root||current.version!==view.version)return;
  const dialog=element<HTMLDialogElement>('generic-operation'),target=field('generic-target');
  if(dialog.open)return;
  const dot=item.key.lastIndexOf('.'),index=dot>item.key.lastIndexOf('/')?dot:item.key.length;target.value=operation==='duplicate'?item.key.slice(0,index)+'_copy'+item.key.slice(index):item.key;
  element('generic-target-row').hidden=operation==='delete';
  text('generic-operation-title',()=>t(textureActions[operation]));text('generic-operation-message',()=>operation==='delete'?t('resource.confirmDelete',{path:item.key}):t('resource.noReferenceRewrite'));
  const submit=element<HTMLButtonElement>('generic-operation-save');
  text('generic-operation-status','');
  submit.onclick=async()=>{submit.disabled=true;try{
    const next=operation==='delete'?undefined:target.value.trim();
    const updated=await request<PackView>('resource:operate',{root:view.root,version:view.version},operation,item.key,next);
    if(item.capabilities.projectMode&&operation!=='duplicate')await window.pixelEditor?.rebindTexture(item.key,next??null);
    if(current?.root!==view.root||current.version!==view.version)return;
    dialog.close();reselectResourceEntries(item.key,next??null);clearResourcePreview();resetInspector();showPack(updated,false);
    if(inspectorBrowserId)activateResourceBrowser(resourceDock?.tabs().find(tab=>tab.id===inspectorBrowserId));
  }catch(error){text('generic-operation-status',String(error));}finally{submit.disabled=false;}};
  dialog.showModal();
}
let textDocument:{view:PackView;key:string;rev:string;saved:string}|undefined,textSaving=false;
let spriteWorkspace:ReturnType<typeof McmetaWorkspace.create>|undefined,rceSyncingVisual=false;
element('resource-text-fmt-bar').append(
  window.mcFormat.createFormatToolbar(()=>element<HTMLTextAreaElement>('resource-text-input'),{allowHex:true})
);
let rceFmtBarOpen=false;
element('resource-text-fmt-toggle').onclick=()=>{
  rceFmtBarOpen=!rceFmtBarOpen;
  element('resource-text-fmt-bar').hidden=!rceFmtBarOpen;
  element('resource-text-fmt-toggle').setAttribute('aria-pressed',String(rceFmtBarOpen));
};
element('resource-text-copy-path').onclick=()=>{
  if(!textDocument)return;
  void request('copy',textDocument.key).then(()=>text('notice',t('resource.pathCopied'))).catch(err=>text('notice',String(err)));
};
function syncRceCursor():void{
  const input=element<HTMLTextAreaElement>('resource-text-input');
  const pos=input.selectionStart??0;
  const before=input.value.slice(0,pos).split('\n');
  const ln=before.length,col=(before[before.length-1]?.length??0)+1;
  text('resource-text-cursor',`Ln ${ln}, Col ${col}`);
}
function syncRceHighlight(errorLine=0):void{
  const input=element<HTMLTextAreaElement>('resource-text-input');
  const pre=element('resource-text-highlight');
  const gutter=element('resource-text-gutter');
  const key=textDocument?.key??'';
  const lang=window.mcFormat.detectSyntaxLang(key);
  pre.innerHTML=window.mcFormat.highlightCode(input.value,lang);
  const lineCount=Math.max(1,input.value.split('\n').length);
  const spans:HTMLElement[]=[];
  for(let i=1;i<=lineCount;i++){
    const sp=document.createElement('span');
    sp.textContent=String(i);
    if(i===errorLine)sp.className='err-line';
    spans.push(sp);
  }
  gutter.replaceChildren(...spans);
  pre.scrollTop=input.scrollTop;
  pre.scrollLeft=input.scrollLeft;
  gutter.scrollTop=input.scrollTop;
}
function syncRceMcPreview():void{
  const wrap=element('resource-text-preview-wrap'),box=element('resource-text-mc-preview');
  const input=element<HTMLTextAreaElement>('resource-text-input');
  const key=(textDocument?.key??'').toLowerCase();
  const raw=input.value;
  if(key==='pack.mcmeta'){
    try{
      const parsed=JSON.parse(raw);
      if(parsed?.pack?.description!==undefined){
        wrap.hidden=false;
        window.mcFormat.renderFormatted(box,parsed.pack.description,{defaultColor:'#AAAAAA'});
        return;
      }
    }catch{}
  }
  const component=window.mcFormat.parseJsonComponent(raw);
  if(component!==undefined){
    wrap.hidden=false;
    window.mcFormat.renderFormatted(box,component,{defaultColor:'#FFFFFF',highlightPlaceholders:true});
    return;
  }
  if(window.mcFormat.hasFormatting(raw,false)||key.includes('/texts/')||key.endsWith('.lang')){
    const sample=raw.split(/\r?\n/).slice(0,6).join('\n');
    if(sample.trim()){
      wrap.hidden=false;
      window.mcFormat.renderFormatted(box,sample,{defaultColor:'#FFFFFF',highlightPlaceholders:true});
      return;
    }
  }
  wrap.hidden=true;
  box.replaceChildren();
}
function populateMcmetaVisualFromCode():boolean{
  const input=element<HTMLTextAreaElement>('resource-text-input');
  let data:Record<string,any>;
  try{data=JSON.parse(input.value);if(!data||typeof data!=='object'||Array.isArray(data))return false;}catch{return false;}
  rceSyncingVisual=true;
  try{
    const scaling=data.gui?.scaling;
    const guiGroup=element('rce-gui-type').closest('fieldset');
    if(guiGroup)guiGroup.hidden=!textDocument?.key.includes('/textures/gui/')&&data.gui===undefined;
    const sType=typeof scaling?.type==='string'?scaling.type.replace(/^minecraft:/,''):'none';
    const typeSel=element<HTMLSelectElement>('rce-gui-type');
    typeSel.value=['stretch','tile','nine_slice'].includes(sType)?sType:'none';
    window.uiDropdown.sync(typeSel);
    field('rce-gui-w').value=String(scaling?.width??16);
    field('rce-gui-h').value=String(scaling?.height??16);
    const b=scaling?.border;
    const bl=typeof b==='number'?b:(b?.left??2),br=typeof b==='number'?b:(b?.right??2),bt=typeof b==='number'?b:(b?.top??2),bb=typeof b==='number'?b:(b?.bottom??2);
    field('rce-gui-bl').value=String(bl);field('rce-gui-br').value=String(br);field('rce-gui-bt').value=String(bt);field('rce-gui-bb').value=String(bb);
    element<HTMLInputElement>('rce-gui-inner').checked=Boolean(scaling?.stretch_inner);
    element('rce-gui-dims').hidden=typeSel.value!=='tile'&&typeSel.value!=='nine_slice';
    element('rce-gui-borders').hidden=typeSel.value!=='nine_slice';
    element('rce-gui-inner-row').hidden=typeSel.value!=='nine_slice';

    const anim=data.animation;
    element<HTMLInputElement>('rce-anim-enable').checked=Boolean(anim&&typeof anim==='object');
    field('rce-anim-ft').value=String(anim?.frametime??1);
    field('rce-anim-w').value=anim?.width!==undefined?String(anim.width):'';
    field('rce-anim-h').value=anim?.height!==undefined?String(anim.height):'';
    element<HTMLInputElement>('rce-anim-interp').checked=Boolean(anim?.interpolate);

    const tex=data.texture;
    element<HTMLInputElement>('rce-tex-blur').checked=Boolean(tex?.blur);
    element<HTMLInputElement>('rce-tex-clamp').checked=Boolean(tex?.clamp);
    return true;
  }finally{rceSyncingVisual=false;}
}
function applyMcmetaVisualToCode(event:Event):void{
  if(rceSyncingVisual)return;
  const input=element<HTMLTextAreaElement>('resource-text-input');
  let data:Record<string,any>;
  try{data=JSON.parse(input.value);if(!data||typeof data!=='object'||Array.isArray(data))return;}catch{return;}
  const id=(event.currentTarget as HTMLElement).id;
  const before=JSON.stringify(data);
  const object=(value:any):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const checked=(key:string)=>element<HTMLInputElement>(key).checked;
  const number=(key:string,min:number,fallback:number)=>Math.max(min,Math.trunc(Number(field(key).value)||fallback));
  const sType=element<HTMLSelectElement>('rce-gui-type').value;
  element('rce-gui-dims').hidden=sType!=='tile'&&sType!=='nine_slice';
  element('rce-gui-borders').hidden=sType!=='nine_slice';
  element('rce-gui-inner-row').hidden=sType!=='nine_slice';
  if(id.startsWith('rce-gui-')){
    const gui=object(data.gui),scaling=object(gui.scaling);
    if(id==='rce-gui-type'&&sType==='none'){
      if(Object.hasOwn(gui,'scaling')){
        delete gui.scaling;
        if(!Object.keys(gui).length)delete data.gui;
      }
    }else if(sType!=='none'){
      if(id==='rce-gui-type'){
        const previousType=typeof scaling.type==='string'?scaling.type.replace(/^minecraft:/,''):'';
        if(previousType===sType)return;
        scaling.type=sType;
        if(sType==='stretch'){delete scaling.width;delete scaling.height;}
        else{
          scaling.width??=number('rce-gui-w',1,16);
          scaling.height??=number('rce-gui-h',1,16);
        }
        if(sType==='nine_slice')scaling.border??=2;
        else{delete scaling.border;delete scaling.stretch_inner;}
      }else if(id==='rce-gui-w'||id==='rce-gui-h'){
        scaling[id==='rce-gui-w'?'width':'height']=number(id,1,16);
      }else if(id==='rce-gui-inner'){
        scaling.stretch_inner=checked(id);
      }else{
        const edges:Record<string,string>={'rce-gui-bl':'left','rce-gui-br':'right','rce-gui-bt':'top','rce-gui-bb':'bottom'};
        const border=typeof scaling.border==='number'?scaling.border:2;
        scaling.border={left:border,right:border,top:border,bottom:border,...object(scaling.border),[edges[id]]:number(id,0,0)};
      }
      gui.scaling=scaling;
      data.gui=gui;
    }
  }else if(id.startsWith('rce-anim-')){
    if(id==='rce-anim-enable'&&!checked(id))delete data.animation;
    else if(checked('rce-anim-enable')){
      const animation=object(data.animation);
      if(id==='rce-anim-enable')animation.frametime??=number('rce-anim-ft',1,1);
      if(id==='rce-anim-ft')animation.frametime=number(id,1,1);
      if(id==='rce-anim-w'||id==='rce-anim-h'){
        const key=id==='rce-anim-w'?'width':'height';
        if(field(id).value)animation[key]=number(id,1,1);else delete animation[key];
      }
      if(id==='rce-anim-interp')animation.interpolate=checked(id);
      data.animation=animation;
    }
  }else if(id==='rce-tex-blur'||id==='rce-tex-clamp'){
    const texture=object(data.texture),key=id==='rce-tex-blur'?'blur':'clamp';
    if(checked(id)||Object.hasOwn(texture,key))texture[key]=checked(id);
    if(Object.keys(texture).length)data.texture=texture;
  }
  if(before===JSON.stringify(data))return;
  input.value=JSON.stringify(data,null,2)+'\n';
  checkTextDraft();
}
for(const id of ['rce-gui-type','rce-gui-w','rce-gui-h','rce-gui-bl','rce-gui-br','rce-gui-bt','rce-gui-bb','rce-gui-inner','rce-anim-enable','rce-anim-ft','rce-anim-w','rce-anim-h','rce-anim-interp','rce-tex-blur','rce-tex-clamp']){
  element(id).addEventListener('input',applyMcmetaVisualToCode);
  element(id).addEventListener('change',applyMcmetaVisualToCode);
}
function validateResourceText():{errorKey:string;line:number;col:number}{
  const input=element<HTMLTextAreaElement>('resource-text-input'),key=textDocument?.key??'';
  if(/\.(json|mcmeta)$/i.test(key)){
    let value;
    try{value=JSON.parse(input.value);}
    catch(err){
      const loc=window.mcFormat.locateJsonError(input.value,err instanceof Error?err.message:String(err));
      return {errorKey:'resource.error.json',line:loc.line,col:loc.column};
    }
    if(key==='pack.mcmeta'&&(!value?.pack||typeof value.pack!=='object'||Array.isArray(value.pack))){
      return {errorKey:'project.error.invalidPackMeta',line:1,col:1};
    }
  }
  return {errorKey:'',line:0,col:0};
}
async function editResourceText(view:PackView,key:string){
  const dialog=element<HTMLDialogElement>('resource-text-editor');if(dialog.open)return;
  try{const data=await request<{text:string;rev:string}>('resource:readText',view,key);if(current?.root!==view.root||current.version!==view.version||dialog.open)return;
    const input=element<HTMLTextAreaElement>('resource-text-input');input.value=data.text;textDocument={view,key,rev:data.rev,saved:input.value};
    const lang=window.mcFormat.detectSyntaxLang(key);
    const isSidecar=/\.png\.mcmeta$/i.test(key);
    text('resource-text-title',key.split('/').pop()||t('resource.editText'));
    text('resource-text-lang-badge',isSidecar?'MCMETA':lang.toUpperCase());
    const entry=view.entries.find(e=>e.key===key);
    const iconName=entry?.icon||(key==='pack.mcmeta'?'filePackMeta':isSidecar?'fileMcmeta':'fileText');
    element('resource-text-icon').innerHTML=window.i18n.icon(iconName)||window.i18n.icon('fileText');
    dialog.classList.toggle('with-sprite',isSidecar);
    if(isSidecar){
      const identity={root:view.root,version:view.version};
      spriteWorkspace=McmetaWorkspace.create({
        version:view.version,load:()=>request('resource:sidecarImage',identity,key),
        mutate:change=>{
          if(!textDocument||textDocument.key!==key||textSaving)return;
          let draft;
          try{draft=JSON.parse(input.value);}catch{return;}
          if(!draft||typeof draft!=='object'||Array.isArray(draft))return;
          change(draft);input.value=JSON.stringify(draft,null,2)+'\n';checkTextDraft();syncRceCursor();
        },
      });
    }
    text('resource-text-path',key);text('resource-text-status','');
    const statusEl=element('resource-text-status');statusEl.classList.remove('is-error','is-ok');
    element('resource-text-format').hidden=!/\.(json|mcmeta)$/i.test(key);
    dialog.showModal();input.focus();checkTextDraft();syncRceCursor();
  }catch(error){text('notice',String(error));}
}
type ResourceDraftIssue={severity:'error'|'warn';message:string;blocking:boolean};
let textValidationTimer=0,textValidationRun=0;
const needsVersionValidation=(key:string)=>key==='pack.mcmeta'||key.endsWith('.png.mcmeta');
function matchesTextDraft(draft:NonNullable<typeof textDocument>,value:string):boolean{
  return textDocument===draft&&current?.root===draft.view.root&&current.version===draft.view.version
    &&element<HTMLTextAreaElement>('resource-text-input').value===value;
}
function showTextDraftIssues(issues:ResourceDraftIssue[]):void{
  const statusEl=element('resource-text-status'),blocking=issues.some(issue=>issue.blocking);
  statusEl.classList.toggle('is-error',blocking);
  if(issues.length)statusEl.classList.remove('is-ok');
  text('resource-text-status',issues.map(issue=>issue.message).join(' · '));
}
function checkTextDraft(preview=true){
  clearTimeout(textValidationTimer);
  const run=++textValidationRun;
  const {errorKey,line,col}=validateResourceText();
  const statusEl=element('resource-text-status');
  statusEl.classList.toggle('is-error',Boolean(errorKey));
  if(errorKey)statusEl.classList.remove('is-ok');
  text('resource-text-status',errorKey?()=>(line>0?`${t(errorKey)} (Ln ${line}, Col ${col})`:t(errorKey)):'');
  syncRceHighlight(line);
  syncRceMcPreview();
  if(spriteWorkspace){
    const valid=!errorKey&&populateMcmetaVisualFromCode();
    for(const group of Array.from(element('resource-text-visual-pane').querySelectorAll('fieldset')))group.disabled=!valid;
    spriteWorkspace.update(element<HTMLTextAreaElement>('resource-text-input').value);
    if(!valid&&!errorKey){
      statusEl.classList.add('is-error');text('resource-text-status',()=>t('rce.panes.objectRequired'));
      return false;
    }
  }
  const draft=textDocument;
  if(preview&&!errorKey&&draft&&needsVersionValidation(draft.key)){
    const value=element<HTMLTextAreaElement>('resource-text-input').value;
    textValidationTimer=window.setTimeout(async()=>{
      try{
        const issues=await request<ResourceDraftIssue[]>('resource:validateText',draft.view,draft.key,value);
        if(run===textValidationRun&&matchesTextDraft(draft,value))showTextDraftIssues(issues);
      }catch(error){
        if(run===textValidationRun&&matchesTextDraft(draft,value))text('resource-text-status',String(error));
      }
    },180);
  }
  return !errorKey;
}
async function saveResourceText(){
  if(!textDocument||textSaving||!checkTextDraft(false))return;
  const draft=textDocument,value=element<HTMLTextAreaElement>('resource-text-input').value;textSaving=true;
  try{
    if(needsVersionValidation(draft.key)){
      const issues=await request<ResourceDraftIssue[]>('resource:validateText',draft.view,draft.key,value);
      if(!matchesTextDraft(draft,value))return;
      if(issues.some(issue=>issue.blocking)){showTextDraftIssues(issues);return;}
    }
    if(!matchesTextDraft(draft,value))return;
    const result=await window.studio['resource:writeText'](draft.view,draft.key,value,draft.rev) as {ok:boolean;value:{rev:string;size:number};code?:string;error?:string};
    if(!result.ok){element('resource-text-status').classList.add('is-error');text('resource-text-status',result.code==='resource.error.conflict'?()=>t('resource.error.conflict'):result.error??'');return;}
    draft.rev=result.value.rev;draft.saved=value;
    if(!matchesTextDraft(draft,value))return;
    const statusEl=element('resource-text-status');statusEl.classList.remove('is-error');statusEl.classList.add('is-ok');
    text('resource-text-status',()=>t('resource.textSaved'));
    if(draft.key==='pack.mcmeta')void refreshHeaderPackSummary();
  }catch(error){text('resource-text-status',String(error));}finally{textSaving=false;}
}
function closeTextDraft(){
  if(textSaving)return;
  if(textDocument&&element<HTMLTextAreaElement>('resource-text-input').value!==textDocument.saved&&!window.confirm(t('resource.discardDraft')))return;
  textValidationRun++;clearTimeout(textValidationTimer);
  spriteWorkspace?.close();spriteWorkspace=undefined;
  element<HTMLDialogElement>('resource-text-editor').close();textDocument=undefined;
}
const rceInputEl=element<HTMLTextAreaElement>('resource-text-input');
rceInputEl.oninput=()=>{checkTextDraft();syncRceCursor();};
rceInputEl.addEventListener('scroll',()=>{
  element('resource-text-highlight').scrollTop=rceInputEl.scrollTop;
  element('resource-text-highlight').scrollLeft=rceInputEl.scrollLeft;
  element('resource-text-gutter').scrollTop=rceInputEl.scrollTop;
});
rceInputEl.addEventListener('click',syncRceCursor);
rceInputEl.addEventListener('keyup',syncRceCursor);
rceInputEl.addEventListener('keydown',e=>{
  if(e.key==='Tab'&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
    e.preventDefault();
    const s=rceInputEl.selectionStart??0,end=rceInputEl.selectionEnd??0;
    rceInputEl.value=rceInputEl.value.slice(0,s)+'  '+rceInputEl.value.slice(end);
    rceInputEl.setSelectionRange(s+2,s+2);
    rceInputEl.dispatchEvent(new Event('input',{bubbles:true}));
  }
});
element('resource-text-format').onclick=()=>{if(!checkTextDraft())return;const input=element<HTMLTextAreaElement>('resource-text-input');input.value=JSON.stringify(JSON.parse(input.value),null,2)+'\n';checkTextDraft();};
element('resource-text-save').onclick=()=>void saveResourceText();
element('resource-text-close').onclick=closeTextDraft;
element<HTMLDialogElement>('resource-text-editor').oncancel=event=>{event.preventDefault();closeTextDraft();};
element('resource-text-editor').onkeydown=event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();void saveResourceText();}};
element('generic-operation-cancel').onclick=()=>element<HTMLDialogElement>('generic-operation').close();
type ResourceSource={kind:'template'|'external';id?:string};
type ResourceSourcePreview={kind:ResourceBrowser.Kind;dataUrl?:string;text?:string};
type ResourcePanel={tab:WorkbenchDock.Tab;browser:ReturnType<typeof ResourceBrowser.create>;view?:PackView;folder?:string;request:number};
const resourceBrowsers=new Map<string,ResourcePanel>();
const resourceInspector=element('inspector'),resourceDockHost=element('resource-browser-dock');
let resourceDock:ReturnType<typeof WorkbenchDock.mount>|null=null,resourceDockContext='',lastPackBrowser='pack';
let inspectorBrowserId='';
let templateIndexContext='',templateIndex:{keys:string[];available:boolean}|null=null,templateIndexRequest=0,templateIndexSignature='';
const packBrowserSnapshots=new WeakMap<PackView,{entries:ResourceBrowser.Entry[];content:string;keys:Set<string>;templateSignature:string}>();
let textureBadgeRevision=0;
const sourceContext=(view:PackView)=>({root:view.root,version:view.version});
const activePackBrowser=()=>resourceDock?.tabs().find(tab=>tab.kind==='pack'&&tab.id===lastPackBrowser)
  ??resourceDock?.tabs().find(tab=>tab.kind==='pack');
function syncResourceToolbar(){element<HTMLButtonElement>('save-scope').disabled=!activePackBrowser();}
const sourceForTab=(tab:WorkbenchDock.Tab):ResourceSource=>tab.kind==='external'?{kind:'external',id:tab.state.id}:{kind:'template'};
const packResourceEntry=(view:PackView,key:string)=>view.entries.find(entry=>entry.key===key);
const resourceNamespaceFrom=(folder:string)=>/^(?:[^/]+\/)?assets\/([^/]+)(?:\/|$)/.exec(folder)?.[1]??'';
function packBrowserLocation(tab=activePackBrowser()){
  const state=tab?.state as ResourceBrowser.State|undefined;
  const path=state?.folder??'';
  return {namespace:resourceNamespaceFrom(path)||state?.namespace||'minecraft',
    folder:/^(?:[^/]+\/)?assets\/[^/]+\/textures(?:\/(.+))?$/.exec(path)?.[1]??'',
    overlay:state?.overlay||(/^[^/]+(?=\/assets(?:\/|$))/.exec(path)?.[0]??'')};
}
function syncPackBrowserContext(tab:WorkbenchDock.Tab){
  if(tab.kind!=='pack')return;
  lastPackBrowser=tab.id;
}
function reselectResourceEntries(previous:string,next:string|null){
  for(const tab of resourceDock?.tabs()??[]){
    if(tab.kind==='pack'&&tab.state.selected===previous)tab.state.selected=next??'';
  }
  resourceDock?.save();
}
function activateResourceBrowser(tab?:WorkbenchDock.Tab){
  if(!tab||tab.kind==='inspector')return;
  syncPackBrowserContext(tab);
  if(!current||!resourceDock?.tabs().some(item=>item.id==='inspector'))return;
  const view=current,key=tab.state.selected as string|undefined;
  if(key){
    const item=tab.kind==='pack'?packResourceEntry(view,key):undefined;
    const available=item||tab.kind==='external'||tab.kind==='template'&&missingBrowserKeys(view).includes(key);
    if(available){
      pickBrowserItem(tab,item??{key,kind:ResourceBrowser.kindFor(key)},false);
      return;
    }
  }
  inspectorBrowserId=tab.id;clearResourcePreview();resetInspector();
}
function packBrowserSnapshot(view:PackView){
  const previous=packBrowserSnapshots.get(view);if(previous)return previous;
  const dirs=(view.folders??[]).map(key=>{const [namespace,...parts]=key.split('/');return {key:['assets',namespace,'textures',...parts].join('/'),kind:'binary' as const,directory:true};});
  for(const namespace of view.namespaces??[])dirs.push({key:`assets/${namespace}`,kind:'binary',directory:true});
  const keys=new Set(view.entries.map(entry=>entry.key));
  const result={entries:[...view.entries,...dirs],keys,
    content:JSON.stringify([view.namespaces,view.folders,view.overlays,view.entries.map(entry=>[entry.key,entry.revision])]),
    templateSignature:JSON.stringify([view.root,view.version,view.template,view.overlays,[...keys]])};
  packBrowserSnapshots.set(view,result);return result;
}
function missingBrowserKeys(view:PackView){
  const index=templateIndexContext===JSON.stringify([view.root,view.version])?templateIndex:null;
  const packed=packBrowserSnapshot(view).keys;
  return (index?.keys??view.missing).filter(key=>!packed.has(key));
}
function showDockInspector(from:WorkbenchDock.Tab){
  if(!resourceDock)return;
  const dock=resourceDock;
  if(dock.tabs().some(tab=>tab.id==='inspector')){
    if(!dock.sameGroup(from.id,'inspector'))dock.activate('inspector');
  }
  else{
    dock.add({id:'inspector',kind:'inspector'},from.id,true);
  }
}
function addResourceDirectoryTab(from:WorkbenchDock.Tab,folder:string){
  const state:ResourceBrowser.State={...structuredClone(from.state),folder,title:folder||from.state.title};
  resourceDock?.add({id:crypto.randomUUID(),kind:from.kind,state},from.id);
}
function openResourceTabMenu(target:WorkbenchDock.Tab){
  const view=current;if(!view)return;
  const scope=view.scope;
  const anchor=Array.from(resourceDockHost.querySelectorAll<HTMLButtonElement>('[data-dock-add]')).find(button=>button.dataset.dockAdd===target.id);
  const menu=element('texture-menu');textureMenuTarget=undefined;
  function addSource(kind:'pack'|'template'){
    if(target.kind===kind)addResourceDirectoryTab(target,target.state.folder??'');
    else resourceDock?.add({id:crypto.randomUUID(),kind,state:kind==='pack'?{query:scope}:{}},target.id);
    syncResourceToolbar();
  }
  appendBrowserActions(menu,[
    ['resource.browserPack',()=>addSource('pack')],
    ['resource.browserTemplate',()=>addSource('template')],
    ['resource.browserExternal',()=>void task(async()=>{await pickResourceDirectory(target);})]
  ],true);
  menu.hidden=false;
  const bounds=anchor?.getBoundingClientRect();
  menu.style.left=`${Math.max(0,Math.min(bounds?.left??0,innerWidth-menu.offsetWidth))}px`;
  menu.style.top=`${Math.max(0,Math.min(bounds?.bottom??0,innerHeight-menu.offsetHeight))}px`;
  menu.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
}
async function pickResourceDirectory(beside?:WorkbenchDock.Tab){
  const view=current;
  if(!view)return;
  const selected=await request<{id:string;name:string;path:string}|null>('resource:pickDirectory',sourceContext(view));
  if(!selected||current?.root!==view.root||current.version!==view.version)return;
  resourceDock?.add({id:crypto.randomUUID(),kind:'external',state:{id:selected.id,title:selected.name,path:selected.path,folder:''}},beside?.id);
}
click('resource-pick-directory',async()=>{await pickResourceDirectory(activePackBrowser());});
type SourceThumbnailJob={id:string;group:string;view:PackView;source:ResourceSource;key:string;epoch:number;resolve:(url:string|null)=>void};
const sourceThumbnailJobs=new Map<string,SourceThumbnailJob>(),sourceThumbnailPending=new Map<string,Promise<string|null>>();
const sourceThumbnailCache=new Map<string,string|null>();
let sourceThumbnailTimer=0,sourceThumbnailActive=false,sourceThumbnailEpoch=0;
const sourceThumbnailGroup=(view:PackView,source:ResourceSource)=>JSON.stringify([view.root,view.version,source.kind,source.id,sourceThumbnailEpoch]);
const sourceThumbnailId=(group:string,key:string)=>JSON.stringify([group,key]);
function invalidateSourceThumbnails(){sourceThumbnailEpoch++;sourceThumbnailCache.clear();}
function scheduleSourceThumbnails(){
  if(!sourceThumbnailTimer&&!sourceThumbnailActive&&sourceThumbnailJobs.size){
    sourceThumbnailTimer=window.setTimeout(()=>void flushSourceThumbnails(),16);
  }
}
async function flushSourceThumbnails(){
  sourceThumbnailTimer=0;
  const first=sourceThumbnailJobs.values().next().value;if(!first)return;
  sourceThumbnailActive=true;
  const jobs=[...sourceThumbnailJobs.values()].filter(job=>job.group===first.group).slice(0,24);
  for(const job of jobs)sourceThumbnailJobs.delete(job.id);
  const active=()=>first.epoch===sourceThumbnailEpoch&&current?.root===first.view.root&&current.version===first.view.version;
  let result:Record<string,string|null>|null=null;
  try{
    if(active())result=await request<Record<string,string|null>>('resource:sourceThumbnails',sourceContext(first.view),first.source,jobs.map(job=>job.key));
  }catch{}finally{
    for(const job of jobs){
      const url=active()?result?.[job.key]??null:null;
      if(active()&&result){
        sourceThumbnailCache.set(job.id,url);
        if(sourceThumbnailCache.size>600){
          const oldest=sourceThumbnailCache.keys().next().value;
          if(oldest)sourceThumbnailCache.delete(oldest);
        }
      }
      sourceThumbnailPending.delete(job.id);job.resolve(url);
    }
    sourceThumbnailActive=false;scheduleSourceThumbnails();
  }
}
function sourceResourceThumbnail(view:PackView,source:ResourceSource,key:string):Promise<string|null>{
  const group=sourceThumbnailGroup(view,source),id=sourceThumbnailId(group,key);
  if(sourceThumbnailCache.has(id))return Promise.resolve(sourceThumbnailCache.get(id)??null);
  const pending=sourceThumbnailPending.get(id);if(pending)return pending;
  const promise=new Promise<string|null>(resolve=>{
    sourceThumbnailJobs.set(id,{id,group,view,source,key,resolve,epoch:sourceThumbnailEpoch});
    scheduleSourceThumbnails();
  });
  sourceThumbnailPending.set(id,promise);return promise;
}
function updateResourceBrowser(panel:ResourcePanel,view:PackView,forceExternal=false){
  const {tab,browser}=panel,folder=tab.state.folder??'';
  const locale=window.i18n.locale();
  if(tab.kind==='pack'){
    const snapshot=packBrowserSnapshot(view);
    browser.update({rootPath:'',pathSource:t('resource.browserPackPathSource',{root:view.root,version:view.version}),entries:snapshot.entries,namespaces:view.namespaces,overlays:view.overlays?.map(entry=>entry.directory),
      revision:JSON.stringify([locale,textureBadgeRevision,snapshot.content])});
    return;
  }
  if(tab.kind==='template'){
    const available=(templateIndexContext===JSON.stringify([view.root,view.version])?templateIndex?.available:undefined)??view.template;
    const keys=missingBrowserKeys(view);
    browser.update({rootPath:'',pathSource:t('resource.browserTemplatePathSource',{version:view.version}),available,entries:keys.map(key=>({key,kind:ResourceBrowser.kindFor(key)})),
      revision:JSON.stringify([locale,sourceThumbnailEpoch,available,keys])});
    return;
  }
  const sameFolder=panel.view?.root===view.root&&panel.view.version===view.version&&panel.folder===folder;
  if(sameFolder&&!forceExternal)return;
  panel.view=view;panel.folder=folder;
  const requestId=++panel.request;
  const active=()=>panel.request===requestId&&current?.root===view.root&&current.version===view.version&&resourceBrowsers.get(tab.id)===panel;
  if(!sameFolder)browser.update({rootPath:tab.state.path,entries:[],directoryOnly:true});
  void request<{path:string;entries:{name:string;dir:boolean;size:number}[]}>('resource:directory',sourceContext(view),tab.state.id,folder).then(result=>{
    if(!active())return;
    browser.update({rootPath:tab.state.path,directoryOnly:true,entries:result.entries.map(entry=>{
      const key=folder?`${folder}/${entry.name}`:entry.name;
      return {key,directory:entry.dir,size:entry.size,kind:ResourceBrowser.kindFor(key)};
    })});
  }).catch(error=>{
    if(active())browser.update({rootPath:tab.state.path,directoryOnly:true,entries:[],message:String(error)});
  });
}
let pendingResourceImport:{view:PackView;source:ResourceSource;key:string;openEditor:boolean}|null=null;
function showResourceImport(view:PackView,source:ResourceSource,key:string,draftTarget?:string){
  pendingResourceImport={view,source,key,openEditor:draftTarget!==undefined};
  const input=field('resource-source-target');
  input.value=draftTarget??(/^(?:assets\/|[^/]+\/assets\/|pack\.(?:png|mcmeta)$)/.test(key)?key:`assets/${packBrowserLocation().namespace}/${key}`);
  text('resource-source-status','');
  element<HTMLDialogElement>('resource-source-import').showModal();
  input.focus();
}
async function beginTemplateDraft(view:PackView,key:string){
  if(current?.root!==view.root||current.version!==view.version)return;
  const {overlay}=packBrowserLocation();
  if(view.overlays?.some(entry=>entry.directory===overlay)){
    showResourceImport(view,{kind:'template'},key,`${overlay}/${key}`);
  }else await openPixelEditor(key,true,true);
}
async function openImportedTemplate(previous:PackView,updated:PackView,target:string,sourceKey:string){
  const entry=packResourceEntry(updated,target);
  if(!entry?.capabilities.pixelEdit)throw new Error(t('project.error.textureName'));
  wbResMissing=false;invalidateThumb(target,previous);showPack(updated,false);
  await openPixelEditor(target,false,false,updated.legacy||entry.overlay?'raw':'project',sourceKey);
}
element('resource-source-cancel').onclick=()=>element<HTMLDialogElement>('resource-source-import').close();
element<HTMLFormElement>('resource-source-form').onsubmit=event=>{
  event.preventDefault();
  const pending=pendingResourceImport;
  if(!pending)return;
  const target=field('resource-source-target').value.trim();
  if(pending.openEditor&&!/^(?:[^/]+\/)?assets\/[^/]+\/textures\/.+\.png$/.test(target)){
    text('resource-source-status',t('project.error.textureName'));return;
  }
  const dialog=element<HTMLDialogElement>('resource-source-import');
  const submit=element<HTMLButtonElement>('resource-source-submit');submit.disabled=true;
  void request<PackView>('resource:importSource',sourceContext(pending.view),pending.source,pending.key,target).then(async updated=>{
    if(pendingResourceImport!==pending||current?.root!==pending.view.root||current.version!==pending.view.version)return;
    pendingResourceImport=null;dialog.close();
    if(pending.openEditor)await openImportedTemplate(pending.view,updated,target,pending.key);
    else showPack(updated,false);
    text('notice',t('resource.browserImported',{path:target}));
  }).catch(error=>{
    if(pendingResourceImport===pending)text('resource-source-status',String(error));
    else if(!pendingResourceImport)text('notice',String(error));
  }).finally(()=>{submit.disabled=false;});
};
function browserSourceActions(tab:WorkbenchDock.Tab,view:PackView,entry:ResourceBrowser.Entry):[string,()=>void][]{
  const actions:[string,()=>void][]=[['resource.browserImport',()=>showResourceImport(view,sourceForTab(tab),entry.key)]];
  if(tab.kind==='template'&&/^assets\/[^/]+\/textures\/.+\.png$/.test(entry.key)){
    actions.unshift(['resource.copyVanillaCreate',()=>void beginTemplateDraft(view,entry.key)]);
    actions.push(['resource.blankCreate',()=>void openPixelEditor(entry.key,true,false)]);
  }
  return actions;
}
function appendBrowserActions(container:HTMLElement,actions:[string,()=>void][],menu=false){
  container.replaceChildren();
  for(const [label,action] of actions){
    const button=document.createElement('button');button.type='button';button.textContent=t(label);
    if(menu)button.setAttribute('role','menuitem');
    button.onclick=()=>{if(menu)container.hidden=true;action();};
    container.append(button);
  }
}
async function inspectBrowserSource(tab:WorkbenchDock.Tab,view:PackView,entry:ResourceBrowser.Entry){
  clearResourcePreview();activeKey='';
  const sequence=resourcePreviewSequence;
  element('inspect-empty').hidden=true;element('inspect-detail').hidden=true;element('generic-detail').hidden=false;
  text('inspect-name',entry.key.split('/').at(-1)??entry.key);text('generic-path',entry.key);
  text('generic-meta',()=>t(resourceKinds[entry.kind]));text('generic-status','');
  const image=element<HTMLImageElement>('resource-image'),audio=element<HTMLAudioElement>('resource-audio'),preview=element('resource-source-text');
  image.hidden=true;image.removeAttribute('src');
  appendBrowserActions(element('generic-actions'),browserSourceActions(tab,view,entry));
  try{
    const result=await request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),sourceForTab(tab),entry.key);
    if(current?.root!==view.root||current.version!==view.version||sequence!==resourcePreviewSequence)return;
    if(result.kind==='texture'&&result.dataUrl){image.src=result.dataUrl;image.hidden=false;}
    if(result.kind==='audio'&&result.dataUrl){audio.src=result.dataUrl;audio.hidden=false;}
    if(result.kind==='text'&&result.text!==undefined){preview.textContent=result.text;preview.hidden=false;}
  }catch(error){if(sequence===resourcePreviewSequence)text('generic-status',String(error));}
}
function pickBrowserItem(tab:WorkbenchDock.Tab,entry:ResourceBrowser.Entry,reveal=true){
  const view=current;if(!view)return;
  inspectorBrowserId=tab.id;
  syncPackBrowserContext(tab);if(reveal)showDockInspector(tab);
  if(tab.kind==='template'&&/^assets\/[^/]+\/textures\/.+\.png$/.test(entry.key)){void inspectTexture(entry.key,true,sourceForTab(tab));return;}
  if(tab.kind!=='pack'){void inspectBrowserSource(tab,view,entry);return;}
  const item=packResourceEntry(view,entry.key);
  if(item?.capabilities.pixelEdit&&!item.overlay)void inspectTexture(item.key,false);
  else if(item){activeKey='';void showResourceDetail(view,item);}
}
function createResourceBrowser(tab:WorkbenchDock.Tab){
  if(tab.kind==='inspector'){resourceInspector.hidden=false;return resourceInspector;}
  if(!tab.state||typeof tab.state!=='object')tab.state={};
  const host=document.createElement('div');host.className='rb-host';host.dataset.resourceBrowser=tab.kind;
  const state=tab.state as ResourceBrowser.State;
  const browser=ResourceBrowser.create(host,state,{
    label:t,icon:name=>window.i18n.icon(name),
    change:()=>{if(host.contains(document.activeElement))syncPackBrowserContext(tab);resourceDock?.save();},
    navigate:()=>{syncPackBrowserContext(tab);const panel=resourceBrowsers.get(tab.id);if(current&&panel&&tab.kind==='external')updateResourceBrowser(panel,current);},
    select:entry=>pickBrowserItem(tab,entry),
    open:entry=>{
      const view=current;if(!view)return;
      if(tab.kind!=='pack'){
        if(tab.kind==='template'&&/^assets\/[^/]+\/textures\/.+\.png$/.test(entry.key))void beginTemplateDraft(view,entry.key);
        else pickBrowserItem(tab,entry);
        return;
      }
      const item=packResourceEntry(view,entry.key);if(!item)return;
      if(item.capabilities.textEdit)void editResourceText(view,item.key);
      else if(item.capabilities.pixelEdit)void openPixelEditor(item.key,false,false);
    },
    menu:(event,entry)=>{
      const view=current;if(!view)return;
      const menu=element('texture-menu');textureMenuTarget=undefined;
      if(entry.directory)appendBrowserActions(menu,[['resource.browserDirectoryTab',()=>addResourceDirectoryTab(tab,entry.key)]],true);
      else if(tab.kind==='pack'){
        const item=packResourceEntry(view,entry.key);
        if(!item)return;
        if(item.capabilities.pixelEdit&&!item.overlay){openTextureMenu(event,item.key,false);return;}
        appendResourceActions(menu,view,item,true);
      }else appendBrowserActions(menu,browserSourceActions(tab,view,entry),true);
      menu.hidden=false;menu.style.left=`${Math.max(0,Math.min(event.clientX,innerWidth-menu.offsetWidth))}px`;menu.style.top=`${Math.max(0,Math.min(event.clientY,innerHeight-menu.offsetHeight))}px`;
    },
    newTab:folder=>addResourceDirectoryTab(tab,folder),
    cached:key=>{
      const view=current;if(!view)return;
      return tab.kind==='pack'?getCachedThumb(key,view):sourceThumbnailCache.get(sourceThumbnailId(sourceThumbnailGroup(view,sourceForTab(tab)),key))??undefined;
    },
    badge:key=>tab.kind==='pack'&&textureProjects.has(key)?projectBadge():null,
    thumbnail:async key=>{
      const view=current;if(!view)return null;
      if(tab.kind==='pack')return loadThumbnail(key,view);
      return sourceResourceThumbnail(view,sourceForTab(tab),key);
    }
  });
  const panel={tab,browser,request:0};
  resourceBrowsers.set(tab.id,panel);
  if(current)updateResourceBrowser(panel,current);
  return host;
}
function ensureResourceDock(view:PackView){
  const identity=JSON.stringify([view.root,view.version]);
  if(identity===resourceDockContext&&resourceDock)return;
  resourceDock?.destroy();resourceDock=null;
  resourceDockContext=identity;lastPackBrowser='pack';inspectorBrowserId='';invalidateSourceThumbnails();
  resourceDock=WorkbenchDock.mount(resourceDockHost,{
    storageKey:`layout:resource-browser:${identity}`,
    initial:()=>({axis:'x',ratio:.5,first:{tabs:[{id:'pack',kind:'pack',state:{query:view.scope}}]},second:{tabs:[{id:'template',kind:'template',state:{}}]}}),
    valid:tab=>tab.kind==='pack'||tab.kind==='template'||tab.kind==='external'&&typeof tab.state?.id==='string'||tab.id==='inspector'&&tab.kind==='inspector',
    title:tab=>{
      if(tab.kind==='inspector')return t('resource.inspector');
      if(tab.kind==='external'&&tab.state?.title)return String(tab.state.title);
      const source=t(tab.kind==='pack'?'resource.browserPack':tab.kind==='template'?'resource.browserTemplate':'resource.browserExternal');
      return tab.state?.title?`${source} · ${tab.state.title}`:source;
    },
    content:createResourceBrowser,
    duplicate:tab=>({id:crypto.randomUUID(),kind:tab.kind,state:structuredClone(tab.state)}),
    canDuplicate:tab=>tab.kind!=='inspector',
    canClose:tab=>tab.kind==='inspector'||(resourceDock?.tabs().some(item=>item.id!==tab.id&&item.kind!=='inspector')??true),
    add:openResourceTabMenu,
    disposeTab:tab=>{
      if(tab.kind==='inspector'){resourceInspector.hidden=true;element('manage-view').append(resourceInspector);return;}
      resourceBrowsers.get(tab.id)?.browser.dispose();resourceBrowsers.delete(tab.id);
      syncResourceToolbar();
    },
    onActivate:activateResourceBrowser
  });
  const pack=activePackBrowser();if(pack)syncPackBrowserContext(pack);
  syncResourceToolbar();resourceDock.refresh();
}
function refreshTemplateBrowser(view:PackView,force=false){
  const context=JSON.stringify([view.root,view.version]),signature=packBrowserSnapshot(view).templateSignature;
  if(templateIndexContext!==context){templateIndexContext=context;templateIndex=null;}
  if(!force&&templateIndexSignature===signature)return;
  templateIndexSignature=signature;
  if(force)invalidateSourceThumbnails();
  const requestId=++templateIndexRequest;
  void request<{keys:string[];available:boolean}>('resource:templateIndex',sourceContext(view)).then(index=>{
    if(requestId!==templateIndexRequest||!current||current.root!==view.root||current.version!==view.version)return;
    templateIndex=index;
    for(const panel of resourceBrowsers.values())if(panel.tab.kind==='template')updateResourceBrowser(panel,current);
    if(wbResMissing&&!element('draw-workbench').hidden)renderWorkbenchResources();
  }).catch(()=>{if(requestId===templateIndexRequest)templateIndexSignature='';});
}
function render(){
  if(!current)return;
  ensureResourceDock(current);
  for(const panel of resourceBrowsers.values())updateResourceBrowser(panel,current);
}
function initWorkspaceMode(mode:typeof currentWorkspaceMode){
  StudioPages.init(element(workspaceModes[mode].view),mode==='manage'||mode==='draw'?undefined:mode);
}
function syncWorkspaceNavigation(){
  const library=currentScreenId==='library',hasProject=Boolean(current);
  document.querySelector<HTMLElement>('#library .project-head')!.hidden=!hasProject;
  element('active').hidden=!hasProject||!library;
  element('home').setAttribute('aria-pressed',String(currentScreenId==='landing'));
  for(const [mode,entry] of Object.entries(workspaceModes)){
    const button=element(`mode-${mode}`);
    button.hidden=entry.project&&!hasProject;
    button.setAttribute('aria-pressed',String(library&&mode===currentWorkspaceMode));
  }
}
function syncDrawingPage(){
  const draw=element('draw-workbench');
  const active=EditorCore.drawingPageActive(currentScreenId==='library',currentWorkspaceMode==='draw',!draw.closest('[hidden]'));
  window.pixelEditor?.setPageActive(active);
  element('wb-resources-panel').classList.toggle('no-project',!current);
  element('wb-empty-project-hint').hidden=!current;
  element('wb-empty-local-hint').hidden=Boolean(current);
  if(active)window.pixelEditor?.showResourcesIfEmpty(Boolean(current));
}
function setWorkspaceMode(mode:typeof currentWorkspaceMode){
  if(workspaceModes[mode].project&&!current)return;
  currentWorkspaceMode=mode;
  if(mode==='manage')render();
  for(const [id,entry] of Object.entries(workspaceModes))element(entry.view).hidden=id!==mode;
  screen('library');
  if(mode==='draw')renderWorkbenchResources();
  if(mode==='tools'&&current&&!field('tool-target-dir').value){
    field('tool-target-dir').value=current.root;
    field('tool-target-dir').dispatchEvent(new Event('input',{bubbles:true}));
  }
  if(mode==='pack-info'&&(packInfoRoot!==current?.root||packInfoState?.version!==current?.version))void loadPackInfoStudio();
}
let wbResMissing=false;
let wbResourceDirectory='';
const wbExpandedFolders=new Set<string>();
function syncWorkbenchSelection(){const key=window.pixelEditor?.activeKey()??'';element('wb-res-list').querySelectorAll<HTMLElement>('[data-texture-key]').forEach(card=>card.classList.toggle('active',card.dataset.textureKey===key));syncTextureMcmetaButton('ed-edit-mcmeta',current,key);}
window.addEventListener('texturetabchange',syncWorkbenchSelection);
element('ed-edit-mcmeta').onclick=()=>{const key=window.pixelEditor?.activeKey();if(current&&key)void openTextureMcmeta(current,key);};
function renderWorkbenchResources(){
  const view=current,absent=wbResMissing;
  if(!view)return;
  wbObserver?.disconnect();
  const list=element('wb-res-list'),scroll=list.scrollTop;list.replaceChildren();
  const query=field('wb-res-filter').value.trim().toLowerCase();
  const source=absent?missingBrowserKeys(view).filter(key=>/^assets\/[^/]+\/textures\/.+\.png$/.test(key)):view.present;
  const ns=element<HTMLSelectElement>('wb-res-namespace'),directory=element('wb-res-directory');
  const fill=(select:HTMLSelectElement,values:string[],label:string)=>{const previous=select.value;select.replaceChildren(new Option(label,''),...values.map(value=>new Option(value==='.'?t('resource.root'):value,value)));if(values.includes(previous))select.value=previous;window.uiDropdown.sync(select);};
  fill(ns,[...new Set(source.map(keyNamespace).filter(Boolean))].sort(),t('resource.allNamespaces'));
  const namespaced=source.filter(key=>!ns.value||keyNamespace(key)===ns.value);
  if(!folderAvailable(namespaced,wbResourceDirectory))wbResourceDirectory='';
  const choose=(folder:string)=>{wbResourceDirectory=folder;DirectoryControls.expandPath(folder,wbExpandedFolders);list.scrollTop=0;renderWorkbenchResources();};
  const directories=DirectoryControls.index(namespaced,keyTextureFolder);
  renderPickerDirectories(directory,directories.root,wbResourceDirectory,choose);
  if(!query){
    if(wbResourceDirectory){
      const parent=wbResourceDirectory.split('/').slice(0,-1).join('/');
      list.append(DirectoryControls.folderCard(parent,t('resource.up'),window.i18n.icon('folderUp'),choose));
    }
    for(const child of directories.byPath.get(wbResourceDirectory)?.children??[]){
      list.append(DirectoryControls.folderCard(child.path,child.name,window.i18n.icon('folder'),choose,child.count));
    }
  }
  const filtered=namespaced.filter(key=>textureMatches(key,wbResourceDirectory,query)).slice(0,120);
  element('wb-res-present').setAttribute('aria-pressed',String(!wbResMissing));
  element('wb-res-missing').setAttribute('aria-pressed',String(wbResMissing));
  const curEdit=window.pixelEditor?.activeKey()||'';
  const wbThumbMap=new WeakMap<Element,HTMLImageElement>();
  wbObserver=new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(!entry.isIntersecting)continue;
      const row=entry.target as HTMLElement;
      const img=wbThumbMap.get(row);
      wbObserver?.unobserve(row);
      if(!img||!img.dataset.path)continue;
      const preview=absent?sourceResourceThumbnail(view,{kind:'template'},img.dataset.path):loadThumbnail(img.dataset.path,view);
      void preview.then(data=>{if(data&&img.isConnected)img.src=data;}).catch(()=>{});
    }
  },{root:list,rootMargin:'120px'});
  const frag=document.createDocumentFragment();
  for(const key of filtered){
    const btn=document.createElement('button');btn.type='button';
    btn.className='wb-res-item'+(key===curEdit?' active':'');
    btn.title=key;
    btn.dataset.textureKey=key;
    const img=document.createElement('img');img.alt='';img.draggable=false;img.className='loading';img.dataset.path=key;
    img.onload=()=>img.classList.remove('loading');img.onerror=()=>img.classList.add('loading');
    const hit=absent?undefined:getCachedThumb(key,view);
    if(hit)img.src=hit;
    else{wbThumbMap.set(btn,img);wbObserver.observe(btn);}
    const meta=document.createElement('span');meta.className='wb-res-meta';
    const name=document.createElement('strong');name.textContent=key.split('/').pop()||key;
    meta.append(name);if(textureProjects.has(key))meta.append(projectBadge());btn.append(img,meta);
    btn.onclick=()=>void openPixelEditor(key,absent,absent);btn.oncontextmenu=event=>openTextureMenu(event,key,absent);
    frag.append(btn);
  }
  list.append(frag);list.scrollTop=scroll;
}
async function refreshHeaderPackSummary():Promise<void>{
  const view=current;if(!view)return;
  const authorEl=element('author-tag');
  if(view.author){authorEl.hidden=false;authorEl.textContent=t('packInfo.byAuthor',{author:view.author});}
  else{authorEl.hidden=true;authorEl.textContent='';}
  const img=element<HTMLImageElement>('head-pack-cover'),fb=element('head-pack-cover-fallback');
  if(view.hasCover){
    try{
      const url=await loadThumbnail('pack.png',view);
      if(current===view&&url){
        img.src=url;img.hidden=false;fb.hidden=true;return;
      }
    }catch{}
  }
  if(current===view){img.hidden=true;img.removeAttribute('src');fb.hidden=false;}
}
function showPack(data:PackView,reset=true,navigate=true){
  const previous=current,contextSwitched=previous?.root!==data.root||previous?.version!==data.version;
  if(reset||contextSwitched){clearResourcePreview();resetInspector();textureProjects.clear();}
  if(!thumbnailIndex.has(data))thumbnailIndex.set(data,new Map(data.entries.filter(entry=>entry.kind==='texture').map(entry=>[entry.key,entry.revision])));
  current=data;targets();element('migrate').hidden=!data.legacy;element('variant-tools').hidden=data.legacy;
  const select=element<HTMLSelectElement>('current-version');
  if(select.options.length!==data.versionIds.length||data.versionIds.some((id,index)=>id!==select.options[index]?.value)){
    select.replaceChildren(...data.versionIds.map(id=>new Option(id,id)));
  }
  if(contextSwitched||select.value!==data.version){select.value=data.version;window.uiDropdown.sync(select);}
  text('active',data.name);text('project-name',data.name);text('project-path',data.root);text('version-tag',t('project.versionTag',{version:data.version}));
  if(reset){element<HTMLDetailsElement>('add-tools').open=false;window.pixelEditor?.resetTabs();setWorkspaceMode(window.pixelEditor?.hasStandalone()?'draw':'manage');}
  if(navigate)screen('library');
  render();
  if(!element('draw-workbench').hidden&&(contextSwitched||!previous||wbResMissing||
    previous.present.length!==data.present.length||data.present.some((key,index)=>key!==previous.present[index]||
      thumbnailIndex.get(previous)?.get(key)!==thumbnailIndex.get(data)?.get(key))))renderWorkbenchResources();
  syncWorkbenchSelection();
  syncTextureMcmetaButton('inspect-edit-mcmeta',current,activeKey);
  if(!element('pack-info-view').hidden&&contextSwitched)void loadPackInfoStudio();
  void refreshHeaderPackSummary();
  refreshTemplateBrowser(data);
  startSilentPrewarm(data);
  void refreshTextureProjects(data).catch(()=>{});
}
async function changeProject(work:()=>Promise<void>){
  if(!await confirmDocumentClose({key:'dialog.unsaved.switchContext'},true))return;
  const draw=element('draw-workbench');
  draw.inert=true;
  try{await work();}finally{draw.inert=false;}
}
element('current-version').onchange=()=>{
  const select=element<HTMLSelectElement>('current-version'),target=select.value;
  if(!current)return;
  select.value=current.version;window.uiDropdown.sync(select);
  if(target!==current.version)void task(()=>changeProject(async()=>showPack(await request<PackView>('switchVersion',target))));
};
click('migrate',()=>changeProject(async()=>{const data=await request<PackView|null>('migrate');if(data)showPack(data);}));for(const [button,mode] of [['blank-version','blank'],['derived-version','convert']])click(button,async()=>{const id=field('new-version').value;if(!id)throw new Error(t('project.targetVersionRequired'));await changeProject(async()=>{showPack(await request<PackView>('addVersion',id,mode));text('notice',t('project.versionAdded',{version:id}));});});click('verify-output',async()=>{if(await request('verifyOutput'))text('notice',t('project.qaRecorded'));});
type DraftSeed={draft:true;importing:boolean;name:string;location:string|null;source?:string;description:string;format?:number|number[]};
function selectPackFormat(format?:number|number[]){
  const code=(value:number|number[])=>Array.isArray(value)?`${value[0]}.${value[1]??0}`:`${value}.0`;
  const matches=format===undefined?[]:builtInVersions.filter(profile=>code(profile.format)===code(format));
  const selection=matches.find(profile=>profile.id===field('version').value)??matches.at(-1);
  if(selection)selected(selection.id);
  else if(format!==undefined){
    const button=element<HTMLButtonElement>('version');
    button.value='';button.textContent=t('project.selectVersionMenu');
  }
}
async function draft(mode:boolean,seed?:DraftSeed){if(!seed)await request('reset');await registryReady;importing=mode;text('draft-title',draftTitle);element('import-tools').hidden=!mode;field('name').value=seed?.name??'';field('description').value=seed?.description??'';selected(latest||builtInVersions.at(-1)?.id||'1.21.3');selectPackFormat(seed?.format);text('source-info',seed?.source||(()=>t('project.notSelected')));text('target',seed?.location||(()=>t('project.notSelected')));screen('draft');field('name').focus();if(seed)void loadVersions().catch(error=>text('catalog-status',String(error)));}
async function openResult(action:string,value:string){await changeProject(async()=>{const result=await request<PackView|DraftSeed|null>(action,value);if(!result)return;if('draft' in result)await draft(result.importing,result);else showPack(result);});}
click('new',()=>draft(false));click('import',()=>draft(true));click('home',async()=>{screen('landing');await dashboard();});element('active').onclick=()=>{if(!busy&&current)showPack(current,false);};
for(const mode of ['file','folder'])click('open-'+mode,()=>openResult('open',mode));
click('open',async()=>screen('opening'));
element('retry-location').onclick=()=>element('location').click();
for(const kind of ['folder','zip'])click('source-'+kind,async()=>{const data=await request<SourceView|null>('source',kind);if(!data)return;const fmtLabel=Array.isArray(data.format)?data.format.join('.'):(data.format??t('status.unknown'));text('source-info',t('project.sourceSummary',{path:data.path,count:data.count,format:fmtLabel}));field('description').value=data.description??'';if(!field('name').value)field('name').value=data.path.split(/[\\/]/).pop()!.replace(/\.zip$/i,'');selectPackFormat(data.format);});
click('location',async()=>{const value=await request<string|null>('location');if(value){text('target',value);if(!field('name').value)field('name').value=value.split(/[\\/]/).pop()!;}});
document.querySelector('form')!.onsubmit=event=>{event.preventDefault();void task(()=>changeProject(async()=>showPack(await request<PackView>('create',{name:field('name').value,description:field('description').value,version:field('version').value,importing}))));};
async function refresh(){
  const previous=current;
  try{const updated=await request<PackView>('refresh');if(current===previous){
    refreshTemplateBrowser(updated,true);showPack(updated,false);
    for(const panel of resourceBrowsers.values())if(panel.tab.kind==='external')updateResourceBrowser(panel,updated,true);
  }}
  catch(err){text('notice',String(err));}
}
element('refresh').onclick=()=>void refresh();
let lastSilentFocusAt=0,silentRefreshing=false;
function entriesDigest(view:PackView):string{
  return JSON.stringify([view.name,view.version,view.author,view.hasCover,view.entries.map(entry=>[entry.key,entry.revision])]);
}
window.addEventListener('focus',()=>{
  const now=Date.now();
  if(!current||busy||silentRefreshing||now-lastSilentFocusAt<4000)return;
  if(element('library').hidden||!element('problem').hidden)return;
  if(document.querySelector('dialog[open]'))return;
  lastSilentFocusAt=now;silentRefreshing=true;
  const prevView=current,prevSig=entriesDigest(prevView);
  void request<PackView>('refresh').then(nextView=>{
    if(current!==prevView)return;
    if(entriesDigest(nextView)!==prevSig){
      showPack(nextView,false);
    }
  }).catch(()=>{}).finally(()=>{silentRefreshing=false;});
});
click('template',async()=>{const data=await request<PackView|null>('template');if(data){refreshTemplateBrowser(data,true);showPack(data,false);}});
click('save-scope',async()=>{
  const tab=activePackBrowser();if(!tab)return;
  showPack(await request<PackView>('scope',tab.state.query??''),false);text('notice',t('project.scopeSaved'));
});
click('export',async()=>{const path=await request<string|null>('export');if(path)text('notice',()=>t('project.exportedPath',{path}));});
element('copy').onclick=async()=>{try{await request('copy',element('reason').textContent);text('notice',t('dialog.error.diagnosticsCopied'));}catch(error){text('notice',String(error));}};
function resetInspector(){activeKey='';syncTileSelection();element('inspect-empty').hidden=false;element('inspect-detail').hidden=true;text('inspect-name',t('resource.textureDetails'));}
const textureActions={rename:'resource.rename',move:'resource.move',duplicate:'resource.duplicate',delete:'resource.delete'} as const;
type TextureAction=keyof typeof textureActions;
async function changeTexture(key:string,operation:TextureAction){
  const project=current;if(!project||project.legacy)return;
  const dialog=element<HTMLDialogElement>('texture-operation');
  if(operation!=='duplicate'){
    if(dialog.open)return;
    text('texture-operation-title',()=>t(textureActions[operation]));text('texture-operation-message',()=>operation==='delete'?t('resource.deleteConfirmation',{path:key}):'');
    element('texture-name-row').hidden=operation!=='rename';element('texture-namespace-row').hidden=operation!=='move';element('texture-directory-row').hidden=operation!=='move';
    field('texture-operation-name').value=key.split('/').pop()??'';field('texture-operation-namespace').value=keyNamespace(key);field('texture-operation-directory').value=keyTextureFolder(key);
    dialog.returnValue='';dialog.showModal();await new Promise<void>(resolve=>dialog.addEventListener('close',()=>resolve(),{once:true}));if(dialog.returnValue!=='confirm')return;
  }
  if(current?.root!==project.root||current.version!==project.version)return;
  const actions={rename:'renameTexture',move:'moveTexture',duplicate:'duplicateTexture',delete:'deleteTexture'};
  const args=operation==='rename'?[field('texture-operation-name').value.trim()]:operation==='move'?[field('texture-operation-namespace').value.trim(),field('texture-operation-directory').value.trim()]:[];
  await task(async()=>{
    const result=await request<{nextKey:string|null;view:PackView}>(actions[operation],key,...args);
    if(current?.root!==project.root||current.version!==project.version)return;
    if(operation!=='duplicate')await window.pixelEditor?.rebindTexture(key,result.nextKey);
    invalidateThumb(key,project);if(result.nextKey)invalidateThumb(result.nextKey,project);
    reselectResourceEntries(key,result.nextKey);
    const selected=activeKey===key;if(selected&&!result.nextKey)resetInspector();showPack(result.view,false);
    if(selected&&result.nextKey)await inspectTexture(result.nextKey,false);
    text('notice',()=>t('resource.actionCompleted',{action:t(textureActions[operation])}));
  });
}
for(const operation of Object.keys(textureActions) as TextureAction[])element(`inspect-${operation}`).onclick=()=>{if(activeKey)void changeTexture(activeKey,operation);};
let textureMenuTarget:{key:string;absent:boolean;x:number;y:number}|undefined;
function openTextureMenu(event:MouseEvent,key:string,absent:boolean){event.preventDefault();textureMenuTarget={key,absent,x:event.clientX,y:event.clientY};renderTextureMenu(textureMenuTarget);}
function renderTextureMenu({key,absent,x,y}:NonNullable<typeof textureMenuTarget>){
  const menu=element('texture-menu');menu.replaceChildren();
  const add=(label:string,action:()=>void)=>{const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitem');button.textContent=label;button.onclick=()=>{menu.hidden=true;action();};menu.append(button);};
  if(textureProjects.has(key)){add(t('resource.openProjectFile'),()=>void openPixelEditor(key,absent,false,'project'));if(!absent)add(t('resource.openOriginalImage'),()=>void openPixelEditor(key,false,false,'raw'));}
  else if(!absent)add(t('resource.openForEditing'),()=>void openPixelEditor(key,false,false));
  const view=current,sidecar=!absent&&view?textureMcmetaAction(view,key):null;
  if(view&&sidecar)add(t(sidecar.label),()=>void openTextureMcmeta(view,key));
  if(absent){add(t('resource.copyVanillaCreate'),()=>void openPixelEditor(key,true,true));add(t('resource.blankCreate'),()=>void openPixelEditor(key,true,false));}
  if(!absent&&!current?.legacy)for(const operation of Object.keys(textureActions) as TextureAction[])add(t(textureActions[operation]),()=>void changeTexture(key,operation));
  add(t('resource.copyFullPath'),()=>void request('copy',key).then(()=>text('notice',t('resource.pathCopied'))).catch(error=>text('notice',String(error))));
  menu.hidden=false;menu.style.left=`${Math.max(0,Math.min(x,innerWidth-menu.offsetWidth))}px`;menu.style.top=`${Math.max(0,Math.min(y,innerHeight-menu.offsetHeight))}px`;
}
document.addEventListener('pointerdown',event=>{const menu=element('texture-menu');if(!menu.contains(event.target as Node))menu.hidden=true;});
document.addEventListener('keydown',event=>{const menu=element('texture-menu');if(event.key==='Escape'&&!menu.hidden){event.preventDefault();event.stopPropagation();menu.hidden=true;}});
let textureProjects=new Set<string>();
function projectBadge(){const badge=document.createElement('span');badge.className='texture-project-badge';badge.textContent=t('resource.projectBadge');return badge;}
async function refreshTextureProjects(view:PackView){
  const keys=view.legacy?[]:await request<string[]>('project:texture-project-list');
  if(current!==view)return;
  const changed=keys.length!==textureProjects.size||keys.some(key=>!textureProjects.has(key));
  if(changed){
    textureProjects=new Set(keys);textureBadgeRevision++;render();
    if(!element('draw-workbench').hidden)renderWorkbenchResources();
  }
  if(activeKey)syncProjectInspector(activeKey);
}
function syncProjectInspector(key:string){const exists=textureProjects.has(key);element('inspect-project-badge').hidden=!exists;element('inspect-project-open').hidden=!exists;element('inspect-raw-open').hidden=!exists||!current?.present.includes(key);element('inspect-pixel').hidden=exists||!current?.present.includes(key);}
function projectEditorOptions(view:PackView,key:string,exists:boolean):PixelEditorOptions['project']{
  if(view.legacy)return undefined;
  const assertActive=()=>{if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));};
  return {root:view.root,version:view.version,exists,
    save:async(savedKey,snapshot)=>{assertActive();const result=await request<{revision:string}>('project:texture-project-save',view.version,savedKey,snapshot,view.root);assertActive();if(current)void refreshTextureProjects(current).catch(()=>{});return result;},
    export:async(savedKey,options)=>{assertActive();const result=await request<{conflict:boolean;warnings?:string[];view?:PackView}>('project:texture-project-export',view.version,savedKey,options,view.root);assertActive();if(result.view){invalidateThumb(savedKey,view);showPack(result.view,false,false);}return result;},
    reopen:(savedKey,mode)=>openPixelEditor(savedKey,!current?.present.includes(savedKey),false,mode)
  };
}
async function openEditorViewport(options:PixelEditorOptions){
  try{return await window.pixelEditor?.open(options);}
  catch(error){text('notice',error instanceof Error?error.message:String(error));return false;}
}
async function openPixelEditor(key:string,isMissing:boolean,fromRef:boolean,mode:'auto'|'project'|'raw'='auto',templateReference?:string){
  const view=current;if(!window.pixelEditor||!view)return;
  const sameContext=()=>current?.root===view.root&&current.version===view.version;
  const overlay=Boolean(view.entries.find(entry=>entry.key===key)?.overlay);
  if(overlay&&isMissing)return;
  if(isMissing&&fromRef){
    try{
      const source={kind:'template'} satisfies ResourceSource;
      const response=await window.studio['resource:importSource'](sourceContext(view),source,key,key) as
        {ok:boolean;value:PackView;error?:string;code?:string;messageKey?:string};
      if(!sameContext())return;
      if(response.ok)return await openImportedTemplate(view,response.value,key,key);
      if(![response.code,response.messageKey].some(value=>value==='resource.error.templateUnavailable'||value==='project.error.missingResource'))throw new Error(response.error);
      text('notice',()=>t('resource.vanillaBlankFallback'));
    }catch(error){text('notice',String(error));return;}
  }
  const project=overlay?undefined:projectEditorOptions(view,key,textureProjects.has(key));
  if(project&&mode!=='raw'){
    try{const result=await request<{snapshot:TextureProjectSnapshot|null;current:TextureFingerprint}>('project:texture-project-read',view.version,key);project.snapshot=result.snapshot??undefined;project.exists=!!result.snapshot;project.fingerprint=result.current;}
    catch(error){text('notice',t('resource.readProjectFailure',{detail:String(error)}));if(current===view){textureProjects.add(key);void inspectTexture(key,isMissing);}return;}
  }else if(project){
    try{project.fingerprint=(await request<{current:TextureFingerprint}>('project:texture-project-read',view.version,key)).current;}catch{/* 原图模式不依赖项目文件 */}
  }
  if(!sameContext())return;
  const refUrl=templateReference?await request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),{kind:'template'},templateReference)
    .then(result=>result.dataUrl??null).catch(()=>null):overlay?null:await request<string|null>('reference',key).catch(()=>null);
  const metaText=isMissing||overlay?null:await request<string|null>('readTextureMeta',key).catch(()=>null);
  let srcUrl:string|null=null;
  if(!isMissing&&!project?.snapshot){
    try{srcUrl=await request<string>('resource:original',{root:view.root,version:view.version},key);}
    catch(error){if(current===view)text('notice',String(error));return;}
  }
  if(!sameContext())return;
  setWorkspaceMode('draw');
  if(!await openEditorViewport({
    key,source:'project',srcUrl,refUrl,metaText,project,mode:project&&(mode==='project'||mode==='auto'&&(project.exists||isMissing))?'project':'raw',
    onSave:async(savedKey,dataUrl)=>{
      invalidateThumb(savedKey,view);
      if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
      const updated=await request<PackView>('saveTexture',savedKey,dataUrl,view.root,view.version);
      if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
      showPack(updated,false,false);
      text('notice',t('resource.textureSaved'));
      if(activeKey===savedKey)void inspectTexture(savedKey,false);
    },
    onSaveMeta:overlay?undefined:async(savedKey,nextMeta)=>{await request('saveTextureMeta',savedKey,nextMeta);},
    onClose:()=>setWorkspaceMode('manage')
  }))return;
  syncWorkbenchSelection();
}
document.addEventListener('click',e=>{
  const more=document.getElementById('project-more') as HTMLDetailsElement|null;
  if(more?.open&&!(e.target as HTMLElement|null)?.closest?.('#project-more'))more.open=false;
});
for(const id of ['official-template','template','verify-output','close-project']){
  document.getElementById(id)?.addEventListener('click',()=>{const more=document.getElementById('project-more') as HTMLDetailsElement|null;if(more)more.open=false;});
}
click('close-project',()=>changeProject(async()=>{
  await request('closeProject');
  const target=field('tool-target-dir');
  if(target.value===current?.root){
    target.value='';target.dispatchEvent(new Event('input',{bubbles:true}));
  }
  current=null;
  window.pixelEditor?.resetTabs();
  clearResourcePreview();resetInspector();textureProjects.clear();
  if(workspaceModes[currentWorkspaceMode].project)setWorkspaceMode('draw');
  else setWorkspaceMode(currentWorkspaceMode);
}));
element('mode-manage').onclick=()=>setWorkspaceMode('manage');
element('mode-draw').onclick=()=>setWorkspaceMode('draw');
element('mode-tools').onclick=()=>setWorkspaceMode('tools');
element('mode-format-code').onclick=()=>setWorkspaceMode('format-code');
async function openLocalTextures(files:LocalTexture[]){
  if(!files.length)return;
  setWorkspaceMode('draw');
  for(const file of files)await window.pixelEditor?.openLocal(file);
}
for(const id of ['wb-empty-open','wb-open-local'])click(id,async()=>openLocalTextures(await request<LocalTexture[]>('local:open')));
element('mode-pack-info').onclick=()=>setWorkspaceMode('pack-info');
element('open-pack-info-btn').onclick=()=>setWorkspaceMode('pack-info');
element('head-info-btn').onclick=()=>setWorkspaceMode('pack-info');
type McLangView={key:string;template:Record<string,string>;overrides:Record<string,string>;sharedOverrides:Record<string,string>;templateRev:string|null;resourceRev:string|null;sharedRev:string|null;sharedActive:boolean;format:string|null;source:string|null;cachedAt:string|null;offline:boolean;availableLangs:string[]};
let languageView:McLangView|undefined,languageIdentity='',languagePage=0,languagePageSize=1,languageBusy=false;
let activeMcLangEditor:HTMLTextAreaElement|null=null;
const languageDraft=new Map<string,string|null>();
const languageTableWrap=element('mc-lang-table-wrap'),languageTable=element<HTMLTableElement>('mc-lang-table');
const languageEditDialog=element<HTMLDialogElement>('mc-lang-edit'),languageEditValue=element<HTMLTextAreaElement>('mc-lang-edit-value');
let languageEditKey:string|null=null;
element('mc-lang-fmt-bar').append(
  window.mcFormat.createFormatToolbar(()=>activeMcLangEditor)
);
element('mc-lang-edit-format').append(window.mcFormat.createFormatToolbar(()=>languageEditValue.readOnly?null:languageEditValue));
function openLanguageEditor(key:string,value:string,readOnly:boolean){
 languageEditKey=key;
 text('mc-lang-edit-key',key);
 languageEditValue.value=value;
 languageEditValue.readOnly=readOnly;
 languageEditDialog.showModal();
 languageEditValue.focus();
}
languageEditValue.oninput=()=>{if(languageEditKey!==null)languageDraft.set(languageEditKey,languageEditValue.value);};
element('mc-lang-edit-close').onclick=()=>languageEditDialog.close();
languageEditDialog.addEventListener('close',()=>{
 const key=languageEditKey;
 languageEditKey=null;
 renderLanguage();
 for(const row of Array.from(languageTable.tBodies[0].rows)){
  if(row.dataset.langKey===key){row.querySelector<HTMLButtonElement>('.mclang-edit-action')?.focus();break;}
 }
});
element('mc-lang-fmt-toggle').onclick=()=>{
  const bar=element('mc-lang-fmt-bar');
  bar.hidden=!bar.hidden;
  element('mc-lang-fmt-toggle').setAttribute('aria-pressed',String(!bar.hidden));
};
function languageContext(){return {root:current?.root,version:current?.version,namespace:field('mc-lang-namespace').value.trim(),lang:field('mc-lang-code').value.trim().toLowerCase()};}
function visibleLanguageRows():number{
 const height=languageTableWrap.clientHeight;
 if(!height)return languagePageSize;
 const rowHeight=parseFloat(getComputedStyle(languageTableWrap).getPropertyValue('--mclang-row-height'));
 const headerHeight=languageTable.tHead?.getBoundingClientRect().height??0;
 return Number.isFinite(rowHeight)&&rowHeight>0?Math.max(0,Math.floor((height-headerHeight-1)/rowHeight)):languagePageSize;
}
new ResizeObserver(()=>{
 const next=visibleLanguageRows();
 if(next===languagePageSize)return;
 const focused=document.activeElement instanceof HTMLTextAreaElement&&languageTable.contains(document.activeElement)?document.activeElement:null;
 const row=focused?.closest('tr'),start=focused?.selectionStart,end=focused?.selectionEnd;
 const rowIndex=row?row.sectionRowIndex:0;
 const first=languagePage*Math.max(1,languagePageSize)+rowIndex;
 languagePageSize=next;
 languagePage=Math.floor(first/Math.max(1,next));
 renderLanguage();
 if(row){
  const replacement=Array.from(languageTable.tBodies[0].rows).find(item=>item.dataset.langKey===row.dataset.langKey)?.querySelector('textarea');
  replacement?.focus({preventScroll:true});
  if(start!==undefined&&end!==undefined)replacement?.setSelectionRange(start,end);
 }
}).observe(languageTableWrap);
function formatIsoFriendly(iso:string|null):string{
  if(!iso)return '';
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return iso;
  return d.toLocaleString();
}
function renderLanguage(){
 const view=languageView,editable=Boolean(view&&(view.format==='json'||view.format==='lang'))&&!languageBusy;
 const vanilla=languageContext().namespace==='minecraft';
 if(languageEditDialog.open)languageEditValue.readOnly=!editable;
 for(const id of ['mc-lang-add','mc-lang-save'])element<HTMLButtonElement>(id).disabled=!editable;
 element<HTMLButtonElement>('mc-lang-export').disabled=!editable||!view||(vanilla?!view.templateRev:view.resourceRev===null&&!view.sharedActive);
 for(const id of ['mc-lang-namespace','mc-lang-code'])field(id).disabled=languageBusy;
 const update=element<HTMLButtonElement>('mc-lang-update');update.disabled=languageBusy||!vanilla;update.hidden=!vanilla;
 text('mc-lang-format-badge',(view?.format||'json').toUpperCase());
 const namespaces=new Set(['minecraft',...(current?.namespaces??[])]);
 for(const entry of current?.entries??[]){
  const match=/^(?:[^/]+\/)?assets\/([^/]+)\/lang\/[^/]+\.(?:json|lang)$/i.exec(entry.key);
  if(match)namespaces.add(match[1]);
 }
 window.uiDropdown.setSuggestions(field('mc-lang-namespace'),[...namespaces]);
 window.uiDropdown.setSuggestions(field('mc-lang-code'),[...new Set(['zh_cn','en_us','zh_tw','ja_jp','ko_kr','ru_ru','de_de','fr_fr',...(view?.availableLangs??[])])]);
 const body=element('mc-lang-rows'),emptyEl=element('mc-lang-empty');
 text('mc-lang-empty',()=>t(vanilla?'mcLang.emptyHint':'mcLang.customEmptyHint'));
 const previousEditorKey=activeMcLangEditor?.closest('tr')?.dataset.langKey;
 activeMcLangEditor=null;
 body.replaceChildren();
 if(!view){
  emptyEl.hidden=false;
  text('mc-lang-stats-pill','');
  text('mc-lang-page',()=>t('mcLang.page',{page:1,total:1}));
  element<HTMLButtonElement>('mc-lang-prev').disabled=true;
  element<HTMLButtonElement>('mc-lang-next').disabled=true;
  return;
 }
 const overrides=view.resourceRev!==null?view.overrides:view.sharedActive?view.sharedOverrides:{};
 const query=field('mc-lang-search').value.toLowerCase(),filter=field('mc-lang-filter').value;
 let modifiedTotal=0,customTotal=0;
 const allKeys=[...new Set([...Object.keys(view.template),...Object.keys(overrides),...languageDraft.keys()])].sort();
 for(const k of allKeys){
  const isCustom=!Object.hasOwn(view.template,k),orig=isCustom?undefined:view.template[k];
  const val=languageDraft.has(k)?languageDraft.get(k)??orig:Object.hasOwn(overrides,k)?overrides[k]:orig;
  if(isCustom&&val!==undefined)customTotal++;
  else if(!isCustom&&val!==orig)modifiedTotal++;
 }
 text('mc-lang-stats-pill',()=>t('mcLang.statsSummary',{total:allKeys.length,modified:modifiedTotal+customTotal}));
 const rows=allKeys.flatMap(key=>{
  const custom=!Object.hasOwn(view.template,key),original=custom?undefined:view.template[key];
  const value=languageDraft.has(key)?languageDraft.get(key)??original:Object.hasOwn(overrides,key)?overrides[key]:original;
  const state=custom?'custom':value===original?'unchanged':'modified';
  const hasFmt=window.mcFormat.hasFormatting(value||original||'',true);
  const filterMatch=!filter||(filter==='formatted'?hasFmt:filter===state);
  return (value!==undefined||!custom)&&filterMatch&&[key,original,value].some(item=>item?.toLowerCase().includes(query))?[{key,original,value,custom,state}]:[];
 });
 emptyEl.hidden=rows.length>0;
 const pageSize=Math.max(1,languagePageSize),total=Math.max(1,Math.ceil(rows.length/pageSize));
 languagePage=Math.max(0,Math.min(total-1,languagePage));
 element<HTMLButtonElement>('mc-lang-prev').disabled=!languagePageSize||languagePage<=0;
 element<HTMLButtonElement>('mc-lang-next').disabled=!languagePageSize||languagePage>=total-1;
 text('mc-lang-page',()=>t('mcLang.page',{page:languagePage+1,total}));
 for(const {key,original,value,custom,state} of rows.slice(languagePage*pageSize,languagePage*pageSize+languagePageSize)){
  const row=document.createElement('tr');
  row.dataset.langKey=key;
  if(state==='modified'||state==='custom')row.className='is-modified';
  const keyCell=row.insertCell();keyCell.className='mclang-key-cell';
  const keySpan=document.createElement('span');keySpan.textContent=key;keySpan.title=key;keyCell.append(keySpan);
  if(custom){const tag=document.createElement('span');tag.className='mclang-custom-tag';tag.textContent=t('mcLang.custom');keyCell.append(tag);}
  const tplCell=row.insertCell();tplCell.className='mclang-tpl-cell';
  const origStr=original??'';
  const templateSummary=document.createElement('div');templateSummary.className='mclang-template-summary';templateSummary.title=origStr;
  if(window.mcFormat.hasFormatting(origStr,false)){
    window.mcFormat.renderFormatted(templateSummary,origStr.replace(/\s+/g,' '),{defaultColor:'var(--muted)',highlightPlaceholders:true});
  }else{
    templateSummary.textContent=origStr.replace(/\s+/g,' ');
  }
  tplCell.append(templateSummary);
  const valCell=row.insertCell();
  const editor=document.createElement('textarea');
  editor.className='mclang-input';
  editor.rows=1;
  editor.wrap='off';
  editor.value=value??'';
  editor.readOnly=!editable;
  editor.setAttribute('aria-label',t('mcLang.translation')+' · '+key);
  if(key===previousEditorKey)activeMcLangEditor=editor;
  const editorField=document.createElement('div');editorField.className='mclang-value-field';
  const summary=document.createElement('button');summary.type='button';summary.tabIndex=-1;summary.className='mclang-value-summary';
  summary.onclick=()=>openLanguageEditor(key,editor.value,!editable);
  editorField.append(editor,summary);
  const livePreview=document.createElement('div');
  livePreview.className='mclang-inline-preview';
  const syncRowPreview=()=>{
    summary.hidden=editor.value.length<=70&&!editor.value.includes('\n');
    summary.textContent=summary.hidden?'':editor.value.replace(/\s+/g,' ');
    summary.title=t('mcLang.editFull');
    if(window.mcFormat.hasFormatting(editor.value,true)){
      livePreview.hidden=false;
      window.mcFormat.renderFormatted(livePreview,editor.value.replace(/\s+/g,' '),{defaultColor:'var(--ink)',highlightPlaceholders:true});
    }else{
      livePreview.hidden=true;
      livePreview.replaceChildren();
    }
  };
  syncRowPreview();
  editor.onfocus=()=>{activeMcLangEditor=editor;};
  editor.oninput=()=>{
    languageDraft.set(key,editor.value);
    row.classList.toggle('is-modified',custom||editor.value!==origStr);
    syncRowPreview();
  };
  valCell.append(editorField,livePreview);
  const actCell=row.insertCell();actCell.className='mclang-act-cell';
  const expand=document.createElement('button');expand.type='button';expand.className='btn-sm mclang-edit-action';
  expand.textContent=t('mcLang.editFull');
  expand.onclick=()=>openLanguageEditor(key,editor.value,!editable);
  const reset=document.createElement('button');reset.type='button';reset.className='btn-sm';reset.disabled=!editable;
  reset.textContent=custom?t('resource.delete'):t('mcLang.restore');
  reset.onclick=()=>{languageDraft.set(key,null);renderLanguage();};
  actCell.append(expand,reset);
  body.append(row);
 }
}
async function languageAction(action:'open'|'update'|'save'|'export'){
 const selection=languageContext(),{root,version,namespace,lang}=selection,identity=JSON.stringify(selection);if(!root||!version||languageBusy)return;
 if(identity!==languageIdentity&&languageDraft.size&&!window.confirm(t('resource.discardDraft'))){const previous=JSON.parse(languageIdentity);field('mc-lang-code').value=previous.lang;field('mc-lang-namespace').value=previous.namespace;return;}
 if(identity!==languageIdentity){languageDraft.clear();languageView=undefined;languageIdentity=identity;languagePage=0;}
 languageBusy=true;renderLanguage();const ctx={root,version};
 try{
  if(action==='update'&&namespace==='minecraft'){
   if(languageDraft.size){text('mc-lang-status',()=>t('mcLang.saveFirst'));return;}
   const result=await request<{needsClientDownload?:boolean;clientSize:number}>('mcLang:update',version,lang,false);
   if(result.needsClientDownload){if(!window.confirm(t('mcLang.confirm',{size:result.clientSize})))return;await request('mcLang:update',version,lang,true);}
  }
  if(action==='save'&&languageView){if(!languageDraft.size)return;languageView=await request('mcLang:saveOverrides',ctx,namespace,lang,Object.fromEntries(languageDraft),languageView.templateRev,languageView.resourceRev,languageView.sharedRev,{allowLang:true,key:languageView.key});languageDraft.clear();}
  else if(action==='export'){if(languageDraft.size){text('mc-lang-status',()=>t('mcLang.saveFirst'));return;}await request('mcLang:exportFull',ctx,namespace,lang,{allowLang:true});}
  else if(action!=='open'||!languageDraft.size)languageView=await request('mcLang:open',ctx,namespace,lang);
  const view=languageView;text('mc-lang-status',()=>namespace==='minecraft'?[t('mcLang.status',{version,state:t(view?.cachedAt?'mcLang.cached':'mcLang.missing'),date:formatIsoFriendly(view?.cachedAt??null)}),view?.source&&t('mcLang.origin',{source:t('mcLang.source.'+view.source),rev:(view.templateRev??'').slice(0,12)}),view?.offline&&t('mcLang.offline')].filter(Boolean).join(' · '):view?.key??'');
 }catch(error){text('mc-lang-status',String(error));}finally{languageBusy=false;renderLanguage();}
}
element('mode-mc-lang').onclick=()=>{setWorkspaceMode('mc-lang');void languageAction('open');};
for(const id of ['mc-lang-namespace','mc-lang-code'])field(id).onchange=()=>void languageAction('open');
for(const action of ['update','save','export'] as const)element('mc-lang-'+action).onclick=()=>void languageAction(action);
element('mc-lang-add').onclick=()=>{field('mc-lang-new-key').value='';element<HTMLDialogElement>('mc-lang-new').showModal();field('mc-lang-new-key').focus();};
element<HTMLFormElement>('mc-lang-new-form').onsubmit=event=>{event.preventDefault();const key=field('mc-lang-new-key').value.trim();if(!key||[languageView?.template,languageView?.overrides,languageView?.sharedActive?languageView?.sharedOverrides:undefined].some(values=>values&&Object.hasOwn(values,key))||languageDraft.has(key)){field('mc-lang-new-key').setCustomValidity(t('mcLang.keyInvalid'));field('mc-lang-new-key').reportValidity();return;}element<HTMLDialogElement>('mc-lang-new').close();languageDraft.set(key,'');field('mc-lang-search').value=key;field('mc-lang-filter').value='';languagePage=0;renderLanguage();};
field('mc-lang-new-key').oninput=()=>field('mc-lang-new-key').setCustomValidity('');
element('mc-lang-new-cancel').onclick=()=>element<HTMLDialogElement>('mc-lang-new').close();
document.addEventListener('keydown',event=>{if(!element('mc-lang-view').hidden&&!element<HTMLDialogElement>('mc-lang-new').open&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();if(languageView&&(languageView.format==='json'||languageView.format==='lang'))void languageAction('save');}});
field('mc-lang-search').oninput=field('mc-lang-filter').onchange=()=>{languagePage=0;renderLanguage();};
element('mc-lang-prev').onclick=()=>{languagePage--;renderLanguage();};element('mc-lang-next').onclick=()=>{languagePage++;renderLanguage();};
window.addEventListener('localechange',()=>{if(!element('mc-lang-view').hidden)renderLanguage();});
element('wb-res-present').onclick=()=>{wbResMissing=false;renderWorkbenchResources();};
element('wb-res-missing').onclick=()=>{wbResMissing=true;renderWorkbenchResources();};
field('wb-res-filter').oninput=()=>renderWorkbenchResources();
field('wb-res-namespace').onchange=()=>{wbResourceDirectory='';renderWorkbenchResources();};
const pickerTree=document.querySelector<HTMLElement>('.wb-res-nav')!;
const pickerTreeWidthKey='layout:wb-resource-resizer';
const pickerTreeResize=ResizeHandle.width(element('wb-resource-resizer'),pickerTree.parentElement!,{
  label:t('resource.resizeTreeHint'),controls:'wb-res-directory',preferred:Number(localStorage.getItem(pickerTreeWidthKey)),
  initial:()=>180,minimum:100,maximum:420,reserve:180,
  apply:width=>{pickerTree.style.width=`${width}px`;},
  save:width=>{if(width===undefined)localStorage.removeItem(pickerTreeWidthKey);else localStorage.setItem(pickerTreeWidthKey,String(width));}
});
window.addEventListener('localechange',()=>pickerTreeResize.label(t('resource.resizeTreeHint')));

// Inspector Zoom-Compare Modal
const openResourceCompare=(()=>{
  type CmpMode='side'|'overlay'|'split';
  let cmpMode:CmpMode='side',cmpZoom=8,cmpAlpha=0.5,cmpSplit=0.5,cmpPanX=0,cmpPanY=0;
  let autoFit=true,compareLoad=0;
  let curImg:HTMLImageElement|null=null,refImg:HTMLImageElement|null=null;
  let dragStart:{pointer:number;x:number;y:number;ox:number;oy:number}|null=null;
  const dlg=()=>element<HTMLDialogElement>('compare-dialog');
  const loadImg=(url:string)=>new Promise<HTMLImageElement>((resolve,reject)=>{
    const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('load failed'));img.src=url;
  });
  function compareBounds(){
    return {
      width:Math.max(curImg?.naturalWidth||0,refImg?.naturalWidth||0,1),
      height:Math.max(curImg?.naturalHeight||0,refImg?.naturalHeight||0,1)
    };
  }
  function showCompareImage(id:string,source:HTMLImageElement|null){
    const image=element<HTMLImageElement>(id);
    image.hidden=!source;
    if(!source){image.removeAttribute('src');return;}
    if(image.getAttribute('src')!==source.src)image.src=source.src;
    image.style.width=`${source.naturalWidth*cmpZoom}px`;
    image.style.height=`${source.naturalHeight*cmpZoom}px`;
  }
  function renderComparePan(){
    const stage=element('cmp-stage');
    stage.style.setProperty('--cmp-pan-x',`${cmpPanX}px`);
    stage.style.setProperty('--cmp-pan-y',`${cmpPanY}px`);
  }
  function renderCompare(){
    const {width,height}=compareBounds();
    element('cmp-side-view').hidden=cmpMode!=='side';
    element('cmp-single-view').hidden=cmpMode==='side';
    element('cmp-alpha-wrap').hidden=cmpMode!=='overlay';
    element('cmp-split-wrap').hidden=cmpMode!=='split';
    element('cmp-mode-side').setAttribute('aria-pressed',String(cmpMode==='side'));
    element('cmp-mode-overlay').setAttribute('aria-pressed',String(cmpMode==='overlay'));
    element('cmp-mode-split').setAttribute('aria-pressed',String(cmpMode==='split'));
    if(autoFit)cmpZoom=computeCompareFit();
    const zoomLabel=Number(cmpZoom.toPrecision(3));
    for(const [name,img] of [['cur',curImg],['ref',refImg]] as const){
      const dimensions=img?`${img.naturalWidth} × ${img.naturalHeight} · ${zoomLabel}×`:'—';
      text(`cmp-${name}-size`,dimensions);
      text(`cmp-mix-${name}-size`,dimensions);
      showCompareImage(`cmp-${name}-image`,img);
      showCompareImage(`cmp-mix-${name}-image`,img);
    }
    const scene=element('cmp-mix-scene');
    scene.style.width=`${width*cmpZoom}px`;
    scene.style.height=`${height*cmpZoom}px`;
    const refLayer=element('cmp-mix-ref-layer'),curLayer=element('cmp-mix-cur-layer'),line=element('cmp-split-line');
    const split=cmpMode==='split',offset=width*cmpZoom*cmpSplit;
    refLayer.style.clipPath=split?`inset(0 ${width*cmpZoom-offset}px 0 0)`:'';
    curLayer.style.clipPath=split?`inset(0 0 0 ${offset}px)`:'';
    curLayer.style.opacity=cmpMode==='overlay'?String(cmpAlpha):'';
    line.hidden=!split;
    line.style.left=`${offset}px`;
    renderComparePan();
  }
  function computeCompareFit(){
    const {width,height}=compareBounds();
    const fit=(viewport:HTMLElement,imageWidth:number,imageHeight:number)=>
      Math.min(Math.max(1,viewport.clientWidth-16)/imageWidth,Math.max(1,viewport.clientHeight-16)/imageHeight);
    if(cmpMode!=='side')return Math.min(16,fit(element('cmp-single-view').querySelector<HTMLElement>('.cmp-viewport')!,width,height));
    const viewports=element('cmp-side-view').querySelectorAll<HTMLElement>('.cmp-viewport');
    return Math.min(16,curImg?fit(viewports[0],curImg.naturalWidth,curImg.naturalHeight):16,
      refImg?fit(viewports[1],refImg.naturalWidth,refImg.naturalHeight):16);
  }
  const zoom=element<HTMLSelectElement>('cmp-zoom');
  function fitCompare(){
    cmpPanX=0;cmpPanY=0;autoFit=true;
    zoom.value='fit';window.uiDropdown.sync(zoom);renderCompare();
  }
  async function openCompare(view:PackView,key:string,overlay?:string|null){
    const load=++compareLoad,selection=resourcePreviewSequence,ctx=sourceContext(view);
    const baseKey=overlay?key.slice(overlay.length+1):key;
    const hasCurrent=Boolean(packResourceEntry(view,key));
    const original=hasCurrent?request<string>('resource:original',ctx,key).catch(()=>request<string|null>('resource:preview',ctx,key)):Promise.resolve(null);
    const reference=overlay||!hasCurrent&&inspectorTemplateSource
      ?request<ResourceSourcePreview>('resource:sourcePreview',ctx,{kind:'template'},baseKey).then(result=>result.dataUrl??null)
      :request<string|null>('reference',baseKey);
    const readImage=(url:Promise<string|null>)=>url.then(data=>data?loadImg(data):null).catch(()=>null);
    const [nextCurrent,nextReference]=await Promise.all([readImage(original),readImage(reference)]);
    if(load!==compareLoad||selection!==resourcePreviewSequence||current?.root!==view.root||current.version!==view.version)return;
    curImg=nextCurrent;refImg=nextReference;
    text('cmp-title',key.split('/').pop()||t('resource.enlargeComparison'));
    text('cmp-path',window.i18n.shortPath(key));
    if(!dlg().open)dlg().showModal();
    fitCompare();
  }
  const compareSelection=()=>{if(current&&activeKey)void openCompare(current,activeKey);};
  element('inspect-zoom').onclick=compareSelection;
  element('inspect-img-box').onclick=compareSelection;
  element('inspect-ref-box').onclick=compareSelection;
  element('cmp-close').onclick=()=>{if(dlg().open)dlg().close();};
  dlg().addEventListener('close',()=>{compareLoad++;curImg=null;refImg=null;renderCompare();});
  element('cmp-reset').onclick=fitCompare;
  element('cmp-mode-side').onclick=()=>{cmpMode='side';renderCompare();};
  element('cmp-mode-overlay').onclick=()=>{cmpMode='overlay';renderCompare();};
  element('cmp-mode-split').onclick=()=>{cmpMode='split';renderCompare();};
  zoom.onchange=()=>{
    if(zoom.value==='fit'){fitCompare();return;}
    autoFit=false;cmpZoom=Number(zoom.value);renderCompare();
  };
  element<HTMLInputElement>('cmp-alpha').oninput=e=>{cmpAlpha=Number((e.target as HTMLInputElement).value)/100;renderCompare();};
  element<HTMLInputElement>('cmp-split').oninput=e=>{cmpSplit=Number((e.target as HTMLInputElement).value)/100;renderCompare();};
  const stage=element('cmp-stage');
  new ResizeObserver(()=>{if(autoFit&&dlg().open)renderCompare();}).observe(stage);
  stage.addEventListener('wheel',e=>{
    e.preventDefault();
    const steps=Array.from(zoom.options).map(option=>Number(option.value)).filter(Number.isFinite);
    const next=e.deltaY<0?steps.find(value=>value>cmpZoom):steps.reverse().find(value=>value<cmpZoom);
    if(next===undefined)return;
    autoFit=false;cmpZoom=next;zoom.value=String(next);window.uiDropdown.sync(zoom);
    renderCompare();
  },{passive:false});
  stage.addEventListener('pointerdown',e=>{
    if(e.button!==0||dragStart)return;
    dragStart={pointer:e.pointerId,x:e.clientX,y:e.clientY,ox:cmpPanX,oy:cmpPanY};
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove',e=>{
    if(dragStart?.pointer!==e.pointerId)return;
    cmpPanX=dragStart.ox+(e.clientX-dragStart.x);
    cmpPanY=dragStart.oy+(e.clientY-dragStart.y);
    renderComparePan();
  });
  stage.addEventListener('lostpointercapture',e=>{if(dragStart?.pointer===e.pointerId)dragStart=null;});
  return openCompare;
})();
click('inspect-pixel',async()=>{if(activeKey)await openPixelEditor(activeKey,false,false);});
click('inspect-edit-mcmeta',async()=>{if(current&&activeKey)await openTextureMcmeta(current,activeKey);});
click('inspect-project-open',async()=>{if(activeKey)await openPixelEditor(activeKey,!current?.present.includes(activeKey),false,'project');});
click('inspect-raw-open',async()=>{if(activeKey)await openPixelEditor(activeKey,false,false,'raw');});
click('inspect-draft-blank',async()=>{if(activeKey)await openPixelEditor(activeKey,true,false);});
click('inspect-draft-ref',async()=>{if(activeKey&&current)await beginTemplateDraft(current,activeKey);});
element('inspect-edit').onclick=()=>{if(activeKey)void request('openTexture',activeKey).catch(err=>text('notice',String(err)));};
element('inspect-reveal').onclick=()=>{if(activeKey)void request('revealTexture',activeKey).catch(err=>text('notice',String(err)));};
element('inspect-copy').onclick=async()=>{if(!activeKey)return;try{await request('copy',activeKey);text('notice',t('resource.pathCopied'));}catch(error){text('notice',String(error));}};
click('diagnose',async()=>{
  const res=await request<{checked:number;issues:Array<{severity:'error'|'warn';file:string;message:string}>}>('diagnose');
  showPanel('check',()=>{
    const details=res.issues.length?res.issues.map(item=>t('dialog.packCheck.issue',{severity:item.severity==='error'?t('dialog.packCheck.error'):t('dialog.packCheck.warning'),file:item.file,message:item.message})).join('\n\n'):t('dialog.packCheck.noIssues');
    return t('dialog.packCheck.summary',{checked:res.checked,count:res.issues.length,details});
  });
});
let dragDepth=0;
let internalDragActive=false;
window.addEventListener('dragstart',e=>{
  internalDragActive=true;
  try{e.dataTransfer?.setData('application/x-rpm-internal','1');}catch{}
},true);
window.addEventListener('dragend',()=>{
  internalDragActive=false;
  dragDepth=0;
  element('drop-overlay').hidden=true;
},true);
function isExternalFileDrag(e:DragEvent):boolean{
  if(internalDragActive)return false;
  const types=e.dataTransfer?Array.from(e.dataTransfer.types):[];
  if(!types.includes('Files')||types.includes('application/x-rpm-internal'))return false;
  return true;
}
window.addEventListener('dragenter',e=>{if(isExternalFileDrag(e)){dragDepth++;element('drop-overlay').hidden=false;}});
window.addEventListener('dragover',e=>{if(isExternalFileDrag(e))e.preventDefault();});
window.addEventListener('dragleave',()=>{if(internalDragActive)return;dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)element('drop-overlay').hidden=true;});
window.addEventListener('drop',e=>{
  const wasInternal=internalDragActive||Boolean(e.dataTransfer&&Array.from(e.dataTransfer.types).includes('application/x-rpm-internal'));
  internalDragActive=false;
  if(wasInternal){dragDepth=0;element('drop-overlay').hidden=true;return;}
  if(!isExternalFileDrag(e))return;
  e.preventDefault();dragDepth=0;element('drop-overlay').hidden=true;
  const file=e.dataTransfer?.files?.[0];if(!file||!window.studio.filePath)return;
  if((!current||currentScreenId==='library'&&currentWorkspaceMode==='draw')&&/\.(png|ase|aseprite)$/i.test(file.name)&&window.studio.openDroppedTexture){
    const pending=Array.from(e.dataTransfer!.files).filter(item=>/\.(png|ase|aseprite)$/i.test(item.name)).map(item=>window.studio.openDroppedTexture!(item));
    void task(async()=>openLocalTextures((await Promise.all(pending)).filter((item):item is LocalTexture=>Boolean(item))));
    return;
  }
  const filePath=window.studio.filePath(file);if(!filePath)return;
  void task(async()=>{
    const data=await request<SourceView>('dropSource',filePath);
    const baseName=data.path.split(/[\\/]/).pop()!.replace(/\.zip$/i,'');
    const fmtStr=Array.isArray(data.format)?data.format.join('.'):String(data.format??t('status.unknown'));
    await draft(true,{draft:true,importing:true,name:baseName,location:null,source:t('project.sourceSummary',{path:data.path,count:data.count,format:fmtStr}),description:data.description??'',format:data.format});
  });
});
(()=>{
  let activeTool:'rename'|'image-batch'|'mcmeta'='rename';
  let lastJobId='';
  let previewRevision=0;
  const previewButton=element<HTMLButtonElement>('tool-preview-btn'),executeButton=element<HTMLButtonElement>('tool-exec-btn');
  const invalidatePreview=()=>{
    previewRevision++;
    previewButton.disabled=!field('tool-target-dir').value.trim();
    executeButton.disabled=true;
    element('tool-preview-body').replaceChildren();
    text('tool-summary','');
  };
  element('tools-view').addEventListener('input',invalidatePreview);
  element('tools-view').addEventListener('change',invalidatePreview);
  invalidatePreview();
  const switchToolTab=(next:'rename'|'image-batch'|'mcmeta')=>{
    activeTool=next;
    element('tool-tab-rename').setAttribute('aria-pressed',String(next==='rename'));
    element('tool-tab-image').setAttribute('aria-pressed',String(next==='image-batch'));
    element('tool-tab-mcmeta').setAttribute('aria-pressed',String(next==='mcmeta'));
    element('tool-pane-rename').hidden=next!=='rename';
    element('tool-pane-image').hidden=next!=='image-batch';
    element('tool-pane-mcmeta').hidden=next!=='mcmeta';
    invalidatePreview();
  };
  element('tool-tab-rename').onclick=()=>switchToolTab('rename');
  element('tool-tab-image').onclick=()=>switchToolTab('image-batch');
  element('tool-tab-mcmeta').onclick=()=>switchToolTab('mcmeta');
  element<HTMLSelectElement>('tr-mode').onchange=()=>{
    const m=element<HTMLSelectElement>('tr-mode').value;
    element('tr-fix-fields').hidden=m!=='fix';
    element('tr-replace-fields').hidden=m==='fix';
  };
  element('tool-pick-dir').onclick=async()=>{
    const picked=await request<string|null>('pickToolDirectory',field('tool-target-dir').value||current?.root||'');
    if(picked){field('tool-target-dir').value=picked;invalidatePreview();}
  };
  const buildPayload=()=>{
    const targetDir=field('tool-target-dir').value.trim();
    const recursive=element<HTMLInputElement>('tool-recursive').checked;
    if(activeTool==='rename'){
      const mode=element<HTMLSelectElement>('tr-mode').value;
      return {
        targetDir,recursive,mode,
        prefix:field('tr-prefix').value,suffix:field('tr-suffix').value,
        find:field('tr-find').value,pattern:field('tr-find').value,
        replace:field('tr-replace').value,
        caseSensitive:element<HTMLInputElement>('tr-case').checked,
        replaceContent:element<HTMLInputElement>('tr-content').checked,
        extFilter:field('tr-ext').value.trim(),
      };
    }
    if(activeTool==='image-batch'){
      return {
        targetDir,recursive,
        autoCrop:element<HTMLInputElement>('ti-crop').checked,
        flipH:element<HTMLInputElement>('ti-fliph').checked,
        flipV:element<HTMLInputElement>('ti-flipv').checked,
        rotate:Number(element<HTMLSelectElement>('ti-rotate').value)||0,
        grayscale:element<HTMLInputElement>('ti-gray').checked,
        pixelScale:element<HTMLInputElement>('ti-scale-on').checked,
        scaleAlgo:element<HTMLSelectElement>('ti-scale-algo').value,
        scale:Number(element<HTMLSelectElement>('ti-scale-factor').value)||2,
        formatConvert:element<HTMLInputElement>('ti-fmt-on').checked,
        targetFormat:element<HTMLSelectElement>('ti-fmt-target').value,
      };
    }
    return {
      targetDir,recursive,
      action:element<HTMLSelectElement>('tm-action').value,
      frametime:Number(field('tm-frametime').value)||2,
      interpolate:element<HTMLInputElement>('tm-interp').checked,
      interpSteps:Number(field('tm-steps').value)||4,
    };
  };
  element('tool-preview-btn').onclick=()=>void task(async()=>{
    invalidatePreview();
    const revision=previewRevision;
    const res=await request<{items:{relSrc:string;relDst:string;ops?:string;textChanges?:number;conflict?:boolean;reason?:string}[];summary:string}>('toolPreview',activeTool,buildPayload());
    if(revision!==previewRevision)return;
    text('tool-summary',res.summary);
    const tbody=element('tool-preview-body');
    tbody.replaceChildren();
    if(!res.items.length){
      const tr=document.createElement('tr'),cell=tr.insertCell();cell.colSpan=3;cell.className='muted-note';cell.textContent=t('tool.noMatches');tbody.append(tr);
      element<HTMLButtonElement>('tool-exec-btn').disabled=true;
      return;
    }
    for(const item of res.items.slice(0,200)){
      const tr=document.createElement('tr');
      if(item.conflict)tr.className='conflict';
      const td1=document.createElement('td');td1.textContent=item.relSrc;
      const td2=document.createElement('td');td2.textContent=item.relDst;
      const td3=document.createElement('td');td3.textContent=item.conflict?(item.reason||t('tool.conflict')):(item.ops||(item.textChanges?t('tool.rename.replacedCount',{count:item.textChanges}):t('resource.rename')));
      tr.append(td1,td2,td3);tbody.append(tr);
    }
    element<HTMLButtonElement>('tool-exec-btn').disabled=false;
  });
  element('tool-exec-btn').onclick=()=>void task(async()=>{
    const payload=buildPayload(),tool=activeTool,revision=previewRevision;
    if(!payload.targetDir||executeButton.disabled)return;
    if(current&&await request<boolean>('toolProjectImpact',payload.targetDir)&&!await confirmDocumentClose({key:'dialog.unsaved.batch'},true))return;
    if(revision!==previewRevision)return;
    lastJobId=`job_${Date.now()}`;
    element('tool-cancel-btn').hidden=false;
    element<HTMLButtonElement>('tool-exec-btn').disabled=true;
    try{
      const res=await request<{summary:string;view:PackView|null}>('toolExecute',tool,{...payload,jobId:lastJobId});
      if(revision===previewRevision)text('tool-summary',res.summary);
      text('notice',res.summary);
      if(res.view){thumbCache.clear();showPack(res.view,false,false);}
    }finally{
      element('tool-cancel-btn').hidden=true;
      lastJobId='';
    }
  });
  element('tool-cancel-btn').onclick=()=>{if(lastJobId)void request('toolCancel',lastJobId);};

  // In-app case conversion shortcuts (Ctrl+Shift+U uppercase, Ctrl+Shift+L lowercase, Ctrl+Shift+K snake_case)
  window.addEventListener('keydown',e=>{
    if(!(e.ctrlKey||e.metaKey)||!e.shiftKey)return;
    const t=document.activeElement as HTMLInputElement|HTMLTextAreaElement|null;
    if(!t||(t.tagName!=='INPUT'&&t.tagName!=='TEXTAREA'))return;
    if(t.tagName==='INPUT'&&!['text','search','url'].includes((t as HTMLInputElement).type))return;
    const k=e.key.toLowerCase();
    if(k!=='u'&&k!=='l'&&k!=='k')return;
    e.preventDefault();
    const start=t.selectionStart??0,end=t.selectionEnd??t.value.length;
    const hasSel=end>start;
    const seg=hasSel?t.value.slice(start,end):t.value;
    const next=k==='u'?seg.toUpperCase():k==='l'?seg.toLowerCase():seg.replace(/([a-z0-9])([A-Z])/g,'$1_$2').replace(/[\s-]+/g,'_').toLowerCase();
    t.value=hasSel?(t.value.slice(0,start)+next+t.value.slice(end)):next;
    t.dispatchEvent(new Event('input',{bubbles:true}));
  });
})();
(()=>{
  const dlg=()=>element<HTMLDialogElement>('new-texture-dialog');
  const nsEl=()=>field('nt-ns');
  const dirEl=()=>field('nt-dir');
  const nameEl=()=>field('nt-name');
  const wEl=()=>field('nt-w');
  const hEl=()=>field('nt-h');
  const errEl=()=>element('nt-err');
  const showErr=(msg:string)=>{errEl().textContent=msg;errEl().hidden=!msg;};
  const buildKey=()=>{
    const ns=(nsEl().value.trim()||'minecraft').toLowerCase();
    const dir=dirEl().value.trim().replace(/\\/g,'/').replace(/^\/+|\/+$/g,'').toLowerCase();
    const raw=nameEl().value.trim().toLowerCase();
    const fname=raw?(raw.endsWith('.png')?raw:`${raw}.png`):'new_texture.png';
    return {ns,dir,raw,fname,key:`assets/${ns}/textures/${dir?`${dir}/`:''}${fname}`};
  };
  const updatePreview=()=>{text('nt-preview',current?buildKey().key:nameEl().value.trim());showErr('');};
  const openDialog=()=>{
    for(const id of ['nt-ns','nt-dir'])field(id).closest<HTMLElement>('.size-row')!.hidden=!current;
    const dl=element('nt-ns-list');
    const nsSet=new Set<string>(['minecraft',...(current?.namespaces||[])]);
    dl.replaceChildren(...[...nsSet].sort().map(n=>{const o=document.createElement('option');o.value=n;return o;}));
    const {namespace,folder}=packBrowserLocation();
    nsEl().value=namespace;
    dirEl().value=folder||'item';
    nameEl().value='';
    updatePreview();
    if(!dlg().open)dlg().showModal();
    nameEl().focus();
  };
  const submit=async()=>{
    if(!window.pixelEditor)return;
    const {ns,dir,raw,fname,key}=buildKey();
    if(!raw){showErr(t('dialog.texture.filenameRequired'));nameEl().focus();return;}
    const w=Math.max(1,Math.min(4096,Math.round(Number(wEl().value)||16)));
    const h=Math.max(1,Math.min(4096,Math.round(Number(hEl().value)||16)));
    const bgMode=(document.querySelector<HTMLInputElement>('input[name="nt-bg"]:checked')?.value)||'transparent';
    const initBg=bgMode==='white'?'#ffffff':bgMode==='bg'?(window.pixelEditor.getBgColor()||'#000000'):null;
    if(!current){
      const displayName=nameEl().value.trim();
      if(/[<>:"/\\|?*\x00-\x1f]/.test(displayName)){showErr(t('dialog.texture.filenameInvalid'));return;}
      dlg().close();setWorkspaceMode('draw');
      await openEditorViewport({key:`untitled:${crypto.randomUUID()}`,source:'untitled',displayName,srcUrl:null,refUrl:null,
        initWidth:w,initHeight:h,initBg,initDirty:true,onSave:async()=>{}});
      return;
    }
    if(!/^[a-z0-9._-]+$/.test(ns)){showErr(t('dialog.texture.namespaceInvalid'));nsEl().focus();return;}
    if(dir&&(dir.includes('..')||!/^[a-z0-9._/-]+$/.test(dir))){showErr(t('dialog.texture.directoryInvalid'));dirEl().focus();return;}
    if(!/^[a-z0-9._-]+\.png$/.test(fname)){showErr(t('dialog.texture.filenameInvalid'));nameEl().focus();return;}
    if(current.present.includes(key)){showErr(t('dialog.texture.fileExists'));nameEl().focus();return;}
    if(textureProjects.has(key)){showErr(t('dialog.texture.projectExists'));return;}
    const view=current;
    dlg().close();
    setWorkspaceMode('draw');
    if(!await openEditorViewport({
      key,source:'project',srcUrl:null,refUrl:null,metaText:null,project:projectEditorOptions(view,key,false),mode:view.legacy?'raw':'project',
      initWidth:w,initHeight:h,initBg,initDirty:true,
      onSave:async(savedKey,dataUrl)=>{
        invalidateThumb(savedKey,view);
        if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
        const updated=await request<PackView>('saveTexture',savedKey,dataUrl,view.root,view.version);
        if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
        showPack(updated,false,false);
        text('notice',t('resource.textureSaved'));
        if(activeKey===savedKey)void inspectTexture(savedKey,false);
      },
      onSaveMeta:async(savedKey,nextMeta)=>{await request('saveTextureMeta',savedKey,nextMeta);},
      onClose:()=>setWorkspaceMode('manage')
    }))return;
    renderWorkbenchResources();
    text('notice',t('editor.newTextureCreated',{name:fname}));
  };
  for(const id of ['nt-ns','nt-dir','nt-name']){
    field(id).addEventListener('input',updatePreview);
    field(id).addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void submit();}});
  }
  for(const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('#new-texture-dialog button[data-nt-size]'))){
    btn.onclick=()=>{const s=btn.dataset.ntSize||'16';wEl().value=s;hEl().value=s;};
  }
  element('nt-ok').onclick=()=>void submit();
  element('nt-cancel').onclick=()=>dlg().close();
  element('nt-close').onclick=()=>dlg().close();
  element('wb-empty-new').onclick=openDialog;
  window.addEventListener('keydown',e=>{
    if(element('draw-workbench').hidden||window.pixelEditor?.activeKey()||e.defaultPrevented)return;
    const tag=(e.target as HTMLElement|null)?.tagName;
    if(tag==='INPUT'||tag==='TEXTAREA')return;
    if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='n'){
      e.preventDefault();openDialog();
    }
  });
  window.pixelEditor?.setNewFileHandler(openDialog);
})();
let packInfoState:PackInfoData|null=null;
let packTranslations:Record<string,string>={};
let packInfoRoot:string|null=null;
let packInfoLoad=0;
let packDescMode:'text'|'json'='text';
type OverlayRowDraft={directory:string;minFmt:string;maxFmt:string;original?:any};
type FilterRowDraft={namespace:string;path:string;original?:any};
type LangRowDraft={code:string;name:string;region:string;bidirectional:boolean;original?:any};
let piOverlaysDraft:OverlayRowDraft[]=[];
let piFilterDraft:FilterRowDraft[]=[];
let piLangDraft:LangRowDraft[]=[];
let piBaseline:{description:string;mode:'text'|'json';syncAuthor:boolean;overlays:string;filter:string;language:string}|null=null;

element('pi-desc-fmt-bar').append(
  window.mcFormat.createFormatToolbar(()=>element<HTMLTextAreaElement>('pi-desc-input'),{
    allowHex:true,
    onHexInsert:(hex:string)=>{
      if(packDescMode!=='json'){
        const raw=element<HTMLTextAreaElement>('pi-desc-input').value;
        packDescMode='json';
        syncPackDescModeButtons();
        element<HTMLTextAreaElement>('pi-desc-input').value=JSON.stringify({text:window.mcFormat.stripFormatting(raw)||current?.name||'',color:hex},null,2);
      }else{
        const ta=element<HTMLTextAreaElement>('pi-desc-input');
        try{
          const parsed=JSON.parse(ta.value);
          if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)){
            parsed.color=hex;
            ta.value=JSON.stringify(parsed,null,2);
          }
        }catch{}
      }
      syncPackLivePreview();
    }
  })
);

function formatTupleToInput(val:unknown):string{
  if(Array.isArray(val)&&val.length)return val.join('.');
  if(typeof val==='number'&&Number.isFinite(val))return String(val);
  return '';
}
function parseTupleFromInput(raw:string):number|[number,number]|null{
  const clean=raw.trim();
  if(!clean)return null;
  if(/^\d+$/.test(clean)&&Number(clean)<=0x7fffffff)return Number(clean);
  const m=/^(\d+)\.(\d+)$/.exec(clean);
  if(m&&Number(m[1])<=0x7fffffff&&Number(m[2])<=0x7fffffff)return [Number(m[1]),Number(m[2])];
  return null;
}
type PackFormatDraft=number|[number,number];
const packFormatMajor=(value:PackFormatDraft)=>typeof value==='number'?value:value[0];
function readPackFormatDraft(textValue:string,rangeError:string,legacy=false):PackFormatDraft{
  const value=parseTupleFromInput(textValue);
  if(value===null||legacy&&typeof value!=='number')throw new Error(rangeError);
  return value;
}
function checkPackFormatDraft(min:PackFormatDraft,max:PackFormatDraft,rangeError:string):void{
  const lower=packFormatMajor(min),upper=packFormatMajor(max);
  if(lower>upper||lower===upper&&typeof max!=='number'&&(typeof min==='number'?0:min[1])>max[1])throw new Error(rangeError);
}
function packLegacyBounds(original:unknown,min:number,max:number):unknown{
  const [oldMin,oldMax]=extractSupportedBounds(original);
  if(oldMin===String(min)&&oldMax===String(max))return original;
  if(Array.isArray(original))return [min,max];
  if(original&&typeof original==='object')return {...original,min_inclusive:min,max_inclusive:max};
  return min===max?min:[min,max];
}
function overlayDraft(entry:any):OverlayRowDraft{
  const [legacyMin,legacyMax]=extractSupportedBounds(entry?.formats);
  return {directory:String(entry?.directory??''),minFmt:formatTupleToInput(entry?.min_format)||legacyMin,
    maxFmt:formatTupleToInput(entry?.max_format)||legacyMax,original:entry};
}
function extractSupportedBounds(sup:unknown):[string,string]{
  if(typeof sup==='number')return [String(sup),String(sup)];
  if(Array.isArray(sup)&&sup.length>=2)return [String(sup[0]),String(sup[1])];
  if(sup&&typeof sup==='object'){
    const o=sup as Record<string,unknown>;
    return [o.min_inclusive!==undefined?String(o.min_inclusive):'',o.max_inclusive!==undefined?String(o.max_inclusive):''];
  }
  return ['',''];
}
function syncPackDescModeButtons():void{
  element('pi-desc-mode-text').setAttribute('aria-pressed',String(packDescMode==='text'));
  element('pi-desc-mode-json').setAttribute('aria-pressed',String(packDescMode==='json'));
}
element('pi-desc-mode-text').onclick=()=>{
  if(packDescMode==='text')return;
  const ta=element<HTMLTextAreaElement>('pi-desc-input');
  packDescMode='text';
  syncPackDescModeButtons();
  ta.value=window.mcFormat.stripFormatting(ta.value);
  syncPackLivePreview();
};
element('pi-desc-mode-json').onclick=()=>{
  if(packDescMode==='json')return;
  const ta=element<HTMLTextAreaElement>('pi-desc-input');
  packDescMode='json';
  syncPackDescModeButtons();
  const plain=ta.value;
  ta.value=JSON.stringify({text:plain},null,2);
  syncPackLivePreview();
};
function syncPackLivePreview():void{
  const nameVal=field('pi-name').value.trim()||current?.name||'Resource Pack';
  const authorVal=field('pi-author').value.trim();
  const descRaw=element<HTMLTextAreaElement>('pi-desc-input').value;
  text('pi-preview-title',nameVal);
  const authorBadge=element('pi-preview-author');
  if(authorVal){authorBadge.hidden=false;authorBadge.textContent=t('packInfo.byAuthor',{author:authorVal});}
  else{authorBadge.hidden=true;}
  const descBox=element('pi-preview-desc'),warnEl=element('pi-desc-warn');
  warnEl.hidden=true;
  let descValue:unknown=descRaw;
  if(packDescMode==='json'){
    try{
      descValue=JSON.parse(descRaw||'""');
      if(packInfoState&&!packInfoState.versionFeatures.jsonTextDescription&&typeof descValue==='object'){
        warnEl.hidden=false;warnEl.textContent=t('project.diagnose.stringDescriptionOnly');
      }else if(packInfoState&&!packInfoState.versionFeatures.hexTextColors&&/#[0-9a-fA-F]{6}/.test(descRaw)){
        warnEl.hidden=false;warnEl.textContent=t('project.diagnose.unsupportedHexColor');
      }
    }catch{
      warnEl.hidden=false;warnEl.textContent=t('resource.error.json');
    }
  }
  window.mcFormat.renderFormatted(descBox,descValue,{defaultColor:'#AAAAAA',translations:packTranslations});
  const pf=field('pi-pack-format').value.trim(),minF=field('pi-min-format').value.trim(),maxF=field('pi-max-format').value.trim();
  text('pi-compat-pill',minF||maxF?`${minF||'?'} - ${maxF||'?'}`:(pf?`format ${pf}`:'-'));
}
for(const id of ['pi-name','pi-author','pi-desc-input','pi-pack-format','pi-sup-min','pi-sup-max','pi-min-format','pi-max-format']){
  element(id).addEventListener('input',syncPackLivePreview);
}
function renderPackFeatureMatrix(features:VersionFeatures):void{
  const host=element('pi-feature-list');
  const fmtStr=features.majorMinorFormat?`${features.major}.${features.minor}`:String(features.major||'?');
  text('pi-official-fmt-tag',`format ${fmtStr}`);
  text('pi-format-hint',features.majorMinorFormat?t('packInfo.formatHintModern'):features.packOverlays?t('packInfo.formatHintRange'):t('packInfo.formatHintLegacy'));
  const items:Array<[string,boolean]>=[
    ['packInfo.feat.lowercase',features.lowercasePaths],
    ['packInfo.feat.flattened',features.flattenedTextures],
    ['packInfo.feat.jsonLang',features.langFormat==='json'],
    ['packInfo.feat.hexColor',features.hexTextColors],
    ['packInfo.feat.filter',features.packFilter],
    ['packInfo.feat.atlases',features.atlases],
    ['packInfo.feat.overlays',features.packOverlays],
    ['packInfo.feat.guiSprites',features.guiSprites],
    ['packInfo.feat.postEffect',features.postEffect],
    ['packInfo.feat.itemsModel',features.clientItemsAndEquipment],
  ];
  host.replaceChildren(...items.map(([k,ok])=>{
    const span=document.createElement('span');
    span.className='pi-feat-chip'+(ok?' supported':'');
    span.textContent=t(k);
    return span;
  }));
}
function renderPiOverlays():void{
  const list=element('pi-overlays-list');list.replaceChildren();
  if(!piOverlaysDraft.length){
    const empty=document.createElement('p');empty.className='pi-dyn-empty';empty.textContent=t('packInfo.noOverlays');
    list.append(empty);return;
  }
  piOverlaysDraft.forEach((row,idx)=>{
    const el=document.createElement('div');el.className='pi-dyn-row';
    const dirInp=document.createElement('input');dirInp.type='text';dirInp.placeholder='overlay_dir';dirInp.value=row.directory;dirInp.spellcheck=false;
    dirInp.oninput=()=>{row.directory=dirInp.value.trim();};
    const minInp=document.createElement('input');minInp.type='text';minInp.placeholder=t('packInfo.minShort');minInp.value=row.minFmt;minInp.spellcheck=false;
    minInp.oninput=()=>{row.minFmt=minInp.value.trim();};
    const maxInp=document.createElement('input');maxInp.type='text';maxInp.placeholder=t('packInfo.maxShort');maxInp.value=row.maxFmt;maxInp.spellcheck=false;
    maxInp.oninput=()=>{row.maxFmt=maxInp.value.trim();};
    const jumpBtn=document.createElement('button');jumpBtn.type='button';jumpBtn.className='btn-sm';jumpBtn.textContent=t('packInfo.openOverlayFiles');
    jumpBtn.onclick=()=>{
      if(!row.directory)return;
      setWorkspaceMode('manage');
      const tab=activePackBrowser();
      if(tab){
        tab.state.overlay=row.directory;tab.state.query='';
        resourceDock?.activate(tab.id);
        resourceBrowsers.get(tab.id)?.browser.navigate(row.directory);
      }
    };
    const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='icon-btn sm';delBtn.innerHTML=window.i18n.icon('trash');
    delBtn.title=t('resource.delete');
    delBtn.onclick=()=>{piOverlaysDraft.splice(idx,1);renderPiOverlays();};
    el.append(dirInp,minInp,maxInp,jumpBtn,delBtn);
    list.append(el);
  });
}
function renderPiFilters():void{
  const list=element('pi-filter-list');list.replaceChildren();
  if(!piFilterDraft.length){
    const empty=document.createElement('p');empty.className='pi-dyn-empty';empty.textContent=t('packInfo.noFilters');
    list.append(empty);return;
  }
  piFilterDraft.forEach((row,idx)=>{
    const el=document.createElement('div');el.className='pi-dyn-row';
    const nsInp=document.createElement('input');nsInp.type='text';nsInp.placeholder='namespace (regex)';nsInp.value=row.namespace;nsInp.spellcheck=false;
    nsInp.oninput=()=>{row.namespace=nsInp.value;};
    const pathInp=document.createElement('input');pathInp.type='text';pathInp.placeholder='path (regex)';pathInp.value=row.path;pathInp.spellcheck=false;
    pathInp.oninput=()=>{row.path=pathInp.value;};
    const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='icon-btn sm';delBtn.innerHTML=window.i18n.icon('trash');
    delBtn.onclick=()=>{piFilterDraft.splice(idx,1);renderPiFilters();};
    el.append(nsInp,pathInp,delBtn);
    list.append(el);
  });
}
function renderPiLanguages():void{
  const list=element('pi-lang-list');list.replaceChildren();
  if(!piLangDraft.length){
    const empty=document.createElement('p');empty.className='pi-dyn-empty';empty.textContent=t('packInfo.noCustomLangs');
    list.append(empty);return;
  }
  piLangDraft.forEach((row,idx)=>{
    const el=document.createElement('div');el.className='pi-dyn-row';
    const codeInp=document.createElement('input');codeInp.type='text';codeInp.placeholder='zh_meme';codeInp.value=row.code;codeInp.spellcheck=false;
    codeInp.oninput=()=>{row.code=codeInp.value.trim().toLowerCase();};
    const nameInp=document.createElement('input');nameInp.type='text';nameInp.placeholder='Language Name';nameInp.value=row.name;
    nameInp.oninput=()=>{row.name=nameInp.value;};
    const regInp=document.createElement('input');regInp.type='text';regInp.placeholder='Region';regInp.value=row.region;
    regInp.oninput=()=>{row.region=regInp.value;};
    const bidi=document.createElement('label');bidi.className='ed-check';
    const bidiCheck=document.createElement('input');bidiCheck.type='checkbox';bidiCheck.checked=row.bidirectional;
    bidiCheck.style.minWidth='0';bidiCheck.style.height='auto';
    bidiCheck.onchange=()=>{row.bidirectional=bidiCheck.checked;};
    bidi.append(bidiCheck,t('packInfo.langBidirectional'));
    const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='icon-btn sm';delBtn.innerHTML=window.i18n.icon('trash');
    delBtn.onclick=()=>{piLangDraft.splice(idx,1);renderPiLanguages();};
    el.append(codeInp,nameInp,regInp,bidi,delBtn);
    list.append(el);
  });
}
element('pi-add-overlay').onclick=()=>{
  const f=packInfoState?.versionFeatures;
  const defFmt=f?(f.majorMinorFormat?`${f.major}.${f.minor}`:String(f.major||46)):'46';
  piOverlaysDraft.push({directory:`overlay_${piOverlaysDraft.length+1}`,minFmt:defFmt,maxFmt:defFmt});
  renderPiOverlays();
};
element('pi-add-filter').onclick=()=>{
  piFilterDraft.push({namespace:'minecraft',path:'recipes/.*'});
  renderPiFilters();
};
element('pi-add-lang').onclick=()=>{
  piLangDraft.push({code:'custom_lang',name:'Custom',region:'World',bidirectional:false});
  renderPiLanguages();
};
function renderCoverPreviewUI(cover:PackCoverData):void{
  const img=element<HTMLImageElement>('pi-preview-img'),fb=element('pi-preview-fallback');
  if(cover?.dataUrl){
    img.src=cover.dataUrl;img.hidden=false;fb.hidden=true;
    text('pi-cover-meta',`${cover.width}×${cover.height} · ${formatBytesShort(cover.size)}`);
  }else{
    img.hidden=true;img.removeAttribute('src');fb.hidden=false;
    text('pi-cover-meta',()=>t('packInfo.noCover'));
  }
  element<HTMLButtonElement>('pi-cover-delete').disabled=!cover;
}
async function loadPackInfoStudio():Promise<void>{
  const view=current;if(!view)return;
  const load=++packInfoLoad;
  packInfoState=null;packInfoRoot=null;piBaseline=null;
  text('pi-status','');
  try{
    const ctx={root:view.root,version:view.version};
    const [info,cover,language]=await Promise.all([
      request<PackInfoData>('pack:getInfo',ctx),
      request<PackCoverData>('pack:getCover',ctx),
      request<McLangView>('mcLang:open',ctx,field('mc-lang-namespace').value,field('mc-lang-code').value.toLowerCase()).catch(()=>null),
    ]);
    if(load!==packInfoLoad||current?.root!==view.root||current.version!==view.version)return;
    packTranslations=language?{...language.template,...(language.resourceRev!==null?language.overrides:language.sharedActive?language.sharedOverrides:{})}:{};
    packInfoState=info;
    packInfoRoot=view.root;
    field('pi-name').value=info.name||'';
    field('pi-author').value=info.author||'';
    const syncAuthor=info.packMeta?.author!==undefined||!info.author;
    element<HTMLInputElement>('pi-sync-author').checked=syncAuthor;
    const desc=info.packMeta?.pack?.description;
    if(desc&&typeof desc==='object'){
      packDescMode='json';
      element<HTMLTextAreaElement>('pi-desc-input').value=JSON.stringify(desc,null,2);
    }else{
      packDescMode='text';
      element<HTMLTextAreaElement>('pi-desc-input').value=typeof desc==='string'?desc:'';
    }
    syncPackDescModeButtons();
    const packObj=info.packMeta?.pack||{};
    field('pi-pack-format').value=packObj.pack_format!==undefined?String(packObj.pack_format):'';
    const [sMin,sMax]=extractSupportedBounds(packObj.supported_formats);
    field('pi-sup-min').value=sMin;field('pi-sup-max').value=sMax;
    field('pi-min-format').value=formatTupleToInput(packObj.min_format);
    field('pi-max-format').value=formatTupleToInput(packObj.max_format);

    const rawOverlays=Array.isArray(info.packMeta?.overlays?.entries)?info.packMeta.overlays.entries:[];
    piOverlaysDraft=rawOverlays.map(overlayDraft);
    const rawFilters=Array.isArray(info.packMeta?.filter?.block)?info.packMeta.filter.block:[];
    piFilterDraft=rawFilters.map((b:any)=>({namespace:String(b?.namespace??''),path:String(b?.path??''),original:b}));
    const rawLangs=info.packMeta?.language&&typeof info.packMeta.language==='object'?Object.entries(info.packMeta.language):[];
    piLangDraft=rawLangs.map(([code,spec]:[string,any])=>({
      code,name:String(spec?.name??''),region:String(spec?.region??''),bidirectional:Boolean(spec?.bidirectional),original:spec
    }));
    piBaseline={description:element<HTMLTextAreaElement>('pi-desc-input').value,mode:packDescMode,syncAuthor,
      overlays:JSON.stringify(piOverlaysDraft),filter:JSON.stringify(piFilterDraft),language:JSON.stringify(piLangDraft)};

    renderPackFeatureMatrix(info.versionFeatures);
    renderPiOverlays();renderPiFilters();renderPiLanguages();
    renderCoverPreviewUI(cover);
    syncPackLivePreview();
  }catch(err){
    if(load===packInfoLoad&&current?.root===view.root&&current.version===view.version)text('pi-status',String(err));
  }
}
element('pi-reset-fmt-btn').onclick=()=>{
  const f=packInfoState?.versionFeatures;if(!f)return;
  if(f.majorMinorFormat){
    field('pi-min-format').value=`${f.major}.${f.minor}`;
    field('pi-max-format').value=`${f.major}.${f.minor}`;
    field('pi-pack-format').value='';
    field('pi-sup-min').value='';field('pi-sup-max').value='';
  }else{
    field('pi-pack-format').value=String(f.major||46);
    field('pi-min-format').value='';field('pi-max-format').value='';
  }
  syncPackLivePreview();
};
element('pi-raw-btn').onclick=()=>{
  if(current)void editResourceText(current,'pack.mcmeta');
};
element('pi-save-btn').onclick=async()=>{
  const view=current,state=packInfoState,baseline=piBaseline;
  if(!view||!state||!baseline||view.root!==packInfoRoot||view.version!==state.version)return;
  const sameView=()=>current?.root===view.root&&current.version===view.version&&packInfoState===state;
  const btn=element<HTMLButtonElement>('pi-save-btn');btn.disabled=true;
  try{
    const rawDesc=element<HTMLTextAreaElement>('pi-desc-input').value,original=state.packMeta;
    const oldPack=original.pack??{},packPayload:Record<string,unknown>={},payload:Record<string,unknown>={};
    if(rawDesc!==baseline.description||packDescMode!==baseline.mode){
      const description=packDescMode==='json'?JSON.parse(rawDesc||'""'):rawDesc;
      if(JSON.stringify(description)!==JSON.stringify(oldPack.description))packPayload.description=description;
    }
    const rangeError=t('project.diagnose.invalidFormatRange'),legacyError=t('project.diagnose.invalidSupportedFormats');
    const pfStr=field('pi-pack-format').value.trim();
    const supMinStr=field('pi-sup-min').value.trim(),supMaxStr=field('pi-sup-max').value.trim();
    const minStr=field('pi-min-format').value.trim(),maxStr=field('pi-max-format').value.trim();
    const minChanged=minStr!==formatTupleToInput(oldPack.min_format),maxChanged=maxStr!==formatTupleToInput(oldPack.max_format);
    const packFormatChanged=pfStr!==String(oldPack.pack_format??'');
    const [oldSupMin,oldSupMax]=extractSupportedBounds(oldPack.supported_formats);
    const supportedChanged=supMinStr!==oldSupMin||supMaxStr!==oldSupMax;
    if(packFormatChanged)packPayload.pack_format=pfStr?readPackFormatDraft(pfStr,rangeError,true):null;
    if(supportedChanged){
      if(supMinStr||supMaxStr){
        const min=packFormatMajor(readPackFormatDraft(supMinStr,legacyError,true));
        const max=packFormatMajor(readPackFormatDraft(supMaxStr,legacyError,true));
        checkPackFormatDraft(min,max,legacyError);
        packPayload.supported_formats=packLegacyBounds(oldPack.supported_formats,min,max);
      }else packPayload.supported_formats=null;
    }
    if(minChanged||maxChanged||state.versionFeatures.majorMinorFormat&&(packFormatChanged||supportedChanged)){
      if(minStr||maxStr||state.versionFeatures.majorMinorFormat){
        const minTuple=readPackFormatDraft(minStr,rangeError),maxTuple=readPackFormatDraft(maxStr,rangeError);
        checkPackFormatDraft(minTuple,maxTuple,rangeError);
        if(minChanged)packPayload.min_format=minTuple;
        if(maxChanged)packPayload.max_format=maxTuple;
        const minMaj=packFormatMajor(minTuple),maxMaj=packFormatMajor(maxTuple);
        if(state.versionFeatures.majorMinorFormat&&minMaj<=64){
          if(!pfStr)packPayload.pack_format=minMaj;
          if(!supMinStr&&!supMaxStr)packPayload.supported_formats=[minMaj,Math.min(64,maxMaj)];
        }
        if(state.versionFeatures.majorMinorFormat&&minMaj>=65&&(supMinStr||supMaxStr))throw new Error(legacyError);
      }else{
        if(minChanged)packPayload.min_format=null;
        if(maxChanged)packPayload.max_format=null;
      }
    }
    if(packFormatChanged&&!state.versionFeatures.majorMinorFormat&&!pfStr)throw new Error(rangeError);
    if((packFormatChanged||supportedChanged)&&pfStr&&supMinStr&&supMaxStr){
      const [min,max,format]=[supMinStr,supMaxStr,pfStr].map(value=>packFormatMajor(readPackFormatDraft(value,legacyError,true)));
      if(format<min||format>max)throw new Error(legacyError);
    }
    if(Object.keys(packPayload).length)payload.pack=packPayload;
    const name=field('pi-name').value.trim(),author=field('pi-author').value.trim();
    const syncAuthor=element<HTMLInputElement>('pi-sync-author').checked;
    if(name!==state.name&&name)payload.name=name;
    if(author!==state.author||syncAuthor&&!baseline.syncAuthor&&Boolean(author)){
      payload.author=author;
      payload.syncAuthorToPackMeta=syncAuthor;
    }
    if(JSON.stringify(piOverlaysDraft)!==baseline.overlays){
      const entries=piOverlaysDraft.map(row=>{
        const originalRow=overlayDraft(row.original);
        if(row.original!==undefined&&row.directory===originalRow.directory&&row.minFmt===originalRow.minFmt&&row.maxFmt===originalRow.maxFmt)return row.original;
        if(!/^[-_A-Za-z0-9.]+$/.test(row.directory)||row.directory.endsWith('.')||/^(assets|\.rpm-projects)$/i.test(row.directory))throw new Error(t('project.diagnose.invalidOverlayDir'));
        const entry={...row.original,directory:row.directory};
        if(row.original!==undefined&&row.minFmt===originalRow.minFmt&&row.maxFmt===originalRow.maxFmt)return entry;
        const error=t('project.diagnose.invalidOverlayRange',{directory:row.directory});
        const modern=state.versionFeatures.majorMinorFormat||entry.min_format!==undefined||entry.max_format!==undefined;
        const min=readPackFormatDraft(row.minFmt,error,!modern),max=readPackFormatDraft(row.maxFmt,error,!modern);
        checkPackFormatDraft(min,max,error);
        const low=packFormatMajor(min),high=packFormatMajor(max);
        if(modern){
          if(entry.min_format===undefined||row.minFmt!==originalRow.minFmt)entry.min_format=min;
          if(entry.max_format===undefined||row.maxFmt!==originalRow.maxFmt)entry.max_format=max;
        }else entry.formats=packLegacyBounds(entry.formats,low,high);
        return entry;
      });
      const modern=state.versionFeatures.majorMinorFormat||entries.some(entry=>entry?.min_format!==undefined||entry?.max_format!==undefined);
      if(modern){
        const ranges=entries.map(entry=>{
          const row=overlayDraft(entry),error=t('project.diagnose.invalidOverlayRange',{directory:row.directory});
          const min=readPackFormatDraft(row.minFmt,error),max=readPackFormatDraft(row.maxFmt,error);
          checkPackFormatDraft(min,max,error);
          return {entry,min,max};
        });
        const needsLegacy=ranges.some(({min})=>packFormatMajor(min)<65);
        for(const [index,{entry,min,max}] of ranges.entries()){
          const result={...entry};
          result.min_format??=min;
          result.max_format??=max;
          const draft=piOverlaysDraft[index],old=overlayDraft(draft.original);
          const rangeChanged=draft.minFmt!==old.minFmt||draft.maxFmt!==old.maxFmt;
          if(needsLegacy)result.formats=entry.formats!==undefined&&!rangeChanged
            ?entry.formats:packLegacyBounds(entry.formats,packFormatMajor(min),packFormatMajor(max));
          else delete result.formats;
          entries[index]=result;
        }
      }
      const {entries:previousEntries,...extra}=original.overlays??{};
      payload.overlays=entries.length||Object.keys(extra).length?{...extra,entries}:null;
      payload.ensureOverlayDirs=entries.some((entry:any)=>!previousEntries?.some?.((previous:any)=>previous?.directory===entry?.directory));
    }
    if(JSON.stringify(piFilterDraft)!==baseline.filter){
      const block=piFilterDraft.map(row=>{
        if(row.original!==undefined&&row.namespace===String(row.original?.namespace??'')&&row.path===String(row.original?.path??''))return row.original;
        const item={...row.original};
        for(const key of ['namespace','path'] as const){
          if(row[key]===String(row.original?.[key]??''))continue;
          if(row[key])item[key]=row[key];else delete item[key];
        }
        return Object.keys(item).length?item:undefined;
      }).filter(item=>item!==undefined);
      const {block:previousBlock,...extra}=original.filter??{};
      payload.filter=block.length||Object.keys(extra).length?{...extra,block}:null;
    }
    if(JSON.stringify(piLangDraft)!==baseline.language){
      const rows:Array<[string,unknown]>=[];
      const codes=new Set<string>();
      for(const row of piLangDraft){
        if(!row.code||codes.has(row.code))throw new Error(t('packInfo.langCodeInvalid'));
        codes.add(row.code);
        if(row.original!==undefined&&row.name===String(row.original?.name??'')&&row.region===String(row.original?.region??'')&&row.bidirectional===Boolean(row.original?.bidirectional)){
          rows.push([row.code,row.original]);
          continue;
        }
        const item={...row.original};
        if(row.original===undefined||row.name!==String(row.original?.name??''))item.name=row.name||row.code;
        if(row.original===undefined||row.region!==String(row.original?.region??''))item.region=row.region||'World';
        if(row.original===undefined||row.bidirectional!==Boolean(row.original?.bidirectional))item.bidirectional=row.bidirectional;
        rows.push([row.code,item]);
      }
      payload.language=rows.length?Object.fromEntries(rows):null;
    }
    if(!Object.keys(payload).length)return;
    const res=await request<{info:PackInfoData;view:PackView}>('pack:saveInfo',{root:view.root,version:view.version},payload,state.packMetaRev);
    if(!sameView())return;
    showPack(res.view,false);
    await loadPackInfoStudio();
    if(current?.root===view.root&&current.version===view.version){
      text('pi-status',()=>t('packInfo.savedNotice'));
      text('notice',()=>t('packInfo.savedNotice'));
    }
  }catch(err){
    if(sameView())text('pi-status',String(err));
  }finally{btn.disabled=false;}
};
function selectedCoverResize():number|undefined{
  const v=Number(element<HTMLSelectElement>('pi-cover-size').value);
  return v>0?v:undefined;
}
element('pi-cover-pick').onclick=async()=>{
  if(!current)return;
  try{
    const res=await request<{cover:PackCoverData;view:PackView}|null>('pack:pickCover',{root:current.root,version:current.version},selectedCoverResize());
    if(!res)return;
    invalidateThumb('pack.png',current);
    renderCoverPreviewUI(res.cover);
    showPack(res.view,false);
    text('notice',()=>t('packInfo.coverUpdated'));
  }catch(err){text('pi-status',String(err));}
};
element('pi-cover-paste').onclick=async()=>{
  if(!current)return;
  try{
    const clip=await request<string|null>('readClipboardPng');
    if(!clip){text('pi-status',()=>t('packInfo.clipboardEmpty'));return;}
    const res=await request<{cover:PackCoverData;view:PackView}>('pack:saveCover',{root:current.root,version:current.version},clip,selectedCoverResize());
    invalidateThumb('pack.png',current);
    renderCoverPreviewUI(res.cover);
    showPack(res.view,false);
    text('notice',()=>t('packInfo.coverUpdated'));
  }catch(err){text('pi-status',String(err));}
};
element('pi-cover-delete').onclick=async()=>{
  if(!current)return;
  try{
    const res=await request<{view:PackView}>('pack:deleteCover',{root:current.root,version:current.version});
    invalidateThumb('pack.png',current);
    renderCoverPreviewUI(null);
    showPack(res.view,false);
    text('notice',()=>t('packInfo.coverRemoved'));
  }catch(err){text('pi-status',String(err));}
};
element('pi-cover-draw').onclick=async()=>{
  const view=current;if(!view||!window.pixelEditor)return;
  const cover=await request<PackCoverData>('pack:getCover',{root:view.root,version:view.version}).catch(()=>null);
  const targetSize=selectedCoverResize()||64;
  setWorkspaceMode('draw');
  await openEditorViewport({
    key:'pack.png',source:'project',
    srcUrl:cover?.dataUrl??null,
    refUrl:null,
    metaText:null,
    mode:'raw',
    initWidth:targetSize,
    initHeight:targetSize,
    initBg:null,
    initDirty:!cover,
    onSave:async(_savedKey,dataUrl)=>{
      if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
      const res=await request<{cover:PackCoverData;view:PackView}>('pack:saveCover',{root:view.root,version:view.version},dataUrl);
      invalidateThumb('pack.png',view);
      showPack(res.view,false,false);
      text('notice',()=>t('packInfo.coverUpdated'));
    },
    onSaveMeta:async()=>{},
    onClose:()=>setWorkspaceMode('pack-info'),
  });
};

(()=>{
  const dlg=()=>element<HTMLDialogElement>('new-resource-dialog');
  const kindSel=()=>element<HTMLSelectElement>('nr-kind');
  const ovSel=()=>element<HTMLSelectElement>('nr-overlay');
  const nsInp=()=>field('nr-ns');
  const nameInp=()=>field('nr-name');
  const errEl=()=>element('nr-err');
  const computeTargetKey=():string=>{
    const kind=kindSel().value;
    const ov=ovSel().value.trim();
    const ns=(nsInp().value.trim()||'minecraft').toLowerCase();
    const stem=(nameInp().value.trim()||'custom').replace(/^\/+|\/+$/g,'');
    const prefix=ov?`${ov}/assets/${ns}`:`assets/${ns}`;
    element('nr-name-wrap').hidden=kind==='sounds.json'||kind==='splashes';
    if(kind==='sounds.json')return `${prefix}/sounds.json`;
    if(kind==='splashes')return `${prefix}/texts/splashes.txt`;
    if(kind==='models_item')return `${prefix}/models/item/${stem.replace(/\.json$/i,'')}.json`;
    if(kind==='models_block')return `${prefix}/models/block/${stem.replace(/\.json$/i,'')}.json`;
    if(kind==='mcmeta_animation')return `${prefix}/textures/${stem.replace(/(\.png)?(\.mcmeta)?$/i,'')}.png.mcmeta`;
    if(kind==='mcmeta_gui')return `${prefix}/textures/gui/sprites/${stem.replace(/(\.png)?(\.mcmeta)?$/i,'')}.png.mcmeta`;
    return `${prefix}/${kind}/${stem.replace(/\.json$/i,'')}.json`;
  };
  const syncPreview=()=>{text('nr-preview',computeTargetKey());errEl().hidden=true;};
  element('new-resource-btn').onclick=()=>{
    if(!current)return;
    const overlayDirs=[...new Set((current.overlays||[]).map(o=>o.directory))];
    ovSel().replaceChildren(new Option(t('packInfo.mainLayer'),''),...overlayDirs.map(d=>new Option(`Overlay: ${d}`,d)));
    const {namespace,overlay}=packBrowserLocation();
    ovSel().value=overlay&&overlay!=='__main__'?overlay:'';
    window.uiDropdown.sync(ovSel());
    nsInp().value=namespace;
    nameInp().value='custom_entry';
    syncPreview();
    dlg().showModal();
    nameInp().focus();
  };
  for(const id of ['nr-kind','nr-overlay','nr-ns','nr-name']){
    element(id).addEventListener('input',syncPreview);
    element(id).addEventListener('change',syncPreview);
  }
  element('nr-close').onclick=()=>dlg().close();
  element('nr-cancel').onclick=()=>dlg().close();
  element('nr-ok').onclick=async()=>{
    if(!current)return;
    const targetKey=computeTargetKey();
    try{
      const res=await request<{key:string;view:PackView}>('resource:createTemplate',{root:current.root,version:current.version},kindSel().value,targetKey);
      dlg().close();
      showPack(res.view,false);
      await editResourceText(res.view,res.key);
    }catch(err){
      errEl().hidden=false;errEl().textContent=String(err);
    }
  };
})();

window.addEventListener('localechange',()=>{
  applyTheme();drawEntries();
  syncStatusHint();
  for(const [id,renderText] of liveText)element(id).textContent=renderText();
  const themeSelect=element<HTMLSelectElement>('settings-theme');
  for(const option of Array.from(themeSelect.options))option.textContent=themeName(option.value);
  const familyOption=element<HTMLSelectElement>('client-family').querySelector('option[value=""]');
  if(familyOption)familyOption.textContent=t('allFamilies');
  if(languageCatalog)renderLocaleCatalog(languageCatalog);
  renderDownloads();drawAvailable();
  if(!picker.hidden){const scroll=versions.scrollTop;renderPicker();versions.scrollTop=scroll;}
  if(current&&!element('library').hidden){render();if(!element('draw-workbench').hidden)renderWorkbenchResources();}
  if(packInfoState&&!element('pack-info-view').hidden){
    renderPackFeatureMatrix(packInfoState.versionFeatures);
    renderPiOverlays();renderPiFilters();renderPiLanguages();syncPackLivePreview();
  }
  if(textureMenuTarget&&!element('texture-menu').hidden)renderTextureMenu(textureMenuTarget);
  for(const select of Array.from(document.querySelectorAll<HTMLSelectElement>('select')))window.uiDropdown.sync(select);
});
StudioPages.init(element('landing'),'landing');
syncStatusHint();
void task(async()=>{const [data]=await Promise.all([request<PackView|null>('initial'),dashboard()]);if(data)showPack(data);});
})();
