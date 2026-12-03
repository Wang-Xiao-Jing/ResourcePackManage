const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const fs=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {runInNewContext}=require('node:vm');
const ts=require('typescript');

const read=file=>readFileSync(join(__dirname,'..',file),'utf8').replace(/\r\n/g,'\n');
const app=read('ui/app.ts');
const editor=read('ui/editor.ts');
const main=read('main.cjs');
const html=read('ui/index.html');
const noOp=()=>{};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function between(source,start,end){
  const first=source.indexOf(start),last=source.indexOf(end,first+start.length);
  assert(first>=0&&last>first,`Missing source boundary: ${start} / ${end}`);
  return source.slice(first,last);
}
function evaluate(source,context){
  const script=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return runInNewContext(script,context);
}
class Control extends EventTarget{
  classes=new Set();
  classList={
    toggle:(name,force=!this.classes.has(name))=>{
      if(force)this.classes.add(name);
      else this.classes.delete(name);
      return Boolean(force);
    },
    contains:name=>this.classes.has(name)
  };
  dataset={};
  isConnected=true;
  focus(){this.focused=true;}
  showModal(){assert(!this.open);this.open=true;}
  close(value=this.returnValue){this.open=false;this.returnValue=value;this.dispatchEvent(new Event('close'));}
  escape(){if(this.dispatchEvent(new Event('cancel',{cancelable:true})))this.close();}
}
function controls(){
  const nodes=new Map();
  return id=>{
    if(!nodes.has(id))nodes.set(id,new Control());
    return nodes.get(id);
  };
}

test('静态弹窗共用三种模板且保留标题、关闭与取消入口',()=>{
  const dialogs=[...html.matchAll(/<dialog\b([^>]*)>([\s\S]*?)<\/dialog>/g)];
  assert.equal(dialogs.length,19);
  for(const [,attrs,body] of dialogs){
    const [,id]=attrs.match(/\bid="([^"]+)"/);
    const [,variant]=attrs.match(/\bdata-variant="([^"]+)"/);
    const [,title]=attrs.match(/\baria-labelledby="([^"]+)"/);
    assert.match(attrs,/\bclass="[^"]*\bwb-dialog\b/);
    assert(['work','form','choice'].includes(variant),id);
    assert(body.includes(`id="${title}"`),id);
    if(variant==='choice'){
      assert.doesNotMatch(body,/class="[^"]*\bdialog-head\b/);
      assert.match(body,/<button\b[^>]*(?:id="unsaved-cancel"|value="cancel")/);
    }else{
      assert.match(body,/<div class="dialog-head\b[\s\S]*?<button\b[^>]*type="button"[^>]*data-i18n="close"/);
    }
    if(['template-settings-dialog','pi-copy-dialog'].includes(id)){
      assert.match(body,/class="dialog-body"[\s\S]*class="dialog-foot"/);
    }
  }
});

test('共享确认与未保存确认串行显示，取消、Esc 和中止均能结算',async()=>{
  const element=controls(),choice=element('wb-confirm-dialog'),unsaved=element('unsaved-dialog'),previous=new Control();
  choice.querySelector=selector=>element(selector.slice(1));
  const document={querySelector:()=>choice,activeElement:previous,addEventListener:noOp};
  const {confirmChoice,confirmUnsaved}=evaluate(`${read('ui/shared-controls.ts')}
    ${between(editor,'function confirmUnsaved','  function getActivePalette')}
    ({confirmChoice:EditorCore.confirmChoice,confirmUnsaved});`,{
      document,HTMLElement:Control,el:element,unsavedMessage:undefined,window:{i18n:{tRef:msg=>msg.key}}
    });
  const options={title:'First',message:'Message',confirmLabel:'Confirm'};
  const first=confirmChoice(options),second=confirmUnsaved({key:'unsaved'});
  const third=confirmChoice({...options,title:'Third'}),abort=new AbortController();
  const fourth=confirmChoice({...options,signal:abort.signal});
  abort.abort();
  await tick();
  assert(choice.open);
  assert(!unsaved.open);
  assert(element('wb-confirm-cancel').focused);
  choice.escape();
  assert.equal(await first,false);
  await tick();
  assert(unsaved.open);
  assert.equal(element('unsaved-msg').textContent,'unsaved');
  element('unsaved-discard').onclick();
  assert.equal(await second,'discard');
  await tick();
  assert.equal(element('wb-confirm-title').textContent,'Third');
  choice.close('confirm');
  assert.equal(await third,true);
  assert.equal(await fourth,false);
  assert(previous.focused);
});

