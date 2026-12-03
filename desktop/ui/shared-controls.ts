namespace SharedControls {
  export function syncRange(input:HTMLInputElement){
    const min=Number(input.min||0),max=Number(input.max||100);
    const progress=max>min?(input.valueAsNumber-min)/(max-min)*100:0;
    input.style.setProperty('--range-progress',`${progress}%`);
  }
  export function init(root:ParentNode){
    for(const input of Array.from(root.querySelectorAll<HTMLInputElement>('input[type=range]')))syncRange(input);
  }
  document.addEventListener('input',event=>{
    const input=event.target;
    if(input instanceof HTMLInputElement&&input.type==='range')syncRange(input);
  });
  document.addEventListener('click',event=>{
    if(!(event.target instanceof Element))return;
    const button=event.target.closest<HTMLButtonElement>('button[data-dialog-cancel]');
    if(button?.dataset.dialogCancel)document.getElementById(button.dataset.dialogCancel)?.click();
  });
  document.addEventListener('DOMContentLoaded',()=>init(document),{once:true});
}

namespace EditorCore {
  let dialogConfirmationQueue=Promise.resolve();

  export function queueDialogConfirmation<Result>(show:()=>Promise<Result>):Promise<Result>{
    const result=dialogConfirmationQueue.then(show);
    dialogConfirmationQueue=result.then(()=>{},()=>{});
    return result;
  }

  export function confirmChoice(options:{title:string;message:string;confirmLabel:string;danger?:boolean;signal?:AbortSignal}):Promise<boolean>{
    return queueDialogConfirmation(async()=>{
      const dialog=document.querySelector<HTMLDialogElement>('#wb-confirm-dialog'),signal=options.signal;
      if(!dialog||dialog.open||signal?.aborted)return false;
      const previous=document.activeElement;
      const confirm=dialog.querySelector<HTMLButtonElement>('#wb-confirm-accept')!;
      const cancel=dialog.querySelector<HTMLButtonElement>('#wb-confirm-cancel')!;
      dialog.querySelector('#wb-confirm-title')!.textContent=options.title;
      dialog.querySelector('#wb-confirm-message')!.textContent=options.message;
      confirm.textContent=options.confirmLabel;
      confirm.classList.toggle('danger',!!options.danger);
      confirm.classList.toggle('primary',!options.danger);
      dialog.returnValue='cancel';
      const abort=()=>{if(dialog.open)dialog.close('cancel');};
      try{
        dialog.showModal();
        cancel.focus();
        signal?.addEventListener('abort',abort,{once:true});
        await new Promise<void>(resolve=>dialog.addEventListener('close',()=>resolve(),{once:true}));
        return !signal?.aborted&&dialog.returnValue==='confirm';
      }finally{
        signal?.removeEventListener('abort',abort);
        if(previous instanceof HTMLElement&&previous.isConnected)previous.focus({preventScroll:true});
      }
    });
  }
}
