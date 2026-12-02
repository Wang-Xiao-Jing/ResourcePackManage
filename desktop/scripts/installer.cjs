const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');

const {build,stageApp,desktop,product,version,filesIn,checkedSource}=require('./portable.cjs');
const {publishArtifact,sameContents,assertAmd64Pe}=require('./release-paths.cjs');

async function isFile(file){return Boolean(file&&(await fs.stat(file).catch(()=>null))?.isFile());}

async function findCompiler(){
  const candidates=[process.env.MAKENSIS,...(process.env.PATH??'').split(path.delimiter).filter(Boolean).map(dir=>path.join(dir.replace(/^"|"$/g,''),'makensis.exe'))];
  if(process.env.LOCALAPPDATA)candidates.push(path.join(process.env.LOCALAPPDATA,'tauri','NSIS','makensis.exe'));
  for(const directory of [process.env.ProgramFiles,process.env['ProgramFiles(x86)']])if(directory)candidates.push(path.join(directory,'NSIS','makensis.exe'));
  for(const candidate of candidates)if(await isFile(candidate))return path.resolve(candidate);
  throw new Error('makensis.exe not found; set MAKENSIS to the NSIS compiler');
}

function run(executable,args,label){
  const result=spawnSync(executable,args,{cwd:desktop,stdio:'inherit',windowsHide:true});
  if(result.error)throw result.error;
  console.log(`${label} exit code ${result.status}`);
  if(result.status!==0)throw new Error(`${label} failed`);
}

const escapeNsis=value=>value.replace(/\$/g,()=> '$$').replace(/"/g,'$\\"');

async function verifyPayload(staging,plan){
  const expectedDirectories=new Set(),foundDirectories=new Set();
  const found=new Set(filesIn(staging,'',undefined,foundDirectories));
  for(const name of plan.keys()){
    if(!found.has(name))throw new Error(`Missing or wrong package file type: ${name}`);
    for(let directory=path.posix.dirname(name);directory!=='.';directory=path.posix.dirname(directory))expectedDirectories.add(directory);
  }
  for(const name of found)if(!plan.has(name))throw new Error(`Unexpected package file: ${name}`);
  for(const name of foundDirectories)if(!expectedDirectories.has(name))throw new Error(`Unexpected package directory: ${name}`);
  for(const [name,{source,contents}] of plan){
    const staged=path.join(staging,name);
    let matches;
    if(source){
      checkedSource(source,'file');
      matches=await sameContents(source,staged,await fs.lstat(source,{bigint:true}));
    }else matches=(await fs.stat(staged)).size===contents.length&&contents.equals(await fs.readFile(staged));
    if(!matches)throw new Error(`Package file content mismatch: ${name}`);
  }
  assertAmd64Pe(path.join(staging,`${product}.exe`));
  return {files:[...found].sort(),directories:[...expectedDirectories].sort((left,right)=>right.length-left.length)};
}

async function main(){
  if(process.platform!=='win32'||process.arch!=='x64')throw new Error('Windows x64 Node.js is required');
  const compiler=await findCompiler();
  if(!/^\d+\.\d+\.\d+$/.test(version))throw new Error('Installer version must contain three numeric components');
  build();
  const stage=stageApp();
  try{await compile(compiler,stage.root,stage.plan);}finally{stage.cleanup();}
}

async function compile(compiler,staging,plan){
  const {files,directories}=await verifyPayload(staging,plan);
  console.log(`Verified staging files: ${files.length}`);
  const staged=path.join(path.dirname(staging),'installer.exe');
  let icon='';
  for(const candidate of [path.join(desktop,'icons','icon.ico'),path.join(desktop,'..','src-tauri','icons','icon.ico')]){
    if(await isFile(candidate)){icon=candidate;break;}
  }
  const registry='Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ResourcePackWorkbench';
  const slash='\\';
  const installPath=name=>name==='.'?'$INSTDIR':`$INSTDIR\\${escapeNsis(name.replaceAll('/','\\'))}`;
  const install=[];
  let currentDirectory;
  for(const file of files){
    const directory=path.posix.dirname(file);
    if(directory!==currentDirectory){
      install.push(`  SetOutPath "${installPath(directory)}"`);
      currentDirectory=directory;
    }
    install.push(`  File "${escapeNsis(path.join(staging,file))}"`);
  }
  const uninstall=[...files.map(file=>`  Delete "${installPath(file)}"`),...directories.map(directory=>`  RMDir "${installPath(directory)}"`)].join('\n');
  const source=String.raw`Unicode True
!include "MUI2.nsh"
Name "${product} ${version}"
OutFile "${escapeNsis(staged)}"
InstallDir "$LOCALAPPDATA\Programs${slash}${product}"
InstallDirRegKey HKCU "${registry}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
${icon?`!define MUI_ICON "${escapeNsis(icon)}"`:''}
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!define MUI_LANGDLL_REGISTRY_ROOT HKCU
!define MUI_LANGDLL_REGISTRY_KEY "${registry}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "InstallerLanguage"
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
Function .onInit
  !insertmacro MUI_LANGDLL_DISPLAY
FunctionEnd
Function un.onInit
  !insertmacro MUI_UNGETLANGUAGE
FunctionEnd

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
${install.join('\n')}
  SetOutPath "$INSTDIR"
  Delete "$INSTDIR\资源包工作台.exe"
  Delete "$DESKTOP\资源包工作台.lnk"
  Delete "$SMPROGRAMS\资源包工作台\资源包工作台.lnk"
  Delete "$SMPROGRAMS\资源包工作台\卸载.lnk"
  RMDir "$SMPROGRAMS\资源包工作台"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS${slash}${product}"
  CreateShortCut "$DESKTOP${slash}${product}.lnk" "$INSTDIR${slash}${product}.exe"
  CreateShortCut "$SMPROGRAMS${slash}${product}${slash}${product}.lnk" "$INSTDIR${slash}${product}.exe"
  CreateShortCut "$SMPROGRAMS${slash}${product}\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${registry}" "DisplayName" "${product}"
  WriteRegStr HKCU "${registry}" "DisplayVersion" "${version}"
  WriteRegStr HKCU "${registry}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${registry}" "DisplayIcon" "$INSTDIR${slash}${product}.exe"
  WriteRegStr HKCU "${registry}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${registry}" "NoModify" 1
  WriteRegDWORD HKCU "${registry}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP${slash}${product}.lnk"
  Delete "$SMPROGRAMS${slash}${product}${slash}${product}.lnk"
  Delete "$SMPROGRAMS${slash}${product}\Uninstall.lnk"
  RMDir "$SMPROGRAMS${slash}${product}"
  DeleteRegKey HKCU "${registry}"
${uninstall}
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
`;
  const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'rpm-installer-'));
  const script=path.join(temporary,'setup.nsi');
  try{
    await fs.writeFile(script,'\uFEFF'+source,'utf8');
    run(compiler,['/WX','/V3',script],'makensis');
    const {output,moved}=await publishArtifact('installer',staged);
    const {size,mtime}=await fs.stat(output);
    console.log(`${output}\n${size} bytes (${(size/1e6).toFixed(2)} MB)\nLast modified: ${mtime.toISOString()}`);
    for(const file of moved)console.log(`已归档：${file}`);
  }finally{
    await fs.rm(script,{force:true});
    await fs.rmdir(temporary);
  }
}

module.exports={verifyPayload};
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