test('主进程确认只接收主框架的匹配响应，关闭取消挂起请求并保留原生回退',async()=>{
  const frame={},sent=[],listeners=new Map();
  const owner={isDestroyed:()=>false,webContents:{mainFrame:frame,isDestroyed:()=>false,send:(...args)=>sent.push(args)}};
  const native=[];
  const functions=between(main,'let confirmationReady','let window, tray=');
  const handlers=between(main,"ipcMain.on('business-confirm-ready'","ipcMain.handle('workbench'");
  const {confirmBusiness,cancelConfirmations}=evaluate(`${functions}${handlers}({confirmBusiness,cancelConfirmations});`,{
    window:owner,t:key=>key,closeRequested:false,allowClose:false,rendererUnavailable:false,
    dialog:{showMessageBox:async(...args)=>{native.push(args);return {response:0};}},
    ipcMain:{on:(name,run)=>listeners.set(name,run)}
  });
  const options={title:'Title',message:'Question',detail:'Detail',confirmLabel:'Confirm',danger:true};
  assert.equal(await confirmBusiness(options),true);
  assert.equal(native.length,1);
  const ready=listeners.get('business-confirm-ready'),reply=listeners.get('business-confirm-result');
  ready({senderFrame:frame});
  const first=confirmBusiness(options),second=confirmBusiness(options);
  const firstId=sent[0][1].requestId,secondId=sent[1][1].requestId;
  assert(secondId>firstId);
  assert.equal(sent[0][1].message,'Question\n\nDetail');
  reply({senderFrame:{}},{requestId:firstId,confirmed:true});
  reply({senderFrame:frame},{requestId:secondId+1,confirmed:true});
  reply({senderFrame:frame},{requestId:secondId,confirmed:true});
  cancelConfirmations(owner);
  assert.equal(await first,false);
  assert.equal(await second,true);
});

test('关闭和切换检查文本、翻译草稿及写入状态，取消保留草稿',async()=>{
  const input={value:'saved'},languageDraft=new Map(),view={root:'A',version:'1'};
  let accepts=false,prompts=0,pixelChecks=0;
  const context={
    element:()=>input,current:view,packInfoState:null,textDocument:{saved:'saved'},languageDraft,
    textSaving:false,languageBusy:false,packInfoSaving:false,directorySubmitting:false,sourceImportSubmitting:false,
    genericOperationSubmitting:false,textureOperationSubmitting:false,templateSettingsSubmitting:false,hasPackInfoDraft:state=>state.dirty,
    confirmDiscardDraft:async()=>{prompts++;return accepts;},
    window:{pixelEditor:{confirmCloseAll:async()=>{pixelChecks++;return true;}}}
  };
  const confirm=evaluate(`${between(app,'let contextClosePending','function clearProjectDrafts')}confirmDocumentClose;`,context);
  input.value='draft';
  assert.equal(await confirm({key:'quit'}),false);
  assert.equal(input.value,'draft');
  input.value='saved';
  languageDraft.set('key','draft');
  assert.equal(await confirm({key:'switch'},true),false);
  assert.equal(languageDraft.get('key'),'draft');
  for(const flag of ['textSaving','languageBusy','packInfoSaving','directorySubmitting','sourceImportSubmitting','genericOperationSubmitting','textureOperationSubmitting','templateSettingsSubmitting']){
    context[flag]=true;
    assert.equal(await confirm({key:'quit'}),false);
    context[flag]=false;
  }
  assert.equal(prompts,2);
  assert.equal(pixelChecks,0);
  accepts=true;
  assert.equal(await confirm({key:'switch'},true),true);
  assert.equal(languageDraft.get('key'),'draft');
  assert.equal(pixelChecks,1);
  languageDraft.clear();
  context.packInfoState={dirty:true};
  accepts=false;
  assert.equal(await confirm({key:'switch'},true),false);
  assert(context.packInfoState.dirty);
  assert.equal(prompts,4);
  context.packInfoState=null;
  context.window.pixelEditor.confirmCloseAll=async(_message,discard,projectOnly)=>{
    assert.equal(discard,false);
    assert.equal(projectOnly,true);
    pixelChecks++;
    return false;
  };
  assert.equal(await confirm({key:'switch'},true),false);
  assert.equal(pixelChecks,2);
});

