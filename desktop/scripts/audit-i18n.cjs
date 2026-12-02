const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const {extractPlaceholders}=require('../i18n-format.cjs');
const root=path.resolve(__dirname,'..'),han=/\p{Script=Han}/u,refs=new Set();
const zh=require('../locales/zh-CN.json'),en=require('../locales/en-US.json');
delete zh._meta;delete en._meta;
const counts={html:0,ts:0,cjs:0};
function files(directory,extension,deep=true){return fs.readdirSync(directory,{withFileTypes:true}).flatMap(item=>{const file=path.join(directory,item.name);return item.isDirectory()&&deep&&item.name!=='build'?files(file,extension):item.isFile()&&file.endsWith(extension)?[file]:[];});}
function source(file){
  const parsed=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);let count=0;
  function visit(node){
    if(ts.isCallExpression(node)&&/(^|\.)t$/.test(node.expression.getText(parsed))&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0]))refs.add(node.arguments[0].text);
    if(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node)||ts.isTemplateExpression(node)){
      const value=ts.isTemplateExpression(node)?node.head.text+node.templateSpans.map(span=>span.literal.text).join(''):node.text;
      if(han.test(value))count++;
    }
    ts.forEachChild(node,visit);
  }
  visit(parsed);return count;
}
function html(file){
  const stack=[];let count=0;
  const text=fs.readFileSync(file,'utf8').replace(/<!--[\s\S]*?-->/g,'');
  for(const [token] of text.matchAll(/<\/?[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/g)){
    const tag=token.match(/^<\/?([\w-]+)/)?.[1].toLowerCase();
    if(!tag){if(han.test(token)&&!stack.some(item=>item.bound))count++;continue;}
    if(token.startsWith('</')){const index=stack.map(item=>item.tag).lastIndexOf(tag);if(index>=0)stack.length=index;continue;}
    const attrs=Object.fromEntries([...token.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(match=>[match[1],match[2]??match[3]]));
    for(const [name,value] of Object.entries(attrs))if(/^data-i18n(?:-title|-placeholder|-aria-label|-alt)?$/.test(name))refs.add(value);
    for(const name of ['title','placeholder','aria-label','alt','value','label'])if(han.test(attrs[name]??'')&&!attrs[`data-i18n-${name}`]&&!(name==='aria-label'&&attrs['data-i18n-title']))count++;
    if(!/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag))stack.push({tag,bound:!!attrs['data-i18n']});
  }
  return count;
}
for(const [kind,list,scan] of [['html',files(path.join(root,'ui'),'.html'),html],['ts',files(path.join(root,'ui'),'.ts'),source],['cjs',[...files(root,'.cjs',false),...files(path.join(root,'tools'),'.cjs'),path.join(root,'scripts','installer.cjs')],source]])for(const file of list){const count=scan(file);counts[kind]+=count;if(count)console.log(`${path.relative(root,file)} ${count}`);}
const missingEnglish=Object.keys(zh).filter(key=>!Object.hasOwn(en,key)),missingChinese=Object.keys(en).filter(key=>!Object.hasOwn(zh,key));
const placeholders=Object.keys(zh).filter(key=>Object.hasOwn(en,key)&&JSON.stringify([...extractPlaceholders(zh[key])].sort())!==JSON.stringify([...extractPlaceholders(en[key])].sort()));
const missingReferences=[...refs].filter(key=>!Object.hasOwn(zh,key)||!Object.hasOwn(en,key));
console.log(JSON.stringify({counts,zhKeys:Object.keys(zh).length,enKeys:Object.keys(en).length,missingEnglish,missingChinese,placeholders,missingReferences},null,2));
if(missingEnglish.length||missingChinese.length||placeholders.length||missingReferences.length)process.exitCode=1;
