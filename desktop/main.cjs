const {app,BrowserWindow,ipcMain,dialog,clipboard}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
if(app.isPackaged){
  const profile=app.commandLine.getSwitchValue('user-data-dir')||path.join(path.dirname(process.execPath),'工作台数据');
  try{require('node:fs').mkdirSync(profile,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);}catch(error){dialog.showErrorBox('无法创建工作台数据目录',`${profile}\n${error.message}`);app.exit(1);}
}
const core=require('./project.cjs');
const {catalog,profiles,convertible,readClient}=require('./official.cjs');
const {convert,buildConversion}=require('./conversion.cjs');
const official=catalog(path.join(app.getPath('userData'),'官方客户端'),(...args)=>require('electron').net.fetch(...args));
let window, project, location, source, lastError;
const initial=process.argv.slice(app.isPackaged?1:2).find(value=>!value.startsWith('-')&&path.isAbsolute(value));
async function choose(title,folder,filters=[]){const choice=await dialog.showOpenDialog(window,{title,properties:[folder?'openDirectory':'openFile'],filters});return choice.canceled?null:choice.filePaths[0];}
const registry=path.join(app.getPath('userData'),'项目列表.json');
async function projects(){try{return JSON.parse(await fs.readFile(registry,'utf8'));}catch(error){if(error.code==='ENOENT')return [];throw error;}}
async function enter(root){const view=await core.inspect(root);const entries=await projects();const key=path.resolve(root).toLowerCase();const updated=[{root,name:view.name,version:view.version,time:Date.now()},...entries.filter(item=>path.resolve(item.root).toLowerCase()!==key)];const temp=registry+'.'+require('node:crypto').randomUUID();await fs.writeFile(temp,JSON.stringify(updated),'utf8');try{await fs.rename(temp,registry);}finally{await fs.rm(temp,{force:true});}project=root;return view;}
async function openDirectory(root){
  const names=await core.at('读取项目目录',root,()=>fs.readdir(root));
  if(names.some(name=>name.toLowerCase()===core.manifest))return enter(root);
  const importing=names.some(name=>name==='pack.mcmeta');
  const empty=names.length===0;
  const message=importing?'发现普通资源包，是否导入为工作台项目？':empty?'未找到工作台项目，是否在这里创建？':'该目录非空且不是工作台项目，是否另选空目录创建？';
  const answer=await dialog.showMessageBox(window,{type:'question',title:'打开项目',message,detail:root,buttons:[importing?'导入资源包':'创建项目','取消'],defaultId:1,cancelId:1,noLink:true});
  if(answer.response!==0)return null;
  const input=importing?await core.sourceInfo(root,'folder'):null;
  source=importing?{path:root,kind:'folder'}:null;location=empty?root:null;
  return {draft:true,importing,name:path.basename(root),location,source:source?.path,description:typeof input?.description==='string'?input.description:'',format:input?.format};
}
const actions={
  async migrate(){const result=await dialog.showMessageBox(window,{type:'question',message:'迁移为多版本项目？',detail:'原 pack 目录将保留，旧配置备份到日志目录。',buttons:['迁移','取消'],defaultId:1,cancelId:1});if(result.response!==0)return null;await core.migrate(project);return enter(project);},
  async switchVersion(id){await core.switchVersion(project,id);return enter(project);},
  async addVersion(id,mode){const root=project,current=await core.inspect(root);if(current.legacy||current.versionIds.includes(id))throw new Error('请先迁移项目，或选择尚未添加的版本');let format=Object.hasOwn(profiles,id)?profiles[id]:undefined;if(!format&&!(await official.releases()).ids.includes(id))throw new Error('请选择官方正式版');let converted;if(mode==='convert'){if(!convertible.includes(current.version)||!convertible.includes(id))throw new Error('版本组合尚无转换规则');const from=readClient(await official.client(current.version),current.version),to=readClient(await official.client(id),id);await unchanged(root,current.version);converted=await buildConversion(root,current.version,id,from,to);}else if(!format){format=readClient(await official.client(id),id).format;}await unchanged(root,current.version);await core.addVersion(root,id,format,converted);return enter(root);},
  async verifyOutput(){const view=await core.inspect(project);if(view.legacy)throw new Error('请先迁移项目');const result=await dialog.showOpenDialog(window,{title:`选择已在 ${view.version} 实机验证的输出包`,defaultPath:path.join(project,'输出'),properties:['openFile'],filters:[{name:'资源包',extensions:['zip']}]});if(result.canceled)return null;const file=await fs.realpath(result.filePaths[0]);const question=await dialog.showMessageBox(window,{message:`确认已经在 Java ${view.version} 中人工验收此文件？`,detail:file,buttons:['记录人工验收','取消'],defaultId:1,cancelId:1});if(question.response!==0)return null;const sha256=require('node:crypto').createHash('sha256').update(await fs.readFile(file)).digest('hex');await core.log(project,view.version,'人工验收',{file,sha256});return file;},
  async dashboard(){return {version:app.getVersion(),projects:await projects()};},
  async reopen(root){const item=(await projects()).find(entry=>entry.root===root);if(!item)throw new Error('项目未登记');return openDirectory(item.root);},
  async initial(){if(!initial)return null;return enter(path.basename(initial)===core.manifest?path.dirname(initial):initial);},
  async open(mode){const value=await choose('打开资源包项目',mode==='folder',[{name:'项目文件',extensions:['json']}]);if(!value)return null;if(mode==='folder')return openDirectory(value);if(path.basename(value)!==core.manifest)throw new Error('请选择 '+core.manifest);return enter(path.dirname(value));},
  reset(){location=null;source=null;},
  async location(){const value=await choose('选择最终项目目录（空目录，可在此新建文件夹）',true);if(value)location=value;return location;},
  async source(kind){const value=await choose('选择要导入的资源包',kind==='folder',[{name:'资源包',extensions:['zip']}]);if(!value)return null;const data=await core.sourceInfo(value,kind);source={path:value,kind};return {path:value,count:data.keys.length,format:data.format,description:typeof data.description==='string'?data.description:JSON.stringify(data.description)};},
  async releases(){return {...await official.releases(true),convertible};},
  async download(id){await official.manage('normal',id);return id;},
  async downloads(){return official.status();},
  async downloadSource(config){return official.save(config);},
  async downloadAction(action,id){if(action==='delete'){const answer=await dialog.showMessageBox(window,{message:`删除 ${id} 的本地客户端缓存？`,detail:'不会删除项目文件。',buttons:['删除缓存','取消'],defaultId:1,cancelId:1});if(answer.response!==0)return;}await official.manage(action,id);},
  async officialTemplate(){const root=project,{version}=await core.inspect(root);const file=await official.client(version);if(project!==root||(await core.inspect(root)).version!==version)throw new Error('项目或版本已切换；客户端已缓存，请重新获取模板');await core.template(root,file);return core.inspect(root);},
  async convert(target){const root=project,{version,legacy}=await core.inspect(root);if(!convertible.includes(version)||!convertible.includes(target)||version===target)throw new Error('当前版本组合尚无基础转换规则');const file=path.basename(root)+'-'+target+'.zip';const saved=await dialog.showSaveDialog(window,{title:'另存转换结果（不覆盖已有文件）',defaultPath:legacy?file:path.join(root,'输出',file),filters:[{name:'资源包',extensions:['zip']}]});if(saved.canceled)return null;const from=readClient(await official.client(version),version),to=readClient(await official.client(target),target);await unchanged(root,version);const result=await convert(root,version,target,from,to,saved.filePath);if(!legacy)await core.log(root,version,'另存转换包',{target,...result});return result;},
  async create(input){if(!location)throw new Error('请选择最终项目目录');if(input.importing&&!source)throw new Error('请选择导入来源');const version=input.version;let format=Object.hasOwn(profiles,version)?profiles[version]:undefined;if(!format){if(!(await official.releases()).ids.includes(version))throw new Error('不是官方正式版');if(!input.importing)format=readClient(await official.client(version),version).format;}await core.create({root:location,name:input.name.trim(),version,format,description:input.description,source:input.importing?source.path:null,kind:source?.kind});return enter(location);},
  async refresh(){return core.inspect(project);},
  async scope(value){await core.configure(project,{scope:value});return core.inspect(project);},
  async template(){const file=await choose('选择对应版本的原版客户端 JAR',false,[{name:'原版客户端',extensions:['jar']}]);if(!file)return null;await core.template(project,file);return core.inspect(project);},
  async thumbnail(key){if(!key.startsWith('assets/')||!key.endsWith('.png'))throw new Error('请选择项目内的贴图');return 'data:image/png;base64,'+(await core.readTexture(project,key)).toString('base64');},
  async export(){const view=await core.inspect(project);const saved=await dialog.showSaveDialog(window,{title:'导出资源包',defaultPath:view.legacy?path.basename(project)+'.zip':path.join(project,'输出',path.basename(project)+'-'+view.version+'.zip'),filters:[{name:'资源包',extensions:['zip']}]});return saved.canceled?null:core.exportZip(project,saved.filePath);},
  copy(displayed){clipboard.writeText(String(displayed));},
};
async function unchanged(root,version){if(project!==root||(await core.inspect(root)).version!==version)throw new Error('项目或版本已切换，请重新执行；已下载客户端保留在缓存中');}
ipcMain.handle('workbench',async(event,action,...args)=>{
  if(event.senderFrame!==window?.webContents.mainFrame||!Object.hasOwn(actions,action))throw new Error('无效操作');
  try{return {ok:true,value:await actions[action](...args)};}catch(error){const failure=error.diagnostic||{step:action,path:project||location||'',code:error.code||'业务校验',message:error.message};lastError=`时间：${new Date().toISOString()}\n步骤：${failure.step}\n路径：${failure.path}\n错误码：${failure.code}\n说明：${failure.message}`;return {ok:false,error:lastError};}
});
app.whenReady().then(()=>{window=new BrowserWindow({title:'资源包工作台',width:1140,height:780,minWidth:800,minHeight:560,backgroundColor:'#f4f4ec',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());window.loadFile(path.join(__dirname,'ui/index.html')).catch(error=>dialog.showErrorBox('无法打开工作台',error.message));});
app.on('window-all-closed',()=>app.quit());
