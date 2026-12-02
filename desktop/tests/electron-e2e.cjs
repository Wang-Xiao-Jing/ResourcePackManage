const {_electron}=require('playwright-core');
const path=require('node:path');
const os=require('node:os');

const shots=path.join(os.tmpdir(),'rpm-verify-shots');
function launchWorkbench(profile,project,{skipCloseGuard=true}={}){
  const source=process.env.WORKBENCH_SOURCE_APP==='1';
  const desktop=path.resolve(__dirname,'..');
  const executablePath=source?require('electron'):path.resolve(process.env.WORKBENCH_EXE||path.join(desktop,'../run/ResourcePackWorkbench.exe'));
  const args=[...(source?[desktop]:[]),'--silent-test',`--user-data-dir=${profile}`];
  if(skipCloseGuard)args.push('--skip-close-guard');
  if(project)args.push(project);
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  return _electron.launch({executablePath,args,env});
}

module.exports={launchWorkbench,shots};