test('目录和来源写入拦截本层 Esc 与关闭按钮，嵌套确认仍可取消',()=>{
  const element=controls();
  for(const [id,dialogName,flag] of [
    ['resource-directory-cancel','directoryDialog','directorySubmitting'],
    ['resource-source-cancel','sourceImportDialog','sourceImportSubmitting']
  ]){
    const dialog=new Control(),nested=new Control(),context={element,[dialogName]:dialog,[flag]:true};
    evaluate(between(app,`element('${id}').onclick`,`\n${dialogName}.addEventListener('close'`),context);
    dialog.showModal();nested.showModal();
    element(id).onclick();
    dialog.escape();
    nested.escape();
    assert(dialog.open);
    assert(!nested.open);
    context[flag]=false;
    dialog.escape();
    assert(!dialog.open);
  }
});

test('版本弹层首先消费 Escape，模态窗屏蔽后台新建和翻译保存',()=>{
  const picker={hidden:false},trigger=new Control();
  let prevented=false,stopped=false;
  evaluate(between(app,'picker.onkeydown=','\nwindow.addEventListener'),{picker,trigger,closePicker:()=>{picker.hidden=true;}});
  picker.onkeydown({key:'Escape',preventDefault:()=>{prevented=true;},stopPropagation:()=>{stopped=true;}});
  assert(picker.hidden&&trigger.focused&&prevented&&stopped);
  const handlers=[];
  let modal=true,action=0;
  const element=controls(),attach=(_name,run)=>handlers.push(run);
  const languageEditDialog={},languageTarget=new Control(),otherTarget=new Control();
  languageTarget.closest=()=>languageEditDialog;otherTarget.closest=()=>({});
  evaluate(between(app,"document.addEventListener('keydown',event=>{\n if(event.defaultPrevented||element('mc-lang-view')",'\n});')+'\n});',{
    document:{querySelector:()=>modal?{}:null,addEventListener:attach},element,
    Element:Control,languageEditDialog,languageView:{format:'json'},languageAction:()=>{action++;}
  });
  evaluate(between(app,"window.addEventListener('keydown',e=>{\n    if(element('draw-workbench').hidden",'\n  window.pixelEditor?.setNewFileHandler'),{
    document:{querySelector:()=>modal?{}:null},window:{addEventListener:attach},element,openDialog:()=>{action++;}
  });
  for(const opened of [true,false]){
    modal=opened;
    handlers[0]({key:'s',ctrlKey:true,target:otherTarget,preventDefault:noOp});
    handlers[1]({key:'n',ctrlKey:true,preventDefault:noOp});
    assert.equal(action,opened?0:2);
  }
  modal=true;
  let languageSaveHandled=false;
  handlers[0]({key:'s',ctrlKey:true,target:languageTarget,preventDefault:()=>{languageSaveHandled=true;}});
  assert(languageSaveHandled);
  assert.equal(action,3);
});

test('包信息只应用最新预览，外部选择取消恢复原有勾选与应用按钮',async()=>{
  const initial={name:'existing'},apply={disabled:false},pending=[];
  const fields={querySelector:()=>true};
  const context={
    current:{root:'project',version:'1'},piCopyDialog:{open:true},piCopyProject:{value:'project'},
    piCopyVersion:{value:'1'},piCopyApply:apply,piCopySequence:0,piCopySession:1,piCopyReading:false,piCopyPreview:initial,
    element:()=>fields,text:noOp,
    renderPackCopyPreview:next=>{context.piCopyPreview=next;},
    request:()=>new Promise(resolve=>pending.push(resolve))
  };
  const load=evaluate(`${between(app,'function syncPackCopyApply','const piFormatKeys')}
    ${between(app,'async function loadPackCopyPreview','function refreshPackCopyVersions')}
    loadPackCopyPreview;`,context);
  const old=load('zip'),cancelled=load('folder');
  assert(apply.disabled);
  pending[0]({name:'stale'});await old;
  assert.equal(context.piCopyPreview,initial);
  assert(apply.disabled);
  pending[1](null);await cancelled;
  assert.equal(context.piCopyPreview,initial);
  assert(!apply.disabled);
  const recent=load('zip'),latest={name:'newest'};
  pending[2](latest);await recent;
  assert.equal(context.piCopyPreview,latest);
  assert(!apply.disabled);
});

