const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const {createReleasePaths,version,assertAmd64Pe}=require('../scripts/release-paths.cjs');
const {packageContents,payloadPlan,product}=require('../scripts/portable.cjs');
const {verifyPayload}=require('../scripts/installer.cjs');
const {parseChangelog,getReleaseNotes,assertVersionInChangelog,readCurrentReleaseNotes}=require('../changelog.cjs');
const manifest=require('../package.json');

test('当前桌面版本、锁文件、打包门禁和关于更新日志一致',()=>{
  const lock=require('../package-lock.json');
  assert.equal(lock.version,manifest.version);
  assert.equal(lock.packages[''].version,manifest.version);
  const changelog=path.join(__dirname,'../../CHANGELOG.md');
  const current=assertVersionInChangelog(changelog,manifest.version);
  assert.deepEqual(readCurrentReleaseNotes(path.join(__dirname,'..'),manifest.version),current);
  assert.ok(current.sections.flatMap(section=>section.items).length>0);
});

async function fixture(context){
  const temp=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(temp,'rpm-release-paths-'));
  context.after(async()=>{
    const actual=await fs.realpath(root);
    assert.equal(path.dirname(actual),temp);
    await fs.rm(root,{recursive:true,force:true});
  });
  return root;
}
const portable=version=>`resource-pack-workbench-${version}-windows-x64.zip`;
const installer=version=>`resource-pack-workbench-${version}-windows-x64-setup.exe`;
const legacyName='资源包工作台-Windows-x64.zip';
async function write(root,relative,contents){
  const file=path.join(root,relative);
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,contents);
  return file;
}
const read=(root,relative)=>fs.readFile(path.join(root,relative),'utf8');
const repositoryChangelog=path.join(__dirname,'../../CHANGELOG.md');

test('根日志精确匹配当前版本及四个更新分类，并识别 0.3.1 基线',async()=>{
  const markdown=await fs.readFile(repositoryChangelog,'utf8');
  assert.equal(parseChangelog(markdown)[0].version,manifest.version);
  const release=getReleaseNotes(markdown,'0.3.2');
  assert.equal(release.date,'2026-12-02');
  assert.match(release.summary,/相比 0\.3\.1/);
  assert.deepEqual(release.sections.map(section=>section.title),['新增功能','体验优化与重构','问题修复','发布与打包加固']);
  assert.ok(release.sections.every(section=>section.items.length>1));
  assert.match(getReleaseNotes(markdown,'0.3.1').summary,/基准/);
  assert.equal(getReleaseNotes(markdown,'0.3'),null);
});

test('发布计划在缺失当前版本或更新条目时中止',async context=>{
  const root=await fixture(context),appRoot=path.join(root,'app'),targetVersion='8.7.6';
  await write(appRoot,'package.json',JSON.stringify({...manifest,version:targetVersion}));
  const plan=()=>payloadPlan({appRoot,runtime:root,dependency:root});
  assert.throws(plan,/CHANGELOG\.md.*(?:ENOENT|无法读取)|ENOENT.*CHANGELOG\.md/);
  const log=await write(root,'CHANGELOG.md','## [0.3.1]\n### 基线\n- 已有版本');
  assert.throws(()=>assertVersionInChangelog(log,targetVersion),/缺少版本 8\.7\.6/);
  assert.throws(plan,/缺少版本 8\.7\.6/);
  await fs.writeFile(log,`## [${targetVersion}]\n仅有简介\n### 发布\n-   \n`);
  assert.throws(()=>assertVersionInChangelog(log,targetVersion),/没有非空更新条目/);
  assert.throws(plan,/没有非空更新条目/);
});

test('关于优先使用应用目录版本日志，仅在文件缺失时回退开发日志',async context=>{
  const root=await fixture(context),appRoot=path.join(root,'app');
  await fs.mkdir(appRoot);
  await write(root,'CHANGELOG.md','## [0.3.2]\r\n### 更新\r\n- 开发态\r\n');
  assert.deepEqual(readCurrentReleaseNotes(appRoot,'0.3.2').sections[0].items,['开发态']);
  const packaged=await write(appRoot,'CHANGELOG.md','## [0.3.2] - 2026-12-02\n### 更新\n- 随包携带\n');
  const notes=readCurrentReleaseNotes(appRoot,'0.3.2');
  assert.equal(notes.date,'2026-12-02');
  assert.deepEqual(notes.sections[0].items,['随包携带']);
  await fs.writeFile(packaged,'## [0.3.1]\n### 基线\n- 旧版');
  assert.equal(readCurrentReleaseNotes(appRoot,'0.3.2'),null);
});

