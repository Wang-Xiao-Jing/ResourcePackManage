type ResourceEntry={key:string;namespace?:string|null;category?:string;overlay?:string|null;icon?:string;kind:'texture'|'text'|'audio'|'binary';size:number;revision:string;capabilities:Record<string,boolean>};
type OverlaySpec={directory:string;formats?:unknown;min_format?:unknown;max_format?:unknown};
type PackView={root:string;name:string;author?:string;hasCover?:boolean;overlays?:OverlaySpec[];version:string;versionIds:string[];legacy:boolean;scope:string;present:string[];missing:string[];template:boolean;namespaces?:string[];folders?:string[];directories?:string[];entries:ResourceEntry[]};
type SourceView={path:string;count:number;format:number|number[];description:string;rawDescription?:unknown;referenceVersion?:string};
type VersionFeatures={major:number;minor:number;lowercasePaths:boolean;flattenedTextures:boolean;langFormat:'json'|'lang';legacyMixedCaseLang:boolean;jsonTextDescription:boolean;hexTextColors:boolean;packFilter:boolean;atlases:boolean;packOverlays:boolean;guiSprites:boolean;postEffect:boolean;clientItemsAndEquipment:boolean;shadowColorComponent:boolean;majorMinorFormat:boolean};
type PackInfoData={name:string;author:string;version:string;legacy:boolean;packMetaRev:string|null;manifestFields:{name:string;author:string|null};packMeta:Record<string,any>;versionFeatures:VersionFeatures};
type PackCoverData={status:'ready';revision:string;dataUrl:string;width:number;height:number;size:number;origin:string}|
  {status:'error';revision?:string;entry:'file'|'directory'|'other'|'unknown';message:string}|{status:'missing'}|{status:'unchanged';revision:string};
interface Window {studio:Record<string,(...args:unknown[])=>Promise<{ok:boolean;value:unknown;error?:string;message?:string}>> & {
  filePath?:(file:File)=>string;
  openDroppedTexture?:(file:File)=>Promise<LocalTexture>|null;
  onBeforeClose?:(callback:()=>Promise<void>)=>void;
  onBusinessConfirm?:(callback:(options:{title:string;message:string;confirmLabel:string;danger:boolean})=>Promise<boolean>,cancel:()=>void)=>void;
}}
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
class WorkbenchError extends Error{
  constructor(message:string,readonly diagnostic:string){super(message);}
}
async function request<T>(action:string,...args:unknown[]):Promise<T>{const key=operationNames[action];if(key)text('notice',()=>t('status.operationRunning',{action:t(key)}),true);const result=await window.studio[action](...args);if(!result.ok)throw new WorkbenchError(result.message||result.error||action,result.error||result.message||action);if(key&&result.value!==null)record(t('status.operationCompleted',{action:t(key)}));return result.value as T;}
let current:PackView|null=null, importing=false, busy=false;
let businessConfirmations=new AbortController();
window.studio?.onBusinessConfirm?.(
  options=>EditorCore.confirmChoice({...options,signal:businessConfirmations.signal}),
  ()=>{businessConfirmations.abort();businessConfirmations=new AbortController();}
);
window.studio?.onBeforeClose?.(async()=>{
  let approved=false;
  try{approved=!busy&&await confirmDocumentClose({key:'dialog.unsaved.quit'});}
  finally{await request('finishClose',approved);}
});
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
    else if(currentWorkspaceMode==='format-code')key='status.formatCodeReady';
    else key='status.manageReady';
  }
  hintEl.dataset.i18n=key;
  hintEl.textContent=t(key);
}
type Catalog={ids:string[];projectIds:string[];latest:string;offline:boolean;convertible:string[]};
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
let contextClosePending=false;
function draftWriteInProgress(){
  return textSaving||languageBusy||packInfoSaving||directorySubmitting||sourceImportSubmitting||
    genericOperationSubmitting||textureOperationSubmitting||templateSettingsSubmitting;
}
async function confirmDocumentClose(message:MessageRef,projectOnly=false){
  if(contextClosePending||draftWriteInProgress())return false;
  const view=current,state=packInfoState,draft=textDocument;
  const textValue=element<HTMLTextAreaElement>('resource-text-input').value;
  const translations=JSON.stringify([...languageDraft]);
  const active=()=>!draftWriteInProgress()&&current?.root===view?.root&&current?.version===view?.version&&
    packInfoState===state&&textDocument===draft&&element<HTMLTextAreaElement>('resource-text-input').value===textValue&&
    JSON.stringify([...languageDraft])===translations;
  contextClosePending=true;
  try{
    if((state&&hasPackInfoDraft(state)||draft&&textValue!==draft.saved||languageDraft.size)&&!await confirmDiscardDraft())return false;
    if(!active())return false;
    const approved=(await window.pixelEditor?.confirmCloseAll(message,false,projectOnly))??true;
    return approved&&active();
  }finally{contextClosePending=false;}
}
function clearProjectDrafts(){
  if(textDocument)discardTextDraft();
  if(element<HTMLDialogElement>('mc-lang-edit').open)element<HTMLDialogElement>('mc-lang-edit').close();
  if(piCopyDialog.open)piCopyDialog.close();
  languageDraft.clear();languageIdentity='';languageView=undefined;languagePage=0;
  packInfoState=null;packInfoRoot=null;piBaseline=null;clearPackCopyDraft();
}
function confirmDiscardDraft(){
  return EditorCore.confirmChoice({
    title:t('dialog.unsaved.title'),message:t('resource.discardDraft'),confirmLabel:t('dialog.discardDraft'),danger:true
  });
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
async function refreshClients(){if(catalogBusy)return;catalogBusy=true;text('client-catalog',t('settings.clients.fetching'));try{const result=await request<Catalog>('releases');clientIds=result.ids;if(!picker.hidden&&trigger.id==='client-family')renderPicker();text('client-catalog',t('settings.clients.releaseCount',{source:result.offline?t('settings.clients.offlineCatalog'):t('settings.clients.officialCatalog'),count:clientIds.length}));drawAvailable();}catch(error){text('client-catalog',String(error));}finally{catalogBusy=false;}}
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
 if(!picker.hidden&&releaseMenu?.status)for(const button of Array.from(versions.querySelectorAll<HTMLButtonElement>('button')))markVersion(button,button.value);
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
const releaseModes=element('release-modes'),releaseActions=element('release-actions');
type ReleaseMenu={ids:()=>string[];choose:(id:string)=>void;badge?:(id:string)=>string;status?:boolean;project?:boolean;chooseFamily?:(family:string)=>void};
let releaseMenu:ReleaseMenu|undefined,allProjectVersions=false,pendingVersion='';
let ids:string[]=[],family='',latest='',timer=0,lastPoint={x:0,y:0};
const registryReady=request<{versions:ReleaseProfile[];convertible:string[]}>('version:rules').then(registry=>{
  builtInVersions=registry.versions;
  choices=registry.convertible;
  if(!ids.length)ids=registry.versions.map(profile=>profile.id).reverse();
  targets();
}).catch(error=>text('catalog-status',String(error)));
function group(id:string){const parts=id.split('.');return Number(parts[0])>=26?parts[0]:parts.slice(0,2).join('.');}
function setReleaseButton(button:HTMLButtonElement,id:string,fallback='project.selectVersionMenu'){button.value=id;text(button.id,id?id+' ▾':()=>t(fallback));}
function selected(id:string){setReleaseButton(element<HTMLButtonElement>('version'),id);element('source-format-hint').hidden=true;}
function closePicker(){clearTimeout(timer);picker.hidden=true;trigger.setAttribute('aria-expanded','false');}
function place(){
  if(picker.hidden)return;
  if(!trigger.checkVisibility()){closePicker();return;}
  const rect=trigger.getBoundingClientRect(),margin=8,gap=4;
  const below=innerHeight-rect.bottom-margin-gap,above=rect.top-margin-gap;
  picker.style.maxHeight='320px';
  const up=picker.offsetHeight>below&&above>below;
  picker.style.maxHeight=Math.max(0,Math.min(320,up?above:below))+'px';
  picker.style.left=Math.max(margin,Math.min(rect.left,innerWidth-picker.offsetWidth-margin))+'px';
  picker.style.top=(up?rect.top-picker.offsetHeight-gap:rect.bottom+gap)+'px';
}
function option(label:string,active:boolean,action:()=>void){const button=document.createElement('button');button.type='button';button.textContent=label;button.setAttribute('aria-pressed',String(active));button.onclick=action;return button;}
function releaseMatches(candidates:string[],query:string){return candidates.filter(id=>id.includes(query.trim()));}
function projectReleaseCandidates(owned:string[],catalog:string[],all:boolean){return all?[...new Set([...catalog,...owned])]:owned;}
function conversionReleaseCandidates(convertible:string[],active?:string){return convertible.filter(id=>id!==active);}
function formatReleaseCandidates(profiles:ReleaseProfile[]){return profiles.map(profile=>profile.id).reverse();}
function finishRelease(action:()=>void){closePicker();trigger.focus();action();}
function renderReleaseActions(){
  releaseActions.replaceChildren();
  releaseActions.hidden=!pendingVersion;
  if(!pendingVersion)return;
  const target=pendingVersion,add=(mode:string)=>finishRelease(()=>void task(()=>changeProject(async()=>{
    showPack(await request<PackView>('addVersion',target,mode));text('notice',t('project.versionAdded',{version:target}));
  })));
  const label=document.createElement('strong');label.textContent=target;
  const blank=option(t('project.createBlankVersion'),false,()=>add('blank'));
  const derive=option(t('project.deriveVersion'),false,()=>add('convert'));
  derive.disabled=!current||!choices.includes(current.version)||!choices.includes(target);
  if(derive.disabled)derive.title=t('project.deriveVersionUnavailable');
  releaseActions.append(label,blank,derive);
}
function renderPicker(){const menu=releaseMenu;if(!menu)return;const matches=releaseMatches(menu.ids(),search.value);const groups=[...new Set(matches.map(group))];if(!groups.includes(family))family=groups[0]||'';
const right=()=>{versions.replaceChildren(...matches.filter(id=>group(id)===family).map(id=>{const button=option(id+(menu.badge?.(id)??''),id===(pendingVersion||trigger.value),()=>menu.choose(id));button.value=id;if(menu.status)markVersion(button,id);return button;}));versions.scrollTop=0;if(!matches.length)versions.textContent=t('project.noMatchingVersions');};
 families.replaceChildren(...groups.map(name=>{const activate=()=>{clearTimeout(timer);family=name;for(const child of Array.from(families.children))child.setAttribute('aria-pressed',String(child.textContent===name));right();};const button=option(name,name===family,activate);button.onpointerenter=event=>{clearTimeout(timer);const edge=versions.getBoundingClientRect(),distance=edge.left-lastPoint.x,progress=distance>0?(event.clientX-lastPoint.x)/distance:0;const safe=progress>0&&progress<=1&&event.clientY>=lastPoint.y+(edge.top-lastPoint.y)*progress&&event.clientY<=lastPoint.y+(edge.bottom-lastPoint.y)*progress;timer=window.setTimeout(activate,safe?350:100);};return button;}));right();place();}
function bindRelease(id:string,menu:ReleaseMenu){
  const button=element<HTMLButtonElement>(id);
  button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls',picker.id);button.setAttribute('aria-expanded','false');
  button.onclick=()=>{
    if(!picker.hidden){const same=trigger===button;closePicker();if(same)return;}
    trigger=button;releaseMenu=menu;allProjectVersions=false;pendingVersion='';
    (button.closest('dialog')??document.body).append(picker);
    picker.hidden=false;trigger.setAttribute('aria-expanded','true');search.value='';family=group(trigger.value);
    renderReleaseModes();renderReleaseActions();renderPicker();
    families.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});search.focus({preventScroll:true});
  };
}
function renderReleaseModes(){
  releaseModes.hidden=!releaseMenu?.project||!!current?.legacy;
  releaseModes.replaceChildren();
  if(releaseMenu?.chooseFamily){
    releaseModes.hidden=false;
    releaseModes.append(option(t('allFamilies'),!trigger.value,()=>finishRelease(()=>releaseMenu?.chooseFamily?.(''))),
      option(t('project.versionFamilies'),false,()=>finishRelease(()=>releaseMenu?.chooseFamily?.(family))));
    return;
  }
  if(releaseModes.hidden)return;
  for(const all of [false,true])releaseModes.append(option(t(all?'project.allVersions':'project.ownedVersions'),all===allProjectVersions,()=>{
    allProjectVersions=all;pendingVersion='';renderReleaseModes();renderReleaseActions();renderPicker();search.focus({preventScroll:true});
    if(all)void loadVersions().catch(error=>text('notice',String(error)));
  }));
}
bindRelease('version',{ids:()=>ids,status:true,badge:id=>id===latest?t('project.latestBadge'):'',choose:id=>finishRelease(()=>selected(id))});
function chooseClientFamily(name:string,query=''){
  setReleaseButton(element<HTMLButtonElement>('client-family'),name,'allFamilies');
  field('client-search').value=query;drawAvailable();
}
bindRelease('client-family',{ids:()=>clientIds,status:true,chooseFamily:chooseClientFamily,choose:id=>finishRelease(()=>chooseClientFamily(group(id),id))});
setReleaseButton(element<HTMLButtonElement>('client-family'),'','allFamilies');
bindRelease('convert-target',{ids:()=>conversionReleaseCandidates(choices,current?.version),choose:id=>finishRelease(()=>setReleaseButton(trigger,id))});
bindRelease('current-version',{
  project:true,ids:()=>projectReleaseCandidates(current?.versionIds??[],ids,allProjectVersions),
  badge:id=>allProjectVersions&&current?.versionIds.includes(id)?' · '+t('project.ownedVersions'):'',
  choose:id=>{
    if(current?.versionIds.includes(id)){finishRelease(()=>{if(id!==current?.version)void task(()=>changeProject(async()=>showPack(await request<PackView>('switchVersion',id))));});return;}
    pendingVersion=id;renderReleaseActions();
    for(const button of Array.from(versions.querySelectorAll<HTMLButtonElement>('button')))button.setAttribute('aria-pressed',String(button.value===id));
    place();releaseActions.querySelector('button')?.focus();
  },
});
search.oninput=renderPicker;picker.onpointermove=event=>{lastPoint={x:event.clientX,y:event.clientY};};versions.onpointerenter=()=>clearTimeout(timer);picker.onpointerleave=()=>clearTimeout(timer);
document.addEventListener('pointerdown',event=>{if(!picker.contains(event.target as Node)&&event.target!==trigger)closePicker();});picker.addEventListener('focusout',event=>{if(event.relatedTarget&&!picker.contains(event.relatedTarget as Node))closePicker();});
picker.onkeydown=event=>{const target=event.target as HTMLElement;if(event.key==='Escape'&&!picker.hidden){event.preventDefault();event.stopPropagation();closePicker();trigger.focus();}else if(event.key==='Enter'&&target===search){event.preventDefault();versions.querySelector('button')?.click();}else if(event.key==='ArrowRight'&&families.contains(target)){target.click();versions.querySelector('button')?.focus();}else if(event.key==='ArrowLeft'&&versions.contains(target)){families.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();}else if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const next=target===search?versions.firstElementChild:event.key==='ArrowDown'?target.nextElementSibling:target.previousElementSibling;if(next instanceof HTMLButtonElement)next.focus();}};
window.addEventListener('resize',place);window.addEventListener('scroll',event=>{if(!(event.target instanceof Node&&picker.contains(event.target)))place();},true);
function targets(){
  const button=element<HTMLButtonElement>('convert-target');
  const available=conversionReleaseCandidates(choices,current?.version);
  setReleaseButton(button,available.includes(button.value)?button.value:available[0]??'');
  button.disabled=!available.length;
  element<HTMLButtonElement>('convert').disabled=!available.length||!choices.includes(current?.version||'');
}
async function loadVersions(){const data=await request<Catalog>('releases');choices=data.convertible;ids=[...new Set([...data.projectIds,...builtInVersions.map(profile=>profile.id).reverse()])];latest=ids.includes(data.latest)?data.latest:ids[0]??'';if(!picker.hidden)renderPicker();targets();text('catalog-status',t('project.releaseCatalog',{source:data.offline?t('settings.clients.offlineCatalog'):t('settings.clients.officialCatalog'),version:latest,suffix:choices.includes(latest)?'':t('project.conversionUnverified')}));}
element('new').addEventListener('click',()=>{void loadVersions().catch(error=>text('catalog-status',String(error)));});element('import').addEventListener('click',()=>{void loadVersions().catch(error=>text('catalog-status',String(error)));});
click('versions',loadVersions);click('download',async()=>{const id=await request<string>('download',field('version').value);text('notice',t('settings.clients.queuedVersion',{version:id}));await syncDownloads();});void syncDownloads();window.setInterval(()=>{if(panel.open||downloads.jobs.some(activeJob))void syncDownloads().then(drawAvailable);},1000);
click('convert',async()=>{const result=await request<{destination:string;review:number}|null>('convert',field('convert-target').value,field('conversion-mode').value);if(result)text('notice',t('project.conversionReview',{count:result.review,path:result.destination}));});
const draftTitle=()=>importing?t('project.createFromPack'):t('project.createNewPack');
function screen(id:string){currentScreenId=id;if(id!=='library')clearResourcePreview();closePicker();for(const view of ['landing','opening','draft','library'])element(view).hidden=view!==id;
  syncWorkspaceNavigation();
  text('crumb',()=>id==='draft'?draftTitle():id==='library'?t(workspaceModes[currentWorkspaceMode].title):id==='opening'?t('openProject'):t('home'));syncStatusHint();
  syncDrawingPage();
  if(id==='library'){
    if(current)StudioPages.init(document.querySelector<HTMLElement>('#library .project-head')!);
    initWorkspaceMode(currentWorkspaceMode);
    if(currentWorkspaceMode==='pack-info'&&(packInfoRoot!==current?.root||packInfoState?.version!==current?.version))void loadPackInfoStudio();
  }
  else if(id==='draft')StudioPages.init(element(id));
  window.scrollTo(0,0);}