test('两种单文件删除先确认草稿，取消零写入且写盘失败保留标签',async()=>{
  const key='assets/minecraft/textures/item/test.png',view={root:'project',version:'1'};
  for(const generic of [true,false]){
    const element=controls(),calls=[];
    let allow=false,fail=false;
    const pixelEditor={
      approveTextureChanges:async keys=>{
        assert.deepEqual([...keys],[key]);calls.push('guard');
        return allow?{saved:false,closeAfterWrite:async()=>{calls.push('close');}}:null;
      },
      rebindTexture:async(from,to)=>{assert.equal(from,key);assert.equal(to,null);calls.push('rebind');}
    };
    const run=evaluate(`${generic?
      between(app,'let genericOperationSubmitting','let textDocument'):
      between(app,'function lockDialogControls','async function openResourceOperation')+
      between(app,'let textureOperationSubmitting','for(const operation of Object.keys(textureActions)')}
      ${generic?'openResourceOperation':'changeTexture'};`,{
        current:view,element,field:element,text:noOp,t:value=>value,textureActions:{delete:'delete'},
        keyNamespace:()=>'',keyTextureFolder:()=>'',window:{pixelEditor},task:async work=>{try{await work();}catch{}},
        request:async()=>{calls.push('write');if(fail)throw new Error('write failed');return {nextKey:null,view};},
        showPack:noOp,reselectResourceEntries:noOp,clearResourcePreview:noOp,resetInspector:noOp,invalidateThumb:noOp,
        activeKey:'',inspectorBrowserId:undefined
      });
    element(generic?'generic-operation':'texture-operation').querySelectorAll=()=>[];
    async function remove(){
      if(generic){
        element('generic-operation').close();
        await run(view,{key,capabilities:{projectMode:true}},'delete');
        return element('generic-operation-save').onclick();
      }
      const result=run(key,'delete');
      element('texture-operation-form').onsubmit({preventDefault:noOp});
      return result;
    }
    await remove();
    assert.deepEqual(calls.splice(0),['guard']);
    allow=true;fail=true;
    await remove();
    assert.deepEqual(calls.splice(0),['guard','write']);
    fail=false;
    await remove();
    assert.deepEqual(calls,['guard','write','close','rebind']);
  }
});

test('通用和贴图窗在删除与重命名之间切换专用样式',async()=>{
  const view={root:'project',version:'1'},key='assets/minecraft/textures/item/test.png';
  const element=controls(),context={
    current:view,element,field:element,text:noOp,t:value=>value,textureActions:{delete:'delete',rename:'rename'},
    keyNamespace:()=>'',keyTextureFolder:()=>''
  };
  const [generic,texture]=evaluate(`${between(app,'let genericOperationSubmitting','let textDocument')}
    ${between(app,'let textureOperationSubmitting','for(const operation of Object.keys(textureActions)')}
    [openResourceOperation,changeTexture];`,context);
  for(const operation of ['delete','rename','delete']){
    await generic(view,{key},operation);
    const waiting=texture(key,operation);
    for(const [id,submitId] of [['generic-operation','generic-operation-save'],['texture-operation','texture-operation-confirm']]){
      const dialog=element(id),button=element(submitId),deleting=operation==='delete';
      assert.equal(dialog.dataset.variant,deleting?'choice':'form');
      assert.equal(button.classList.contains('danger'),deleting);
      assert.equal(button.classList.contains('primary'),!deleting);
      dialog.close();
    }
    await waiting;
  }
});

