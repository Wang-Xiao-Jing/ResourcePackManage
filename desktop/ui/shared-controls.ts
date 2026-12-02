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
  document.addEventListener('DOMContentLoaded',()=>init(document),{once:true});
}