async function task(work:()=>Promise<void>){if(busy)return;busy=true;document.querySelector('main')!.setAttribute('aria-busy','true');text('notice',()=>t('status.working'),true);element('problem').hidden=true;try{await work();if(element('notice').classList.contains('progress'))text('notice','');}catch(error){const problem=element('problem'),message=error instanceof Error?error.message:String(error),diagnostic=error instanceof WorkbenchError?error.diagnostic:message;record(diagnostic);text('reason',diagnostic);text('error-summary',message);problem.hidden=false;element('retry-location').hidden=element('draft').hidden;text('notice','');problem.focus({preventScroll:true});}finally{busy=false;document.querySelector('main')!.removeAttribute('aria-busy');}}
function click(id:string,work:()=>Promise<void>){element(id).addEventListener('click',()=>void task(work));}
let activeKey='';
function keyNamespace(key:string){return /^(?:[^/]+\/)?assets\/([^/]+)\//.exec(key)?.[1]??'';}
function keyTextureFolder(key:string){return /^assets\/[^/]+\/textures\/(.+)\/[^/]+$/.exec(key)?.[1]??'';}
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
let genericOperationSubmitting=false,genericOperationSession:symbol|undefined;
function lockDialogControls(dialog:HTMLDialogElement){
  const controls=Array.from(dialog.querySelectorAll<HTMLButtonElement|HTMLInputElement|HTMLSelectElement>('button,input,select'))
    .map(control=>({control,disabled:control.disabled}));
  for(const {control} of controls)control.disabled=true;
  return ()=>{for(const {control,disabled} of controls)control.disabled=disabled;};
}
function checkTextureTarget(from:string|null,to:string,approvedKeys:readonly string[]=[]){
  const occupied=window.pixelEditor?.textureTargetOccupant(from,to);
  if(occupied&&!approvedKeys.includes(occupied))throw new Error(t('resource.error.openTextureTarget',{path:occupied}));
}
async function openResourceOperation(view:PackView,item:ResourceEntry,operation:TextureAction){
  if(current?.root!==view.root||current.version!==view.version)return;
  const dialog=element<HTMLDialogElement>('generic-operation'),target=field('generic-target');
  if(dialog.open||genericOperationSubmitting)return;
  const session=genericOperationSession=Symbol();
  const active=()=>dialog.open&&genericOperationSession===session&&current?.root===view.root&&current.version===view.version;
  const dot=item.key.lastIndexOf('.'),index=dot>item.key.lastIndexOf('/')?dot:item.key.length;target.value=operation==='duplicate'?item.key.slice(0,index)+'_copy'+item.key.slice(index):item.key;
  element('generic-target-row').hidden=operation==='delete';
  text('generic-operation-title',()=>t(textureActions[operation]));text('generic-operation-message',()=>operation==='delete'?t('resource.confirmDelete',{path:item.key}):t('resource.noReferenceRewrite'));
  const submit=element<HTMLButtonElement>('generic-operation-save');
  dialog.dataset.variant=operation==='delete'?'choice':'form';
  submit.classList.toggle('danger',operation==='delete');
  submit.classList.toggle('primary',operation!=='delete');
  text('generic-operation-status','');
  submit.onclick=async()=>{
    if(!active()||genericOperationSubmitting)return;
    genericOperationSubmitting=true;
    const unlock=lockDialogControls(dialog);
    try{
      const approval=operation==='delete'?await window.pixelEditor?.approveTextureChanges([item.key]):undefined;
      if(approval===null||!active())return;
      const next=operation==='delete'?undefined:target.value.trim();
      if(next)checkTextureTarget(item.key,next);
      const updated=await request<PackView>('resource:operate',{root:view.root,version:view.version},operation,item.key,next);
      if(!active())return;
      if(approval)await approval.closeAfterWrite([item.key]);
      if(!active())return;
      if((item.kind==='texture'||item.capabilities.projectMode)&&operation!=='duplicate')await window.pixelEditor?.rebindTexture(item.key,next??null);
      if(!active())return;
      dialog.close();reselectResourceEntries(item.key,next??null);clearResourcePreview();resetInspector();showPack(updated,false);
      if(inspectorBrowserId)activateResourceBrowser(resourceDock?.tabs().find(tab=>tab.id===inspectorBrowserId));
    }catch(error){if(active())text('generic-operation-status',String(error));}
    finally{genericOperationSubmitting=false;unlock();}
  };
  dialog.showModal();
  if(operation==='delete')element('generic-operation-cancel').focus();
  else target.focus();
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
async function closeTextDraft(){
  const dialog=element<HTMLDialogElement>('resource-text-editor'),draft=textDocument;
  if(textSaving||!dialog.open)return;
  const input=element<HTMLTextAreaElement>('resource-text-input'),value=input.value;
  if(draft&&value!==draft.saved){
    const accepted=await confirmDiscardDraft();
    if(!accepted||!dialog.open||textSaving||textDocument!==draft||input.value!==value)return;
  }
  discardTextDraft();
}
function discardTextDraft(){
  textValidationRun++;clearTimeout(textValidationTimer);
  spriteWorkspace?.close();spriteWorkspace=undefined;
  const dialog=element<HTMLDialogElement>('resource-text-editor');
  if(dialog.open)dialog.close();
  textDocument=undefined;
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
const genericOperationDialog=element<HTMLDialogElement>('generic-operation');
element('generic-operation-cancel').onclick=()=>{if(!genericOperationSubmitting)genericOperationDialog.close();};
genericOperationDialog.addEventListener('cancel',event=>{if(genericOperationSubmitting)event.preventDefault();});
genericOperationDialog.addEventListener('close',()=>{if(!genericOperationDialog.open)genericOperationSession=undefined;});
type ResourceSource={kind:'template'|'external';id?:string};
type ResourceSourcePreview={kind:ResourceBrowser.Kind;dataUrl?:string;text?:string};
type TemplateMode='missing'|'full';
type ResourceTabConfig={id:string;kind:'pack'|'template';mode?:TemplateMode;sourceIds?:string[]};
type TemplateSourceConfig={id:string;kind:'directory'|'zip'|'jar';name:string;path:string};
type TemplateIssue={id:string;name:string;error:string};
type ResourceTabSettings={tabs:ResourceTabConfig[]|null;defaults:ResourceTabConfig[];sources:TemplateSourceConfig[];issues:TemplateIssue[]};
type TemplateIndex={keys:string[];available:boolean;sourceIds:Record<string,string>;issues:TemplateIssue[]};
type ResourcePanel={tab:WorkbenchDock.Tab;browser:ReturnType<typeof ResourceBrowser.create>;request:number;signature?:string;index?:TemplateIndex};
const resourceBrowsers=new Map<string,ResourcePanel>();
const resourceInspector=element('inspector'),resourceDockHost=element('resource-browser-dock');
let resourceDock:ReturnType<typeof WorkbenchDock.mount>|null=null,resourceDockContext='',lastPackBrowser='pack';
let resourceDockLegacy=false;
let resourceSettings:ResourceTabSettings|null=null,resourceTabsWritten='',resourceTabsQueue=Promise.resolve();
let inspectorBrowserId='';
const packBrowserSnapshots=new WeakMap<PackView,{entries:ResourceBrowser.Entry[];content:string;keys:Set<string>;templateSignature:string}>();
let textureBadgeRevision=0;
const sourceContext=(view:PackView)=>({root:view.root,version:view.version});
const activePackBrowser=()=>resourceDock?.tabs().find(tab=>tab.kind==='pack'&&tab.id===lastPackBrowser)
  ??resourceDock?.tabs().find(tab=>tab.kind==='pack');
function syncResourceToolbar(){element<HTMLButtonElement>('save-scope').disabled=!activePackBrowser();}
const sourceForTab=(tab:WorkbenchDock.Tab,key:string):ResourceSource=>({kind:'template',id:resourceBrowsers.get(tab.id)?.index?.sourceIds[key]});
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
  return reselectResourceEntriesBatch(new Map([[previous,next]]));
}
function reselectResourceEntriesBatch(paths:Map<string,string|null>){
  let inspectorTab:WorkbenchDock.Tab|undefined;
  for(const tab of resourceDock?.tabs()??[]){
    const next=tab.kind==='pack'?paths.get(tab.state.selected):undefined;
    if(next===undefined)continue;
    tab.state.selected=next??'';
    if(tab.id===inspectorBrowserId)inspectorTab=tab;
  }
  if(paths.size)resourceDock?.save();
  return inspectorTab;
}
function activateResourceBrowser(tab?:WorkbenchDock.Tab){
  if(!tab||tab.kind==='inspector')return;
  syncPackBrowserContext(tab);
  if(!current||!resourceDock?.tabs().some(item=>item.id==='inspector'))return;
  const view=current,key=tab.state.selected as string|undefined;
  if(key){
    const item=tab.kind==='pack'?packResourceEntry(view,key):undefined;
    const available=item||tab.kind==='template'&&resourceBrowsers.get(tab.id)?.index?.keys.includes(key);
    if(available){
      pickBrowserItem(tab,item??{key,kind:ResourceBrowser.kindFor(key)},false);
      return;
    }
  }
  inspectorBrowserId=tab.id;clearResourcePreview();resetInspector();
}
function packBrowserSnapshot(view:PackView){
  const previous=packBrowserSnapshots.get(view);if(previous)return previous;
  const dirs=(view.directories??[]).map(key=>({key,kind:'binary' as const,directory:true}));
  const keys=new Set(view.entries.map(entry=>entry.key));
  const result={entries:[...view.entries,...dirs],keys,
    content:JSON.stringify([view.namespaces,view.directories,view.overlays,view.entries.map(entry=>[entry.key,entry.revision])]),
    templateSignature:JSON.stringify([view.root,view.version,view.template,view.overlays,[...keys]])};
  packBrowserSnapshots.set(view,result);return result;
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
function addResourceTab(kind:'pack'|'template',mode:TemplateMode,beside?:string){
  const view=current;if(!view)return null;
  const tab:WorkbenchDock.Tab={id:crypto.randomUUID(),kind,state:kind==='pack'?{query:view.scope}:
    {mode,sourceIds:[...(resourceSettings?.defaults[1].sourceIds??['official'])]}};
  return resourceDock?.add(tab,beside)?tab:null;
}
function openResourceTabMenu(target:WorkbenchDock.Tab){
  const view=current;if(!view)return;
  const anchor=Array.from(resourceDockHost.querySelectorAll<HTMLButtonElement>('[data-dock-add]')).find(button=>button.dataset.dockAdd===target.id);
  const menu=element('texture-menu');textureMenuTarget=undefined;
  appendBrowserActions(menu,[
    ['resource.browserPack',()=>addResourceTab('pack','missing',target.id)],
    ['resource.browserTemplate',()=>addResourceTab('template','missing',target.id)],
    ['resource.browserTemplateFull',()=>addResourceTab('template','full',target.id)]
  ],true);
  menu.hidden=false;
  const bounds=anchor?.getBoundingClientRect();
  menu.style.left=`${Math.max(0,Math.min(bounds?.left??0,innerWidth-menu.offsetWidth))}px`;
  menu.style.top=`${Math.max(0,Math.min(bounds?.bottom??0,innerHeight-menu.offsetHeight))}px`;
  menu.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
}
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
function updateResourceBrowser(panel:ResourcePanel,view:PackView){
  const {tab,browser}=panel;
  const locale=window.i18n.locale();
  if(tab.kind==='pack'){
    const snapshot=packBrowserSnapshot(view);
    browser.update({rootPath:'',pathSource:t('resource.browserPackPathSource',{root:view.root,version:view.version}),entries:snapshot.entries,namespaces:view.namespaces,overlays:view.overlays?.map(entry=>entry.directory),
      revision:JSON.stringify([locale,textureBadgeRevision,snapshot.content])});
    return;
  }
  const config=resourceTabFromDock(tab);
  const signature=JSON.stringify([packBrowserSnapshot(view).templateSignature,config,sourceThumbnailEpoch]);
  const renderIndex=()=>{
    const index=panel.index,keys=index?.keys??[];
    const warning=index?.issues.map(issue=>`${issue.name} · ${issue.error}`).join(' · ');
    browser.update({rootPath:'',pathSource:t('resource.templatePathSource',{version:view.version}),available:index?.available,
      message:warning||undefined,entries:keys.map(key=>({key,kind:ResourceBrowser.kindFor(key)})),
      revision:JSON.stringify([locale,panel.request,Boolean(index),signature])});
  };
  if(panel.signature===signature){renderIndex();return;}
  panel.signature=signature;panel.index=undefined;
  const requestId=++panel.request;
  const active=()=>panel.request===requestId&&current?.root===view.root&&current.version===view.version&&resourceBrowsers.get(tab.id)===panel;
  renderIndex();
  void request<TemplateIndex>('resource:templateIndex',sourceContext(view),config).then(index=>{
    if(active()){panel.index=index;renderIndex();}
  }).catch(error=>{
    if(active())browser.update({rootPath:'',entries:[],message:String(error)});
  });
}
type ImportStatus={key:string;exists:boolean;canEdit:boolean;revision:string};
let pendingResourceImport:{view:PackView;source:ResourceSource;key:string;openEditor:boolean;conflict?:ImportStatus}|null=null,sourceImportSubmitting=false;
const sourceImportDialog=element<HTMLDialogElement>('resource-source-import');
document.body.append(sourceImportDialog,element('resource-text-editor'),element('texture-menu'));
function showResourceImport(view:PackView,source:ResourceSource,key:string,draftTarget?:string,openEditor=draftTarget!==undefined){
  pendingResourceImport={view,source,key,openEditor};
  const input=field('resource-source-target');
  input.value=draftTarget??(/^(?:assets\/|[^/]+\/assets\/|pack\.(?:png|mcmeta)$)/.test(key)?key:`assets/${packBrowserLocation().namespace}/${key}`);
  element('resource-source-title').textContent=t(openEditor?'resource.copyAndEdit':'resource.browserImport');
  text('resource-source-status','');
  renderImportConflict();
  sourceImportDialog.showModal();
  input.focus();
}
async function beginTemplateDraft(view:PackView,key:string,source:ResourceSource={kind:'template'}){
  if(current?.root!==view.root||current.version!==view.version)return;
  const {overlay}=packBrowserLocation();
  showResourceImport(view,source,key,view.overlays?.some(entry=>entry.directory===overlay)?`${overlay}/${key}`:key);
}
async function openImportedTemplate(previous:PackView,updated:PackView,target:string,sourceKey:string,source?:ResourceSource){
  const entry=packResourceEntry(updated,target);
  invalidateThumb(target,previous);showPack(updated,false);
  if(entry?.capabilities.textEdit)await editResourceText(updated,target);
  else if(entry?.capabilities.pixelEdit)await openPixelEditor(target,false,false,'raw',sourceKey,source);
  else throw new Error(t('resource.error.type'));
}
function renderImportConflict(){
  const conflict=!!pendingResourceImport?.conflict;
  element('resource-source-submit').hidden=conflict;
  element('resource-source-existing').hidden=!pendingResourceImport?.conflict?.canEdit||!pendingResourceImport.openEditor;
  element('resource-source-overwrite').hidden=!conflict;
}
async function submitResourceImport(action:'check'|'edit'|'overwrite'){
  const pending=pendingResourceImport;
  if(!pending||sourceImportSubmitting)return;
  const ctx=sourceContext(pending.view),target=field('resource-source-target').value.trim();
  const valid=()=>sourceImportDialog.open&&pendingResourceImport===pending&&current?.root===ctx.root&&current.version===ctx.version;
  sourceImportSubmitting=true;
  const unlock=lockDialogControls(sourceImportDialog);
  try{
    const kind=ResourceBrowser.kindFor(target);
    if(pending.openEditor&&(!['texture','text'].includes(kind)||kind!==ResourceBrowser.kindFor(pending.key)))throw new Error(t('resource.error.type'));
    const options={resolveOverlay:pending.openEditor};
    let status=await request<ImportStatus>('resource:importStatus',ctx,target,options);
    if(!valid())return;
    if((action==='check'&&status.exists)||(action!=='check'&&status.revision!==pending.conflict?.revision)){
      if(!status.exists){
        pending.conflict=undefined;renderImportConflict();
        text('resource-source-status',t('resource.error.conflict'));return;
      }
      pending.conflict=status;renderImportConflict();
      text('resource-source-status',()=>t('resource.importExisting',{path:status.key}));return;
    }
    if(action==='edit'&&status.exists){
      pendingResourceImport=null;sourceImportDialog.close();
      if(kind==='texture')await openPixelEditor(status.key,false,false);
      else await editResourceText(current!,status.key);
      return;
    }
    const approval=action==='overwrite'&&kind==='texture'?await window.pixelEditor?.approveTextureChanges([status.key]):undefined;
    if(approval===null||!valid())return;
    if(approval?.saved){
      const refreshed=await request<ImportStatus>('resource:importStatus',ctx,target,options);
      if(!valid())return;
      if(!refreshed.exists||refreshed.key!==status.key){
        pending.conflict=refreshed.exists?refreshed:undefined;
        renderImportConflict();text('resource-source-status',t('resource.error.conflict'));return;
      }
      status=refreshed;pending.conflict=refreshed;
    }
    const updated=await request<PackView>('resource:importSource',ctx,pending.source,pending.key,target,{
      ...options,overwrite:action==='overwrite',expectedRevision:status.revision});
    if(!valid())return;
    if(approval)await approval.closeAfterWrite([status.key]);
    if(!valid())return;
    pendingResourceImport=null;sourceImportDialog.close();
    if(pending.openEditor)await openImportedTemplate(pending.view,updated,status.key,pending.key,pending.source);
    else showPack(updated,false);
    text('notice',t('resource.browserImported',{path:status.key}));
  }catch(error){
    if(pendingResourceImport===pending)text('resource-source-status',String(error));
    else if(!pendingResourceImport)text('notice',String(error));
  }finally{sourceImportSubmitting=false;unlock();}
}
element('resource-source-cancel').onclick=()=>{if(!sourceImportSubmitting)sourceImportDialog.close();};
sourceImportDialog.addEventListener('cancel',event=>{if(sourceImportSubmitting)event.preventDefault();});
sourceImportDialog.addEventListener('close',()=>{if(!sourceImportDialog.open)pendingResourceImport=null;});
field('resource-source-target').oninput=()=>{if(pendingResourceImport)pendingResourceImport.conflict=undefined;renderImportConflict();text('resource-source-status','');};
element('resource-source-existing').onclick=()=>void submitResourceImport('edit');
element('resource-source-overwrite').onclick=()=>void submitResourceImport('overwrite');
element<HTMLFormElement>('resource-source-form').onsubmit=event=>{event.preventDefault();void submitResourceImport('check');};
function browserSourceActions(tab:WorkbenchDock.Tab,view:PackView,entry:ResourceBrowser.Entry):[string,()=>void][]{
  const source=sourceForTab(tab,entry.key);
  const actions:[string,()=>void][]=[['resource.browserImport',()=>showResourceImport(view,source,entry.key)]];
  if(tab.kind==='template'&&['texture','text'].includes(entry.kind)){
    actions.unshift(['resource.copyAndEdit',()=>void beginTemplateDraft(view,entry.key,source)]);
    if(/^assets\/[^/]+\/textures\/.+\.png$/.test(entry.key)&&!packResourceEntry(view,entry.key))actions.push(['resource.blankCreate',()=>void openPixelEditor(entry.key,true,false)]);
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
const directoryLabels={delete:'resource.delete',unpack:'resource.directoryUnpack',move:'resource.move',rename:'resource.rename',
  addFile:'resource.directoryAddFile',addFolder:'resource.directoryAddFolder'} as const;
type DirectoryOperation=keyof typeof directoryLabels;
type DirectoryPlan={id:string;operation:DirectoryOperation;folder:string;
  decisions:Record<'skip'|'overwrite',{groups:string[];originals:string[];destinations:string[]}>;
  groups:Array<{key:string;steps:Array<{from:string|null;to:string|null;kind:string}>}>;
  conflicts:Array<{group:string;path:string;replaceable:boolean}>};
type DirectoryChange={from:string;to:string|null};
const directoryDialog=element<HTMLDialogElement>('resource-directory-dialog');
type DirectoryImageSelection={id:string;images:Array<{name:string;width:number;height:number}>;preview:string|null};
let directoryDraft:{view:PackView;tabId:string;folder:string;operation:DirectoryOperation;plan?:DirectoryPlan;images?:DirectoryImageSelection;imageRequest?:symbol}|null=null;
const directoryName=field('resource-directory-input'),directoryMode=field('resource-directory-mode');
const directoryWidth=element<HTMLInputElement>('resource-directory-width'),directoryHeight=element<HTMLInputElement>('resource-directory-height');
const directoryPreset=element<HTMLSelectElement>('resource-directory-image-preset');
const directoryOpenImage=element<HTMLInputElement>('resource-directory-open-image');
function releaseDirectoryDraft(view:PackView,planId?:string,selectionId?:string){
  if(planId||selectionId)void request('resource:releaseDirectoryDraft',sourceContext(view),planId,selectionId).catch(()=>{});
}
function directoryPreviewAvailability(){
  const draft=directoryDraft;
  const requiresImages=draft?.operation==='addFile'&&['imageLocal','imageClipboard'].includes(directoryMode.value);
  element<HTMLButtonElement>('resource-directory-plan').disabled=Boolean(requiresImages&&(!draft?.images||draft.imageRequest));
}
function renderDirectoryImageControls(){
  const draft=directoryDraft,mode=draft?.operation==='addFile'?directoryMode.value:'',selection=draft?.images;
  element('resource-directory-image-size').hidden=mode!=='imageBlank';
  directoryWidth.disabled=directoryHeight.disabled=mode!=='imageBlank';
  const local=mode==='imageLocal',clipboard=mode==='imageClipboard';
  element('resource-directory-pick-images').hidden=!local;
  element('resource-directory-read-clipboard').hidden=!clipboard;
  for(const id of ['resource-directory-pick-images','resource-directory-read-clipboard']){
    element<HTMLButtonElement>(id).disabled=Boolean(draft?.imageRequest);
  }
  element('resource-directory-image-selection').hidden=!local&&!clipboard;
  const preview=element<HTMLImageElement>('resource-directory-image-thumbnail');
  preview.hidden=!selection?.preview;
  if(selection?.preview)preview.src=selection.preview;else preview.removeAttribute('src');
  const list=element('resource-directory-image-list');
  list.replaceChildren();list.hidden=!local||!selection;
  directoryName.disabled=Boolean(selection&&selection.images.length>1);
  if(selection){
    const [first]=selection.images;
    if(clipboard)text('resource-directory-image-summary',()=>t('resource.directoryImageDimensions',{width:first.width,height:first.height}));
    else text('resource-directory-image-summary',()=>t(selection.images.length>1?'resource.directoryImageBatch':'resource.directoryImageSelected',{count:selection.images.length}));
    if(local)for(const image of selection.images){
      const row=document.createElement('li');
      row.textContent=image.name;list.append(row);
    }
  }else text('resource-directory-image-summary',local||clipboard?()=>t(draft?.imageRequest?'resource.directoryImageLoading':
    clipboard?'resource.directoryClipboardEmpty':'resource.directoryImageSelectionRequired'):'');
  directoryPreviewAvailability();
}
function resetDirectoryPreview(){
  const draft=directoryDraft;
  if(!draft)return;
  releaseDirectoryDraft(draft.view,draft.plan?.id);draft.plan=undefined;
  const preview=element('resource-directory-preview');
  preview.replaceChildren();preview.hidden=true;
  element('resource-directory-plan').hidden=false;
  for(const id of ['resource-directory-skip','resource-directory-overwrite'])element(id).hidden=true;
  text('resource-directory-status','');
}
async function selectDirectoryImages(mode:'imageLocal'|'imageClipboard'){
  const draft=directoryDraft;
  if(!draft||draft.imageRequest)return;
  resetDirectoryPreview();
  releaseDirectoryDraft(draft.view,undefined,draft.images?.id);
  const imageRequest=Symbol();
  draft.images=undefined;draft.imageRequest=imageRequest;
  text('resource-directory-status','');renderDirectoryImageControls();
  const active=()=>directoryDraft===draft&&directoryDialog.open&&draft.imageRequest===imageRequest;
  try{
    const selection=await request<DirectoryImageSelection|null>('resource:selectDirectoryImages',sourceContext(draft.view),mode);
    if(!active()){
      releaseDirectoryDraft(draft.view,undefined,selection?.id);
      return;
    }
    draft.images=selection??undefined;
    if(selection?.images.length===1&&(mode==='imageLocal'||!directoryName.value.trim()))directoryName.value=selection.images[0].name;
  }catch(error){
    if(active())text('resource-directory-status',String(error));
  }finally{
    if(active()){draft.imageRequest=undefined;renderDirectoryImageControls();}
  }
}
function openDirectoryMenu(event:MouseEvent,tabId:string,folder:string){
  const tab=resourceDock?.tabs().find(item=>item.id===tabId),view=current;
  if(!tab||!view)return;
  const protectedRoot=!folder||folder==='assets'||view.overlays?.some(({directory})=>folder===directory||folder===`${directory}/assets`);
  const menu=element('texture-menu');textureMenuTarget=undefined;menu.replaceChildren();
  for(const [operation,label] of Object.entries(directoryLabels) as [DirectoryOperation,string][]){
    const button=document.createElement('button');button.type='button';button.textContent=t(label);button.setAttribute('role','menuitem');
    const reason=tab.kind!=='pack'?'resource.directoryTemplateReadonly':view.legacy?'project.error.legacyMigrationRequired':
      protectedRoot&&!['addFile','addFolder'].includes(operation)?'resource.directoryRootProtected':'';
    if(reason){button.disabled=true;button.title=t(reason);button.textContent+=` · ${t(reason)}`;}
    button.onclick=()=>{menu.hidden=true;startDirectoryOperation(view,tabId,folder,operation);};
    menu.append(button);
  }
  menu.hidden=false;menu.style.left=`${Math.max(0,Math.min(event.clientX,innerWidth-menu.offsetWidth))}px`;
  menu.style.top=`${Math.max(0,Math.min(event.clientY,innerHeight-menu.offsetHeight))}px`;
}
function startDirectoryOperation(view:PackView,tabId:string,folder:string,operation:DirectoryOperation){
  if(directoryDialog.open)return;
  directoryDraft={view,tabId,folder,operation};
  const fieldRow=element('resource-directory-input-row');
  fieldRow.hidden=operation==='delete'||operation==='unpack';
  directoryName.value=operation==='rename'?folder.split('/').at(-1)??'':'';
  directoryMode.value='blank';
  directoryWidth.value=directoryHeight.value=directoryPreset.value='16';directoryOpenImage.checked=false;
  window.uiDropdown.sync(directoryPreset);
  window.uiDropdown.sync(element<HTMLSelectElement>('resource-directory-mode'));
  element('resource-directory-mode-row').hidden=operation!=='addFile';
  element('resource-directory-preview').hidden=true;
  element('resource-directory-plan').hidden=false;
  for(const id of ['resource-directory-skip','resource-directory-overwrite'])element(id).hidden=true;
  text('resource-directory-title',()=>t(directoryLabels[operation]));
  text('resource-directory-path',folder||'/');
  text('resource-directory-input-label',()=>t(operation==='move'?'resource.directoryDestination':'resource.directoryName'));
  text('resource-directory-status','');
  renderDirectoryImageControls();
  directoryDialog.showModal();
}
function showDirectoryPlan(plan:DirectoryPlan){
  const list=element('resource-directory-preview');list.replaceChildren();list.hidden=false;
  for(const bucket of plan.groups)for(const step of bucket.steps){
    if(step.kind==='project'&&bucket.steps.some(item=>item.kind==='file'&&item.from===step.from))continue;
    const row=document.createElement('li');
    row.textContent=step.from&&step.to?`${step.from} → ${step.to}`:step.to??step.from;
    list.append(row);
  }
  for(const conflict of plan.conflicts){
    const row=document.createElement('li');
    row.textContent=t(conflict.replaceable?'resource.directoryConflict':'resource.directoryProtectedConflict',{path:conflict.path});
    list.append(row);
  }
  const skip=element('resource-directory-skip');
  skip.hidden=false;skip.textContent=t(plan.conflicts.length?'resource.directorySkip':'dialog.confirm');
  element('resource-directory-overwrite').hidden=!plan.conflicts.some(conflict=>conflict.replaceable);
  element('resource-directory-plan').hidden=true;
  text('resource-directory-status',()=>t(plan.operation==='delete'?'resource.directoryConfirmDelete':'resource.directoryConfirmApply'));
}
let directorySubmitting=false;
async function processDirectoryPlan(decision?:'skip'|'overwrite'){
  const draft=directoryDraft;
  if(directorySubmitting||!draft||current?.root!==draft.view.root||current.version!==draft.view.version)return;
  const ctx=sourceContext(draft.view),active=()=>directoryDialog.open&&directoryDraft===draft&&current?.root===ctx.root&&current.version===ctx.version;
  if(!decision&&(draft.imageRequest||draft.operation==='addFile'&&['imageLocal','imageClipboard'].includes(directoryMode.value)&&!draft.images))return;
  const controls=Array.from(directoryDialog.querySelectorAll<HTMLButtonElement|HTMLInputElement|HTMLSelectElement>('button,input,select'))
    .map(control=>({control,disabled:control.disabled}));
  const buildPlan=()=>{
    const value=directoryName.value.trim(),fileMode=directoryMode.value;
    return request<DirectoryPlan|null>('resource:planDirectory',ctx,{operation:draft.operation,folder:draft.folder,
      ...(draft.operation==='move'?{destination:value}:{name:value}),fileMode,selectionId:draft.images?.id,
      ...(fileMode==='imageBlank'?{width:directoryWidth.valueAsNumber,height:directoryHeight.valueAsNumber}:{})});
  };
  directorySubmitting=true;
  for(const {control} of controls)control.disabled=true;
  try{
    if(!decision){
      const plan=await buildPlan();
      if(active()&&plan){draft.plan=plan;showDirectoryPlan(plan);}
      else if(plan)releaseDirectoryDraft(draft.view,plan.id);
      return;
    }
    let plan=draft.plan;if(!plan)return;
    const {destinations,originals}=plan.decisions[decision];
    const keys=[...destinations,...originals];
    const checkTargets=(candidate:DirectoryPlan)=>{
      const selected=new Set(candidate.decisions[decision].groups);
      for(const group of candidate.groups)if(selected.has(group.key)){
        for(const {from,to} of group.steps)if(to)checkTextureTarget(from,to,keys);
      }
    };
    checkTargets(plan);
    const approval=keys.length?await window.pixelEditor?.approveTextureChanges(keys):undefined;
    if(approval===null||!active())return;
    if(approval?.saved){
      const refreshed=await buildPlan();
      if(!active()){
        if(refreshed)releaseDirectoryDraft(draft.view,refreshed.id);
        return;
      }
      if(!refreshed){resetDirectoryPreview();text('resource-directory-status',t('resource.directoryImportRetry'));return;}
      releaseDirectoryDraft(draft.view,plan.id);
      draft.plan=refreshed;
      const effects=(candidate:DirectoryPlan)=>JSON.stringify([candidate.groups,candidate.conflicts,candidate.decisions]);
      if(effects(plan)!==effects(refreshed)||draft.operation==='addFile'&&directoryMode.value==='import'){
        showDirectoryPlan(refreshed);return;
      }
      plan=refreshed;
    }
    checkTargets(plan);
    const result=await request<{view:PackView;changes:DirectoryChange[];skipped:string[];added:string[]}>('resource:applyDirectory',ctx,plan.id,decision);
    if(!active())return;
    if(approval)await approval.closeAfterWrite(draft.operation==='delete'?keys:destinations);
    if(!active())return;
    await window.pixelEditor?.rebindTextures(result.changes);
    if(!active())return;
    for(const {from,to} of result.changes){
      invalidateThumb(from,draft.view);
      if(to)invalidateThumb(to,draft.view);
    }
    const inspectorTab=reselectResourceEntriesBatch(new Map(result.changes.map(({from,to})=>[from,to])));
    for(const key of destinations)invalidateThumb(key,draft.view);
    const openKey=draft.operation==='addFile'&&directoryMode.value==='imageBlank'&&directoryOpenImage.checked?result.added[0]:undefined;
    showPack(result.view,false);directoryDialog.close();
    if(inspectorTab)activateResourceBrowser(inspectorTab);
    text('notice',()=>t('resource.directoryApplied',{count:result.skipped.length}));
    if(openKey==='pack.png')await openPackCoverEditor(true);
    else if(openKey&&packResourceEntry(result.view,openKey)?.capabilities.pixelEdit)await openPixelEditor(openKey,false,false,'raw');
  }catch(error){
    if(active()){
      text('resource-directory-status',String(error));draft.plan=undefined;
      element('resource-directory-plan').hidden=false;
      for(const id of ['resource-directory-skip','resource-directory-overwrite'])element(id).hidden=true;
    }
  }finally{directorySubmitting=false;for(const {control,disabled} of controls)control.disabled=disabled;}
}
element('resource-directory-cancel').onclick=()=>{if(!directorySubmitting)directoryDialog.close();};
directoryDialog.addEventListener('cancel',event=>{if(directorySubmitting)event.preventDefault();});
directoryDialog.addEventListener('close',()=>{
  if(directoryDialog.open||!directoryDraft)return;
  releaseDirectoryDraft(directoryDraft.view,directoryDraft.plan?.id,directoryDraft.images?.id);
  directoryDraft=null;renderDirectoryImageControls();
});
directoryMode.addEventListener('change',()=>{
  const draft=directoryDraft;if(!draft)return;
  resetDirectoryPreview();
  releaseDirectoryDraft(draft.view,undefined,draft.images?.id);
  draft.images=undefined;draft.imageRequest=undefined;
  renderDirectoryImageControls();
  if(directoryMode.value==='imageClipboard')void selectDirectoryImages('imageClipboard');
});
directoryName.addEventListener('input',resetDirectoryPreview);
directoryPreset.onchange=()=>{
  if(directoryPreset.value!=='custom')directoryWidth.value=directoryHeight.value=directoryPreset.value;
  resetDirectoryPreview();
};
for(const field of [directoryWidth,directoryHeight])field.oninput=()=>{
  directoryPreset.value=directoryWidth.value===directoryHeight.value&&['16','32','64','128'].includes(directoryWidth.value)?directoryWidth.value:'custom';
  window.uiDropdown.sync(directoryPreset);resetDirectoryPreview();
};
element('resource-directory-pick-images').onclick=()=>void selectDirectoryImages('imageLocal');
element('resource-directory-read-clipboard').onclick=()=>void selectDirectoryImages('imageClipboard');
element<HTMLFormElement>('resource-directory-form').onsubmit=event=>{event.preventDefault();void processDirectoryPlan();};
element('resource-directory-skip').onclick=()=>void processDirectoryPlan('skip');
element('resource-directory-overwrite').onclick=()=>void processDirectoryPlan('overwrite');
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
    const result=await request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),sourceForTab(tab,entry.key),entry.key);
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
  if(tab.kind==='template'&&entry.kind==='texture'){void inspectTexture(entry.key,true,sourceForTab(tab,entry.key));return;}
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
    navigate:()=>syncPackBrowserContext(tab),
    select:entry=>pickBrowserItem(tab,entry),
    directoryMenu:(event,folder)=>openDirectoryMenu(event,tab.id,folder),
    open:entry=>{
      const view=current;if(!view)return;
      if(tab.kind!=='pack'){
        if(tab.kind==='template'&&['texture','text'].includes(entry.kind))void beginTemplateDraft(view,entry.key,sourceForTab(tab,entry.key));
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
      if(tab.kind==='pack'){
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
      return tab.kind==='pack'?getCachedThumb(key,view):sourceThumbnailCache.get(sourceThumbnailId(sourceThumbnailGroup(view,sourceForTab(tab,key)),key))??undefined;
    },
    badge:key=>tab.kind==='pack'&&textureProjects.has(key)?projectBadge():null,
    thumbnail:async key=>{
      const view=current;if(!view)return null;
      if(tab.kind==='pack')return loadThumbnail(key,view);
      return sourceResourceThumbnail(view,sourceForTab(tab,key),key);
    }
  });
  const panel={tab,browser,request:0};
  resourceBrowsers.set(tab.id,panel);
  if(current)updateResourceBrowser(panel,current);
  return host;
}
function resourceTabFromDock(tab:WorkbenchDock.Tab):ResourceTabConfig{
  if(tab.kind==='pack')return {id:tab.id,kind:'pack'};
  return {id:tab.id,kind:'template',mode:tab.state?.mode==='full'?'full':'missing',
    sourceIds:tab.state?.sourceIds??resourceSettings?.defaults[1].sourceIds??['official']};
}
function dockTab(config:ResourceTabConfig,state:Record<string,unknown>={}):WorkbenchDock.Tab{
  const {mode,sourceIds}=config;
  return {id:config.id,kind:config.kind,state:config.kind==='template'?{...state,mode,sourceIds}:state};
}
function mapDockTabs(node:WorkbenchDock.Node,map:(tab:WorkbenchDock.Tab)=>WorkbenchDock.Tab|null):WorkbenchDock.Node{
  if('tabs' in node)return {...node,tabs:node.tabs.map(map).filter((tab):tab is WorkbenchDock.Tab=>!!tab)};
  return {...node,first:mapDockTabs(node.first,map),second:mapDockTabs(node.second,map)};
}
function restoreResourceTabs(stored:WorkbenchDock.Node,settings:ResourceTabSettings):WorkbenchDock.Node{
  const claimed=new Set<string>();
  const restored=mapDockTabs(stored,tab=>{
    if(!tab||claimed.has(tab.id))return null;
    claimed.add(tab.id);
    if(tab.id==='inspector'&&tab.kind==='inspector')return tab;
    let config=settings.tabs?.find(entry=>entry.id===tab.id);
    if(!settings.tabs){
      if(tab.kind==='pack')config={id:tab.id,kind:'pack'};
      else if(tab.kind==='template')config={...settings.defaults[1],id:tab.id};
      else if(tab.kind==='external'&&settings.sources.some(source=>source.id===tab.state?.id)){
        config={id:tab.id,kind:'template',mode:'full',sourceIds:[tab.state.id]};
        return dockTab(config,{title:tab.state.title});
      }
    }
    return config?dockTab(config,tab.state):null;
  });
  const configured=settings.tabs??settings.defaults;
  if(settings.tabs){
    const order=new Map(configured.map((tab,index)=>[tab.id,index]));
    const sort=(node:WorkbenchDock.Node)=>{
      if('tabs' in node)node.tabs.sort((left,right)=>(order.get(left.id)??Infinity)-(order.get(right.id)??Infinity));
      else{sort(node.first);sort(node.second);}
    };
    sort(restored);
  }
  const missing=configured.filter(entry=>!claimed.has(entry.id)).map(entry=>dockTab(entry));
  if(!missing.length)return restored;
  let leaf=restored;
  while('axis' in leaf)leaf=leaf.second;
  leaf.tabs.push(...missing);
  return restored;
}
function queueResourceTabs(view:PackView,tabs:WorkbenchDock.Tab[]){
  if(view.legacy)return resourceTabsQueue;
  const configs=tabs.filter(tab=>tab.kind!=='inspector').map(resourceTabFromDock),signature=JSON.stringify(configs);
  if(signature===resourceTabsWritten)return resourceTabsQueue;
  resourceTabsWritten=signature;
  resourceTabsQueue=resourceTabsQueue.catch(()=>{}).then(async()=>{
    await request('resource:saveTabs',sourceContext(view),configs);
  }).catch(error=>{
    if(resourceDockContext===JSON.stringify([view.root,view.version])){
      if(resourceTabsWritten===signature)resourceTabsWritten='';
      text('notice',String(error));
    }
    throw error;
  });
  void resourceTabsQueue.catch(()=>{});
  return resourceTabsQueue;
}
function ensureResourceDock(view:PackView){
  const identity=JSON.stringify([view.root,view.version]);
  if(identity===resourceDockContext&&view.legacy===resourceDockLegacy)return;
  resourceDock?.destroy();resourceDock=null;
  resourceDockLegacy=view.legacy;
  resourceDockContext=identity;resourceTabsWritten='';resourceSettings=null;lastPackBrowser='pack';inspectorBrowserId='';invalidateSourceThumbnails();
  void request<ResourceTabSettings>('resource:templateSettings',sourceContext(view),false).then(settings=>{
    if(current?.root!==view.root||current.version!==view.version||resourceDockContext!==identity)return;
    resourceSettings=settings;mountResourceDock(current,identity,settings);
  }).catch(error=>{
    if(resourceDockContext===identity){resourceDockContext='';text('notice',String(error));}
  });
}
function mountResourceDock(view:PackView,identity:string,settings:ResourceTabSettings){
  const configured=settings.tabs??settings.defaults;
  const layout=(tabs:ResourceTabConfig[]):WorkbenchDock.Node=>{
    const [first,...rest]=tabs.map(entry=>dockTab(entry,entry.kind==='pack'?{query:view.scope}:{}));
    return rest.length?{axis:'x',ratio:.5,first:{tabs:[first]},second:{tabs:rest}}:{tabs:[first]};
  };
  resourceDock=WorkbenchDock.mount(resourceDockHost,{
    storageKey:`layout:resource-browser:${identity}`,
    initial:()=>layout(configured),
    resetInitial:()=>layout(settings.defaults),
    restore:stored=>restoreResourceTabs(stored,settings),
    persist:layout=>mapDockTabs(layout,tab=>{
      if(tab.kind!=='template')return tab;
      const {mode,sourceIds,...state}=tab.state;
      return {...tab,state};
    }),
    onSave:tabs=>{void queueResourceTabs(view,tabs);},
    valid:tab=>tab.kind==='pack'||tab.kind==='template'||tab.id==='inspector'&&tab.kind==='inspector',
    title:tab=>{
      if(tab.kind==='inspector')return t('resource.inspector');
      const source=t(tab.kind==='pack'?'resource.browserPack':tab.state?.mode==='full'?'resource.browserTemplateFull':'resource.browserTemplate');
      return tab.state?.title?`${source} · ${tab.state.title}`:source;
    },
    content:createResourceBrowser,
    duplicate:tab=>({id:crypto.randomUUID(),kind:tab.kind,state:structuredClone(tab.state)}),
    canDuplicate:tab=>tab.kind!=='inspector',
    canClose:tab=>tab.kind==='inspector'||(resourceDock?.tabs().some(item=>item.id!==tab.id&&item.kind!=='inspector')??true),
    add:openResourceTabMenu,
    tabActions:tab=>tab.kind==='template'?[{label:t('resource.templateSettings'),run:()=>void openTemplateSettings(tab)}]:[],
    disposeTab:tab=>{
      if(tab.kind==='inspector'){resourceInspector.hidden=true;element('manage-view').append(resourceInspector);return;}
      resourceBrowsers.get(tab.id)?.browser.dispose();resourceBrowsers.delete(tab.id);
      syncResourceToolbar();
    },
    onActivate:activateResourceBrowser
  });
  const pack=activePackBrowser();if(pack)syncPackBrowserContext(pack);
  syncResourceToolbar();resourceDock.refresh();
  resourceDock.save();
}
const templateDialog=element<HTMLDialogElement>('template-settings-dialog');
let templateDraft:{view:PackView;tab:WorkbenchDock.Tab;settings:ResourceTabSettings;order:string[];selected:Set<string>}|null=null;
let templateSettingsSubmitting=false;
async function openTemplateSettings(tab?:WorkbenchDock.Tab){
  const view=current;
  if(!view||!resourceDock||templateDialog.open)return;
  tab??=resourceDock.tabs().find(item=>item.kind==='template')??addResourceTab('template','missing')??undefined;
  if(!tab)return;
  const config=resourceTabFromDock(tab),settings=resourceSettings;
  if(!settings)return;
  const draft={view,tab,settings,order:[...new Set([...(config.sourceIds??[]),'official',...settings.sources.map(source=>source.id)])],
    selected:new Set(config.sourceIds)};
  templateDraft=draft;
  field('template-settings-mode').value=config.mode??'missing';
  window.uiDropdown.sync(element<HTMLSelectElement>('template-settings-mode'));
  text('template-settings-status','');renderTemplateSettings();templateDialog.showModal();
  await refreshTemplateSettings(draft);
}
async function refreshTemplateSettings(draft:NonNullable<typeof templateDraft>){
  try{
    const settings=await request<ResourceTabSettings>('resource:templateSettings',sourceContext(draft.view));
    if(templateDraft!==draft)return;
    draft.settings=settings;resourceSettings=settings;
    const available=new Set(['official',...settings.sources.map(source=>source.id)]);
    draft.order=[...draft.order.filter(id=>available.has(id)),...[...available].filter(id=>!draft.order.includes(id))];
    for(const id of draft.selected)if(!available.has(id))draft.selected.delete(id);
    renderTemplateSettings();
  }catch(error){if(templateDraft===draft)text('template-settings-status',String(error));}
}
function templateButton(label:string,run:()=>void,disabled=false){
  const button=document.createElement('button');button.type='button';button.textContent=t(label);button.disabled=disabled;button.onclick=run;
  return button;
}
function renderTemplateSettings(){
  const draft=templateDraft;if(!draft||templateSettingsSubmitting)return;
  const container=element('template-settings-sources');container.replaceChildren();
  for(const [index,id] of draft.order.entries()){
    const description=draft.settings.sources.find(source=>source.id===id);
    const issue=draft.settings.issues.find(issue=>issue.id===id);
    const row=document.createElement('div'),label=document.createElement('label'),enabled=document.createElement('input'),name=document.createElement('span');
    row.className='template-source-row';
    row.dataset.sourceId=id;
    label.className='template-source-toggle';
    name.className='template-source-name';
    name.textContent=description?.name??t('resource.templateOfficial');
    enabled.type='checkbox';enabled.checked=draft.selected.has(id);
    enabled.disabled=draft.view.legacy;
    enabled.onchange=()=>{if(enabled.checked)draft.selected.add(id);else draft.selected.delete(id);};
    label.append(enabled,name);row.append(label);
    if(description?.path){
      const path=document.createElement('small');path.textContent=description.path;row.append(path);
    }
    if(issue?.error){
      const detail=document.createElement('small');detail.textContent=issue.error;detail.className='template-source-issue';row.append(detail);
    }
    const actions=document.createElement('div');actions.className='template-source-actions';
    const move=(offset:number)=>{
      const adjacent=index+offset;
      [draft.order[index],draft.order[adjacent]]=[draft.order[adjacent],draft.order[index]];
      renderTemplateSettings();
      const moved=container.querySelector(`.template-source-row[data-source-id="${CSS.escape(id)}"]`);
      const sameDirection=moved?.querySelectorAll<HTMLButtonElement>('.template-source-actions button')[offset<0?0:1];
      (sameDirection&&!sameDirection.disabled?sameDirection:moved?.querySelector<HTMLButtonElement>('.template-source-actions button:not(:disabled)'))?.focus();
    };
    actions.append(templateButton('resource.templateMoveUp',()=>move(-1),index===0||draft.view.legacy),
      templateButton('resource.templateMoveDown',()=>move(1),index===draft.order.length-1||draft.view.legacy));
    if(description)actions.append(templateButton('resource.templateRelocate',()=>void pickConfiguredTemplate(description.kind==='directory'?'directory':'archive',id),draft.view.legacy),
      templateButton('resource.templateRemove',()=>void mutateTemplateSettings(draft,async()=>{
        await resourceTabsQueue.catch(()=>{});
        await request('resource:removeTemplateSource',sourceContext(draft.view),id);
        for(const tab of resourceDock?.tabs()??[])if(tab.kind==='template')tab.state.sourceIds=resourceTabFromDock(tab).sourceIds?.filter(sourceId=>sourceId!==id);
      }),draft.view.legacy));
    else actions.append(templateButton('resource.templatePrepareOfficial',()=>void mutateTemplateSettings(draft,async()=>{
      await request('resource:prepareOfficialTemplate',sourceContext(draft.view));
    }),draft.view.version==='compatible'));
    row.append(actions);container.append(row);
  }
  for(const id of ['template-settings-mode','template-add-directory','template-add-archive','template-settings-save']){
    element<HTMLButtonElement>(id).disabled=draft.view.legacy;
  }
}
function refreshConfiguredTemplates(view:PackView){
  invalidateSourceThumbnails();
  for(const panel of resourceBrowsers.values())updateResourceBrowser(panel,view);
}
async function mutateTemplateSettings(draft:NonNullable<typeof templateDraft>,action:()=>Promise<void>){
  if(templateSettingsSubmitting||current?.root!==draft.view.root||current.version!==draft.view.version)return;
  const controls=Array.from(templateDialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  for(const control of controls)control.disabled=true;
  try{
    await action();
    if(current?.root===draft.view.root&&current.version===draft.view.version)refreshConfiguredTemplates(current);
    if(templateDraft===draft){text('template-settings-status','');await refreshTemplateSettings(draft);}
  }catch(error){if(templateDraft===draft)text('template-settings-status',String(error));}
  finally{for(const control of controls)if(control.isConnected)control.disabled=false;}
}
async function pickConfiguredTemplate(kind:'directory'|'archive',id?:string){
  const draft=templateDraft;if(!draft)return;
  await mutateTemplateSettings(draft,async()=>{
    const record=await request<TemplateSourceConfig|null>('resource:pickTemplateSource',sourceContext(draft.view),kind,id);
    if(!record)return;
    if(!draft.order.includes(record.id))draft.order.push(record.id);
    if(!id)draft.selected.add(record.id);
  });
}
element('template-settings').onclick=()=>void openTemplateSettings();
element('template-add-directory').onclick=()=>void pickConfiguredTemplate('directory');
element('template-add-archive').onclick=()=>void pickConfiguredTemplate('archive');
templateDialog.addEventListener('close',()=>{if(!templateDialog.open)templateDraft=null;});
templateDialog.addEventListener('cancel',event=>{if(templateSettingsSubmitting)event.preventDefault();});
element('template-settings-save').onclick=async()=>{
  const draft=templateDraft;
  if(templateSettingsSubmitting||!draft||!templateDialog.open||current?.root!==draft.view.root||current.version!==draft.view.version)return;
  const {tab}=draft,prior=resourceTabFromDock(tab);
  const active=()=>templateDraft===draft&&templateDialog.open&&current?.root===draft.view.root&&current.version===draft.view.version;
  tab.state.mode=field('template-settings-mode').value;tab.state.sourceIds=draft.order.filter(id=>draft.selected.has(id));
  templateSettingsSubmitting=true;
  const unlock=lockDialogControls(templateDialog);
  try{
    await queueResourceTabs(current,resourceDock?.tabs()??[]);
    if(!active())return;
    resourceDock?.updateTab(tab);refreshConfiguredTemplates(current);templateDialog.close();
  }catch(error){if(active()){tab.state.mode=prior.mode;tab.state.sourceIds=prior.sourceIds;text('template-settings-status',String(error));}}
  finally{templateSettingsSubmitting=false;unlock();if(active())renderTemplateSettings();}
};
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
  const mount=element(currentWorkspaceMode==='draw'?'draw-resource-mount':'manage-resource-mount');
  if(resourceDockHost.parentElement!==mount)mount.append(resourceDockHost);
  resourceDockHost.hidden=!current;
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
  if(mode==='tools'&&current&&!field('tool-target-dir').value){
    field('tool-target-dir').value=current.root;
    field('tool-target-dir').dispatchEvent(new Event('input',{bubbles:true}));
  }
}
function syncWorkbenchSelection(){syncTextureMcmetaButton('ed-edit-mcmeta',current,window.pixelEditor?.activeKey()??'');}
window.addEventListener('texturetabchange',syncWorkbenchSelection);
element('ed-edit-mcmeta').onclick=()=>{const key=window.pixelEditor?.activeKey();if(current&&key)void openTextureMcmeta(current,key);};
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
  if(contextSwitched){clearProjectDrafts();thumbCache.clear();prewarmToken++;element('texture-menu').hidden=true;}
  if(!thumbnailIndex.has(data))thumbnailIndex.set(data,new Map(data.entries.filter(entry=>entry.kind==='texture').map(entry=>[entry.key,entry.revision])));
  current=data;targets();element('migrate').hidden=!data.legacy;element('variant-tools').hidden=data.legacy;
  setReleaseButton(element<HTMLButtonElement>('current-version'),data.version);
  text('active',data.name);text('project-name',data.name);text('project-path',data.root);text('version-tag',t('project.versionTag',{version:data.version}));
  if(reset){window.pixelEditor?.resetTabs();setWorkspaceMode(window.pixelEditor?.hasStandalone()?'draw':'manage');}
  if(navigate)screen('library');
  render();
  syncWorkbenchSelection();
  syncTextureMcmetaButton('inspect-edit-mcmeta',current,activeKey);
  if(!navigate&&currentScreenId==='library'&&currentWorkspaceMode==='pack-info'&&contextSwitched)void loadPackInfoStudio();
  void refreshHeaderPackSummary();
  startSilentPrewarm(data);
  void refreshTextureProjects(data).catch(()=>{});
}
async function changeProject(work:()=>Promise<void>){
  if(!await confirmDocumentClose({key:'dialog.unsaved.switchContext'},true))return;
  await resourceTabsQueue.catch(()=>{});
  const draw=element('draw-workbench');
  draw.inert=true;
  try{await work();}finally{draw.inert=false;}
}
click('migrate',()=>changeProject(async()=>{const data=await request<PackView|null>('migrate');if(data)showPack(data);}));click('verify-output',async()=>{if(await request('verifyOutput'))text('notice',t('project.qaRecorded'));});
type DraftSeed={draft:true;importing:boolean;name:string;location:string|null;source?:string;description:string;format?:number|number[];referenceVersion?:string};
function selectPackFormat(format?:number|number[],referenceVersion?:string){
  if(referenceVersion){selected(referenceVersion);return;}
  const selection=inferReferenceVersion(builtInVersions,format,field('version').value);
  if(selection){
    selected(selection.id);
    if(selection.approximate){text('source-format-hint',()=>t('project.referenceApproximate',{version:selection.id}));element('source-format-hint').hidden=false;}
  }
  else{
    const button=element<HTMLButtonElement>('version');
    button.value='';text('version',()=>t('project.compatibleReference'));
  }
}
function inferReferenceVersion(profiles:ReleaseProfile[],format:number|number[]|undefined,preferred:string){
  const [major,minor=0]=Array.isArray(format)?format:[format];
  if(major===undefined||!Number.isSafeInteger(major)||!Number.isSafeInteger(minor)||major<=0||minor<0)return;
  const tuple=(profile:ReleaseProfile)=>Array.isArray(profile.format)?profile.format:[profile.format,0];
  const exact=profiles.filter(profile=>{const [candidateMajor,candidateMinor=0]=tuple(profile);return candidateMajor===major&&candidateMinor===minor;});
  const match=exact.find(profile=>profile.id===preferred)??exact.at(-1);
  if(match)return {id:match.id,approximate:false};
  const closest=profiles.reduce<ReleaseProfile|undefined>((best,profile)=>{
    if(!best)return profile;
    const [candidateMajor,candidateMinor=0]=tuple(profile),[bestMajor,bestMinor=0]=tuple(best);
    const compared=Math.abs(candidateMajor-major)-Math.abs(bestMajor-major)||Math.abs(candidateMinor-minor)-Math.abs(bestMinor-minor);
    return compared<0||compared===0&&candidateMajor<=bestMajor?profile:best;
  },undefined);
  return closest&&{id:closest.id,approximate:true};
}
async function draft(mode:boolean,seed?:DraftSeed){if(!seed)await request('reset');await registryReady;importing=mode;text('draft-title',draftTitle);element('import-tools').hidden=!mode;field('name').value=seed?.name??'';field('description').value=seed?.description??'';selected(latest||builtInVersions.at(-1)?.id||'1.21.3');if(mode&&seed?.source)selectPackFormat(seed.format,seed.referenceVersion);text('source-info',seed?.source||(()=>t('project.notSelected')));text('target',seed?.location||(()=>t('project.notSelected')));screen('draft');field('name').focus();if(seed)void loadVersions().catch(error=>text('catalog-status',String(error)));}
async function openResult(action:string,value:string){await changeProject(async()=>{const result=await request<PackView|DraftSeed|null>(action,value);if(!result)return;if('draft' in result)await draft(result.importing,result);else showPack(result);});}
click('new',()=>draft(false));click('import',()=>draft(true));click('home',async()=>{screen('landing');await dashboard();});element('active').onclick=()=>{if(!busy&&current)showPack(current,false);};
for(const mode of ['file','folder'])click('open-'+mode,()=>openResult('open',mode));
click('open',async()=>screen('opening'));
element('retry-location').onclick=()=>element('location').click();
for(const kind of ['folder','zip'])click('source-'+kind,async()=>{const data=await request<SourceView|null>('source',kind);if(!data)return;const fmtLabel=Array.isArray(data.format)?data.format.join('.'):(data.format??t('status.unknown'));text('source-info',t('project.sourceSummary',{path:data.path,count:data.count,format:fmtLabel}));field('description').value=data.description??'';if(!field('name').value)field('name').value=data.path.split(/[\\/]/).pop()!.replace(/\.zip$/i,'');selectPackFormat(data.format,data.referenceVersion);});
click('location',async()=>{const value=await request<string|null>('location');if(value){text('target',value);if(!field('name').value)field('name').value=value.split(/[\\/]/).pop()!;}});
document.querySelector('form')!.onsubmit=event=>{event.preventDefault();void task(()=>changeProject(async()=>{
  const created=await request<PackView&{compatibleImport?:boolean}>('create',{name:field('name').value,description:field('description').value,version:field('version').value,importing});
  showPack(created);
  if(created.compatibleImport)text('notice',()=>t('project.compatibleImport'));
}));};
async function refresh(){
  const previous=current;
  try{const updated=await request<PackView>('refresh');if(current===previous){
    invalidateSourceThumbnails();showPack(updated,false);
    if(currentScreenId==='library'&&(currentWorkspaceMode==='pack-info'||
      packInfoRoot===updated.root&&packInfoState?.version===updated.version))void loadPackInfoStudio();
    for(const panel of resourceBrowsers.values())if(panel.tab.kind==='template'){panel.signature=undefined;updateResourceBrowser(panel,updated);}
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
click('save-scope',async()=>{
  const tab=activePackBrowser();if(!tab)return;
  showPack(await request<PackView>('scope',tab.state.query??''),false);text('notice',t('project.scopeSaved'));
});
click('export',async()=>{const path=await request<string|null>('export');if(path)text('notice',()=>t('project.exportedPath',{path}));});
element('copy').onclick=async()=>{try{await request('copy',element('reason').textContent);text('notice',t('dialog.error.diagnosticsCopied'));}catch(error){text('notice',String(error));}};
function resetInspector(){activeKey='';syncTileSelection();element('inspect-empty').hidden=false;element('inspect-detail').hidden=true;text('inspect-name',t('resource.textureDetails'));}
const textureActions={rename:'resource.rename',move:'resource.move',duplicate:'resource.duplicate',delete:'resource.delete'} as const;
type TextureAction=keyof typeof textureActions;
let textureOperationSubmitting=false,textureOperationSession:symbol|undefined;
const textureOperationDialog=element<HTMLDialogElement>('texture-operation');
element('texture-operation-cancel').onclick=()=>{if(!textureOperationSubmitting)textureOperationDialog.close();};
textureOperationDialog.addEventListener('cancel',event=>{if(textureOperationSubmitting)event.preventDefault();});
textureOperationDialog.addEventListener('close',()=>{if(!textureOperationDialog.open&&textureOperationSubmitting)textureOperationSession=undefined;});
async function changeTexture(key:string,operation:TextureAction){
  const project=current;if(!project||project.legacy||textureOperationSession||textureOperationSubmitting)return;
  const dialog=element<HTMLDialogElement>('texture-operation');
  const showDialog=operation!=='duplicate',session=textureOperationSession=Symbol();
  const ownsOperation=()=>textureOperationSession===session&&current?.root===project.root&&current.version===project.version;
  const active=()=>ownsOperation()&&(!showDialog||dialog.open);
  let unlock:(()=>void)|undefined;
  try{
    if(showDialog){
      dialog.dataset.variant=operation==='delete'?'choice':'form';
      const submit=element('texture-operation-confirm');
      submit.classList.toggle('danger',operation==='delete');
      submit.classList.toggle('primary',operation!=='delete');
      text('texture-operation-title',()=>t(textureActions[operation]));text('texture-operation-message',()=>operation==='delete'?t('resource.deleteConfirmation',{path:key}):'');
      element('texture-name-row').hidden=operation!=='rename';element('texture-namespace-row').hidden=operation!=='move';element('texture-directory-row').hidden=operation!=='move';
      field('texture-operation-name').value=key.split('/').pop()??'';field('texture-operation-namespace').value=keyNamespace(key);field('texture-operation-directory').value=keyTextureFolder(key);
      const form=element<HTMLFormElement>('texture-operation-form');
      const confirmed=await new Promise<boolean>(resolve=>{
        const cancelled=()=>{form.onsubmit=null;resolve(false);};
        dialog.addEventListener('close',cancelled,{once:true});
        form.onsubmit=event=>{
          event.preventDefault();
          dialog.removeEventListener('close',cancelled);
          form.onsubmit=event=>event.preventDefault();
          textureOperationSubmitting=true;
          unlock=lockDialogControls(dialog);
          resolve(true);
        };
        dialog.showModal();
        element(operation==='delete'?'texture-operation-cancel':operation==='rename'?'texture-operation-name':'texture-operation-namespace').focus();
      });
      if(!confirmed)return;
    }
    if(!active())return;
    textureOperationSubmitting=true;
    const actions={rename:'renameTexture',move:'moveTexture',duplicate:'duplicateTexture',delete:'deleteTexture'};
    const args=operation==='rename'?[field('texture-operation-name').value.trim()]:operation==='move'?[field('texture-operation-namespace').value.trim(),field('texture-operation-directory').value.trim()]:[];
    await task(async()=>{
      const approval=operation==='delete'?await window.pixelEditor?.approveTextureChanges([key]):undefined;
      if(approval===null||!active())return;
      if(operation==='rename'){
        const [name]=args,filename=name.endsWith('.png')?name:`${name}.png`;
        checkTextureTarget(key,`${key.slice(0,key.lastIndexOf('/')+1)}${filename}`);
      }
      if(operation==='move'){
        const [namespace,directory]=args,filename=key.slice(key.lastIndexOf('/')+1);
        checkTextureTarget(key,`assets/${namespace}/textures/${directory?`${directory}/`:''}${filename}`);
      }
      const result=operation==='duplicate'
        ?await request<{nextKey:string|null;view:PackView}>(actions.duplicate,key,window.pixelEditor?.openProjectTexturePaths()??[],sourceContext(project))
        :await request<{nextKey:string|null;view:PackView}>(actions[operation],key,...args);
      if(!active()||result.view.root!==project.root||result.view.version!==project.version)return;
      if(approval)await approval.closeAfterWrite([key]);
      if(!active())return;
      if(operation!=='duplicate')await window.pixelEditor?.rebindTexture(key,result.nextKey);
      if(!active())return;
      invalidateThumb(key,project);if(result.nextKey)invalidateThumb(result.nextKey,project);
      reselectResourceEntries(key,result.nextKey);
      const selected=activeKey===key;if(selected&&!result.nextKey)resetInspector();showPack(result.view,false);
      if(selected&&result.nextKey)await inspectTexture(result.nextKey,false);
      text('notice',()=>t('resource.actionCompleted',{action:t(textureActions[operation])}));
    });
  }finally{
    if(textureOperationSession===session){
      if(showDialog&&active()){
        element<HTMLFormElement>('texture-operation-form').onsubmit=null;
        dialog.close();
      }
      textureOperationSession=undefined;
    }
    textureOperationSubmitting=false;
    unlock?.();
  }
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
  }
  if(activeKey)syncProjectInspector(activeKey);
}
function syncProjectInspector(key:string){const exists=textureProjects.has(key);element('inspect-project-badge').hidden=!exists;element('inspect-project-open').hidden=!exists;element('inspect-raw-open').hidden=!exists||!current?.present.includes(key);element('inspect-pixel').hidden=exists||!current?.present.includes(key);}
function projectEditorOptions(view:PackView,key:string,exists:boolean):PixelEditorOptions['project']{
  if(view.legacy||!/^assets\/[a-z0-9_.-]+\/textures\/.+\.png$/.test(key))return undefined;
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
async function openPixelEditor(key:string,isMissing:boolean,fromRef:boolean,mode:'auto'|'project'|'raw'='auto',templateReference?:string,templateSource:ResourceSource={kind:'template'}){
  const view=current;if(!window.pixelEditor||!view)return;
  const sameContext=()=>current?.root===view.root&&current.version===view.version;
  const overlay=Boolean(view.entries.find(entry=>entry.key===key)?.overlay);
  if(overlay&&isMissing)return;
  if(isMissing&&fromRef){
    try{
      const response=await window.studio['resource:importSource'](sourceContext(view),templateSource,key,key) as
        {ok:boolean;value:PackView;error?:string;code?:string;messageKey?:string};
      if(!sameContext())return;
      if(response.ok)return await openImportedTemplate(view,response.value,key,key,templateSource);
      throw new Error(response.error);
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
  const refUrl=templateReference?await request<ResourceSourcePreview>('resource:sourcePreview',sourceContext(view),templateSource,templateReference)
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
for(const id of ['template-settings','verify-output','close-project']){
  document.getElementById(id)?.addEventListener('click',()=>{const more=document.getElementById('project-more') as HTMLDetailsElement|null;if(more)more.open=false;});
}
click('close-project',()=>changeProject(async()=>{
  await request('closeProject');
  clearProjectDrafts();
  const target=field('tool-target-dir');
  if(target.value===current?.root){
    target.value='';target.dispatchEvent(new Event('input',{bubbles:true}));
  }
  current=null;
  resourceDock?.destroy();resourceDock=null;resourceDockContext='';thumbCache.clear();invalidateSourceThumbnails();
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
 const selection=languageContext(),vanilla=selection.namespace==='minecraft'&&selection.version!=='compatible';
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
 if(identity!==languageIdentity&&languageDraft.size){
  const previousIdentity=languageIdentity;
  languageBusy=true;
  const accepted=await confirmDiscardDraft().finally(()=>{languageBusy=false;});
  if(JSON.stringify(languageContext())!==identity||languageIdentity!==previousIdentity)return;
  if(!accepted){
   const previous=JSON.parse(previousIdentity);
   for(const [id,value] of [['mc-lang-code',previous.lang],['mc-lang-namespace',previous.namespace]]){
    const control=field(id);control.value=value;
    if(control instanceof HTMLSelectElement)window.uiDropdown.sync(control);
   }
   return;
  }
 }
 if(identity!==languageIdentity){languageDraft.clear();languageView=undefined;languageIdentity=identity;languagePage=0;}
 const editKey=languageEditKey,editWasReadOnly=languageEditValue.readOnly;
 if(action==='save'&&languageEditDialog.open)languageEditValue.readOnly=true;
 languageBusy=true;renderLanguage();const ctx={root,version};
 try{
  if(action==='update'&&namespace==='minecraft'&&version!=='compatible'){
   if(languageDraft.size){text('mc-lang-status',()=>t('mcLang.saveFirst'));return;}
   const result=await request<{needsClientDownload?:boolean;clientSize:number}>('mcLang:update',version,lang,false);
   if(result.needsClientDownload){
    if(JSON.stringify(languageContext())!==identity)return;
    const accepted=await EditorCore.confirmChoice({title:t('mcLang.update'),message:t('mcLang.confirm',{size:result.clientSize}),confirmLabel:t('settings.clients.download')});
    if(!accepted||JSON.stringify(languageContext())!==identity||languageIdentity!==identity)return;
    await request('mcLang:update',version,lang,true);
   }
  }
  if(action==='save'&&languageView){if(!languageDraft.size)return;languageView=await request('mcLang:saveOverrides',ctx,namespace,lang,Object.fromEntries(languageDraft),languageView.templateRev,languageView.resourceRev,languageView.sharedRev,{allowLang:true,key:languageView.key});languageDraft.clear();}
  else if(action==='export'){if(languageDraft.size){text('mc-lang-status',()=>t('mcLang.saveFirst'));return;}await request('mcLang:exportFull',ctx,namespace,lang,{allowLang:true});}
  else if(action!=='open'||!languageDraft.size)languageView=await request('mcLang:open',ctx,namespace,lang);
  const view=languageView;text('mc-lang-status',()=>namespace==='minecraft'&&version!=='compatible'?[t('mcLang.status',{version,state:t(view?.cachedAt?'mcLang.cached':'mcLang.missing'),date:formatIsoFriendly(view?.cachedAt??null)}),view?.source&&t('mcLang.origin',{source:t('mcLang.source.'+view.source),rev:(view.templateRev??'').slice(0,12)}),view?.offline&&t('mcLang.offline')].filter(Boolean).join(' · '):view?.key??'');
 }catch(error){text('mc-lang-status',String(error));}finally{
  if(action==='save'&&languageEditDialog.open&&languageEditKey===editKey)languageEditValue.readOnly=editWasReadOnly;
  languageBusy=false;renderLanguage();
 }
}
element('mode-mc-lang').onclick=()=>{setWorkspaceMode('mc-lang');void languageAction('open');};
for(const id of ['mc-lang-namespace','mc-lang-code'])field(id).onchange=()=>void languageAction('open');
for(const action of ['update','save','export'] as const)element('mc-lang-'+action).onclick=()=>void languageAction(action);
element('mc-lang-add').onclick=()=>{field('mc-lang-new-key').value='';element<HTMLDialogElement>('mc-lang-new').showModal();field('mc-lang-new-key').focus();};
element<HTMLFormElement>('mc-lang-new-form').onsubmit=event=>{event.preventDefault();const key=field('mc-lang-new-key').value.trim();if(!key||[languageView?.template,languageView?.overrides,languageView?.sharedActive?languageView?.sharedOverrides:undefined].some(values=>values&&Object.hasOwn(values,key))||languageDraft.has(key)){field('mc-lang-new-key').setCustomValidity(t('mcLang.keyInvalid'));field('mc-lang-new-key').reportValidity();return;}element<HTMLDialogElement>('mc-lang-new').close();languageDraft.set(key,'');field('mc-lang-search').value=key;field('mc-lang-filter').value='';languagePage=0;renderLanguage();};
field('mc-lang-new-key').oninput=()=>field('mc-lang-new-key').setCustomValidity('');
element('mc-lang-new-cancel').onclick=()=>element<HTMLDialogElement>('mc-lang-new').close();
document.addEventListener('keydown',event=>{
 if(event.defaultPrevented||element('mc-lang-view').hidden||!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='s')return;
 const modal=document.querySelector('dialog[open]');
 if(modal&&(!(event.target instanceof Element)||event.target.closest('dialog[open]')!==languageEditDialog))return;
 event.preventDefault();
 if(languageView&&(languageView.format==='json'||languageView.format==='lang'))void languageAction('save');
});
field('mc-lang-search').oninput=field('mc-lang-filter').onchange=()=>{languagePage=0;renderLanguage();};
element('mc-lang-prev').onclick=()=>{languagePage--;renderLanguage();};element('mc-lang-next').onclick=()=>{languagePage++;renderLanguage();};
window.addEventListener('localechange',()=>{if(!element('mc-lang-view').hidden)renderLanguage();});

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
click('inspect-draft-ref',async()=>{if(activeKey&&current)await beginTemplateDraft(current,activeKey,inspectorTemplateSource??undefined);});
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
    await draft(true,{draft:true,importing:true,name:baseName,location:null,source:t('project.sourceSummary',{path:data.path,count:data.count,format:fmtStr}),description:data.description??'',format:data.format,referenceVersion:data.referenceVersion});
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
    if(element('draw-workbench').hidden||window.pixelEditor?.activeKey()||e.defaultPrevented||document.querySelector('dialog[open]'))return;
    const tag=(e.target as HTMLElement|null)?.tagName;
    if(tag==='INPUT'||tag==='TEXTAREA')return;
    if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='n'){
      e.preventDefault();openDialog();
    }
  });
  window.pixelEditor?.setNewFileHandler(openDialog);
})();
let packInfoState:PackInfoData|null=null,packInfoSaving=false;
let packTranslations:Record<string,string>={};
let packInfoRoot:string|null=null;
let packInfoLoad=0;
let packCoverLoad=0,packCoverRevision:string|undefined;
let packCoverBaseline:string|null|undefined;
type SourceCover={dataUrl:string;width:number;height:number;size:number};
type PackInfoSource={name:string;author:string|null;packMeta:Record<string,any>;cover:SourceCover|null};
let piCoverDraft:{cover:SourceCover;expectedRevision:string|null}|null=null;
let piCopiedSections:Record<string,{value:any;rows:string}>={};
let piCopiedFormat:{value:Record<string,unknown>;fields:string}|null=null;
let piCopiedDescription=false;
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
function packVersionFields(min:ReleaseProfile,max:ReleaseProfile){
  const [low,lowMinor=0]=Array.isArray(min.format)?min.format:[min.format];
  const [high,highMinor=0]=Array.isArray(max.format)?max.format:[max.format];
  if(low>high||low===high&&lowMinor>highMinor)return;
  return {
    legacy:!min.features.majorMinorFormat?String(low):'',
    supportedMin:!min.features.majorMinorFormat&&high>=18&&low!==high?String(low):'',
    supportedMax:!min.features.majorMinorFormat&&high>=18&&low!==high?String(Math.min(64,high)):'',
    min:max.features.majorMinorFormat?`${low}.${lowMinor}`:'',
    max:max.features.majorMinorFormat?`${high}.${highMinor}`:'',
  };
}
type PackVersionFields=ReturnType<typeof packVersionFields>;
function packVersionSelection(profiles:ReleaseProfile[],fields:NonNullable<PackVersionFields>,preferred:readonly string[]){
  const modern=Boolean(fields.min||fields.max),range=Boolean(fields.supportedMin||fields.supportedMax);
  const bounds=modern?[fields.min,fields.max]:range?[fields.supportedMin,fields.supportedMax]:[fields.legacy,fields.legacy];
  const matches=bounds.map((raw,index)=>{
    const parsed=parseTupleFromInput(raw);
    if(parsed===null||(!modern&&typeof parsed!=='number')||(modern&&index===1&&typeof parsed==='number'))return '';
    const [value,minor=0]=Array.isArray(parsed)?parsed:[parsed];
    const exact=profiles.filter(profile=>{
      const [major,revision=0]=Array.isArray(profile.format)?profile.format:[profile.format];
      return major===value&&revision===minor&&(modern||!profile.features.majorMinorFormat);
    });
    return (exact.find(profile=>profile.id===preferred[index])??(index===0?exact[0]:exact.at(-1)))?.id??'';
  });
  if(matches.every(Boolean)&&profiles.findIndex(profile=>profile.id===matches[0])>profiles.findIndex(profile=>profile.id===matches[1]))return ['',''];
  return matches;
}
const piVersionInputs={legacy:'pi-pack-format',supportedMin:'pi-sup-min',supportedMax:'pi-sup-max',min:'pi-min-format',max:'pi-max-format'} as const;
const piGameSelects=['pi-min-game-version','pi-max-game-version'].map(id=>element<HTMLButtonElement>(id));
function syncPackVersionSelection(){
  element('pi-legacy-range-hint').hidden=true;
  const values={legacy:field(piVersionInputs.legacy).value,supportedMin:field(piVersionInputs.supportedMin).value,
    supportedMax:field(piVersionInputs.supportedMax).value,min:field(piVersionInputs.min).value,max:field(piVersionInputs.max).value};
  const [min,max]=packVersionSelection(builtInVersions,values,piGameSelects.map(select=>select.value));
  for(const [index,button] of piGameSelects.entries())setReleaseButton(button,index===0?min:max,'packInfo.customGameVersion');
}
for(const [index,button] of piGameSelects.entries())bindRelease(button.id,{ids:()=>formatReleaseCandidates(builtInVersions),choose:id=>finishRelease(()=>{
  const changed=builtInVersions.find(profile=>profile.id===id);
  if(!changed)return;
  const other=builtInVersions.find(profile=>profile.id===piGameSelects[1-index].value)??changed;
  const ordered=index===0?[changed,other]:[other,changed];
  const formats=builtInVersions.indexOf(ordered[0])<=builtInVersions.indexOf(ordered[1])?packVersionFields(ordered[0],ordered[1]):undefined;
  if(!formats){text('pi-status',()=>t('packInfo.gameVersionOrder'));syncPackVersionSelection();return;}
  for(const key of Object.keys(piVersionInputs) as (keyof typeof piVersionInputs)[])field(piVersionInputs[key]).value=formats[key];
  setReleaseButton(button,id);
  setReleaseButton(piGameSelects[1-index],other.id);
  const earlyRange=!formats.supportedMin&&ordered[1].features.major<18&&ordered[0].features.major!==ordered[1].features.major;
  text('pi-status','');
  if(earlyRange)element('pi-legacy-range-hint').hidden=false;
  else syncPackVersionSelection();
  syncPackLivePreview();
})});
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
for(const id of ['pi-name','pi-author','pi-desc-input'])element(id).addEventListener('input',syncPackLivePreview);
for(const id of Object.values(piVersionInputs)){
  element(id).addEventListener('input',()=>{syncPackVersionSelection();syncPackLivePreview();});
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
  if(cover.status==='unchanged')return;
  packCoverLoad++;
  packCoverRevision='revision' in cover?cover.revision:undefined;
  packCoverBaseline=cover.status==='missing'?null:packCoverRevision;
  const img=element<HTMLImageElement>('pi-preview-img'),fb=element('pi-preview-fallback');
  if(cover.status==='ready'){
    img.src=cover.dataUrl;img.hidden=false;fb.hidden=true;
    text('pi-cover-meta',`${cover.width}×${cover.height} · ${formatBytesShort(cover.size)}`);
  }else{
    img.hidden=true;img.removeAttribute('src');fb.hidden=false;
    text('pi-cover-meta',()=>cover.status==='error'?t('packInfo.coverReadError',{detail:cover.message}):t('packInfo.noCover'));
  }
  element<HTMLButtonElement>('pi-cover-delete').disabled=cover.status!=='ready'&&!(cover.status==='error'&&cover.entry==='file');
}
function showCoverDraft(){
  if(!piCoverDraft)return;
  const {cover}=piCoverDraft,img=element<HTMLImageElement>('pi-preview-img');
  img.src=cover.dataUrl;img.hidden=false;element('pi-preview-fallback').hidden=true;
  text('pi-cover-meta',()=>t('packInfo.copyCoverDraft',{width:cover.width,height:cover.height}));
  for(const id of ['pi-cover-pick','pi-cover-paste','pi-cover-delete','pi-cover-draw'])element<HTMLButtonElement>(id).disabled=true;
}
function clearPackCopyDraft(){
  piCoverDraft=null;piCopiedSections={};piCopiedFormat=null;piCopiedDescription=false;
  for(const id of ['pi-cover-pick','pi-cover-paste','pi-cover-draw'])element<HTMLButtonElement>(id).disabled=false;
}
function hasPackInfoDraft(state:PackInfoData):boolean{
  const baseline=piBaseline;if(!baseline)return false;
  const pack=state.packMeta.pack??{},[supportedMin,supportedMax]=extractSupportedBounds(pack.supported_formats);
  const stored=[String(pack.pack_format??''),supportedMin,supportedMax,formatTupleToInput(pack.min_format),formatTupleToInput(pack.max_format)];
  return !!(piCoverDraft||piCopiedFormat||piCopiedDescription||Object.keys(piCopiedSections).length)||
    Object.values(piVersionInputs).some((id,index)=>field(id).value!==stored[index])||
    field('pi-name').value!==state.name||field('pi-author').value!==state.author||
    element<HTMLTextAreaElement>('pi-desc-input').value!==baseline.description||packDescMode!==baseline.mode||
    field('pi-sync-author').checked!==baseline.syncAuthor||JSON.stringify(piOverlaysDraft)!==baseline.overlays||
    JSON.stringify(piFilterDraft)!==baseline.filter||JSON.stringify(piLangDraft)!==baseline.language;
}
async function loadPackInfoStudio(force=false,savedInfo?:PackInfoData):Promise<void>{
  const view=current;if(!view)return;
  const load=++packInfoLoad;
  const sameContext=packInfoRoot===view.root&&packInfoState?.version===view.version;
  if(!sameContext){
    packInfoState=null;packInfoRoot=null;piBaseline=null;clearPackCopyDraft();
    renderCoverPreviewUI({status:'missing'});packCoverBaseline=undefined;
  }
  const ctx={root:view.root,version:view.version};
  const active=()=>load===packInfoLoad&&current?.root===view.root&&current.version===view.version;
  const coverLoad=++packCoverLoad;
  const showCover=(value:PackCoverData)=>{if(active()&&packCoverLoad===coverLoad&&!piCoverDraft)renderCoverPreviewUI(value);};
  void request<PackCoverData>('pack:getCover',ctx,packCoverRevision).then(showCover)
    .catch(error=>showCover({status:'error',entry:'unknown',message:String(error)}));
  try{
    const info=savedInfo??await request<PackInfoData>('pack:getInfo',ctx);
    if(!active())return;
    if(!force&&sameContext&&packInfoState){
      if(info.packMetaRev===packInfoState.packMetaRev&&info.manifestFields.name===packInfoState.manifestFields.name&&
        info.manifestFields.author===packInfoState.manifestFields.author)return;
      if(hasPackInfoDraft(packInfoState)){text('pi-status',()=>t('packInfo.externalChanges'));return;}
    }
    text('pi-status','');
    packTranslations={};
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
    syncPackVersionSelection();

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
    syncPackLivePreview();
    void request<McLangView>('mcLang:open',ctx,field('mc-lang-namespace').value,field('mc-lang-code').value.toLowerCase()).then(language=>{
      if(!active())return;
      packTranslations={...language.template,...(language.resourceRev!==null?language.overrides:language.sharedActive?language.sharedOverrides:{})};
      syncPackLivePreview();
    }).catch(()=>{});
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
  syncPackVersionSelection();syncPackLivePreview();
};
element('pi-raw-btn').onclick=()=>{
  if(current)void editResourceText(current,'pack.mcmeta');
};
const piCopyDialog=element<HTMLDialogElement>('pi-copy-dialog'),piCopyProject=element<HTMLSelectElement>('pi-copy-project'),
  piCopyVersion=element<HTMLSelectElement>('pi-copy-version'),piCopyApply=element<HTMLButtonElement>('pi-copy-apply');
let piCopySources:Array<{root:string;name:string;versions:string[]}>=[],piCopyPreview:PackInfoSource|null=null,piCopySequence=0,piCopySession=0,piCopyReading=false;
function syncPackCopyApply(){
  piCopyApply.disabled=piCopyReading||!piCopyPreview||!element('pi-copy-fields').querySelector('input:checked');
}
const piFormatKeys=['pack_format','supported_formats','min_format','max_format'];
const packFormatInputSnapshot=()=>JSON.stringify(Object.values(piVersionInputs).map(id=>field(id).value));
function copyFormatValues(pack:Record<string,any>){
  return Object.fromEntries(piFormatKeys.map(key=>[key,pack[key]??null]));
}
function renderPackCopyPreview(source:PackInfoSource|null){
  piCopyPreview=source;
  const fields=element('pi-copy-fields');fields.replaceChildren();piCopyApply.disabled=true;
  if(!source)return;
  const {packMeta}=source,pack=packMeta.pack??{},formats=copyFormatValues(pack);
  const options=[
    ['name','packInfo.copyName',source.name],['author','packInfo.copyAuthor',source.author],
    ['description','packInfo.copyDescription',pack.description],['cover','packInfo.coverTitle',source.cover],
    ['formats','packInfo.formatSection',Object.values(formats).some(value=>value!==null)?formats:null],
    ['overlays','packInfo.overlaysTitle',packMeta.overlays],['filter','packInfo.filterTitle',packMeta.filter],
    ['language','packInfo.copyLanguage',packMeta.language],
  ] as const;
  for(const [key,label,value] of options){
    const row=document.createElement('label'),control=document.createElement('input'),caption=document.createElement('span');
    control.type='checkbox';control.value=key;control.disabled=value==null||key==='cover'&&!piCoverDraft&&packCoverBaseline===undefined;
    control.checked=!control.disabled&&key!=='name'&&key!=='author';control.onchange=syncPackCopyApply;
    caption.textContent=t(label);row.append(control,caption);
    if(key==='cover'&&source.cover){
      const img=document.createElement('img');img.src=source.cover.dataUrl;img.alt=t(label);row.append(img);
    }else{
      const preview=document.createElement('pre');preview.textContent=value==null?t('packInfo.copyMissing'):typeof value==='string'?value:JSON.stringify(value,null,2);
      row.append(preview);
    }
    fields.append(row);
  }
  syncPackCopyApply();
}
async function loadPackCopyPreview(kind?:'zip'|'folder'){
  const view=current;if(!view)return;
  const ctx={root:view.root,version:view.version},sequence=++piCopySequence,session=piCopySession;
  const active=()=>piCopyDialog.open&&session===piCopySession&&sequence===piCopySequence&&ctx.root===current?.root&&ctx.version===current.version;
  piCopyReading=false;
  if(!kind&&(!piCopyProject.value||!piCopyVersion.value)){renderPackCopyPreview(null);return;}
  piCopyReading=true;
  syncPackCopyApply();
  text('pi-copy-status','');
  try{
    const result=await (kind?request<PackInfoSource|null>('pack:pickInfoSource',ctx,kind):
      request<PackInfoSource>('pack:previewInfoSource',ctx,piCopyProject.value,piCopyVersion.value));
    if(active()&&result)renderPackCopyPreview(result);
    if(active()&&kind&&!result&&!piCopyPreview&&piCopyProject.value&&piCopyVersion.value)void loadPackCopyPreview();
  }catch(error){if(active()){if(!kind)renderPackCopyPreview(null);text('pi-copy-status',String(error));}}
  finally{if(active()){piCopyReading=false;syncPackCopyApply();}}
}
function refreshPackCopyVersions(){
  const selected=piCopySources.find(source=>source.root===piCopyProject.value);
  piCopyVersion.replaceChildren(...(selected?.versions??[]).map(version=>new Option(version,version)));
  window.uiDropdown.sync(piCopyVersion);
}
function selectPackCopyVersion(){renderPackCopyPreview(null);void loadPackCopyPreview();}
piCopyProject.onchange=()=>{refreshPackCopyVersions();selectPackCopyVersion();};
piCopyVersion.onchange=selectPackCopyVersion;
element('pi-copy-zip').onclick=()=>void loadPackCopyPreview('zip');
element('pi-copy-folder').onclick=()=>void loadPackCopyPreview('folder');
element('pi-copy-btn').onclick=async()=>{
  const view=current;
  if(piCopyDialog.open||!view||packInfoRoot!==view.root||packInfoState?.version!==view.version)return;
  const ctx={root:view.root,version:view.version},session=++piCopySession;
  const active=()=>piCopyDialog.open&&session===piCopySession&&current?.root===ctx.root&&current.version===ctx.version;
  piCopyReading=false;
  renderPackCopyPreview(null);piCopySources=[];piCopyProject.replaceChildren();piCopyVersion.replaceChildren();
  text('pi-copy-status','');piCopyDialog.showModal();
  try{
    const sources=await request<typeof piCopySources>('pack:listInfoSources',ctx);
    if(!active())return;
    piCopySources=sources.filter(source=>source.versions.length);
    piCopyProject.replaceChildren(...piCopySources.map(source=>new Option(source.root===ctx.root?t('packInfo.copyCurrentProject'):source.name,source.root)));
    window.uiDropdown.sync(piCopyProject);refreshPackCopyVersions();
    if(!piCopyReading&&!piCopyPreview&&piCopyVersion.value)void loadPackCopyPreview();
  }catch(error){if(active()&&!piCopyReading&&!piCopyPreview)text('pi-copy-status',String(error));}
};
piCopyApply.onclick=()=>{
  const source=piCopyPreview;if(piCopyReading||piCopyApply.disabled||!source)return;
  const picked=(key:string)=>!!element('pi-copy-fields').querySelector(`input[value="${key}"]:checked`);
  const {packMeta,cover}=source,pack=packMeta.pack??{};
  if(picked('name'))field('pi-name').value=source.name;
  if(picked('author')&&source.author)field('pi-author').value=source.author;
  if(picked('description')){
    packDescMode=typeof pack.description==='string'?'text':'json';
    element<HTMLTextAreaElement>('pi-desc-input').value=packDescMode==='text'?pack.description:JSON.stringify(pack.description,null,2);
    piCopiedDescription=true;syncPackDescModeButtons();
  }
  if(picked('formats')){
    field(piVersionInputs.legacy).value=String(pack.pack_format??'');
    const [min,max]=extractSupportedBounds(pack.supported_formats);
    field(piVersionInputs.supportedMin).value=min;field(piVersionInputs.supportedMax).value=max;
    field(piVersionInputs.min).value=formatTupleToInput(pack.min_format);field(piVersionInputs.max).value=formatTupleToInput(pack.max_format);
    piCopiedFormat={value:copyFormatValues(pack),fields:packFormatInputSnapshot()};syncPackVersionSelection();
  }
  if(picked('overlays')){
    const section=packMeta.overlays;
    piOverlaysDraft=Array.isArray(section?.entries)?section.entries.map(overlayDraft):[];
    piCopiedSections.overlays={value:section,rows:JSON.stringify(piOverlaysDraft)};renderPiOverlays();
  }
  if(picked('filter')){
    const section=packMeta.filter;
    piFilterDraft=Array.isArray(section?.block)?section.block.map((row:any)=>({namespace:String(row?.namespace??''),path:String(row?.path??''),original:row})):[];
    piCopiedSections.filter={value:section,rows:JSON.stringify(piFilterDraft)};renderPiFilters();
  }
  if(picked('language')){
    const section=packMeta.language;
    piLangDraft=Object.entries(section).map(([code,row]:[string,any])=>({code,name:String(row?.name??''),region:String(row?.region??''),bidirectional:Boolean(row?.bidirectional),original:row}));
    piCopiedSections.language={value:section,rows:JSON.stringify(piLangDraft)};renderPiLanguages();
  }
  const revision=piCoverDraft?piCoverDraft.expectedRevision:packCoverBaseline;
  if(picked('cover')&&cover&&revision!==undefined){piCoverDraft={cover,expectedRevision:revision};showCoverDraft();}
  syncPackLivePreview();piCopyDialog.close();text('pi-status',()=>t('packInfo.copyDraftReady'));
};
element('pi-save-btn').onclick=async()=>{
  const view=current,state=packInfoState,baseline=piBaseline;
  if(packInfoSaving||!view||!state||!baseline||view.root!==packInfoRoot||view.version!==state.version)return;
  const sameView=()=>current?.root===view.root&&current.version===view.version&&packInfoState===state;
  packInfoSaving=true;
  const btn=element<HTMLButtonElement>('pi-save-btn');btn.disabled=true;
  try{
    const rawDesc=element<HTMLTextAreaElement>('pi-desc-input').value,original=state.packMeta;
    const oldPack=original.pack??{},packPayload:Record<string,unknown>={},payload:Record<string,unknown>={};
    if(piCopiedDescription||rawDesc!==baseline.description||packDescMode!==baseline.mode){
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
    if(minChanged||maxChanged||(minStr||maxStr)&&(packFormatChanged||supportedChanged)){
      if(minStr||maxStr){
        const minTuple=readPackFormatDraft(minStr,rangeError),maxTuple=readPackFormatDraft(maxStr,rangeError);
        checkPackFormatDraft(minTuple,maxTuple,rangeError);
        if(minChanged)packPayload.min_format=minTuple;
        if(maxChanged)packPayload.max_format=maxTuple;
        const minMaj=packFormatMajor(minTuple),maxMaj=packFormatMajor(maxTuple);
        if(minMaj<=64){
          if(!pfStr)packPayload.pack_format=minMaj;
          if(!supMinStr&&!supMaxStr)packPayload.supported_formats=[minMaj,Math.min(64,maxMaj)];
        }
        if(minMaj>=65&&(pfStr||supMinStr||supMaxStr))throw new Error(t('packInfo.formatRangeConflict'));
      }else{
        if(minChanged)packPayload.min_format=null;
        if(maxChanged)packPayload.max_format=null;
      }
    }
    if((packFormatChanged||minChanged||maxChanged)&&!pfStr&&!minStr&&!maxStr)throw new Error(rangeError);
    if((packFormatChanged||supportedChanged)&&pfStr&&supMinStr&&supMaxStr){
      const [min,max,format]=[supMinStr,supMaxStr,pfStr].map(value=>packFormatMajor(readPackFormatDraft(value,legacyError,true)));
      if(format<min||format>max)throw new Error(legacyError);
    }
    if(piCopiedFormat?.fields===packFormatInputSnapshot())Object.assign(packPayload,piCopiedFormat.value);
    if(Object.keys(packPayload).length)payload.pack=packPayload;
    const name=field('pi-name').value.trim(),author=field('pi-author').value.trim();
    const syncAuthor=element<HTMLInputElement>('pi-sync-author').checked;
    if(name!==state.name&&name)payload.name=name;
    if(author!==state.author||syncAuthor&&!baseline.syncAuthor&&Boolean(author)){
      payload.author=author;
      payload.syncAuthorToPackMeta=syncAuthor;
    }
    const copiedOverlays=piCopiedSections.overlays;
    if(copiedOverlays?.rows===JSON.stringify(piOverlaysDraft)){
      payload.overlays=copiedOverlays.value;
      payload.ensureOverlayDirs=piOverlaysDraft.some(row=>!original.overlays?.entries?.some?.((entry:OverlaySpec)=>entry?.directory===row.directory));
    }else if(copiedOverlays||JSON.stringify(piOverlaysDraft)!==baseline.overlays){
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
      const {entries:copiedEntries,...extra}=copiedOverlays?.value??original.overlays??{};
      payload.overlays=entries.length||Object.keys(extra).length?{...extra,entries}:null;
      payload.ensureOverlayDirs=entries.some((entry:any)=>!original.overlays?.entries?.some?.((previous:any)=>previous?.directory===entry?.directory));
    }
    const copiedFilter=piCopiedSections.filter;
    if(copiedFilter?.rows===JSON.stringify(piFilterDraft)){
      payload.filter=copiedFilter.value;
    }else if(copiedFilter||JSON.stringify(piFilterDraft)!==baseline.filter){
      const block=piFilterDraft.map(row=>{
        if(row.original!==undefined&&row.namespace===String(row.original?.namespace??'')&&row.path===String(row.original?.path??''))return row.original;
        const item={...row.original};
        for(const key of ['namespace','path'] as const){
          if(row[key]===String(row.original?.[key]??''))continue;
          if(row[key])item[key]=row[key];else delete item[key];
        }
        return Object.keys(item).length?item:undefined;
      }).filter(item=>item!==undefined);
      const {block:previousBlock,...extra}=copiedFilter?.value??original.filter??{};
      payload.filter=block.length||Object.keys(extra).length?{...extra,block}:null;
    }
    const copiedLanguage=piCopiedSections.language;
    if(copiedLanguage?.rows===JSON.stringify(piLangDraft)){
      payload.language=copiedLanguage.value;
    }else if(copiedLanguage||JSON.stringify(piLangDraft)!==baseline.language){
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
    if(piCoverDraft)payload.cover={dataUrl:piCoverDraft.cover.dataUrl,expectedRevision:piCoverDraft.expectedRevision};
    if(!Object.keys(payload).length){clearPackCopyDraft();return;}
    const res=await request<{info:PackInfoData;view:PackView;recentProjectsWarning?:boolean}>(
      'pack:saveInfo',{root:view.root,version:view.version},payload,state.packMetaRev,state.manifestFields);
    if(!sameView())return;
    if(piCoverDraft)invalidateThumb('pack.png',view);
    clearPackCopyDraft();
    showPack(res.view,false);
    await loadPackInfoStudio(true,res.info);
    if(current?.root===view.root&&current.version===view.version){
      const message=res.recentProjectsWarning?'packInfo.savedRecentProjectsWarning':'packInfo.savedNotice';
      text('pi-status',()=>t(message));
      text('notice',()=>t(message));
    }
  }catch(err){
    if(sameView())text('pi-status',String(err));
  }finally{packInfoSaving=false;btn.disabled=false;}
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
    renderCoverPreviewUI({status:'missing'});
    showPack(res.view,false);
    text('notice',()=>t('packInfo.coverRemoved'));
  }catch(err){text('pi-status',String(err));}
};
async function openPackCoverEditor(requireImage=false){
  const view=current;if(!view||!window.pixelEditor)return;
  const cover=await request<PackCoverData>('pack:getCover',{root:view.root,version:view.version}).catch(()=>null);
  if(requireImage&&cover?.status!=='ready')return;
  const targetSize=selectedCoverResize()||64;
  setWorkspaceMode('draw');
  await openEditorViewport({
    key:'pack.png',source:'project',
    srcUrl:cover?.status==='ready'?cover.dataUrl:null,
    refUrl:null,
    metaText:null,
    mode:'raw',
    initWidth:targetSize,
    initHeight:targetSize,
    initBg:null,
    initDirty:cover?.status!=='ready',
    onSave:async(_savedKey,dataUrl)=>{
      if(current?.root!==view.root||current.version!==view.version)throw new Error(t('project.contextChanged'));
      const res=await request<{cover:PackCoverData;view:PackView}>('pack:saveCover',{root:view.root,version:view.version},dataUrl);
      invalidateThumb('pack.png',view);
      showPack(res.view,false,false);
      if(packInfoRoot===view.root&&packInfoState?.version===view.version)renderCoverPreviewUI(res.cover);
      text('notice',()=>t('packInfo.coverUpdated'));
    },
    onSaveMeta:async()=>{},
    onClose:()=>setWorkspaceMode('pack-info'),
  });
}
element('pi-cover-draw').onclick=()=>void openPackCoverEditor();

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
  if(languageCatalog)renderLocaleCatalog(languageCatalog);
  renderDownloads();drawAvailable();
  if(!picker.hidden){const scroll=versions.scrollTop;renderPicker();versions.scrollTop=scroll;}
  if(current&&!element('library').hidden)render();
  if(packInfoState&&!element('pack-info-view').hidden){
    renderPackFeatureMatrix(packInfoState.versionFeatures);
    renderPiOverlays();renderPiFilters();renderPiLanguages();syncPackVersionSelection();syncPackLivePreview();
  }
  if(textureMenuTarget&&!element('texture-menu').hidden)renderTextureMenu(textureMenuTarget);
  for(const select of Array.from(document.querySelectorAll<HTMLSelectElement>('select')))window.uiDropdown.sync(select);
});
StudioPages.init(element('landing'),'landing');
syncStatusHint();
void task(async()=>{const [data]=await Promise.all([request<PackView|null>('initial'),dashboard()]);if(data)showPack(data);});
})();