test('像素审批按顺序询问，后续取消保留先前批准放弃的草稿',async()=>{
  const tabs=new Map([
    ['first',{key:'first',source:'project',dirty:true,revision:1}],
    ['second',{key:'second',source:'project',dirty:true,revision:1}]
  ]);
  const choices=['discard','cancel'],closed=[];
  const approve=evaluate(`${between(editor,'  async function canCloseDocument','  function closeTab')}
    approveTextureChanges;`,{
    tabs,currentKey:'',confirmingCloseAll:false,el:()=>({open:false}),
    EditorCore:{needsDocumentSave:tab=>tab.dirty},
    confirmUnsaved:async()=>choices.shift(),saveForClose:async tab=>{tab.dirty=false;return true;},
    saveCurrentTab:noOp,closeTab:async key=>{closed.push(key);tabs.delete(key);}
  });
  assert.equal(await approve(['first','second']),null);
  assert(tabs.get('first').dirty);
  assert(tabs.get('second').dirty);
  assert.deepEqual(closed,[]);
  choices.push('discard','save');
  const approval=await approve(['first','second']);
  assert(approval.saved);
  assert(tabs.get('first').dirty);
  assert(!tabs.get('second').dirty);
  assert.deepEqual(closed,[]);
  await approval.closeAfterWrite([]);
  assert.deepEqual(closed,['first']);
  assert(tabs.has('second'));
});

test('目录和模板覆盖在保存后更新提交基线，冲突保留待丢弃标签',async()=>{
  const view={root:'project',version:'1'},key='test.png';
  const steps={groups:[],conflicts:[],decisions:{overwrite:{destinations:[key],originals:[]}}};
  for(const kind of ['directory','template']){
    for(const outcome of ['success','conflict','new-conflict']){
      const element=controls(),dialog=new Control(),calls=[];
      const original={id:'old',...steps},refreshed={id:'new',...steps,conflicts:outcome==='new-conflict'?[{}]:[]};
      const newKey=outcome==='new-conflict'?'other.png':key;
      const context={
        element,field:()=>({value:key}),text:noOp,t:value=>value,sourceContext:()=>view,current:view,
        window:{pixelEditor:{approveTextureChanges:async keys=>{
          assert.deepEqual([...keys],[key]);calls.push('approve');
          return {saved:true,closeAfterWrite:async()=>{calls.push('close');}};
        },rebindTextures:async()=>{calls.push('rebind');}}},
        directoryDraft:{view,operation:'delete',plan:original},directoryName:{value:''},directoryMode:{value:'blank'},
        directorySubmitting:false,directoryDialog:dialog,releaseDirectoryDraft:noOp,resetDirectoryPreview:noOp,
        showDirectoryPlan:plan=>{assert.equal(plan.id,'new');calls.push('review');},
        reselectResourceEntriesBatch:noOp,invalidateThumb:noOp,showPack:noOp,
        pendingResourceImport:{view,source:{},key,conflict:{revision:'old'}},sourceImportSubmitting:false,sourceImportDialog:dialog,
        ResourceBrowser:{kindFor:()=>'texture'},renderImportConflict:()=>{calls.push('review');},
        request:async(action,...args)=>{
          if(action==='resource:planDirectory'){calls.push('refresh');return refreshed;}
          if(action==='resource:importStatus'){
            const saved=calls.includes('approve');
            calls.push(saved?'refresh':'status');
            return {key:saved?newKey:key,exists:true,revision:saved?'new':'old'};
          }
          calls.push('write');
          if(kind==='directory')assert.equal(args[1],'new');
          else assert.equal(args[4].expectedRevision,'new');
          if(outcome==='conflict')throw new Error('revision conflict');
          return {view,changes:[],skipped:[],added:[]};
        }
      };
      dialog.querySelectorAll=()=>[];
      dialog.showModal();
      const start=kind==='directory'?'async function processDirectoryPlan':'async function submitResourceImport';
      const end=kind==='directory'?"element('resource-directory-cancel').onclick":"element('resource-source-cancel').onclick";
      const run=evaluate(`${between(app,'function lockDialogControls','async function openResourceOperation')}
        ${between(app,start,end)}${kind==='directory'?'processDirectoryPlan':'submitResourceImport'};`,context);
      await run('overwrite');
      const prefix=kind==='directory'?[]:['status'];
      const expected=outcome==='new-conflict'?['review']:outcome==='conflict'?['write']:
        kind==='directory'?['write','close','rebind']:['write','close'];
      assert.deepEqual(calls,[...prefix,'approve','refresh',...expected]);
      assert.equal(dialog.open,outcome!=='success');
    }
  }
});