function pe(machine){
  const buffer=Buffer.alloc(88);
  buffer.write('MZ');
  buffer.writeUInt32LE(64,0x3c);
  buffer.writeUInt32LE(0x4550,64);
  buffer.writeUInt16LE(machine,68);
  return buffer;
}

test('工作台载荷 PE 核验拒绝 x86、ARM64、截断和越界的头部',async context=>{
  const root=await fixture(context);
  const executable=await write(root,'payload.exe',pe(0x8664));
  assert.doesNotThrow(()=>assertAmd64Pe(executable));
  for(const machine of [0x14c,0xaa64]){
    await fs.writeFile(executable,pe(machine));
    assert.throws(()=>assertAmd64Pe(executable),/AMD64/);
  }
  const badOffset=pe(0x8664),badSignature=pe(0x8664),badDos=pe(0x8664);
  badOffset.writeUInt32LE(0xffffffff,0x3c);
  badSignature.writeUInt32LE(0,64);
  badDos.write('ZZ');
  for(const buffer of [badOffset,badSignature,badDos,pe(0x8664).subarray(0,70)]){
    await fs.writeFile(executable,buffer);
    assert.throws(()=>assertAmd64Pe(executable),/无效的 PE 文件/);
  }
});

test('安装载荷全量核对允许清单、类型与原始字节，包括运行清单、许可和更新日志',async context=>{
  const root=await fixture(context),staging=path.join(root,'stage');
  const generated=packageContents({...manifest,productName:'Fixture'});
  assert.deepEqual(JSON.parse(generated),{
    name:manifest.name,version:manifest.version,main:manifest.main,productName:'Fixture',description:manifest.description,
  });
  const entries=new Map([
    [`${product}.exe`,pe(0x8664)],
    ['resources/app/LICENSE','MIT License\n'],
    ['resources/app/CHANGELOG.md',await fs.readFile(repositoryChangelog)],
    ['resources/app/changelog.cjs',await fs.readFile(path.join(__dirname,'../changelog.cjs'))],
    ['resources/app/package.json',generated],
    ['resources/app/ui/build/format-code.js','render();'],
    ['resources/app/ui/build/geist.woff2',Buffer.from([0,1,2])],
    ['resources/app/icons/line.svg','<svg/>'],
    ['resources/app/locales/zh-CN.json','{}'],
    ['resources/app/node_modules/adm-zip/zip.js','module.exports={};'],
  ]);
  const plan=new Map();
  for(const [name,contents] of entries){
    await write(staging,name,contents);
    plan.set(name,name.endsWith('/package.json')?{contents}:{source:await write(path.join(root,'allowed'),name,contents)});
  }
  assert.deepEqual((await verifyPayload(staging,plan)).files,[...entries.keys()].sort());
  for(const name of ['resources/app/changelog.cjs','resources/app/CHANGELOG.md']){
    const file=path.join(staging,name);
    await fs.unlink(file);
    await assert.rejects(verifyPayload(staging,plan),{message:`Missing or wrong package file type: ${name}`});
    const changed=Buffer.from(entries.get(name));changed[0]^=1;
    await fs.writeFile(file,changed);
    await assert.rejects(verifyPayload(staging,plan),{message:`Package file content mismatch: ${name}`});
    await fs.writeFile(file,entries.get(name));
  }
  const license=path.join(staging,'resources/app/LICENSE');
  await fs.unlink(license);
  await assert.rejects(verifyPayload(staging,plan),/Missing.*LICENSE/);
  await fs.mkdir(license);
  await assert.rejects(verifyPayload(staging,plan),/wrong package file type.*LICENSE/);
  await fs.rmdir(license);
  await fs.writeFile(license,'MIT LicensE\n');
  await assert.rejects(verifyPayload(staging,plan),/content mismatch.*LICENSE/);
  await fs.writeFile(license,entries.get('resources/app/LICENSE'));
  const extra=await write(staging,'resources/app/extra.js','extra');
  await assert.rejects(verifyPayload(staging,plan),/Unexpected package file.*extra\.js/);
  await fs.unlink(extra);
  await fs.mkdir(extra);
  await assert.rejects(verifyPayload(staging,plan),/Unexpected package directory.*extra\.js/);
  await fs.rmdir(extra);
  await write(staging,'resources/app/package.json',JSON.stringify(manifest));
  await assert.rejects(verifyPayload(staging,plan),/content mismatch.*package\.json/);
});

