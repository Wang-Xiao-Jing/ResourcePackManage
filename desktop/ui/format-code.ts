namespace FormatCodePage {
  export function mount(root:HTMLElement){
    const find=<T extends HTMLElement>(id:string)=>root.querySelector<T>(`#${id}`)!;
    const input=find<HTMLTextAreaElement>('format-input'),output=find('format-preview');
    const scene=find<HTMLSelectElement>('format-scene'),background=find<HTMLSelectElement>('format-background');
    const update=()=>{
      output.dataset.scene=scene.value;
      output.dataset.background=background.value;
      window.mcFormat.renderFormatted(output,input.value,{defaultColor:background.value==='light'?'#333333':'#FFFFFF'});
    };
    const toolbar=find('format-toolbar');
    const installToolbar=()=>toolbar.replaceChildren(window.mcFormat.createFormatToolbar(()=>input,{
      allowHex:true,onHexInsert:color=>window.mcFormat.insertIntoField(input,window.mcFormat.encodeHexColor(color)),
    }));
    installToolbar();
    input.oninput=scene.onchange=background.onchange=update;
    find('format-gradient').onclick=()=>{
      const selected=input.value.slice(input.selectionStart,input.selectionEnd);
      if(selected)window.mcFormat.insertIntoField(input,window.mcFormat.formatGradient(selected,find<HTMLInputElement>('format-start').value,find<HTMLInputElement>('format-end').value));
    };
    const plain=()=>window.mcFormat.stripFormatting(input.value,false);
    const copy=async(value:string)=>{
      const response=await window.studio.copy(value);
      find('format-status').textContent=response.ok?window.i18n.t('formatCode.copied'):response.error??'';
    };
    find('format-copy').onclick=()=>void copy(input.value);
    find('format-copy-plain').onclick=()=>void copy(plain());
    find('format-strip').onclick=()=>{input.value=plain();update();};
    find('format-clear').onclick=()=>{input.value='';update();input.focus();};
    window.addEventListener('localechange',installToolbar);
    update();
  }
}