test('通用操作提交时锁定窗体，迟到回包不清理新项目同名标签',async()=>{
  const element=controls(),view={root:'project',version:'1'},key='test.png',calls=[];
  const dialog=element('generic-operation'),cancel=element('generic-operation-cancel'),submit=element('generic-operation-save');
  dialog.querySelectorAll=()=>[cancel,submit];
  let resolveWrite;
  const context={
    element,field:element,current:view,t:value=>value,text:noOp,textureActions:{delete:'delete'},
    window:{pixelEditor:{
      approveTextureChanges:async()=>({saved:false,closeAfterWrite:async()=>calls.push('close')}),
      rebindTexture:async()=>calls.push('rebind')
    }},
    request:()=>new Promise(resolve=>{resolveWrite=resolve;}),
  };
  const run=evaluate(`${between(app,'let genericOperationSubmitting','let textDocument')}
    ${between(app,'const genericOperationDialog',"genericOperationDialog.addEventListener('close'")}
    openResourceOperation;`,context);
  await run(view,{key,kind:'texture'},'delete');
  const writing=submit.onclick();
  await tick();
  assert(cancel.disabled&&submit.disabled);
  cancel.onclick();dialog.escape();
  assert(dialog.open);
  context.current={root:'other',version:'1'};
  resolveWrite(view);
  await writing;
  assert.deepEqual(calls,[]);
  assert(!cancel.disabled&&!submit.disabled);
});

test('复制包信息项目列表独立填充，外部取消或成功均保留正确预览来源',async()=>{
  for(const external of [null,{name:'external'}]){
    for(const listFirst of [true,false]){
      const element=controls(),dialog=new Control(),apply=new Control(),pending=new Map();
      const select=()=>({value:'',replaceChildren(...options){this.value=options[0]?.value??'';}});
      const project=select(),version=select(),view={root:'project',version:'1'};
      const context={
        element,current:view,packInfoRoot:view.root,packInfoState:{version:view.version},piCopyDialog:dialog,
        piCopySources:[],piCopyProject:project,piCopyVersion:version,piCopyApply:apply,
        piCopySequence:0,piCopySession:0,piCopyReading:false,piCopyPreview:null,
        window:{uiDropdown:{sync:noOp}},text:noOp,t:value=>value,Option:class{constructor(label,value){this.value=value;}},
        renderPackCopyPreview:source=>{context.piCopyPreview=source;},
        request:action=>new Promise(resolve=>pending.set(action,resolve))
      };
      element('pi-copy-fields').querySelector=()=>true;
      evaluate(`${between(app,'function syncPackCopyApply','const piFormatKeys')}
        ${between(app,'async function loadPackCopyPreview','piCopyApply.onclick=')}`,context);
      const opening=element('pi-copy-btn').onclick();
      element('pi-copy-folder').onclick();
      const resolveList=()=>pending.get('pack:listInfoSources')([{root:view.root,name:'Project',versions:[view.version]}]);
      const resolveExternal=()=>pending.get('pack:pickInfoSource')(external);
      if(listFirst){resolveList();await opening;resolveExternal();}
      else{resolveExternal();await tick();resolveList();await opening;}
      await tick();
      if(external)assert(!pending.has('pack:previewInfoSource'));
      else pending.get('pack:previewInfoSource')({name:'project'});
      await tick();
      assert.equal(project.value,view.root);
      assert.equal(version.value,view.version);
      assert.equal(context.piCopyPreview.name,external?'external':'project');
      assert(!apply.disabled);
    }
  }
});

