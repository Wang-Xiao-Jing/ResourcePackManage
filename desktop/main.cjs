const {app,BrowserWindow,ipcMain,dialog,clipboard,nativeTheme,Tray,Menu,nativeImage}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
const fsSync=require('node:fs');
const zlib=require('node:zlib');
const {pathToFileURL}=require('node:url');
const {createLocaleState,builtinMessage,setRuntimeLocale,t,localizedError}=require('./locales.cjs');
const defaultLocale=/^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale)?'zh-CN':'en-US';
const {loadIcons}=require('./icons.cjs');
const {loadThemes}=require('./themes.cjs');
const {loadPalettes}=require('./palettes.cjs');
let _tools,_conversion;
const getTools=()=>_tools||(_tools=require('./tools/index.cjs'));
const getConversion=()=>_conversion||(_conversion=require('./conversion.cjs'));
const silentTest=process.argv.includes('--silent-test')||process.env.WORKBENCH_SILENT_TEST==='1';
const {profilePath,registryPath,cachePath,skipCloseGuardAllowed}=require('./paths.cjs');
const explicitProfile=app.commandLine.getSwitchValue('user-data-dir');
const skipCloseGuard=skipCloseGuardAllowed(process.argv.slice(1),explicitProfile,[app.getPath('userData'),app.getPath('appData')]);
if(app.isPackaged||explicitProfile){
  try{
    const profile=profilePath(path.dirname(process.execPath),explicitProfile,silentTest?undefined:([current,legacy])=>{
      try{return dialog.showMessageBoxSync({type:'question',title:builtinMessage(defaultLocale,'appTitle'),message:defaultLocale==='zh-CN'?'选择要继续使用的数据目录':'Choose the data folder to keep using',buttons:[current,legacy,builtinMessage(defaultLocale,'dialog.cancel')],defaultId:1,cancelId:2,noLink:true});}catch{return undefined;}
    });
    app.setPath('userData',profile);app.setPath('sessionData',profile);
  }catch(error){if(!silentTest)dialog.showErrorBox(builtinMessage(defaultLocale,'startupDataError'),error.message);app.exit(1);throw error;}
}
const startupLogFile=path.join(app.getPath('userData'),'startup.log');
function bootLog(msg){if(silentTest)return;try{fsSync.appendFileSync(startupLogFile,`[${new Date().toISOString()}] pid=${process.pid} ${msg}\n`);}catch{}}
bootLog(`start argv=${JSON.stringify(process.argv.slice(1))}`);
if(!silentTest){
  const gotLock=app.requestSingleInstanceLock();
  if(!gotLock){bootLog('second-instance-exit');app.exit(0);}
}
let _core;
const core=new Proxy({},{get:(_,prop)=>(_core||(_core=require('./project.cjs')))[prop]});
const {catalog,convertible,readClient,resolveCreationVersion,sourceReferenceVersion,compatibleVersion,resourcePackRelease}=require('./official.cjs');
const official=catalog(cachePath(app.getPath('userData')),(...args)=>require('electron').net.fetch(...args));
const {archiveSource,directorySource,readDirectoryTemplate,resolveTemplateReaders,mixTemplateSources,externalSources,assertExternalDirectory,resourceKind,previewBytes,templateKey,textLimit,mediaLimit,importLimit}=require('./resource-sources.cjs');
const resourceDirectories=externalSources(path.join(app.getPath('userData'),'external-resource-directories.json'));
let mcLang;
function getMcLang(){return mcLang??=require('./mc-lang.cjs').createMcLang(path.join(cachePath(app.getPath('userData')),'mc-lang'),official,(...args)=>require('electron').net.fetch(...args));}
const userLocalesDir=path.join(app.getPath('userData'),'locales');
const localeState=createLocaleState(app.getPath('userData'),defaultLocale);
const localeStore=require('./locale-store.cjs').createLocaleStore(app.getPath('userData'),{allowLoopback:process.env.WORKBENCH_ALLOW_LOOPBACK_LOCALE_HTTP==='1'});
const userIconsDir=path.join(app.getPath('userData'),'icons');
const userThemesDir=path.join(app.getPath('userData'),'themes');
const userPalettesDir=path.join(app.getPath('userData'),'palettes');
let allowClose=false;
let closeRequested=false;
let closeListenerReady=false,rendererUnavailable=false;
let confirmationReady=false,confirmationId=0;
const pendingConfirmations=new Map();
function cancelConfirmations(owner){
  for(const [id,pending] of pendingConfirmations){
    if(pending.owner!==owner)continue;
    pendingConfirmations.delete(id);
    pending.resolve(false);
  }
  if(confirmationReady&&!owner.isDestroyed()&&!owner.webContents.isDestroyed()){
    owner.webContents.send('business-confirm-cancel');
  }
}
async function confirmBusiness({title,message,detail,confirmLabel,danger=false}){
  const owner=window;
  if(closeRequested||allowClose||owner?.isDestroyed())return false;
  if(!owner||!confirmationReady||rendererUnavailable||owner.webContents.isDestroyed()){
    const options={type:'question',title,message,detail,buttons:[confirmLabel,t('dialog.cancel')],defaultId:1,cancelId:1,noLink:true};
    const answer=await (owner?dialog.showMessageBox(owner,options):dialog.showMessageBox(options));
    return answer.response===0&&!closeRequested&&!allowClose&&owner===window&&!owner?.isDestroyed();
  }
  const requestId=++confirmationId;
  return new Promise(resolve=>{
    pendingConfirmations.set(requestId,{owner,resolve});
    try{
      owner.webContents.send('business-confirm',{requestId,title,message:[message,detail].filter(Boolean).join('\n\n'),confirmLabel,danger});
    }catch{
      pendingConfirmations.delete(requestId);
      resolve(false);
    }
  });
}
let window, tray=null, project, projectVersion, location, source, lastError;
let trayIcon;
let trayTipListener;
function buildWorkbenchIcon(){
  const size=32;
  const raw=Buffer.alloc(size*(1+size*4));
  const setPx=(x,y,r,g,b,a=255)=>{
    if(x<0||y<0||x>=size||y>=size)return;
    const idx=y*(1+size*4)+1+x*4;
    raw[idx]=r;raw[idx+1]=g;raw[idx+2]=b;raw[idx+3]=a;
  };
  for(let y=2;y<30;y++){
    for(let x=2;x<30;x++){
      const edge=x===2||x===29||y===2||y===29;
      if(edge){setPx(x,y,24,42,34);continue;}
      if(y<12){
        const shade=((x+y)%4===0)?14:0;
        setPx(x,y,74+shade,168+shade,82+shade);
      }else if(y<14){
        setPx(x,y,54,126,60);
      }else{
        const grain=((x*3+y*5)%7===0)?-12:((x+y)%5===0?10:0);
        setPx(x,y,134+grain,94+grain,62+grain);
      }
    }
  }
  for(let y=17;y<26;y++)for(let x=17;x<26;x++){
    const border=x===17||x===25||y===17||y===25;
    setPx(x,y,border?255:56,border?255:152,border?255:248);
  }
  const crcTable=new Uint32Array(256);
  for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);crcTable[n]=c>>>0;}
  const chunk=(type,data)=>{
    const len=Buffer.alloc(4);len.writeUInt32BE(data.length,0);
    const t=Buffer.from(type,'ascii');
    let crc=0xffffffff;
    for(const buf of [t,data])for(let i=0;i<buf.length;i++)crc=crcTable[(crc^buf[i])&255]^(crc>>>8);
    const cbuf=Buffer.alloc(4);cbuf.writeUInt32BE((crc^0xffffffff)>>>0,0);
    return Buffer.concat([len,t,data,cbuf]);
  };
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(size,0);ihdr.writeUInt32BE(size,4);ihdr[8]=8;ihdr[9]=6;
  const png=Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',ihdr),
    chunk('IDAT',zlib.deflateSync(raw)),
    chunk('IEND',Buffer.alloc(0)),
  ]);
  return nativeImage.createFromBuffer(png);
}
function focusMainWindow(){
  if(!window||window.isDestroyed())return;
  if(window.isMinimized())window.restore();
  window.show();
  window.setAlwaysOnTop(true);
  window.focus();
  window.setAlwaysOnTop(false);
}
function destroyTray(){
  if(trayTipListener&&window)for(const event of ['show','hide','minimize','restore'])window.removeListener(event,trayTipListener);
  trayTipListener=null;
  if(tray&&!tray.isDestroyed())tray.destroy();
  tray=null;
}
function setupTray(icon){
  if(silentTest||tray)return;
  trayIcon=icon;
  tray=new Tray(icon);
  const syncTip=()=>{
    if(!tray||tray.isDestroyed())return;
    const visible=window&&!window.isDestroyed()&&window.isVisible()&&!window.isMinimized();
    tray.setToolTip(localeState.t(visible?'trayForeground':'trayBackground'));
  };
  const menu=Menu.buildFromTemplate([
    {label:localeState.t('trayShow'),click:()=>focusMainWindow()},
    {label:localeState.t('trayHide'),click:()=>{if(window&&!window.isDestroyed())window.hide();syncTip();}},
    {type:'separator'},
    {label:localeState.t('trayQuit'),click:()=>window?.close()},
  ]);
  tray.setContextMenu(menu);
  tray.on('click',()=>focusMainWindow());
  tray.on('double-click',()=>focusMainWindow());
  syncTip();
  if(window&&!window.isDestroyed()){
    trayTipListener=syncTip;
    window.on('show',syncTip);
    window.on('hide',syncTip);
    window.on('minimize',syncTip);
    window.on('restore',syncTip);
  }
}
const initial=process.argv.slice(app.isPackaged?1:2).find(value=>!value.startsWith('-')&&path.isAbsolute(value));
async function choose(title,folder,filters=[]){const choice=await dialog.showOpenDialog(window,{title,properties:[folder?'openDirectory':'openFile'],filters});return choice.canceled?null:choice.filePaths[0];}
const registry=registryPath(app.getPath('userData'));
async function projects(){try{return JSON.parse(await fs.readFile(registry,'utf8'));}catch(error){if(error.code==='ENOENT')return [];throw error;}}
async function saveProjects(updated){const temp=registry+'.'+require('node:crypto').randomUUID();await fs.writeFile(temp,JSON.stringify(updated),'utf8');try{await fs.rename(temp,registry);}finally{await fs.rm(temp,{force:true});}}
async function enter(root){const view=await core.inspect(root);const entries=await projects();const key=path.resolve(root).toLowerCase();const updated=[{root,name:view.name,version:view.version,versionCount:view.versionIds.length,time:Date.now()},...entries.filter(item=>path.resolve(item.root).toLowerCase()!==key)];await saveProjects(updated);project=root;projectVersion=view.version;return view;}
async function openDirectory(root){
  const names=await core.at(t('project.step.readDirectory'),root,()=>fs.readdir(root));
  if(names.some(name=>name.toLowerCase()===core.manifest))return enter(root);
  const importing=names.some(name=>name==='pack.mcmeta');
  const empty=names.length===0;
  const message=importing?t('main.dialog.importPack'):empty?t('main.dialog.createHere'):t('main.dialog.chooseEmpty');
  if(!await confirmBusiness({title:t('openProject'),message,detail:root,confirmLabel:importing?t('importPack'):t('project.createAction')}))return null;
  const input=importing?await core.sourceInfo(root,'folder'):null;
  source=importing?{path:root,kind:'folder'}:null;location=empty?root:null;
  return {draft:true,importing,name:path.basename(root),location,source:source?.path,description:typeof input?.description==='string'?input.description:JSON.stringify(input?.description)??'',format:input?.format,referenceVersion:importing?sourceReferenceVersion(root):undefined};
}
async function readImportFile(filePath,maxBytes){
  const handle=await fs.open(filePath,'r');
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size>maxBytes)throw localizedError('main.error.importTooLarge');
    const data=Buffer.alloc(stat.size);let offset=0;
    while(offset<data.length){const {bytesRead}=await handle.read(data,offset,data.length-offset,offset);if(!bytesRead)throw localizedError('main.error.importChanged');offset+=bytesRead;}
    return data;
  }finally{await handle.close();}
}
const localTextures=require('./local-textures.cjs').localTextureAccess(()=>localizedError('main.error.authorizeSave'));
const localTextureFilters=[{name:'PNG',extensions:['png']},{name:'Aseprite',extensions:['aseprite','ase']}];
async function readLocalTexture(file){
  const filePath=await localTextures.requirePath(file);
  const stat=await fs.stat(filePath);
  if(stat.size>128*1024*1024)throw localizedError('main.error.asepritePath');
  const bytes=await fs.readFile(filePath);
  const identity=localTextures.key(filePath);
  if(/\.png$/i.test(filePath)){
    require('./tools/codec.cjs').decodePng(bytes,{maxPixels:4096*4096,maxWidth:4096,maxHeight:4096});
    return {filePath,identity,srcUrl:`data:image/png;base64,${bytes.toString('base64')}`};
  }
  return {filePath,identity,...require('./tools/aseprite.cjs').decodeAse(bytes)};
}
async function textureOperation(operation,key,options){
  if(!project)throw localizedError('main.error.noProject');
  const root=project,result=await core.operateTexture(root,key,operation,options);
  return {...result,view:await core.inspect(root)};
}
function templateLocation(root,version){
  const identity=JSON.stringify([path.resolve(root).toLowerCase(),version]);
  const id=require('node:crypto').createHash('sha256').update(identity).digest('hex');
  return path.join(app.getPath('userData'),'template-sources',id+'.json');
}
async function storeTemplate(root,version,file){
  const target=templateLocation(root,version);
  if(!file){await fs.rm(target,{force:true});return;}
  await fs.mkdir(path.dirname(target),{recursive:true});
  const temp=target+'.'+require('node:crypto').randomUUID();
  try{await fs.writeFile(temp,JSON.stringify(file),{flag:'wx'});await fs.rename(temp,target);}
  finally{await fs.rm(temp,{force:true});}
}
async function localTemplateArchive(root,version){
  try{
    const local=JSON.parse(await fs.readFile(templateLocation(root,version),'utf8'));
    if(typeof local==='string'&&path.isAbsolute(local))return await archiveSource(local);
  }catch(error){if(error.code!=='ENOENT')throw error;}
  return null;
}
async function resourceTabSettings(root,version){
  const settings=await core.readResourceTabConfig(root,version);
  if(settings.migrated)return settings;
  const imported=[],legacy=[],legacyDirectories=settings.legacyDirectoryMigrated?[]:await resourceDirectories.entries(root);
  try{
    const file=JSON.parse(await fs.readFile(templateLocation(root,version),'utf8'));
    if(typeof file==='string'&&path.isAbsolute(file)){
      const kind=path.extname(file).toLowerCase()==='.jar'?'jar':'zip';
      const grant=await resourceDirectories.grant(root,file,kind,true);
      const archive=await archiveSource(file).catch(()=>null);
      imported.unshift({id:grant.id,kind,name:archive?.name??grant.name,path:grant.path});
      legacy.push(grant.id);
    }
  }catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  const sources=imported.filter(source=>!settings.sources.some(item=>item.id===source.id));
  return core.updateTemplateSources(root,version,{upsert:sources,legacy,legacyDirectories});
}
async function readTemplateSources(root,version,ids,settings){
  settings??=await resourceTabSettings(root,version);
  const valid=Array.isArray(ids)&&ids.length<=settings.sources.length+1&&ids.every(id=>id==='official'||settings.sources.some(source=>source.id===id));
  if(!valid)throw localizedError('resource.templateInvalidConfig');
  return resolveTemplateReaders(ids,async id=>{
    if(id==='official')return official.templateAssets(version);
    const description=settings.sources.find(item=>item.id===id);
    if(!await resourceDirectories.permits(root,description))throw localizedError('resource.error.sourceGrant');
    return description.kind==='directory'?directorySource(await assertExternalDirectory(root,description.path)):archiveSource(description.path);
  },id=>settings.sources.find(item=>item.id===id)?.name??t('resource.templateOfficial'));
}
async function templateSource(root,version){
  const config=await resourceTabSettings(root,version);
  const ids=config.tabs?.find(tab=>tab.kind==='template'&&tab.mode==='missing')?.sourceIds??config.defaults[1].sourceIds;
  const {ready}=await readTemplateSources(root,version,ids,config);
  if(ready.length)return mixTemplateSources(ready);
  return config.migrated?null:localTemplateArchive(root,version);
}
async function templateImage(root,version,key){
  const source=await templateSource(root,version);
  const bytes=await source?.read(key,mediaLimit);
  return bytes?{bytes,kind:source.sourceIds?.[key]==='official'?'template':'localTemplate'}:null;
}
async function sourceReader(root,version,source){
  if(source?.kind==='external')return (key,limit,optional)=>resourceDirectories.read(root,source.id,key,limit,optional);
  if(source?.kind==='template'){
    let selected;
    if(source.id){
      const settings=await resourceTabSettings(root,version);
      const record=settings.sources.find(item=>item.id===source.id);
      if(record?.kind==='directory'){
        if(!await resourceDirectories.permits(root,record))throw localizedError('resource.error.sourceGrant');
        const directory=await assertExternalDirectory(root,record.path);
        return (key,limit)=>readDirectoryTemplate(directory,key,limit);
      }
      selected=(await readTemplateSources(root,version,[source.id],settings)).ready[0]?.source;
    }else selected=await templateSource(root,version);
    if(!selected)throw localizedError('resource.error.templateUnavailable');
    return (key,limit)=>{
      if(!templateKey(key))throw localizedError('resource.error.sourcePath');
      return selected.read(key,limit);
    };
  }
  throw localizedError('resource.error.sourcePath');
}
function resizeResourceThumbnail(bytes){
  if(bytes.length<24||bytes.readUInt32BE(0)!==0x89504e47||bytes.readUInt32BE(4)!==0x0d0a1a0a)return null;
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(!width||!height||width*height>16*1024*1024)return null;
  const image=nativeImage.createFromBuffer(bytes);
  if(image.isEmpty())return null;
  const scale=Math.min(1,96/Math.max(width,height));
  const thumbnail=scale===1?image:image.resize({width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale)),quality:'good'});
  return thumbnail.toPNG();
}
async function withTextureIdentity(identity,version,action){
  const root=project;
  const matches=()=>root&&identity===root&&project===root&&projectVersion===version;
  if(!matches())throw localizedError('project.contextChanged');
  const manifest=JSON.parse(await fs.readFile(path.join(root,core.manifest),'utf8'));
  if(manifest?.version!==version||!matches())throw localizedError('project.contextChanged');
  return action(root);
}
async function writeTextureMeta(root,key,text){
  if(!root||typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('main.error.pngPath');
  const file=(await core.locateTexture(root,key))+'.mcmeta';
  if(text==null||typeof text==='string'){if(text==null||!text.trim())await fs.rm(file,{force:true});else await fs.writeFile(file,text);return true;}
  const {frameDurationsMs}=text;if(!Array.isArray(frameDurationsMs)||!frameDurationsMs.length||frameDurationsMs.length>65535)throw localizedError('main.error.frameDurations');
  const previous=await fs.readFile(file,'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const {jsonText,warnings}=require('./tools/mcmeta.cjs').mergeAnimationMcmeta(previous,frameDurationsMs);
  if(jsonText.trim()==='{}')await fs.rm(file,{force:true});else await fs.writeFile(file,jsonText);
  return {ok:true,warnings,jsonText};
}
let localeSnapshot;
async function refreshLocale(snapshot){
  snapshot??=await localeState.getLocaleSnapshot();
  setRuntimeLocale(snapshot);
  if(tray){destroyTray();setupTray(trayIcon);}
  return localeSnapshot=snapshot;
}
const directoryPlans=new Map();
const directoryImageSelections=new Map();
const directoryImageExtensions=['png','jpg','jpeg','webp','bmp','gif'];
function nativeDirectoryPng(image){
  if(image.isEmpty())throw localizedError('resource.directoryImageInvalid');
  const {width,height}=image.getSize();
  core.checkDirectoryImageSize(width,height);
  return image.toPNG();
}
async function convertDirectoryImage(bytes,extension){
  if(extension==='png')return bytes;
  if(extension==='bmp'||extension==='gif'){
    const {decodeBmp,decodeGif,encodePng}=require('./tools/codec.cjs');
    if(extension==='bmp'){
      if(bytes.length<54)throw localizedError('resource.directoryImageInvalid');
      const width=bytes.readInt32LE(18),height=Math.abs(bytes.readInt32LE(22)),depth=bytes.readUInt16LE(28),start=bytes.readUInt32LE(10);
      core.checkDirectoryImageSize(width,height);
      if(![24,32].includes(depth)||bytes.readUInt32LE(30)!==0||start<54||start+Math.ceil(width*depth/32)*4*height>bytes.length){
        throw localizedError('resource.directoryImageInvalid');
      }
      const frame=decodeBmp(bytes);
      return encodePng(width,height,frame.data);
    }
    const {frames:[frame]}=decodeGif(bytes,{firstFrameOnly:true,maxWidth:4096,maxHeight:4096});
    if(!frame)throw localizedError('resource.directoryImageInvalid');
    return encodePng(frame.width,frame.height,frame.data);
  }
  if(extension==='webp'){
    if(bytes.length<25||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP'){
      throw localizedError('resource.directoryImageInvalid');
    }
    const marker=bytes.toString('ascii',12,16);
    if(marker==='VP8X'&&bytes.length>=30)core.checkDirectoryImageSize(bytes.readUIntLE(24,3)+1,bytes.readUIntLE(27,3)+1);
    else if(marker==='VP8L'&&bytes[20]===0x2f){
      const size=bytes.readUInt32LE(21);
      core.checkDirectoryImageSize((size&0x3fff)+1,((size>>>14)&0x3fff)+1);
    }else if(marker==='VP8 '&&bytes.length>=30&&bytes.readUIntBE(23,3)===0x9d012a){
      core.checkDirectoryImageSize(bytes.readUInt16LE(26)&0x3fff,bytes.readUInt16LE(28)&0x3fff);
    }else throw localizedError('resource.directoryImageInvalid');
    const decoder=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    try{
      await decoder.loadURL('about:blank');
      const data=await decoder.webContents.executeJavaScript(`(async()=>{
        const bytes=Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}),character=>character.charCodeAt(0));
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/webp'}));
        try{
          if(bitmap.width>4096||bitmap.height>4096)return null;
          const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
          canvas.getContext('2d').drawImage(bitmap,0,0);
          const png=await canvas.convertToBlob({type:'image/png'});
          return png.arrayBuffer();
        }finally{bitmap.close();}
      })()`);
      if(!data)throw localizedError('resource.directoryImageSize');
      return Buffer.from(data);
    }finally{if(!decoder.isDestroyed())decoder.destroy();}
  }
  return nativeDirectoryPng(nativeImage.createFromBuffer(bytes));
}
function directoryRecord(store,ctx,id){
  const record=store.get(id);
  return record&&record.root===ctx?.root&&record.version===ctx?.version?record:null;
}
const actions={
  async 'project:texture-project-list'(){if(!project)throw localizedError('main.error.noProject');const root=project;return core.listTextureProjects(root,(await core.inspect(root)).version);},
  async 'project:texture-project-read'(version,key){if(!project)throw localizedError('main.error.noProject');return core.readTextureProject(project,version,key);},
  async 'project:texture-project-save'(version,key,snapshot,identity){return withTextureIdentity(identity,version,root=>core.saveTextureProject(root,version,key,snapshot));},
  async 'project:texture-project-export'(version,key,options,identity){return withTextureIdentity(identity,version,async root=>{if(typeof options?.revision!=='string')throw localizedError('main.error.missingRevision');const result=await core.exportTextureProject(root,version,key,options);return result.conflict?result:{...result,view:await core.inspect(root)};});},
  'keybindings:load'(){return require('./keybindings.cjs').loadKeybindings(app.getPath('userData'));},
  'keybindings:save'(overrides){return require('./keybindings.cjs').saveKeybindings(app.getPath('userData'),overrides);},
  'keybindings:reset'(){return require('./keybindings.cjs').resetKeybindings(app.getPath('userData'));},
  async 'keybindings:openDir'(){
    const directory=app.getPath('userData');await fs.mkdir(directory,{recursive:true});
    if(process.env.WORKBENCH_SILENT_TEST!=='1'&&!process.argv.includes('--silent-test')){
      const error=await require('electron').shell.openPath(directory);if(error)throw new Error(error);
    }
    return directory;
  },
  async 'ase:open'(){
    const codec=require('./tools/aseprite.cjs');
    const picked=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[{name:'Aseprite',extensions:['ase','aseprite']}]});
    if(picked.canceled)return null;
    const filePath=picked.filePaths[0],result=codec.decodeAse(await readImportFile(filePath,codec.LIMITS.maxFileBytes));
    return {filePath,...result};
  },
  async 'local:open'(){
    const picked=await dialog.showOpenDialog(window,{properties:['openFile','multiSelections'],filters:localTextureFilters});
    return picked.canceled?[]:Promise.all(picked.filePaths.map(async file=>readLocalTexture(await localTextures.authorize(file))));
  },
  async 'local:pick-save'(defaultPath,format){
    if(!['ase','png','either'].includes(format))throw localizedError('main.error.authorizeSave');
    const filters=format==='either'?(/\.png$/i.test(defaultPath)?localTextureFilters:[...localTextureFilters].reverse()):
      [localTextureFilters[format==='ase'?1:0]];
    const picked=await dialog.showSaveDialog(window,{defaultPath,filters});
    if(picked.canceled)return null;
    if((format==='ase'&&!/\.(ase|aseprite)$/i.test(picked.filePath))||(format==='png'&&!/\.png$/i.test(picked.filePath)))
      throw localizedError('main.error.authorizeSave');
    const filePath=await localTextures.authorize(picked.filePath);
    return {filePath,identity:localTextures.key(filePath)};
  },
  async 'local:save'(file,payload){
    const filePath=await localTextures.requirePath(file);
    const flattened=/\.png$/i.test(filePath);
    let bytes;
    if(flattened){
      const match=/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(payload?.png??''));
      if(!match||match[1].length>128*1024*1024)throw localizedError('main.error.pngData');
      bytes=Buffer.from(match[1],'base64');
      const codec=require('./tools/codec.cjs'),image=codec.decodePng(bytes,{maxPixels:4096*4096,maxWidth:4096,maxHeight:4096});
      bytes=codec.encodePng(image.width,image.height,image.data);
    }else bytes=require('./tools/aseprite.cjs').encodeAse(payload?.ase);
    await localTextures.write(filePath,bytes);
    return {filePath,identity:localTextures.key(filePath)};
  },
  async 'spritesheet:import'(options){
    const codec=require('./tools/aseprite.cjs');
    const picked=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[{name:'PNG',extensions:['png']}]});
    if(picked.canceled)return null;
    const filePath=picked.filePaths[0];return {filePath,...codec.importSpriteSheet(await readImportFile(filePath,codec.LIMITS.maxFileBytes),options)};
  },
  async 'spritesheet:export'(frames,width,height,options){
    const picked=await dialog.showSaveDialog(window,{filters:[{name:'PNG',extensions:['png']}]});if(picked.canceled)return null;
    if(!/\.png$/i.test(picked.filePath))throw localizedError('main.error.pngSavePath');
    await fs.writeFile(picked.filePath,require('./tools/aseprite.cjs').exportSpriteSheet(frames,width,height,options));return {filePath:picked.filePath};
  },
  async 'mcmeta:read'(key,frameCount){
    if(typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('main.error.pngPath');
    const text=await actions.readTextureMeta(key);
    return frameCount===undefined?text:require('./tools/mcmeta.cjs').parseAnimationMcmeta(text,frameCount);
  },
  async 'mcmeta:write'(key,text,identity,version){
    if(identity!==undefined)return withTextureIdentity(identity,version,root=>writeTextureMeta(root,key,text));
    return writeTextureMeta(project,key,text);
  },
  async locales(useSnapshot){return useSnapshot===true&&localeSnapshot?localeSnapshot:refreshLocale();},
  async 'locale:set-active'(code,migration){return refreshLocale(await localeState.setActive(code,{migration:migration===true}));},
  'locale:catalog'(online){return localeStore.catalog(online===true);},
  async 'locale:install'(code){const result=await localeStore.install(code);await refreshLocale();return result;},
  async 'locale:remove'(code){const result=await localeStore.remove(code);await refreshLocale();return result;},
  'locale:set-source'(source){return localeStore.setSource(source);},
  async openLocalesDir(){await fs.mkdir(userLocalesDir,{recursive:true});const error=await require('electron').shell.openPath(userLocalesDir);if(error)throw new Error(error);return userLocalesDir;},
  icons(){return loadIcons(userIconsDir);},
  async openIconsDir(){await fs.mkdir(userIconsDir,{recursive:true});const error=await require('electron').shell.openPath(userIconsDir);if(error)throw new Error(error);return userIconsDir;},
  themes(){return loadThemes(userThemesDir);},
  async openThemesDir(){await fs.mkdir(userThemesDir,{recursive:true});const error=await require('electron').shell.openPath(userThemesDir);if(error)throw new Error(error);return userThemesDir;},
  palettes(){return loadPalettes(userPalettesDir);},
  async openPalettesDir(){await fs.mkdir(userPalettesDir,{recursive:true});const error=await require('electron').shell.openPath(userPalettesDir);if(error)throw new Error(error);return userPalettesDir;},
  async importGplPalette(){
    const picked=await dialog.showOpenDialog({title:t('main.dialog.pickPalette'),properties:['openFile'],filters:[{name:'GIMP Palette',extensions:['gpl']}]});
    if(picked.canceled||!picked.filePaths[0])return null;
    await getTools().importGplPalette(picked.filePaths[0],userPalettesDir);
    return loadPalettes(userPalettesDir);
  },
  async savePaletteCard(name,hexA,hexB,steps){
    await getTools().savePaletteCard(name,hexA,hexB,steps,userPalettesDir);
    return loadPalettes(userPalettesDir);
  },
  async saveCustomPalette(name,colors){
    const cleanName=String(name||t('editor.palette.custom')).trim()||t('editor.palette.custom');
    const slug=cleanName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g,'_').slice(0,48)||'custom_palette';
    const list=Array.isArray(colors)?colors.filter(c=>typeof c==='string'&&/^#[0-9a-fA-F]{6}$/.test(c)):[];
    if(!list.length)throw localizedError('main.error.emptyPalette');
    await fs.mkdir(userPalettesDir,{recursive:true});
    const file=path.join(userPalettesDir,`${slug}.json`);
    await fs.writeFile(file,JSON.stringify({id:slug,name:cleanName,colors:list},null,2),'utf8');
    return loadPalettes(userPalettesDir);
  },
  async exportSlices(slices){
    const picked=await dialog.showOpenDialog({title:t('main.dialog.sliceDestination'),properties:['openDirectory','createDirectory']});
    if(picked.canceled||!picked.filePaths[0])return null;
    return getTools().exportSlices(picked.filePaths[0],slices||[]);
  },
  async pickToolDirectory(defaultPath){
    const picked=await dialog.showOpenDialog({title:t('tool.selectDirectory'),defaultPath:defaultPath||project||undefined,properties:['openDirectory']});
    return picked.canceled?null:picked.filePaths[0];
  },
  toolPreview(toolId,payload){return getTools().toolPreview(toolId,payload);},
  async toolProjectImpact(targetDir){
    if(!project||!targetDir)return false;
    const [root,target]=await Promise.all([fs.realpath(project),fs.realpath(targetDir)]);
    const relative=path.relative(root,target);
    return !relative||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith(`..${path.sep}`));
  },
  async toolExecute(toolId,payload){
    const root=project,affected=await actions.toolProjectImpact(payload?.targetDir);
    const result=await getTools().toolExecute(toolId,payload);
    let view=null;
    if(affected&&root===project)view=await core.inspect(root).catch(()=>null);
    return {...result,view};
  },
  toolCancel(jobId){return getTools().toolCancel(jobId);},
  async migrate(){const root=project;if(!await confirmBusiness({title:t('main.dialog.migrateAction'),message:t('main.dialog.migrate'),detail:t('main.dialog.migrateDetail'),confirmLabel:t('main.dialog.migrateAction')}))return null;if(project!==root)return null;await core.migrate(root);return enter(root);},
  async switchVersion(id){await core.switchVersion(project,id);return enter(project);},
  async addVersion(id,mode){
    const root=project,current=await core.inspect(root);
    if(current.legacy||current.versionIds.includes(id))throw localizedError('project.error.versionUnavailable');
    if(typeof id!=='string'||!/^\d+(?:\.\d+){1,3}$/.test(id))throw localizedError('main.error.chooseOfficial');
    let format,converted;
    if(mode==='convert'){
      if(!convertible.includes(current.version)||!convertible.includes(id))throw localizedError('main.error.noConversionRule');
      const from=readClient(await official.client(current.version),current.version),to=readClient(await official.client(id),id);
      await unchanged(root,current.version);
      converted=await getConversion().buildConversion(root,current.version,id,from,to);
    }else{
      ({format}=await resolveCreationVersion(id,{releaseCatalog:official}));
    }
    await unchanged(root,current.version);
    await core.addVersion(root,id,format,converted);
    return enter(root);
  },
  async verifyOutput(){const root=project,view=await core.inspect(root);if(view.legacy)throw localizedError('main.error.migrationRequired');const outDir=await core.resolveDir(root,'output');const result=await dialog.showOpenDialog(window,{title:t('main.dialog.pickVerified',{version:view.version}),defaultPath:path.join(root,outDir),properties:['openFile'],filters:[{name:t('main.dialog.packFilter'),extensions:['zip']}]});if(result.canceled)return null;const file=await fs.realpath(result.filePaths[0]);if(!await confirmBusiness({title:t('main.dialog.recordQa'),message:t('main.dialog.verifyOutput',{version:view.version}),detail:file,confirmLabel:t('main.dialog.recordQa')}))return null;await unchanged(root,view.version);const sha256=require('node:crypto').createHash('sha256').update(await fs.readFile(file)).digest('hex');await core.log(root,view.version,t('main.log.manualQa'),{file,sha256});return file;},
  async dashboard(){return {version:app.getVersion(),projects:await projects()};},
  'app:releaseNotes'(){return require('./changelog.cjs').readCurrentReleaseNotes(__dirname,app.getVersion());},
  async reopen(root){const item=(await projects()).find(entry=>entry.root===root);if(!item)throw localizedError('main.error.unregistered');return openDirectory(item.root);},
  async initial(){if(!initial)return null;return enter(path.basename(initial)===core.manifest?path.dirname(initial):initial);},
  async open(mode){const value=await choose(t('main.dialog.openPack'),mode==='folder',[{name:t('main.dialog.projectFilter'),extensions:['json']}]);if(!value)return null;if(mode==='folder')return openDirectory(value);if(path.basename(value)!==core.manifest)throw localizedError('main.error.selectManifest',{file:core.manifest});return enter(path.dirname(value));},
  reset(){location=null;source=null;},
  closeProject(){project=null;projectVersion=null;},
  async location(){const value=await choose(t('main.dialog.finalDirectory'),true);if(value)location=value;return location;},
  async source(kind){const value=await choose(t('main.dialog.pickImport'),kind==='folder',[{name:t('main.dialog.packFilter'),extensions:['zip']}]);if(!value)return null;const data=await core.sourceInfo(value,kind);source={path:value,kind};return {path:value,count:data.keys.length,format:data.format,description:typeof data.description==='string'?data.description:JSON.stringify(data.description),referenceVersion:sourceReferenceVersion(value)};},
  async releases(){const catalog=await official.releases(true);return {...catalog,projectIds:catalog.ids.filter(resourcePackRelease),convertible};},
  async download(id){await official.manage('normal',id);return id;},
  async downloads(){return official.status();},
  async downloadSource(config){return official.save(config);},
  async downloadAction(action,id){if(action==='delete'&&!await confirmBusiness({title:t('main.dialog.deleteCacheAction'),message:t('main.dialog.deleteCache',{version:id}),detail:t('main.dialog.deleteCacheDetail'),confirmLabel:t('main.dialog.deleteCacheAction'),danger:true}))return;await official.manage(action,id);},
  async officialTemplate(){const root=project,{version}=await core.inspect(root);if(version===compatibleVersion)throw localizedError('project.compatibleImport');const file=await official.client(version);await official.prepareTemplateAssets(version).catch(()=>{});return withTextureIdentity(root,version,async()=>{await core.template(root,file);await storeTemplate(root,version,null);return core.inspect(root);});},
  async convert(target,mode){const root=project,{version,legacy}=await core.inspect(root);if(!convertible.includes(version)||!convertible.includes(target)||version===target)throw localizedError('main.error.noBasicConversion');const file=path.basename(root)+'-'+target+(mode==='overlay'?'-overlay':'')+'.zip';const saved=await dialog.showSaveDialog(window,{title:t('main.dialog.saveConversion'),defaultPath:legacy?file:path.join(root,await core.resolveDir(root,'output'),file),filters:[{name:t('main.dialog.packFilter'),extensions:['zip']}]});if(saved.canceled)return null;const from=readClient(await official.client(version),version),to=readClient(await official.client(target),target);await unchanged(root,version);const result=await getConversion().convert(root,version,target,from,to,saved.filePath,mode);if(!legacy&&mode!=='overlay')await core.log(root,version,t('main.log.saveConversion'),{target,...result});return result;},
  async create(input){
    const root=location,importSource=input.importing?source:null;
    if(!root)throw localizedError('main.error.projectFolderRequired');
    if(input.importing&&!importSource)throw localizedError('main.error.importSourceRequired');
    const {version,format}=await resolveCreationVersion(input.version,{importing:Boolean(importSource),releaseCatalog:official});
    await core.create({root,name:input.name.trim(),version,format,description:input.description,source:importSource?.path,kind:importSource?.kind});
    return {...await enter(root),compatibleImport:version===compatibleVersion};
  },
  async refresh(){const root=project,view=await core.inspect(root);if(project===root)projectVersion=view.version;return view;},
  async scope(value){await core.configure(project,{scope:value});return core.inspect(project);},
  async createNamespace(ns){if(!project)throw localizedError('main.error.noProject');return core.createNamespace(project,ns);},
  async createTextureFolder(ns,relPath){if(!project)throw localizedError('main.error.noProject');return core.createTextureFolder(project,ns,relPath);},
  async template(){const root=project,version=projectVersion;const file=await choose(t('main.dialog.pickClient'),false,[{name:t('main.dialog.clientFilter'),extensions:['jar']}]);if(!file)return null;return withTextureIdentity(root,version,async()=>{await core.template(root,file);await storeTemplate(root,version,file);return core.inspect(root);});},
  async thumbnail(key){if(!key.startsWith('assets/')||!key.endsWith('.png'))throw localizedError('main.error.chooseTexture');return 'data:image/png;base64,'+(await core.readTexture(project,key)).toString('base64');},
  async reference(key){
    const root=project,version=projectVersion;
    if(!root||!version||typeof key!=='string'||!key.endsWith('.png'))return null;
    const bytes=version===compatibleVersion?(await templateImage(root,version,key))?.bytes:await official.readClientAsset(version,key);
    return bytes?'data:image/png;base64,'+bytes.toString('base64'):null;
  },
  'resource:operate':(ctx,op,key,target,rev)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{await core.operateResource(root,ctx.version,op,key,target,rev);return core.inspect(root);}),
  'resource:templateIndex':(ctx,tab)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(!tab)return core.templateIndex(root,ctx.version,await templateSource(root,ctx.version));
    const {ready,issues}=await readTemplateSources(root,ctx.version,tab.sourceIds);
    const source=mixTemplateSources(ready);
    return {...await core.templateIndex(root,ctx.version,source,tab.mode,true),available:ready.length>0,issues};
  }),
  'resource:templateSettings':(ctx,validate=true)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const settings=await resourceTabSettings(root,ctx.version);
    const {issues}=validate?await readTemplateSources(root,ctx.version,['official',...settings.sources.map(source=>source.id)],settings):{issues:[]};
    return {...settings,issues};
  }),
  'resource:saveTabs':(ctx,tabs)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.saveResourceTabs(root,ctx.version,tabs)),
  'resource:pickTemplateSource':(ctx,kind,id)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const settings=await resourceTabSettings(root,ctx.version);
    if(id&&!settings.sources.some(source=>source.id===id))throw localizedError('resource.templateInvalidConfig');
    if(!['directory','archive'].includes(kind))throw localizedError('resource.templateInvalidConfig');
    const picked=await choose(t('resource.templateSettings'),kind==='directory',[{name:t('resource.templateArchive'),extensions:['zip','jar']}]);
    if(!picked)return null;
    const type=kind==='directory'?'directory':path.extname(picked).toLowerCase()==='.jar'?'jar':'zip';
    if(kind==='archive'&&!/\.(zip|jar)$/i.test(picked))throw localizedError('resource.templateInvalidConfig');
    const source=type==='directory'?await directorySource(await assertExternalDirectory(root,picked)):await archiveSource(picked);
    if(!source?.keys.length)throw localizedError('resource.error.templateEmpty');
    const grant=await resourceDirectories.grant(root,picked,type);
    const record={id:id??settings.sources.find(item=>item.kind===type&&item.path===grant.path)?.id??grant.id,kind:type,name:source.name,path:grant.path};
    await withTextureIdentity(ctx.root,ctx.version,()=>core.updateTemplateSources(root,ctx.version,{upsert:[record]}));
    return record;
  }),
  'resource:removeTemplateSource':(ctx,id)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.updateTemplateSources(root,ctx.version,{remove:[id]})),
  'resource:prepareOfficialTemplate':(ctx)=>withTextureIdentity(ctx?.root,ctx?.version,async()=>{
    if(ctx.version===compatibleVersion)throw localizedError('project.compatibleImport');
    await official.client(ctx.version);await official.prepareTemplateAssets(ctx.version);
  }),
  'resource:pickDirectory':async(ctx)=>{
    await withTextureIdentity(ctx?.root,ctx?.version,()=>{});
    const picked=await choose(t('resource.pickSourceDirectory'),true);
    return picked?withTextureIdentity(ctx.root,ctx.version,root=>resourceDirectories.grant(root,picked)):null;
  },
  'resource:directory':(ctx,id,relativeDir)=>withTextureIdentity(ctx?.root,ctx?.version,root=>resourceDirectories.list(root,id,relativeDir)),
  'resource:sourcePreview':(ctx,source,key)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(typeof key!=='string')throw localizedError('resource.error.sourcePath');
    const read=await sourceReader(root,ctx.version,source),kind=resourceKind(key);
    const bytes=await read(key,kind==='text'?textLimit:kind==='binary'?0:mediaLimit);
    if(!bytes)throw localizedError('project.error.missingResource',{path:key});
    return withTextureIdentity(ctx.root,ctx.version,()=>previewBytes(key,bytes));
  }),
  'resource:sourceThumbnails':(ctx,source,keys)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(!Array.isArray(keys)||keys.length>24)throw localizedError('main.error.thumbnailLimit');
    const read=await sourceReader(root,ctx.version,source),result=Object.create(null);
    for(const key of new Set(keys)){
      if(typeof key!=='string'||!(/\.png$/i.test(key)))continue;
      result[key]=null;
      try{
        const bytes=await read(key,mediaLimit);
        const thumbnail=bytes&&resizeResourceThumbnail(bytes);
        if(thumbnail)result[key]='data:image/png;base64,'+thumbnail.toString('base64');
      }catch(error){
        if(error.messageKey!=='resource.error.size'&&error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;
      }
    }
    return withTextureIdentity(ctx.root,ctx.version,()=>result);
  }),
  'resource:importStatus':(ctx,key,options)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.importSourceState(root,ctx.version,key,options)),
  'resource:selectDirectoryImages':(ctx,mode)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const images=[];
    if(mode==='imageLocal'){
      const picked=await dialog.showOpenDialog(window,{title:t('resource.directoryPickImages'),properties:['openFile','multiSelections'],
        filters:[{name:t('resource.directoryImageFilter'),extensions:directoryImageExtensions}]});
      if(picked.canceled||!picked.filePaths.length)return null;
      if(picked.filePaths.length>core.directoryImageLimit)throw localizedError('resource.directoryImageCountLimit',{count:core.directoryImageLimit});
      let total=0;
      for(const file of picked.filePaths){
        const extension=path.extname(file).slice(1).toLowerCase();
        const name=`${path.parse(file).name}.png`;
        if(!directoryImageExtensions.includes(extension))throw localizedError('resource.directoryImageDecode',{name});
        const original=await readImportFile(file,importLimit);
        let bytes,size;
        try{bytes=await convertDirectoryImage(original,extension);size=core.validateDirectoryImage(bytes);}
        catch{throw localizedError('resource.directoryImageDecode',{name});}
        total+=bytes.length;
        if(total>importLimit)throw localizedError('resource.error.size',{limit:importLimit});
        images.push({name,bytes,width:size.width,height:size.height});
      }
    }else if(mode==='imageClipboard'){
      const image=clipboard.readImage();
      if(image.isEmpty())return null;
      const bytes=nativeDirectoryPng(image),{width,height}=core.validateDirectoryImage(bytes);
      images.push({name:'clipboard.png',bytes,width,height});
    }else throw localizedError('resource.error.type');
    return withTextureIdentity(ctx.root,ctx.version,()=>{
      const id=require('node:crypto').randomUUID();
      if(directoryImageSelections.size>=4)directoryImageSelections.delete(directoryImageSelections.keys().next().value);
      directoryImageSelections.set(id,{root,version:ctx.version,mode,images});
      const thumbnail=mode==='imageClipboard'?resizeResourceThumbnail(images[0].bytes):null;
      return {id,images:images.map(({name,width,height})=>({name,width,height})),
        preview:thumbnail?`data:image/png;base64,${thumbnail.toString('base64')}`:null};
    });
  }),
  'resource:releaseDirectoryDraft':(ctx,planId,selectionId)=>{
    if(directoryRecord(directoryPlans,ctx,planId))directoryPlans.delete(planId);
    if(directoryRecord(directoryImageSelections,ctx,selectionId))directoryImageSelections.delete(selectionId);
  },
  'resource:planDirectory':(ctx,input)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const {operation,folder,name,destination,fileMode,width,height,selectionId}=input??{};
    const draft={operation,folder,name,destination,fileMode,width,height};
    let bytes=null;
    if(draft.operation==='addFile'&&draft.fileMode==='import'){
      const selected=await choose(t('resource.directoryImportFile'),false);
      if(!selected)return null;
      bytes=await readImportFile(selected,importLimit);
      draft.name||=path.basename(selected);
    }else if(operation==='addFile'&&['imageLocal','imageClipboard'].includes(fileMode)){
      const selected=directoryRecord(directoryImageSelections,ctx,selectionId);
      if(!selected||selected.mode!==fileMode)throw localizedError('resource.directoryImageSelectionRequired');
      draft.imageNames=selected.images.map(image=>selected.images.length===1&&name?name:image.name);
      bytes=selected.images.map(image=>image.bytes);
    }
    const plan=await withTextureIdentity(ctx.root,ctx.version,()=>core.planDirectory(root,ctx.version,draft));
    const id=require('node:crypto').randomUUID();
    if(directoryPlans.size>=8)directoryPlans.delete(directoryPlans.keys().next().value);
    directoryPlans.set(id,{root,version:ctx.version,draft,signature:plan.signature,bytes});
    return {...plan,id,input:draft};
  }),
  'resource:applyDirectory':(ctx,id,decision)=>withTextureIdentity(ctx?.root,ctx?.version,root=>{
    const plan=directoryPlans.get(id);
    if(!plan||plan.root!==root||plan.version!==ctx.version)throw localizedError('project.contextChanged');
    directoryPlans.delete(id);
    return core.applyDirectory(root,ctx.version,plan.draft,plan.signature,decision,plan.bytes);
  }),
  'resource:importSource':(ctx,source,key,targetKey,options)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    if(typeof key!=='string'||typeof targetKey!=='string')throw localizedError('resource.error.sourcePath');
    const selected=source?.kind==='template'&&!source.id?await templateSource(root,ctx.version):null;
    const sourceId=source?.id??selected?.sourceIds?.[key];
    const record=source?.kind==='external'?(await resourceDirectories.entries(root)).find(item=>item.id===sourceId):
      sourceId&&sourceId!=='official'?(await resourceTabSettings(root,ctx.version)).sources.find(item=>item.id===sourceId):null;
    const sourceDirectory=record?.kind==='directory'?await assertExternalDirectory(root,record.path):undefined;
    const read=selected?selected.read:await sourceReader(root,ctx.version,source);
    const copySidecar=/\.png$/i.test(key)&&/\.png$/i.test(targetKey);
    const {bytes,sidecar}=selected?.readWithSidecar&&copySidecar?await selected.readWithSidecar(key,importLimit):{
      bytes:await read(key,importLimit),sidecar:copySidecar?await read(key+'.mcmeta',textLimit,true):null};
    if(!bytes)throw localizedError('project.error.missingResource',{path:key});
    return withTextureIdentity(ctx.root,ctx.version,()=>core.importSourceResource(root,ctx.version,targetKey,bytes,/\.png$/i.test(targetKey)?sidecar:null,{...options,sourceDirectory}));
  }),
  'resource:readText':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readText(root,ctx.version,key)),
  'resource:sidecarImage':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.sidecarImage(root,ctx.version,key,asset=>templateImage(root,ctx.version,asset))),
  'resource:validateText':(ctx,key,text)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.validateResourceDraft(root,ctx.version,key,text)),
  'version:rules':()=>({...require('./version-rules.cjs').listVersionProfiles(),convertible}),
  'resource:thumbnails':(ctx,keys,expected)=>withTextureIdentity(ctx?.root,ctx?.version,root=>{
    if(!Array.isArray(keys)||keys.length>32)throw localizedError('main.error.thumbnailLimit');
    return core.readThumbnails(root,ctx.version,keys,resizeResourceThumbnail,expected);
  }),
  'resource:createTemplate':(ctx,kind,targetKey)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.createResourceTemplate(root,ctx.version,kind,targetKey)),
  'pack:getInfo':ctx=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readPackInfo(root,ctx.version)),
  'pack:listInfoSources':ctx=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const local=await core.packInfoSourceVersions(root);
    const entries=(await projects()).filter(entry=>path.relative(root,entry.root)!=='');
    const other=await Promise.all(entries.map(async entry=>{
      try{return {...await core.packInfoSourceVersions(entry.root),root:entry.root};}catch{return null;}
    }));
    return [{...local,root,versions:local.versions.filter(version=>version!==ctx.version)},...other.filter(Boolean)];
  }),
  'pack:previewInfoSource':(ctx,sourceRoot,version)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const source=sourceRoot===root?root:(await projects()).find(entry=>entry.root===sourceRoot)?.root;
    if(!source)throw localizedError('main.error.unregistered');
    return core.previewPackInfoSource(source,version);
  }),
  'pack:pickInfoSource':(ctx,kind)=>withTextureIdentity(ctx?.root,ctx?.version,async()=>{
    if(kind!=='zip'&&kind!=='folder')throw localizedError('resource.error.type');
    const result=await dialog.showOpenDialog(window,{
      title:t('packInfo.copyFromSource'),properties:[kind==='zip'?'openFile':'openDirectory'],
      ...(kind==='zip'?{filters:[{name:'ZIP',extensions:['zip']}]}:{})
    });
    const selected=result.filePaths[0];
    return result.canceled||!selected?null:core.previewExternalPackInfo(selected,kind);
  }),
  'pack:saveInfo':(ctx,payload,expectedRev,expectedManifest)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const result=await core.savePackInfo(root,ctx.version,payload,expectedRev,expectedManifest??null);
    if(payload?.name){
      try{
        const entries=await projects(),key=path.resolve(root).toLowerCase();
        await saveProjects(entries.map(item=>path.resolve(item.root).toLowerCase()===key?{...item,name:result.view.name}:item));
      }catch{return {...result,recentProjectsWarning:true};}
    }
    return result;
  }),
  'pack:getCover':(ctx,revision)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readPackCover(root,ctx.version,revision)),
  'pack:saveCover':(ctx,dataUrl,resizeTo)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.savePackCover(root,ctx.version,dataUrl,resizeTo)),
  'pack:pickCover':async(ctx,resizeTo)=>{
    const picked=await dialog.showOpenDialog(window,{title:t('openProject'),properties:['openFile'],filters:[{name:'PNG',extensions:['png']}]});
    if(picked.canceled||!picked.filePaths[0])return null;
    const bytes=await readImportFile(picked.filePaths[0],16*1024*1024);
    return withTextureIdentity(ctx?.root,ctx?.version,root=>core.savePackCover(root,ctx.version,bytes,resizeTo));
  },
  'pack:deleteCover':ctx=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.deletePackCover(root,ctx.version)),
  'mcLang:status':(version,lang)=>getMcLang().status(version,lang),
  'mcLang:update':(version,lang,confirm)=>getMcLang().update(version,lang,confirm===true),
  'mcLang:readTemplate':(version,lang)=>getMcLang().readTemplate(version,lang),
  'mcLang:open':(ctx,namespace,lang)=>withTextureIdentity(ctx?.root,ctx?.version,root=>getMcLang().open({root,version:ctx.version},namespace,lang)),
  'mcLang:saveOverrides':(ctx,namespace,lang,changes,templateRev,resourceRev,sharedRev,options)=>withTextureIdentity(ctx?.root,ctx?.version,root=>getMcLang().saveOverrides({root,version:ctx.version},namespace,lang,changes,templateRev,resourceRev,sharedRev,options)),
  'mcLang:exportFull':(ctx,namespace,lang,options)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{
    const context={root,version:ctx.version};
    const {data,format:extension}=await getMcLang().exportFullFile(context,namespace,lang,options);
    const result=await dialog.showSaveDialog(window,{title:t('mcLang.export'),defaultPath:lang+'.'+extension});if(result.canceled||!result.filePath)return false;
    await fs.writeFile(result.filePath,data,{flag:'wx'});return true;
  }),
  'resource:writeText':(ctx,key,text,rev,options)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.writeText(root,ctx.version,key,text,rev,options)),
  'resource:readAudio':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.readAudio(root,ctx.version,key)),
  'resource:locate':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,root=>core.locateResource(root,ctx.version,key)),
  'resource:preview':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>{if(typeof key!=='string'||!/\.png$/i.test(key))throw localizedError('resource.error.type');const file=await core.locateResource(root,ctx.version,key);if((await fs.stat(file)).size>16*1024*1024)return null;return 'data:image/png;base64,'+(await fs.readFile(file)).toString('base64');}),
  'resource:original':(ctx,key)=>withTextureIdentity(ctx?.root,ctx?.version,async root=>'data:image/png;base64,'+(await core.readOriginalTexture(root,ctx.version,key)).toString('base64')),
  async createFromReference(key,identity,version){return withTextureIdentity(identity,version,async root=>{
    const created=await core.createFromReference(root,version,key,official.readClientAsset);
    return created?core.inspect(root):null;
  });},
  async referencePath(key){if(!projectVersion||typeof key!=='string'||!key.endsWith('.png'))return null;const file=await official.extractedAssetPath(projectVersion,key);return file?pathToFileURL(file).href:null;},
  async referencePaths(keys){if(!Array.isArray(keys)||keys.length>512)throw localizedError('main.error.thumbnailLimit');return Object.fromEntries(await Promise.all([...new Set(keys)].map(async key=>[key,await actions.referencePath(key)])));},
  async openTexture(key){const file=await core.locateTexture(project,key);const err=await require('electron').shell.openPath(file);if(err)throw new Error(err);return file;},
  async revealTexture(key){const file=await core.locateTexture(project,key);require('electron').shell.showItemInFolder(file);return file;},
  async revealPath(target){const err=await require('electron').shell.openPath(target);if(err)throw new Error(err);return target;},
  async removeRecord(root){const entries=await projects();const key=path.resolve(root).toLowerCase();await saveProjects(entries.filter(item=>path.resolve(item.root).toLowerCase()!==key));return projects();},
  async dropSource(filePath){const stat=await fs.stat(filePath);const kind=stat.isDirectory()?'folder':filePath.toLowerCase().endsWith('.zip')?'zip':null;if(!kind)throw localizedError('main.error.unsupportedDrop');const data=await core.sourceInfo(filePath,kind);source={path:filePath,kind};return {path:filePath,format:data.format,keys:data.keys,rawDescription:data.description,count:data.keys.length,description:typeof data.description==='string'?data.description:JSON.stringify(data.description),referenceVersion:sourceReferenceVersion(filePath)};},
  async diagnose(){return core.diagnose(project);},
  async saveTexture(key,dataUrl,identity,version){const write=async(root,expectedVersion)=>{const match=/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl||''));if(!match)throw localizedError('main.error.pngData');await core.saveTexture(root,key,Buffer.from(match[1],'base64'),expectedVersion);return core.inspect(root);};if(identity!==undefined)return withTextureIdentity(identity,version,root=>write(root,version));if(!project)throw localizedError('main.error.noProject');return write(project);},
  async renameTexture(key,name){return textureOperation('rename',key,{name});},
  async moveTexture(key,namespace,directory){return textureOperation('move',key,{namespace,directory});},
  async duplicateTexture(key,reservedPaths,ctx){
    return withTextureIdentity(ctx?.root,ctx?.version,async root=>{
      const result=await core.operateTexture(root,key,'copy',{version:ctx.version,reservedPaths});
      return {...result,view:await core.inspect(root)};
    });
  },
  async deleteTexture(key){return textureOperation('delete',key);},
  async readTextureMeta(key){if(!project)return null;try{const file=await core.locateTexture(project,key);return await fs.readFile(file+'.mcmeta','utf8');}catch{return null;}},
  async saveTextureMeta(key,metaText){if(!project)throw localizedError('main.error.noProject');const file=await core.locateTexture(project,key);if(metaText==null||!String(metaText).trim()){await fs.rm(file+'.mcmeta',{force:true});return true;}await fs.writeFile(file+'.mcmeta',String(metaText),'utf8');return true;},
  finishClose(approved){
    if(!closeRequested||!closeListenerReady)return;
    closeRequested=false;
    if(approved===true){allowClose=true;window?.close();}
  },
  async export(){const view=await core.inspect(project);const outDir=view.legacy?'':await core.resolveDir(project,'output');const saved=await dialog.showSaveDialog(window,{title:t('project.exportAction'),defaultPath:view.legacy?path.basename(project)+'.zip':path.join(project,outDir,path.basename(project)+'-'+view.version+'.zip'),filters:[{name:t('main.dialog.packFilter'),extensions:['zip']}]});return saved.canceled?null:core.exportZip(project,saved.filePath);},
  copy(displayed){clipboard.writeText(String(displayed));},
  readClipboardPng(){const image=clipboard.readImage();return image.isEmpty()?null:image.toDataURL();},
  writeClipboardPng(dataUrl){
    if(typeof dataUrl!=='string'||!dataUrl.startsWith('data:image/png;base64,')||dataUrl.length>32*1024*1024)throw localizedError('main.error.pngClipboard');
    const image=nativeImage.createFromDataURL(dataUrl);
    if(image.isEmpty())throw localizedError('main.error.readClipboard');
    clipboard.writeImage(image);return true;
  },
};
async function unchanged(root,version){if(project!==root||(await core.inspect(root)).version!==version)throw localizedError('main.error.contextRetry');}
ipcMain.on('before-close-ready',event=>{
  if(!window||window.isDestroyed()||rendererUnavailable||!event.senderFrame||event.senderFrame!==window.webContents.mainFrame||closeListenerReady)return;
  closeListenerReady=true;
  if(closeRequested)window.webContents.send('before-close');
});
ipcMain.on('business-confirm-ready',event=>{
  if(window&&!window.isDestroyed()&&!rendererUnavailable&&event.senderFrame&&event.senderFrame===window.webContents.mainFrame)confirmationReady=true;
});
ipcMain.on('business-confirm-result',(event,result)=>{
  if(!window||window.isDestroyed()||!event.senderFrame||event.senderFrame!==window.webContents.mainFrame||
    !Number.isSafeInteger(result?.requestId)||typeof result.confirmed!=='boolean')return;
  const pending=pendingConfirmations.get(result.requestId);
  if(pending?.owner!==window)return;
  pendingConfirmations.delete(result.requestId);
  pending.resolve(result.confirmed);
});
ipcMain.handle('workbench',async(event,action,...args)=>{
  if(event.senderFrame!==window?.webContents.mainFrame||!Object.hasOwn(actions,action))throw localizedError('main.error.invalidAction');
  try{return {ok:true,value:await actions[action](...args)};}catch(error){const failure=error.diagnostic||{step:action,path:project||location||'',code:error.code||"VALIDATION",message:error.message};lastError=t('main.diagnostic',{time:new Date().toISOString(),step:failure.step,path:failure.path,code:failure.code,message:failure.message});return {ok:false,error:lastError,message:failure.message,code:failure.code,messageKey:error.messageKey,vars:error.vars};}
});
ipcMain.handle('local-texture-drop',async(event,file)=>{
  if(event.senderFrame!==window?.webContents.mainFrame)throw localizedError('main.error.invalidAction');
  return readLocalTexture(await localTextures.authorize(file));
});
if(!silentTest){
  app.on('second-instance',()=>{bootLog('second-instance-focus');focusMainWindow();});
}
process.on('uncaughtException',err=>{bootLog('uncaughtException: '+(err&&err.stack||err));});
app.whenReady().then(async()=>{
  Menu.setApplicationMenu(null);
  bootLog('app-ready');
  await refreshLocale().catch(error=>bootLog('locale-init-err: '+error.message));
  const bg=nativeTheme.shouldUseDarkColors?'#14161a':'#f3f5f8';
  const appIcon=buildWorkbenchIcon();
  window=new BrowserWindow({title:t('appTitle'),icon:appIcon,width:1140,height:780,minWidth:800,minHeight:560,...(silentTest?{x:-10000,y:-10000,show:false,skipTaskbar:true,focusable:false}:{show:true}),backgroundColor:bg,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:!silentTest},paintWhenInitiallyHidden:true});
  if(process.platform!=='darwin'){
    window.removeMenu();
    window.setMenuBarVisibility(false);
  }
  setupTray(appIcon);
  window.once('ready-to-show',()=>{bootLog('ready-to-show');if(silentTest)window.showInactive();else{window.show();window.focus();}});
  window.webContents.once('did-finish-load',()=>{bootLog('did-finish-load');if(!silentTest&&window&&!window.isVisible()){window.show();window.focus();}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.on('did-start-navigation',details=>{
    if(!details.isMainFrame||details.isSameDocument)return;
    confirmationReady=false;
    cancelConfirmations(window);
    closeListenerReady=false;
    rendererUnavailable=false;
  });
  function rendererGone(){
    confirmationReady=false;
    cancelConfirmations(window);
    closeListenerReady=false;
    rendererUnavailable=true;
    if(closeRequested&&!window.isDestroyed())window.close();
  }
  window.webContents.on('render-process-gone',rendererGone);
  function requestClose(event){
    cancelConfirmations(window);
    if(allowClose||skipCloseGuard||rendererUnavailable||window.isDestroyed()||window.webContents.isDestroyed())return;
    event.preventDefault();
    if(closeRequested)return;
    closeRequested=true;
    if(!silentTest)focusMainWindow();
    if(closeListenerReady)window.webContents.send('before-close');
  }
  window.on('close',requestClose);
  app.on('before-quit',requestClose);
  window.on('closed',()=>{confirmationReady=false;cancelConfirmations(window);closeRequested=false;closeListenerReady=false;app.removeListener('before-quit',requestClose);destroyTray();bootLog('window-closed');});
  window.loadFile(path.join(__dirname,'ui/index.html')).catch(error=>{bootLog('loadFile-err: '+error.message);rendererGone();if(!window.isDestroyed())dialog.showErrorBox(t('main.dialog.startupFailure'),error.message);});
});
app.on('window-all-closed',()=>{destroyTray();app.quit();});
