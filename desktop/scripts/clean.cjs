const fs=require('node:fs');
const path=require('node:path');
const root=fs.realpathSync(path.resolve(__dirname,'../..'));
const {protectedName}=require('../paths.cjs');

function checked(relative){
  const target=path.resolve(root,relative),inside=path.relative(root,target);
  if(!inside||inside.startsWith('..')||path.isAbsolute(inside)||inside.split(path.sep).some(part=>part.toLowerCase()==='run'||protectedName(part)))throw new Error(`Refusing to clean: ${relative}`);
  if(fs.realpathSync(target).toLowerCase()!==target.toLowerCase())throw new Error(`拒绝清理链接：${relative}`);
  return target;
}
function inspect(target){
  const stats=fs.lstatSync(target);
  if(stats.isSymbolicLink()||protectedName(path.basename(target)))throw new Error(`Protected cleanup entry: ${target}`);
  if(stats.isDirectory())return fs.readdirSync(target).reduce((sum,name)=>sum+inspect(path.join(target,name)),0);
  if(!stats.isFile())throw new Error(`拒绝清理特殊条目：${target}`);
  return stats.size;
}
function main(){
  const targets=['desktop/ui/build','desktop/release/.stage','dist','src-tauri/target'];
  if(process.argv.includes('--backups')){
    targets.push('desktop/release/资源包工作台-Windows-x64.zip');
  }
  const plan=targets.filter(relative=>fs.existsSync(path.join(root,relative))).map(relative=>{const target=checked(relative);return {target,relative,bytes:inspect(target)};});
  const before=fs.statfsSync(root,{bigint:true});let total=0;
  for(const {target,relative,bytes} of plan){fs.rmSync(target,{recursive:true});total+=bytes;console.log(`已清理 ${relative}：${bytes} 字节`);}
  const after=fs.statfsSync(root,{bigint:true});
  console.log(`清理逻辑字节 ${total}；卷可用空间变化 ${after.bavail*after.bsize-before.bavail*before.bsize} 字节`);
}
module.exports={inspect,protectedName};
if(require.main===module)try{main();}catch(error){console.error(error.message);process.exitCode=1;}