test('模板设置保存时阻止关闭，迟到的结果及错误归属原草稿',async()=>{
  for(const settle of ['success','error']){
    const element=controls(),templateDialog=new Control(),view={root:'project',version:'1'},calls=[];
    const buttons=[element('template-settings-close'),element('template-settings-cancel'),element('template-settings-save')];
    templateDialog.querySelectorAll=()=>buttons;
    const draft={view,tab:{state:{mode:'missing',sourceIds:[]}},order:['official'],selected:new Set(['official'])};
    let finish;
    const context={
      element,field:()=>({value:'full'}),templateDialog,templateDraft:draft,current:view,templateSettingsSubmitting:false,
      resourceTabFromDock:tab=>({...tab.state}),resourceDock:{tabs:()=>[draft.tab],updateTab:()=>calls.push('tab')},
      queueResourceTabs:()=>new Promise((resolve,reject)=>{finish=settle==='success'?resolve:()=>reject(new Error('write failed'));}),
      refreshConfiguredTemplates:()=>calls.push('refresh'),renderTemplateSettings:()=>calls.push('render'),text:()=>calls.push('status')
    };
    evaluate(`${between(app,'function lockDialogControls','async function openResourceOperation')}
      ${between(app,"templateDialog.addEventListener('close'",'function render(){')}`,context);
    templateDialog.showModal();
    const saving=buttons[2].onclick();
    assert(buttons.every(button=>button.disabled));
    templateDialog.escape();
    assert(templateDialog.open);
    context.templateDraft={...draft};
    finish();
    await saving;
    assert(templateDialog.open);
    assert.deepEqual(calls,[]);
    assert(buttons.every(button=>!button.disabled));
  }
});

test('单文件改名、移动和复制不覆盖仅在像素编辑器中的目标草稿',async()=>{
  const view={root:'project',version:'1'},from='assets/test/textures/item/a.png';
  for(const [entry,operation,to] of [
    ['generic','rename','assets/test/textures/item/b.png'],
    ['generic','move','assets/test/textures/block/a.png'],
    ['generic','duplicate','assets/test/textures/item/b.png'],
    ['texture','rename','assets/test/textures/item/b.png'],
    ['texture','move','assets/test/textures/block/a.png'],
  ]){
    const element=controls(),errors=[],checked=[];
    const guard=evaluate(`${between(editor,'  function textureTargetOccupant','  async function rebindTextures')}
      textureTargetOccupant;`,{tabs:new Map([[from,{key:from}],[to,{key:to,dirty:true}]])});
    const context={
      current:view,element,field:element,text:(id,value)=>{if(id==='generic-operation-status'&&value)errors.push(value);},t:key=>key,
      textureActions:{rename:'rename',move:'move',duplicate:'duplicate'},keyNamespace:()=>'test',keyTextureFolder:()=>'item',
      window:{pixelEditor:{textureTargetOccupant:(source,target)=>{checked.push([source,target]);return guard(source,target);}}},
      task:async work=>{try{await work();}catch(error){errors.push(String(error));}},
      request:()=>{throw new Error('Unexpected write');}
    };
    const [generic,texture]=evaluate(`${between(app,'let genericOperationSubmitting','let textDocument')}
      ${between(app,'let textureOperationSubmitting','for(const operation of Object.keys(textureActions)')}
      [openResourceOperation,changeTexture];`,context);
    for(const id of ['generic-operation','texture-operation'])element(id).querySelectorAll=()=>[];
    if(entry==='generic'){
      await generic(view,{key:from},operation);
      element('generic-target').value=`  ${to}  `;
      await element('generic-operation-save').onclick();
    }else{
      const editing=texture(from,operation);
      if(operation==='rename')element('texture-operation-name').value=' b ';
      else element('texture-operation-directory').value=' block ';
      element('texture-operation-form').onsubmit({preventDefault:noOp});
      await editing;
    }
    assert.deepEqual(checked,[[from,to]]);
    assert.equal(errors.length,1);
    assert.match(errors[0],/openTextureTarget/);
  }
});

