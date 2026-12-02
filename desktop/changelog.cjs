const fs=require('node:fs');
const path=require('node:path');

function parseChangelog(markdown){
  const releases=[];
  let release=null,section=null;
  for(const raw of markdown.split(/\r?\n/)){
    const line=raw.trim();
    const version=/^## \[([^\]\s]+)\](?: - (\d{4}-\d{2}-\d{2}))?$/.exec(line);
    if(version){
      release={version:version[1],date:version[2]??null,summary:'',sections:[]};
      releases.push(release);section=null;
      continue;
    }
    if(line.startsWith('## ')){release=null;section=null;continue;}
    if(!release||!line)continue;
    const heading=/^###\s+(.+)$/.exec(line);
    if(heading){
      section={title:heading[1],items:[]};
      release.sections.push(section);
    }else if(section){
      const item=/^-\s+(.+)$/.exec(line);
      if(item)section.items.push(item[1]);
    }else if(!line.startsWith('-')&&!line.startsWith('#')){
      release.summary+=(release.summary?'\n':'')+line;
    }
  }
  return releases;
}

function getReleaseNotes(markdown,version){
  return parseChangelog(markdown).find(release=>release.version===version)??null;
}

const hasItems=release=>release?.sections.some(section=>section.items.length>0);

function assertVersionInChangelog(filePath,version){
  let markdown;
  try{markdown=fs.readFileSync(filePath,'utf8');}
  catch(error){throw new Error(`无法读取 CHANGELOG.md：${filePath}（${error.code??error.message}）`,{cause:error});}
  const release=getReleaseNotes(markdown,version);
  if(!release)throw new Error(`CHANGELOG.md 缺少版本 ${version} 的更新日志`);
  if(!hasItems(release))throw new Error(`CHANGELOG.md 中版本 ${version} 没有非空更新条目`);
  return release;
}

function readCurrentReleaseNotes(baseDir,version){
  try{
    let markdown;
    try{markdown=fs.readFileSync(path.join(baseDir,'CHANGELOG.md'),'utf8');}
    catch(error){
      if(error.code!=='ENOENT')return null;
      markdown=fs.readFileSync(path.resolve(baseDir,'..','CHANGELOG.md'),'utf8');
    }
    const release=getReleaseNotes(markdown,version);
    return hasItems(release)?release:null;
  }catch{return null;}
}

module.exports={parseChangelog,getReleaseNotes,assertVersionInChangelog,readCurrentReleaseNotes};
