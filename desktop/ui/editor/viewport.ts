namespace EditorCore {
  export function zoomAnchorOffset(anchor:Point,before:{left:number;top:number;width:number;height:number},after:{left:number;top:number;width:number;height:number}):Point{
    return {x:anchor.x-after.left-(anchor.x-before.left)*after.width/Math.max(1,before.width),
      y:anchor.y-after.top-(anchor.y-before.top)*after.height/Math.max(1,before.height)};
  }
  export class Viewport {
    readonly root:HTMLElement;
    readonly events=new AbortController();
    readonly elements=new Map<string,HTMLElement>();
    readonly stage:HTMLElement;
    readonly canvas:HTMLCanvasElement;
    readonly reference:HTMLCanvasElement;
    readonly plane:HTMLElement;
    readonly referencePlane:HTMLElement;
    readonly wrap:HTMLElement;
    readonly composite=document.createElement('canvas');
    compositionKey:unknown[]=[];
    readonly observer:ResizeObserver;
    zoom=16;
    panX=0;
    panY=0;
    frameRequest=0;
    wheelSteps=0;
    wheelAnchor?:Point&{reference?:boolean};
    hover:Point|null=null;
    inkPreview?:{key:unknown[];candidate:InkCandidate;composed?:ReturnType<typeof composeInkCandidate>;outline?:Selection};
    gradientPreview?:{base:unknown[];regions:string;workspace:GradientWorkspace};
    readonly inkSurface=document.createElement('canvas');
    readonly cursor=document.createElement('span');
    cursorPoint?:Point;
    cursorFrame=0;
    cursorIcon='';
    cursorReference=false;
    inkInside=false;
    pickPointer?:number;
    antsTimer=0;
    antsPhase=0;
    panStart:{pointer:number;x:number;y:number;ox:number;oy:number}|null=null;
    pointer?:{target:HTMLElement;id:number};

    constructor(readonly id:string,redraw:()=>void){
      const template=document.getElementById('editor-viewport') as HTMLTemplateElement;
      this.root=template.content.firstElementChild!.cloneNode(true) as HTMLElement;
      this.root.dataset.editorViewport=id;
      for(const node of Array.from(this.root.querySelectorAll<HTMLElement>('[id]'))){
        this.elements.set(node.id,node);
        node.dataset.viewportControl=node.id;
        node.id=`${id}-${node.id}`;
      }
      for(const radio of Array.from(this.root.querySelectorAll<HTMLInputElement>('input[type=radio][name]')))radio.name=`${id}-${radio.name}`;
      this.stage=this.element('wb-stage');
      this.canvas=this.element('ed-canvas');
      this.reference=this.element('ed-ref-canvas');
      this.plane=this.element('ed-canvas-plane');
      this.referencePlane=this.element('ed-ref-plane');
      this.wrap=this.element('wb-canvas-wrap');
      this.cursor.className='ed-viewport-cursor';
      this.cursor.setAttribute('aria-hidden','true');
      this.cursor.hidden=true;this.stage.append(this.cursor);
      this.observer=new ResizeObserver(redraw);
      this.observer.observe(this.stage);
      window.i18n.apply(this.root);
      window.uiDropdown.enhanceAll(this.root);
      SharedControls.init(this.root);
    }

    element<T extends HTMLElement=HTMLElement>(id:string){return this.elements.get(id) as T;}

    setActive(active:boolean){
      this.root.dataset.viewportActive=String(active);
      for(const [id,node] of this.elements)node.id=active?id:`${this.id}-${id}`;
    }

    moveCursor(point:Point,icon:string){
      this.cursorPoint=point;
      if(this.cursorIcon!==icon){this.cursorIcon=icon;this.cursor.innerHTML=window.i18n.icon(icon);}
      if(this.cursorFrame)return;
      this.cursorFrame=requestAnimationFrame(()=>{
        this.cursorFrame=0;
        if(!this.cursorPoint)return;
        const {x,y}=this.cursorPoint;
        this.cursor.style.transform=`translate3d(${x+14}px,${y+14}px,0)`;
        this.cursor.hidden=!this.cursorIcon;
      });
    }

    hideCursor(){
      cancelAnimationFrame(this.cursorFrame);this.cursorFrame=0;
      this.cursorPoint=undefined;this.cursor.hidden=true;
    }

    releasePointers(){
      this.hover=null;
      this.inkInside=false;this.pickPointer=undefined;this.hideCursor();
      this.inkPreview=undefined;
      this.gradientPreview=undefined;
      if(this.pointer?.target.hasPointerCapture(this.pointer.id))this.pointer.target.releasePointerCapture(this.pointer.id);
      this.pointer=undefined;
      if(this.panStart&&this.stage.hasPointerCapture(this.panStart.pointer))this.stage.releasePointerCapture(this.panStart.pointer);
      this.panStart=null;
      this.stage.classList.remove('panning','space-pan');
      this.wheelSteps=0;
    }

    dispose(){
      this.releasePointers();
      this.events.abort();
      this.observer.disconnect();
      cancelAnimationFrame(this.frameRequest);
      clearTimeout(this.antsTimer);
      for(const select of Array.from(this.root.querySelectorAll('select')))window.uiDropdown.dispose(select);
      this.root.remove();
    }
  }
}