test('preserves SemVer in paths and archives by prerelease precedence without build metadata',async context=>{
  const root=await fixture(context),beta='0.4.0-beta.10+build.07';
  const preview=createReleasePaths(root,beta);
  const older='0.4.0-beta.2+legacy',equal='0.4.0-beta.10+other',stable='0.4.0',invalid='0.4.0-beta.01';
  assert.equal(await preview.screenshotPath('预览.png'),path.join(root,'archive','screenshots',beta,'预览.png'));
  assert.equal(preview.artifactName('portable'),portable(beta));
  assert.throws(()=>createReleasePaths(root,invalid),/无效的发布版本/);
  assert.throws(()=>createReleasePaths(root,'0.4.0-beta/../escape'),/无效的发布版本/);
  for(const value of [older,equal,stable,invalid])await write(root,portable(value),value);
  const pre=await preview.publishArtifact('portable',await write(root,'.stage/preview/output.zip','preview build'));
  assert.deepEqual(pre.moved,[path.join(root,'archive',older,portable(older))]);
  for(const value of [equal,stable,invalid])assert.equal(await read(root,portable(value)),value);
  assert.equal(await read(root,portable(beta)),'preview build');
  const finalVersion=`${stable}+final`;
  const final=await createReleasePaths(root,finalVersion).publishArtifact('portable',await write(root,'.stage/stable/output.zip','stable build'));
  assert.deepEqual(final.moved.sort(),[beta,equal].map(value=>path.join(root,'archive',value,portable(value))).sort());
  assert.equal(await read(root,portable(stable)),stable);
  assert.equal(await read(root,portable(finalVersion)),'stable build');
  assert.equal(await read(root,portable(invalid)),invalid);
});

test('archives only artifacts older than the successfully published kind',async context=>{
  const root=await fixture(context),paths=createReleasePaths(root,'10.12.3');
  const oldPortable=portable('9.9999999999999999999999.4'),otherInstaller=installer('1.2.3');
  const chinese='资源包工作台-10.12.2-Windows-x64-Setup.exe';
  const otherNames=[portable('10.12.3'),portable('10.12.4'),portable('10.13.0'),portable('11.0.0'),
    'external-windows-x64.zip','README.txt','截图.png'];
  for(const name of [oldPortable,otherInstaller,chinese,...otherNames])await write(root,name,name);
  await fs.mkdir(path.join(root,installer('0.2.0')));
  const legacy=new Zip();
  legacy.addFile('资源包工作台/resources/app/package.json',Buffer.from(JSON.stringify({name:manifest.name,version:'0.2.0'})));
  await write(root,legacyName,legacy.toBuffer());
  const first=await paths.publishArtifact('portable',await write(root,'.stage/first/output.zip','new portable'));
  assert.equal(await read(root,portable('10.12.3')),'new portable');
  assert.deepEqual(first.moved.map(file=>path.basename(file)).sort(),[oldPortable,legacyName].sort());
  assert.equal(await read(root,path.join('archive','9.9999999999999999999999.4',oldPortable)),oldPortable);
  assert.equal(await read(root,otherInstaller),otherInstaller);
  assert.equal(await read(root,chinese),chinese);
  const second=await paths.publishArtifact('installer',await write(root,'.stage/second/output.exe','new installer'));
  assert.deepEqual(second.moved.map(file=>path.basename(file)).sort(),[otherInstaller,chinese].sort());
  assert.equal(await read(root,installer('10.12.3')),'new installer');
  for(const name of otherNames.slice(1))assert.equal(await read(root,name),name);
  assert.ok((await fs.stat(path.join(root,installer('0.2.0')))).isDirectory());
});

