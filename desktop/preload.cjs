const {contextBridge,ipcRenderer}=require('electron');
const methods=['initial','open','reset','location','source','create','refresh','scope','template','thumbnail','export','copy','releases','download','officialTemplate','convert','dashboard','reopen','migrate','switchVersion','addVersion','verifyOutput','downloads','downloadSource','downloadAction'];
contextBridge.exposeInMainWorld('studio',Object.fromEntries(methods.map(method=>[method,(...args)=>ipcRenderer.invoke('workbench',method,...args)])));
