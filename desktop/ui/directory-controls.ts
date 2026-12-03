namespace DirectoryControls {
  export type Directory={path:string;name:string;count:number;children:Directory[]};
  type TreeOptions={
    selected:string;expanded:Set<string>;choose:(path:string)=>void;
    toggleLabel:(open:boolean)=>string;changed?:()=>void;
    menu?:(event:MouseEvent,folder:string)=>void;
  };

  export function index<Entry>(entries:Entry[],folderOf:(entry:Entry)=>string,weight:(entry:Entry)=>number=()=>1){
    const root:Directory={path:'',name:'',count:0,children:[]};
    const byPath=new Map([['',root]]);
    for(const entry of entries){
      const count=weight(entry);
      let parent=root;
      parent.count+=count;
      for(const name of folderOf(entry).split('/').filter(Boolean)){
        const path=parent.path?`${parent.path}/${name}`:name;
        let child=byPath.get(path);
        if(!child){
          child={path,name,count:0,children:[]};
          byPath.set(path,child);parent.children.push(child);
        }
        child.count+=count;
        parent=child;
      }
    }
    for(const node of byPath.values())node.children.sort((left,right)=>left.name.localeCompare(right.name));
    return {root,byPath};
  }

  export function expandPath(path:string,expanded:Set<string>){
    let prefix='';
    for(const name of path.split('/').filter(Boolean)){
      prefix=prefix?`${prefix}/${name}`:name;
      expanded.add(prefix);
    }
  }

  export function item(path:string,name:string,count:number,selected:string,choose:(path:string)=>void){
    const button=document.createElement('button');
    button.type='button';button.className='tree-item-btn';button.dataset.directory=path;
    button.title=path||name;button.setAttribute('aria-pressed',String(path===selected));
    const label=document.createElement('span');label.className='tree-label';label.textContent=name;
    const badge=document.createElement('small');badge.className='tree-cnt';badge.textContent=String(count);
    button.append(label,badge);button.onclick=()=>choose(path);
    return button;
  }

  export function tree(directories:Directory[],options:TreeOptions){
    const fragment=document.createDocumentFragment();
    for(const directory of directories){
      const node=document.createElement('div');node.className='tree-node';
      const row=document.createElement('div');row.className='tree-row';
      node.append(row);
      if(directory.children.length){
        const toggle=document.createElement('button');toggle.type='button';toggle.className='tree-toggle';
        const children=document.createElement('div');children.className='tree-children';
        const display=(open:boolean)=>{
          toggle.textContent=open?'▾':'▸';toggle.setAttribute('aria-expanded',String(open));
          toggle.setAttribute('aria-label',`${options.toggleLabel(open)} ${directory.name}`);
          children.hidden=!open;
          if(open&&!children.childElementCount)children.append(tree(directory.children,options));
        };
        display(options.expanded.has(directory.path));
        toggle.onclick=()=>{
          const open=!options.expanded.has(directory.path);
          if(open)options.expanded.add(directory.path);else options.expanded.delete(directory.path);
          display(open);options.changed?.();
        };
        row.append(toggle);node.append(children);
      }else{
        const spacer=document.createElement('span');spacer.className='tree-toggle leaf';spacer.ariaHidden='true';row.append(spacer);
      }
      const directoryButton=item(directory.path,directory.name,directory.count,options.selected,options.choose);
      if(options.menu)directoryButton.oncontextmenu=event=>{event.preventDefault();options.menu?.(event,directory.path);};
      row.append(directoryButton);
      fragment.append(node);
    }
    return fragment;
  }

  export function folderCard(path:string,name:string,svg:string,choose:(path:string)=>void,count?:number){
    const card=document.createElement('button');card.type='button';card.className='resource-folder-card';
    card.dataset.folderTarget=path;card.title=path||name;card.onclick=()=>choose(path);
    const icon=document.createElement('span');icon.className='folder-ico';icon.ariaHidden='true';icon.innerHTML=svg;
    const label=document.createElement('strong');label.textContent=name;card.append(icon,label);
    if(count!==undefined){const badge=document.createElement('small');badge.textContent=String(count);card.append(badge);}
    return card;
  }
}