test('keeps prior output through failed publication, concurrent retries and archive conflicts',async context=>{
  const root=await fixture(context),paths=createReleasePaths(root,'0.3.1');
  const previous=portable('0.3.1'),old=portable('0.3.0'),other=portable('0.2.0');
  const conflict=path.join('archive','0.3.0',old);
  const numbered=path.join('archive','0.3.0',old.replace(/\.zip$/,' (2).zip'));
  await write(root,previous,'previous');
  await write(root,old,'old root');
  await write(root,conflict,'old archive');
  await write(root,other,'older root');
  await assert.rejects(paths.publishArtifact('portable',await write(root,'.stage/failing/empty.zip','')),/无效/);
  assert.equal(await read(root,previous),'previous');
  assert.equal(await read(root,other),'older root');
  const [first,second]=await Promise.all(['one','two'].map(async label=>
    paths.publishArtifact('portable',await write(root,`.stage/${label}/output.zip`,label))));
  assert.deepEqual([...first.moved,...second.moved].sort(),
    [path.join(root,numbered),path.join(root,'archive','0.2.0',other)].sort());
  await assert.rejects(read(root,old),{code:'ENOENT'});
  assert.equal(await read(root,conflict),'old archive');
  assert.equal(await read(root,numbered),'old root');
  assert.equal(await read(root,path.join('archive','0.2.0',other)),'older root');
  assert.equal((await fs.readdir(root)).includes(other),false);
  assert.ok(['one','two'].includes(await read(root,previous)));
});

test('copies with exclusive names when hard links are unavailable and reuses a completed copy on retry',async context=>{
  const root=await fixture(context),paths=createReleasePaths(root,'0.3.1');
  context.mock.method(fs,'link',async()=>{throw Object.assign(new Error('unsupported'),{code:'ENOTSUP'});});
  const older=portable('0.3.0'),archiveDir=path.join('archive','0.3.0');
  const archived=path.join(archiveDir,older),numbered=path.join(archiveDir,older.replace(/\.zip$/,' (2).zip'));
  await write(root,older,'new historical copy');
  await write(root,archived,'different archived content');
  const first=await paths.publishArtifact('portable',await write(root,'.stage/copy/output.zip','first build'));
  assert.deepEqual(first.moved,[path.join(root,numbered)]);
  await assert.rejects(read(root,older),{code:'ENOENT'});
  assert.equal(await read(root,archived),'different archived content');
  assert.equal(await read(root,numbered),'new historical copy');

  await write(root,older,'new historical copy');
  const second=await paths.publishArtifact('portable',await write(root,'.stage/retry/output.zip','second build'));
  assert.deepEqual(second.moved,[path.join(root,numbered)]);
  await assert.rejects(read(root,older),{code:'ENOENT'});
  assert.deepEqual((await fs.readdir(path.join(root,archiveDir))).sort(),[path.basename(archived),path.basename(numbered)].sort());
});

test('rejects unsafe release paths and keeps an unverified legacy filename in place',async context=>{
  const root=await fixture(context),paths=createReleasePaths(root,manifest.version);
  assert.equal(version,manifest.version);
  await assert.rejects(paths.screenshotPath('../escape.png'),/截图文件名/);
  await assert.rejects(paths.screenshotPath('C:escape.png'),/截图文件名/);
  await assert.rejects(paths.screenshotPath('NUL.png'),/截图文件名/);
  const screenshot=await paths.screenshotPath('界面.png');
  assert.equal(screenshot,path.join(root,'archive','screenshots',version,'界面.png'));
  assert.ok((await fs.stat(path.dirname(screenshot))).isDirectory());
  await write(root,legacyName,'not a trusted workbench archive');
  await paths.publishArtifact('portable',await write(root,'.stage/valid/output.zip','new'));
  assert.equal(await read(root,legacyName),'not a trusted workbench archive');
  await assert.rejects(paths.publishArtifact('portable',await write(root,'outside.zip','outside')),/越界/);

  const foreign=await fs.mkdtemp(path.join(root,'foreign-'));
  await fs.symlink(foreign,path.join(root,'archive','0.2.0'),'junction');
  const old=portable('0.2.0');
  await write(root,old,'old');
  await assert.rejects(paths.publishArtifact('portable',await write(root,'.stage/rejected/output.zip','newer build')),/目录越界或无效/);
  assert.equal(await read(root,old),'old');
  assert.deepEqual(await fs.readdir(foreign),[]);
});