test('导入文件重新选择取消后清除旧预览并允许原窗继续预览',async()=>{
  const element=controls(),view={root:'project',version:'1'},key='assets/test/textures/item/icon.png';
  const dialog=new Control(),actions=[],released=[],status=[];
  const preview=element('resource-directory-preview'),previewButton=element('resource-directory-plan');
  const skip=element('resource-directory-skip'),overwrite=element('resource-directory-overwrite');
  preview.replaceChildren=()=>{preview.cleared=true;};
  previewButton.hidden=true;skip.hidden=false;overwrite.hidden=false;
  const plan={id:'old',groups:[{key,steps:[{from:null,to:key}]}],decisions:{overwrite:{groups:[key],destinations:[key],originals:[]}}};
  const directoryDraft={view,operation:'addFile',plan};
  const context={
    element,current:view,directoryDraft,directorySubmitting:false,directoryDialog:dialog,
    directoryName:{value:'icon.png'},directoryMode:{value:'import'},sourceContext:()=>view,
    window:{pixelEditor:{
      textureTargetOccupant:()=>key,
      approveTextureChanges:async()=>({saved:true,closeAfterWrite:async()=>assert.fail('dismissed operation closed a tab')})
    }},
    releaseDirectoryDraft:(_view,id)=>released.push(id),t:key=>key,text:(_id,value)=>status.push(value),
    request:async action=>{actions.push(action);return null;}
  };
  dialog.querySelectorAll=()=>[previewButton,skip,overwrite];
  dialog.showModal();
  const run=evaluate(`${between(app,'function checkTextureTarget','async function openResourceOperation')}
    ${between(app,'function resetDirectoryPreview','async function selectDirectoryImages')}
    ${between(app,'async function processDirectoryPlan',"element('resource-directory-cancel').onclick")}
    processDirectoryPlan;`,context);
  await run('overwrite');
  assert.deepEqual(actions,['resource:planDirectory']);
  assert.deepEqual(released,['old']);
  assert.equal(directoryDraft.plan,undefined);
  assert(dialog.open&&preview.hidden&&preview.cleared&&skip.hidden&&overwrite.hidden);
  assert(!previewButton.hidden&&!previewButton.disabled);
  assert.equal(status.at(-1),'resource.directoryImportRetry');
  await run();
  assert.deepEqual(actions,['resource:planDirectory','resource:planDirectory']);
});

test('贴图检查器复制副本跳过未落盘项目草稿路径',async testContext=>{
  const core=require('../project.cjs'),{encodePng}=require('../tools/codec.cjs');
  const root=await fs.mkdtemp(join(tmpdir(),'rpm-copy-reserved-')),version='1.21.4';
  testContext.after(()=>fs.rm(root,{recursive:true,force:true}));
  await core.create({root,version,name:'Copy test'});
  const source='assets/test/textures/item/a.png',reserved='assets/test/textures/item/a_copy.png';
  const nextKey='assets/test/textures/item/a_copy_2.png',view=await core.inspect(root);
  const pixels=encodePng(1,1,Uint8Array.of(255,0,0,255));
  await core.saveTexture(root,source,pixels,version);
  const draft={source:'project',dirty:true,pixels:Uint8Array.of(0,0,255,255)};
  const tabs=new Map([[reserved,draft]]);
  const duplicate=evaluate(`({${between(main,'  async duplicateTexture(','  async deleteTexture(')}}).duplicateTexture;`,{
    core,withTextureIdentity:(askedRoot,askedVersion,work)=>{
      assert.equal(askedRoot,root);
      assert.equal(askedVersion,version);
      return work(root);
    }
  });
  let result;
  const context={
    current:view,element:controls(),activeKey:'',sourceContext:()=>({root,version}),t:key=>key,text:noOp,
    window:{pixelEditor:{
      openProjectTexturePaths:()=>[...tabs.keys()],
      rebindTexture:()=>assert.fail('copy attempted to rebind an open tab')
    }},
    task:work=>work(),invalidateThumb:noOp,reselectResourceEntries:noOp,showPack:noOp,
    request:async(action,...args)=>{
      assert.equal(action,'duplicateTexture');
      assert(textureWriteLocked());
      result=await duplicate(...args);
      return result;
    }
  };
  const [copy,textureWriteLocked]=evaluate(`${between(app,'let textureOperationSubmitting','for(const operation of Object.keys(textureActions)')}
    [changeTexture,()=>textureOperationSubmitting];`,context);
  await copy(source,'duplicate');
  assert.equal(result.nextKey,nextKey);
  assert.deepEqual(await core.readTexture(root,nextKey),pixels);
  assert(await fs.stat(join(root,'versions',version,source)));
  await assert.rejects(fs.access(join(root,'versions',version,reserved)),{code:'ENOENT'});
  assert.equal(tabs.get(reserved),draft);
  assert(draft.dirty);
  assert(!textureWriteLocked());
});
