const {contextBridge,ipcRenderer,webUtils}=require('electron');
const methods=['initial','open','reset','location','source','dropSource','create','refresh','scope','template','thumbnail','reference','openTexture','revealTexture','revealPath','removeRecord','diagnose','saveTexture','export','copy','releases','download','officialTemplate','convert','dashboard','reopen','migrate','switchVersion','addVersion','verifyOutput','downloads','downloadSource','downloadAction'];
methods.push('locales','openLocalesDir','icons','openIconsDir','themes','openThemesDir','palettes','openPalettesDir','importGplPalette','savePaletteCard','exportSlices','pickToolDirectory','toolPreview','toolExecute','toolCancel','readTextureMeta','saveTextureMeta','finishClose','referencePath','referencePaths','createFromReference');
methods.push('createNamespace','createTextureFolder','saveCustomPalette','readClipboardPng','writeClipboardPng');
methods.push('ase:open','spritesheet:import','spritesheet:export','mcmeta:read','mcmeta:write');
methods.push('local:open','local:pick-save','local:save','toolProjectImpact','closeProject');
methods.push('app:releaseNotes');
methods.push('keybindings:load','keybindings:save','keybindings:reset','keybindings:openDir');
methods.push('locale:catalog','locale:install','locale:remove','locale:set-source','locale:set-active');
methods.push('renameTexture','moveTexture','duplicateTexture','deleteTexture');
methods.push('project:texture-project-list','project:texture-project-read','project:texture-project-save','project:texture-project-export');
methods.push('resource:operate','resource:readText','resource:validateText','resource:writeText','resource:readAudio','resource:locate','resource:preview','resource:original');
methods.push('resource:templateIndex','resource:pickDirectory','resource:directory','resource:sourcePreview','resource:sourceThumbnails','resource:importSource');
methods.push('resource:templateSettings','resource:saveTabs','resource:pickTemplateSource','resource:removeTemplateSource','resource:prepareOfficialTemplate');
methods.push('resource:importStatus','resource:planDirectory','resource:applyDirectory');
methods.push('resource:selectDirectoryImages','resource:releaseDirectoryDraft');
methods.push('mcLang:status','mcLang:update','mcLang:readTemplate','mcLang:open','mcLang:saveOverrides','mcLang:exportFull');
methods.push('resource:sidecarImage');
methods.push('version:rules','resource:thumbnails','resource:createTemplate','pack:getInfo','pack:saveInfo','pack:getCover','pack:saveCover','pack:pickCover','pack:deleteCover');
methods.push('pack:listInfoSources','pack:previewInfoSource','pack:pickInfoSource');
contextBridge.exposeInMainWorld('studio',{...Object.fromEntries(methods.map(method=>[method,(...args)=>ipcRenderer.invoke('workbench',method,...args)])),filePath:(file)=>webUtils.getPathForFile(file),openDroppedTexture:(file)=>{
  const filePath=webUtils.getPathForFile(file);
  return filePath?ipcRenderer.invoke('local-texture-drop',filePath):null;
},onBeforeClose:(cb)=>{
  ipcRenderer.removeAllListeners('before-close');
  ipcRenderer.on('before-close',()=>cb());
  ipcRenderer.send('before-close-ready');
},onBusinessConfirm:(callback,cancel)=>{
  ipcRenderer.removeAllListeners('business-confirm');
  ipcRenderer.removeAllListeners('business-confirm-cancel');
  ipcRenderer.on('business-confirm',async(_event,request)=>{
    let confirmed=false;
    try{confirmed=await callback(request)===true;}
    finally{ipcRenderer.send('business-confirm-result',{requestId:request.requestId,confirmed});}
  });
  ipcRenderer.on('business-confirm-cancel',()=>cancel());
  ipcRenderer.send('business-confirm-ready');
}});
