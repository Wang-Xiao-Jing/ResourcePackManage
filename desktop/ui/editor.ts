type TextureChangeApproval={
  saved:boolean;
  closeAfterWrite:(keys:string[])=>Promise<void>;
};
interface PixelEditorApi{
  approveTextureChanges:(keys:string[])=>Promise<TextureChangeApproval|null>;
  textureTargetOccupant:(from:string|null,to:string)=>string|undefined;
  openProjectTexturePaths:()=>string[];
  rebindTexture:(oldKey:string,nextKey:string|null)=>Promise<void>;
  rebindTextures:(changes:Array<{from:string;to:string|null}>)=>Promise<void>;
  showResourcesIfEmpty:(hasProject:boolean)=>void;
  openLocal:(file:LocalTexture)=>Promise<boolean>;
  hasStandalone:()=>boolean;
  open:(options:PixelEditorOptions)=>Promise<boolean>;
  close:()=>Promise<boolean>;
  isOpen:()=>boolean;
  activeKey:()=>string;
  resetTabs:()=>void;
  hasDirty:()=>boolean;
  confirmCloseAll:(msg:MessageRef,discard?:boolean,projectOnly?:boolean)=>Promise<boolean>;
  setPageActive:(active:boolean)=>void;
  setPalettes:(list:PaletteDef[],onOpenDir?:()=>void)=>void;
  setNewFileHandler:(fn:()=>void)=>void;
  getBgColor:()=>string;
}
interface Window{pixelEditor?:PixelEditorApi;}
type LocalTexture={filePath:string;identity:string;srcUrl?:string;doc?:unknown;warnings?:string[]};
(()=>{
  type Tool=EditorCore.Tool;
  type MirrorMode=EditorCore.MirrorMode;
  type MirrorScope=EditorCore.MirrorScope;
  type TileMode=EditorCore.TileMode;
  type Rect=EditorCore.Rect;
  type Layer=EditorCore.Layer;
  type Doc=EditorCore.TimelineDoc;
  type LayerDef=EditorCore.LayerDef;
  type LocalizedPalette=PaletteDef&{nameKey?:string};
  const paletteName=(palette:LocalizedPalette)=>palette.nameKey?t(palette.nameKey):palette.name;
  type TabState=Omit<EditorCore.TabState,'frames'|'layers'|'undoStack'|'redoStack'|'activeLayerId'|'nextLayerId'|'zoom'> & {
    doc:Doc;activeLayerId:string;history:EditorCore.Timeline.History;
    viewport:EditorCore.Viewport;referenceSelection:EditorCore.Selection;showGrid:boolean;
    mirrorFlags:{x:boolean;y:boolean;d1:boolean;d2:boolean};tileFlags:{x:boolean;y:boolean};
    atlas:{on:boolean;width:number;height:number};
    palette?:AsePalette[];documentDirty:boolean;revision:number;
    source:EditorCore.DocumentSource;displayName?:string;localPath?:string;localIdentity?:string;
    mode:'raw'|'project';project?:PixelEditorOptions['project'];exportSettings?:TextureProjectSnapshot['exportSettings'];pendingExport?:string;busy?:boolean;
  };
  type AsePalette={rgba:number[];name?:string};
  type AseDoc={width:number;height:number;palette?:AsePalette[];
    layers:{name:string;type:number;childLevel:number;blendMode:number;opacity:number;visible:boolean;locked:boolean;reference:boolean}[];
    frames:{durationMs:number;cels:{layerIndex:number;bufferId:string|number;width:number;height:number;pixels:Uint8Array;x:number;y:number;opacity:number}[]}[];
    tags:{name:string;from:number;to:number;direction:number;color?:number[]}[]};
  const timeline=EditorCore.Timeline;
  const blends:Partial<Record<number,EditorCore.BlendMode>>={0:'normal',1:'multiply',2:'screen',3:'overlay',4:'darken',5:'lighten',9:'soft-light',10:'difference'};
  const directions:EditorCore.AnimTag['direction'][]=['forward','reverse','pingpong'];
  const PALETTE=['#18181b','#52525b','#a1a1aa','#f4f4f5','#ef4444','#f97316','#eab308','#22c55e','#14b8a6','#06b6d4','#3b82f6','#6366f1','#a855f7','#ec4899','#92400e','#2f5d73'];
  const {MIN_ZOOM,MAX_ZOOM,clampZoom,formatZoom,parseZoomInput,rgbToHsv,hsvToRgb,contrastInk,rgbToHsl,hslToRgb,rybHueToRgbHue,rgbHueToRybHue,hexToRgb,rgbToHex,compositeFrameToCanvas,computeColorMerge}=EditorCore;
  const ZOOM_STEPS=[0.25,0.33,0.5,0.67,0.75,1,1.25,1.5,2,3,4,6,8,10,12,16,20,24,32,40,48,64];
  let palettes:LocalizedPalette[]=[{id:'default',name:'Default palette',nameKey:'editor.palette.default',colors:PALETTE}];
  let activePaletteId='default';
  let openPalettesDirHandler:(()=>void)|null=null;
  let newFileHandler:(()=>void)|null=null;
  let bgColor='#000000',colorAlpha=255,palLocked=true,fgIdx=-1,bgIdx=0;
  let hsv={h:200,s:0.59,v:0.45};
  let hueRendered=false;
  let pickerMode:'tint'|'spectrum'|'rgbwheel'|'rybwheel'|'normal'='tint';
  let palSwatchSize:'s'|'m'|'l'='m';
  let colorPopMode:'rgb'|'hsv'|'hsl'|'gray'|'mask'='rgb';
  let colorPopTarget:'fg'|'bg'='fg';
  let viewport:EditorCore.Viewport|undefined;
  const el=<T extends HTMLElement=HTMLElement>(id:string)=>(viewport?.element<T>(id)??document.getElementById(id)) as T;
  const workbench=()=>el('draw-workbench');
  const histCanvas=()=>el<HTMLCanvasElement>('ed-hist');

  const tabs=new Map<string,TabState>();
  const dockDocuments=new Map<string,TabState>();
  const canvasPlaceholder:WorkbenchDock.Tab={id:'canvas',kind:'canvas'};
  let documentSequence=0,openEpoch=0;
  let width=16,height=16;
  let doc:Doc={width,height,layers:[],frames:[],buffers:[],cels:[],tags:[]};
  let activeFrame=0,frameTime=4,onionSkin=false,animTimer=0,previewFrame='',tagId='';
  let statusNote:string|(()=>string)='';
  let activeLayerId='',serial=0;
  const uid=(prefix:string)=>`${prefix}-${++serial}`;
  const frameId=()=>doc.frames[activeFrame]?.id??'';
  const activeDef=()=>doc.layers.find(layer=>layer.id===activeLayerId);
  const activeCel=()=>timeline.getCel(doc,activeLayerId,frameId());
  const getBuffer=(id:string)=>doc.buffers.find(buffer=>buffer.id===id);
  let previewPixels:Uint8ClampedArray<ArrayBuffer>|null=null;
  let filterPixels:Uint8ClampedArray<ArrayBuffer>|null=null;
  let filterBounds:Rect|null=null;
  let pending:({kind:'structure';before:Doc}|{kind:'pixels';bufferId:string;before:Uint8ClampedArray}|
    {kind:'newCel';target:EditorCore.CellIdentity})&{selectionBefore:EditorCore.Selection;cell?:EditorCore.CellIdentity}|null=null;
  let tool:Tool='pencil',color='#2f5d73',showGrid=true,compareMode:'off'|'side'|'overlay'='off',overlayAlpha=0.45;
  const mirrorFlags={x:false,y:false,d1:false,d2:false};
  let mirrorAxisX=8,mirrorAxisY=8,mirrorScope:MirrorScope='canvas';
  let mirrorBounds:Rect={x:0,y:0,w:16,h:16};
  let draggingMirror:'x'|'y'|'xy'|null=null;
  const tileFlags={x:false,y:false};
  let atlasOn=false,atlasW=16,atlasH=16;
  let selection:EditorCore.Selection=null,refImage:HTMLImageElement|null=null;
  let selectionMode:EditorCore.SelectionMode='replace';
  let selectionPreview:EditorCore.Selection|undefined;
  let floating:EditorCore.FloatingSelection|null=null;
  let anchor:{point:EditorCore.Point;key:string;frame:number;layer:string}|null=null;
  let gesture:{start:EditorCore.Point;points:EditorCore.Point[];before:EditorCore.Selection;mode:EditorCore.SelectionMode;seed:number;fixedEnd?:EditorCore.Point;firstControl?:EditorCore.Point;placingSecondControl?:boolean}|null=null;
  let moveOrigin:EditorCore.Point|null=null;
  let customBrush:readonly EditorCore.Point[]=[];
  const option=(id:string)=>el<HTMLInputElement>(id);
  let referenceSelection:EditorCore.Selection=null;
  let referenceGesture:{points:EditorCore.Point[];tool:Tool;mode:EditorCore.SelectionMode;candidate:EditorCore.Selection;end?:EditorCore.Point}|null=null;
  let referenceClipboard=false;
  const overlayReference=()=>Boolean(refImage&&compareMode==='overlay'&&option('ed-compare-target').value==='reference');
  const referencePixels=new WeakMap<HTMLImageElement,ImageData>();
  function referenceData(){
    if(!refImage)return null;
    let data=referencePixels.get(refImage);
    if(!data){const surface=document.createElement('canvas');surface.width=refImage.naturalWidth;surface.height=refImage.naturalHeight;const context=surface.getContext('2d')!;context.drawImage(refImage,0,0);data=context.getImageData(0,0,surface.width,surface.height);referencePixels.set(refImage,data);}
    return data;
  }
  function updateReferencePointer(event:PointerEvent,side:boolean,target?:EditorCore.Viewport){
    const data=referenceData(),gesture=referenceGesture;if(!data||!gesture)return;
    const rect=(target?(side?target.referencePlane:target.plane):el(side?'ed-ref-plane':'ed-canvas-plane')).getBoundingClientRect();
    const columns=!side&&tileFlags.x?3:1,rows=!side&&tileFlags.y?3:1;
    const x=Math.max(0,Math.min(data.width-1,Math.floor(((event.clientX-rect.left)/rect.width*columns-Math.floor(columns/2))*data.width)));
    const y=Math.max(0,Math.min(data.height-1,Math.floor(((event.clientY-rect.top)/rect.height*rows-Math.floor(rows/2))*data.height)));
    if(gesture.tool==='eyedropper'){
      const offset=(y*data.width+x)*4;
      colorAlpha=data.data[offset+3];setColor(rgbToHex(data.data[offset],data.data[offset+1],data.data[offset+2]));return;
    }
    const point={x,y};gesture.end=point;
    if(!gesture.points.length||gesture.tool==='lasso')gesture.points.push(point);
    const start=gesture.points[0],bounds=selectionBounds(start,point);
    let next:EditorCore.Selection=null;
    if(gesture.tool==='select')next=EditorCore.createRectSelection(bounds);
    if(gesture.tool==='selectEllipse')next=EditorCore.ellipseSelection(bounds);
    if(gesture.tool==='wand')next=EditorCore.magicWandSelection(data.data,data.width,data.height,start.x,start.y,Number(option('ed-wand-tolerance').value)||0,option('ed-wand-contiguous').checked);
    if(gesture.tool==='lasso'||gesture.tool==='polygonLasso')next=EditorCore.polygonSelection(gesture.tool==='lasso'?gesture.points:[...gesture.points,point],data.width,data.height);
    gesture.candidate=EditorCore.combineSelection(referenceSelection,next,gesture.mode,data.width,data.height);
    renderCanvas();
  }
  function startReferencePointer(event:PointerEvent,side:boolean,target:EditorCore.Viewport){
    if(event.button!==0||spaceDown)return;
    event.preventDefault();event.stopPropagation();referenceClipboard=true;
    const selectedTool=pointerTool(target,event,true);
    if(selectedTool!=='eyedropper'&&!EditorCore.isSelectionTool(selectedTool))return;
    const surface=event.currentTarget as HTMLElement;
    surface.setPointerCapture(event.pointerId);target.pointer={target:surface,id:event.pointerId};
    if(referenceGesture?.tool!=='polygonLasso'||selectedTool!=='polygonLasso'){
      referenceGesture={points:[],tool:selectedTool,mode:selectionModeFor(event),candidate:null};
    }
    updateReferencePointer(event,side,target);
  }
  function finishReferenceGesture(){
    if(!referenceGesture)return;
    if(EditorCore.isSelectionTool(referenceGesture.tool))referenceSelection=referenceGesture.candidate;
    referenceGesture=null;renderCanvas();
  }
  function releaseReferenceGesture(event:PointerEvent,side:boolean,target:EditorCore.Viewport){
    if(!referenceGesture)return;
    updateReferencePointer(event,side,target);
    if(referenceGesture.tool==='polygonLasso'){
      const last=referenceGesture.points.at(-1),end=referenceGesture.end;
      if(end&&(last?.x!==end.x||last.y!==end.y))referenceGesture.points.push(end);
    }else finishReferenceGesture();
  }
  function paintReferenceSelection(context:CanvasRenderingContext2D,w:number,h:number,referenceSelection:EditorCore.Selection,refImage:HTMLImageElement|null,phase:number,left=0,top=0){
    if(!referenceSelection||!refImage)return;
    EditorCore.strokeMask(context,referenceSelection,left,top,w/refImage.naturalWidth,h/refImage.naturalHeight,phase);
  }
  async function clipboardSelection(action:string){
    const key=currentKey,layer=activeLayerId,frame=frameId();
    if(action==='v'){
      const result=await window.studio.readClipboardPng();
      if(!result.ok||typeof result.value!=='string')return;
      const image=await loadImage(result.value);
      if(key!==currentKey||layer!==activeLayerId||frame!==frameId()||!isOpen()||overlayReference()||!writable())return;
      finishFloating(true);cancelLevelsPreview();setTool('move');
      const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d')!;ctx.drawImage(image,0,0);
      const pixels=ctx.getImageData(0,0,image.width,image.height).data,mask=new Uint8Array(image.width*image.height);
      for(let index=0;index<mask.length;index++)mask[index]=pixels[index*4+3]?1:0;
      floating={source:null,pixels,mask,width:image.width,height:image.height,x:0,y:0,scale:1,flipX:false,flipY:false,angle:0};
      renderCanvas();return;
    }
    const useReference=referenceClipboard||overlayReference();
    if(useReference&&action==='x')return;
    const selected=useReference?referenceSelection:selection;
    if(!selected||(!useReference&&floating))return;
    const data=useReference?referenceData():null;if(useReference&&!data)return;
    const item=EditorCore.liftSelection(data?.data??activePixels(),data?.width??width,selected);
    const canvas=document.createElement('canvas');canvas.width=item.width;canvas.height=item.height;
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(item.pixels),item.width,item.height),0,0);
    const result=await window.studio.writeClipboardPng(canvas.toDataURL());
    if(action!=='x'||!result.ok||key!==currentKey||layer!==activeLayerId||frame!==frameId()||selection!==selected||!isOpen()||!writable())return;
    cancelLevelsPreview();pushUndo();
    const {bbox,mask}=selected,pixels=activePixels();
    for(let row=0;row<bbox.h;row++)for(let col=0;col<bbox.w;col++)if(mask[row*bbox.w+col]){
      const offset=((row+bbox.y)*width+col+bbox.x)*4;pixels.fill(0,offset,offset+4);
    }
    writePixels(pixels);
    renderLayers();renderFrames();renderAll();syncButtons();
  }
  const brush=()=>option('ed-brush-shape').value==='custom'?customBrush:EditorCore.brushStamp(Number(option('ed-brush-size').value),option('ed-brush-shape').value);
  function stampPoints(x:number,y:number,offsets:readonly EditorCore.Point[],plot:(x:number,y:number)=>void){
    const bounds=hasAnyMirror()?getActiveMirrorBounds():null;
    for(const offset of offsets){
      const col=x+offset.x,row=y+offset.y;plot(col,row);
      if(bounds){
        const mirrorX=tileFlags.x?(col%width+width)%width:col,mirrorY=tileFlags.y?(row%height+height)%height:row;
        EditorCore.plotMirrors(mirrorX,mirrorY,bounds,mirrorAxisX,mirrorAxisY,mirrorFlags,plot);
      }
    }
  }
  const currentAnchor=()=>anchor?.key===currentKey&&anchor.frame===activeFrame&&anchor.layer===activeLayerId?anchor.point:null;
  function finishFloating(commit:boolean){
    if(!floating)return;
    if(commit&&writable()){
      writePixels(EditorCore.finishFloatingEdit(activePixels(),width,height,floating,true,pushUndo));
      selection=null;
    }
    floating=null;moveOrigin=null;previewPixels=null;renderLayers();renderFrames();renderAll();syncButtons();
  }
  function beginFloating(){
    if(!writable())return null;
    if(!floating&&selection){cancelLevelsPreview();floating=EditorCore.liftSelection(activePixels(),width,selection);}
    return floating;
  }
  function selectionModeFor(event:PointerEvent):EditorCore.SelectionMode{
    if(!event.shiftKey||event.getModifierState('AltGraph'))return selectionMode;
    if(!event.altKey)return 'add';
    return event.ctrlKey?'intersect':'subtract';
  }
  function selectionBounds(start:EditorCore.Point,end:EditorCore.Point){
    return {x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),w:Math.abs(end.x-start.x)+1,h:Math.abs(end.y-start.y)+1};
  }
  const polygonTool=()=>tool==='polygonLasso'||tool==='polygonFill';
  const wrapGesture=()=>['spray','curve','rectFilled','ellipseFilled','contour','polygonFill','jumble'].includes(tool);
  function updateGesture(end:EditorCore.Point){
    if(!gesture)return;
    const {start,points}=gesture;
    if(tool==='lasso'||tool==='contour'){
      const last=points.at(-1);
      if(last?.x!==end.x||last.y!==end.y)points.push(end);
    }else if(['pencil','eraser','blur','smudge','spray','jumble'].includes(tool)){
      const previous=points.at(-1);
      if(previous)EditorCore.plotLine(previous.x,previous.y,end.x,end.y,(x,y)=>{if(x!==previous.x||y!==previous.y)points.push({x,y});});
      else points.push(end);
    }
    if(EditorCore.isSelectionTool(tool)){
      let next:EditorCore.Selection=null;
      const bounds=selectionBounds(start,end);
      if(tool==='select')next=EditorCore.createRectSelection(bounds);
      if(tool==='selectEllipse')next=EditorCore.ellipseSelection(bounds);
      if(tool==='lasso'||tool==='polygonLasso')next=EditorCore.polygonSelection(tool==='lasso'?points:[...points,end],width,height);
      if(tool==='wand')next=EditorCore.magicWandSelection(activePixels(),width,height,start.x,start.y,Number(option('ed-wand-tolerance').value)||0,option('ed-wand-contiguous').checked);
      selectionPreview=EditorCore.combineSelection(gesture.before,next,gesture.mode,width,height);
    }
    gestureEnd=end;scheduleCanvas();
  }
  function confirmGesture(target=viewport){
    if(!gesture||!target||!gestureEnd)return;
    const end=gestureEnd;
    if(EditorCore.isSelectionTool(tool)){
      const next=selectionPreview??null;
      gesture=null;gestureEnd=null;selectionPreview=undefined;
      setSelection(next);return;
    }
    if(commitCandidate(canvasCandidate(target,end).candidate))anchor={point:end,key:currentKey,frame:activeFrame,layer:activeLayerId};
    gesture=null;gestureEnd=null;target.inkPreview=undefined;refreshTimeline();
  }
  let gestureEnd:EditorCore.Point|null=null;
  let currentKey='',saveMetaHandler:((key:string,metaText:string|null)=>Promise<void>)|null=null,closeHandler:(()=>void)|null=null;
  let levelsActive=false,dirty=false,initialized=false;
  let drawingPage=false,confirmingCloseAll=false;
  const {effectiveTool}=EditorCore;
  let spaceDown=false,shiftDown=false,altDown=false,altGraphDown=false,panKey='';
  const scratchCanvas=document.createElement('canvas');

  function activePixels():Uint8ClampedArray<ArrayBuffer>{
    const cel=activeCel(),buffer=cel&&getBuffer(cel.bufferId);
    if(!cel||!buffer)return new Uint8ClampedArray(width*height*4);
    if(cel.x===0&&cel.y===0&&buffer.width===width&&buffer.height===height)return buffer.rgba;
    const result=new Uint8ClampedArray(width*height*4);
    const left=Math.max(0,cel.x),right=Math.min(width,cel.x+buffer.width);
    if(right<=left)return result;
    for(let row=Math.max(0,cel.y);row<Math.min(height,cel.y+buffer.height);row++){
      const start=((row-cel.y)*buffer.width+left-cel.x)*4;
      result.set(buffer.rgba.subarray(start,start+(right-left)*4),(row*width+left)*4);
    }
    return result;
  }
  const emptyPixel=new Uint8ClampedArray(4);
  function activePixelReader(){
    const cel=activeCel(),buffer=cel&&getBuffer(cel.bufferId);
    return (x:number,y:number)=>{
      if(!buffer||!cel)return emptyPixel;
      const col=x-cel.x,row=y-cel.y;
      if(col<0||row<0||col>=buffer.width||row>=buffer.height)return emptyPixel;
      const offset=(row*buffer.width+col)*4;
      return buffer.rgba.subarray(offset,offset+4);
    };
  }
  const inkTools=new Set<Tool>(['pencil','eraser','line','rect','ellipse','fill','gradient','blur','smudge','spray','curve','rectFilled','ellipseFilled','contour','polygonFill','jumble']);
  function canvasCandidate(target:EditorCore.Viewport,end:EditorCore.Point,stroke=gesture){
    const ink=tool as EditorCore.InkTool,origin=stroke?.start??(shiftDown&&(ink==='pencil'||ink==='eraser')?currentAnchor():null)??end;
    const offsets=EditorCore.toolMetadata[ink].properties.includes('brush')?brush():unitBrush;
    const perfect=ink==='pencil'&&option('ed-perfect').checked&&offsets.length===1;
    const alphaLock=option('ed-alpha-lock').checked,shade=Number(option('ed-shade').value);
    const sprayWidth=Math.max(1,Math.min(64,Number(option('ed-spray-width').value)||12));
    const sprayDensity=Math.max(1,Math.min(64,Math.round(Number(option('ed-spray-density').value))||8));
    const palette=shade?getActivePalette().map(hexToRgb):[];
    const params=[doc,tabs.get(currentKey)?.revision,activeLayerId,frameId(),ink,color,colorAlpha,bgColor,selection,alphaLock,perfect,shade,palette.flat().join(','),offsets,sprayWidth,sprayDensity,
      tileFlags.x,tileFlags.y,mirrorFlags.x,mirrorFlags.y,mirrorFlags.d1,mirrorFlags.d2,mirrorAxisX,mirrorAxisY,mirrorScope,mirrorBounds.x,mirrorBounds.y,mirrorBounds.w,mirrorBounds.h];
    const key=[...params,stroke,stroke?.points.length,stroke?.fixedEnd,stroke?.firstControl,stroke?.placingSecondControl,(!stroke&&ink==='gradient')?0:origin.x,(!stroke&&ink==='gradient')?0:origin.y,(!stroke&&ink==='gradient')?0:end.x,(!stroke&&ink==='gradient')?0:end.y];
    const cached=target.inkPreview;
    if(cached&&params.every((value,index)=>value===cached.key[index])){
      if(key.every((value,index)=>value===cached.key[index])||ink==='fill'&&!hasAnyMirror()&&EditorCore.candidateTouches(cached.candidate,end.x,end.y))return cached;
    }
    const points=ink==='polygonFill'&&stroke?[...stroke.points,end]:stroke?.points??[];
    const controls=stroke?.fixedEnd?[stroke.firstControl??end]:[];
    if(stroke?.placingSecondControl)controls.push(end);
    const hoverPoints:EditorCore.Point[]=[];
    if(!stroke)EditorCore.plotLine(origin.x,origin.y,end.x,end.y,(x,y)=>hoverPoints.push({x,y}));
    const candidate=EditorCore.computeInkCandidate({tool:ink,width,height,read:activePixelReader(),start:origin,end:stroke?.fixedEnd??end,points:stroke?points:hoverPoints,selection,alphaLock,perfect,palette,shade,controls,sprayWidth,sprayDensity,seed:stroke?.seed,
      foreground:[...hexToRgb(color),colorAlpha],background:[...hexToRgb(bgColor),255],tileX:tileFlags.x,tileY:tileFlags.y,stamp:(x,y,plot)=>stampPoints(x,y,offsets,plot)});
    return target.inkPreview={key,candidate};
  }
  const unitBrush=[{x:0,y:0}];
  function commitCandidate(candidate:EditorCore.InkCandidate){
    if(!candidate.changed||!writable())return false;
    const pixels=activePixels().slice();
    EditorCore.applyInkCandidate(pixels,candidate);
    pushUndo();writePixels(pixels);return true;
  }
  function writable(){
    const layer=activeDef();
    if(layer?.kind==='reference')return false;
    if(layer?.kind==='group'||layer&&timeline.isLayerEffectivelyLocked(doc,layer.id)){
      statusNote=()=>layer.kind==='group'?t('editor.layer.groupEditError'):t('editor.layer.lockedError');syncButtons();return false;
    }
    return Boolean(currentKey&&layer);
  }
  function writePixels(pixels:Uint8ClampedArray<ArrayBuffer>){
    const cel=activeCel()??timeline.createCel(doc,activeLayerId,frameId(),uid('buffer'));
    const buffer=getBuffer(cel.bufferId)!;
    if(cel.x===0&&cel.y===0&&buffer.width===width&&buffer.height===height){buffer.rgba.set(pixels);return;}
    const left=Math.max(0,cel.x),right=Math.min(width,cel.x+buffer.width);
    let minX=0,minY=0,maxX=buffer.width,maxY=buffer.height;
    for(let row=0;row<height;row++)for(let col=0;col<width;col++){
      if(!pixels[(row*width+col)*4+3])continue;
      minX=Math.min(minX,col-cel.x);minY=Math.min(minY,row-cel.y);maxX=Math.max(maxX,col-cel.x+1);maxY=Math.max(maxY,row-cel.y+1);
    }
    if(minX||minY||maxX!==buffer.width||maxY!==buffer.height){
      if(pending?.kind==='pixels')pushFullUndo(pending.cell);
      const nextWidth=maxX-minX,nextHeight=maxY-minY,rgba=new Uint8ClampedArray(nextWidth*nextHeight*4);
      for(let row=0;row<buffer.height;row++)rgba.set(buffer.rgba.subarray(row*buffer.width*4,(row+1)*buffer.width*4),((row-minY)*nextWidth-minX)*4);
      for(const linked of doc.cels)if(linked.bufferId===buffer.id){linked.x+=minX;linked.y+=minY;}
      Object.assign(buffer,{width:nextWidth,height:nextHeight,rgba});
      for(let row=Math.max(0,cel.y);row<Math.min(height,cel.y+buffer.height);row++){
        const start=Math.max(0,cel.x),end=Math.min(width,cel.x+buffer.width);
        buffer.rgba.set(pixels.subarray((row*width+start)*4,(row*width+end)*4),((row-cel.y)*buffer.width+start-cel.x)*4);
      }
      return;
    }
    if(right<=left)return;
    for(let row=Math.max(0,cel.y);row<Math.min(height,cel.y+buffer.height);row++){
      const start=(row*width+left)*4;
      buffer.rgba.set(pixels.subarray(start,start+(right-left)*4),((row-cel.y)*buffer.width+left-cel.x)*4);
    }
  }
  function computeFitZoom(w:number,h:number,target=viewport,side=compareMode==='side'&&Boolean(refImage)):number{
    const rect=(target?.stage??el('draw-dock')).getBoundingClientRect();
    const factor=side?2:1;
    const availW=Math.max(64,((rect.width||760)-64)/factor);
    const availH=Math.max(64,(rect.height||520)-48);
    const raw=Math.min(availW/Math.max(1,w),availH/Math.max(1,h));
    if(raw>=1)return Math.max(1,Math.min(MAX_ZOOM,Math.floor(raw)));
    return Math.max(MIN_ZOOM,Math.min(1,Math.floor(raw*100)/100));
  }
  function syncZoomUI(){
    const inp=el<HTMLInputElement>('ed-zoom-input');
    if(inp&&viewport&&document.activeElement!==inp)inp.value=formatZoom(viewport.zoom);
  }
  function applyZoom(next:number,anchor?:{x:number;y:number;reference?:boolean}|null){
    if(!viewport)return;
    const clamped=clampZoom(next);
    const target=viewport,stage=target.stage.getBoundingClientRect();
    if(anchor===undefined)anchor={x:stage.left+stage.width/2,y:stage.top+stage.height/2};
    if(anchor&&currentKey){
      const plane=anchor.reference?target.referencePlane:target.plane;
      const before=plane.getBoundingClientRect();
      target.zoom=clamped;sizeCanvasPlanes(target,activeView());
      const delta=EditorCore.zoomAnchorOffset(anchor,before,plane.getBoundingClientRect());
      target.panX+=delta.x;target.panY+=delta.y;
      target.wrap.style.transform=`translate(${target.panX}px,${target.panY}px)`;
    }else target.zoom=clamped;
    const point=target.cursorPoint,canvas=target.plane.getBoundingClientRect();
    target.inkInside=!!point&&!target.cursorReference&&point.x>=canvas.left&&point.x<canvas.right&&point.y>=canvas.top&&point.y<canvas.bottom;
    target.hover=target.inkInside&&point?pointOf({clientX:point.x,clientY:point.y},target,activeView()):null;
    if(point)target.moveCursor(point,target.cursorIcon);
    renderCanvas();
    syncZoomUI();
    syncButtons();
  }
  function stepZoom(dir:1|-1,anchor?:{x:number;y:number;reference?:boolean}){
    if(!viewport)return;
    const zoom=viewport.zoom;
    if(dir>0){
      const next=ZOOM_STEPS.find(z=>z>zoom+0.001)??MAX_ZOOM;
      applyZoom(next,anchor);
    }else{
      let prev=MIN_ZOOM;
      for(const z of ZOOM_STEPS){if(z<zoom-0.001)prev=z;}
      applyZoom(prev,anchor);
    }
  }
  function hasAnyMirror():boolean{
    return mirrorFlags.x||mirrorFlags.y||mirrorFlags.d1||mirrorFlags.d2;
  }
  const clampMirrorBounds=(bounds:Rect)=>EditorCore.clampMirrorBounds(bounds,width,height);
  function getActiveMirrorBounds():Rect|null{
    if(mirrorScope==='canvas')return {x:0,y:0,w:width,h:height};
    if(mirrorScope==='selection')return selection?.bbox??null;
    return clampMirrorBounds(mirrorBounds);
  }
  function syncMirrorInputs(){
    const axEl=el<HTMLInputElement>('ed-mir-ax');
    const ayEl=el<HTMLInputElement>('ed-mir-ay');
    if(axEl&&document.activeElement!==axEl)axEl.value=String(mirrorAxisX);
    if(ayEl&&document.activeElement!==ayEl)ayEl.value=String(mirrorAxisY);
    const b=clampMirrorBounds(mirrorBounds);
    mirrorBounds=b;
    const bxEl=el<HTMLInputElement>('ed-mir-bx');
    const byEl=el<HTMLInputElement>('ed-mir-by');
    const bwEl=el<HTMLInputElement>('ed-mir-bw');
    const bhEl=el<HTMLInputElement>('ed-mir-bh');
    if(bxEl&&document.activeElement!==bxEl)bxEl.value=String(b.x);
    if(byEl&&document.activeElement!==byEl)byEl.value=String(b.y);
    if(bwEl&&document.activeElement!==bwEl)bwEl.value=String(b.w);
    if(bhEl&&document.activeElement!==bhEl)bhEl.value=String(b.h);
    const wrap=el('ed-mir-bounds-wrap');
    if(wrap)wrap.hidden=mirrorScope!=='custom';
    for(const r of Array.from(viewport?.root.querySelectorAll<HTMLInputElement>('input[name$="-ed-mir-scope"]')??[])){
      r.checked=r.value===mirrorScope;
    }
  }
  function stopAnim(){
    if(animTimer){window.clearTimeout(animTimer);animTimer=0;}previewFrame='';
    const btn=el('ed-anim-play');
    if(btn){
      const ic=window.i18n?.icon('play');if(ic)btn.innerHTML=ic;
      btn.setAttribute('aria-pressed','false');
    }
  }
  let unsavedMessage:MessageRef|undefined;
  const localTargets=new EditorCore.LocalTextureTargets();
  function confirmFlattenedSave():Promise<'ase'|'png'|'cancel'>{
    const dialog=el<HTMLDialogElement>('local-flatten-dialog');
    if(dialog.open)return Promise.resolve('cancel');
    dialog.returnValue='cancel';
    return new Promise(resolve=>{
      dialog.addEventListener('close',()=>resolve(dialog.returnValue==='ase'||dialog.returnValue==='png'?dialog.returnValue:'cancel'),{once:true});
      dialog.showModal();
    });
  }
  function confirmUnsaved(msg:MessageRef={key:'dialog.unsaved.message'}):Promise<'save'|'discard'|'cancel'>{
    return EditorCore.queueDialogConfirmation(async()=>{
      const dlg=el<HTMLDialogElement>('unsaved-dialog');
      dlg.returnValue='cancel';
      unsavedMessage=msg;el('unsaved-msg').textContent=window.i18n.tRef(msg);
      el('unsaved-save').onclick=()=>dlg.close('save');
      el('unsaved-cancel').onclick=()=>dlg.close('cancel');
      el('unsaved-discard').onclick=()=>dlg.close('discard');
      try{
        dlg.showModal();
        el('unsaved-cancel').focus();
        await new Promise<void>(resolve=>dlg.addEventListener('close',()=>resolve(),{once:true}));
        return dlg.returnValue==='save'||dlg.returnValue==='discard'?dlg.returnValue:'cancel';
      }finally{unsavedMessage=undefined;}
    });
  }
  function getActivePalette():string[]{
    return (palettes.find(p=>p.id===activePaletteId)||palettes[0])?.colors||PALETTE;
  }
  function getActivePaletteDef():LocalizedPalette{
    return palettes.find(p=>p.id===activePaletteId)||palettes[0];
  }
  function closePalPopovers(){
    for(const id of ['ed-pal-sort-menu','ed-pal-preset-menu','ed-pal-menu','ed-zoom-menu','ed-mirror-menu','ed-tile-menu','ed-atlas-menu','ed-size-menu']){
      const node=el(id);if(node)node.hidden=true;
    }
  }
  function renderColorPicker(){
    const svCv=document.getElementById('ed-sv-canvas') as HTMLCanvasElement|null;
    const svCur=document.getElementById('ed-sv-cursor');
    const hueWrap=document.getElementById('ed-hue-wrap');
    if(hueWrap)hueWrap.hidden=pickerMode==='spectrum'||pickerMode==='normal';
    if(svCv){
      const ctx=svCv.getContext('2d')!;
      const w=svCv.width,h=svCv.height;
      ctx.clearRect(0,0,w,h);
      if(pickerMode==='tint'){
        const [hr,hg,hb]=hsvToRgb(hsv.h,1,1);
        ctx.fillStyle=`rgb(${hr},${hg},${hb})`;ctx.fillRect(0,0,w,h);
        const gW=ctx.createLinearGradient(0,0,w,0);
        gW.addColorStop(0,'#ffffff');gW.addColorStop(1,'rgba(255,255,255,0)');
        ctx.fillStyle=gW;ctx.fillRect(0,0,w,h);
        const gB=ctx.createLinearGradient(0,0,0,h);
        gB.addColorStop(0,'rgba(0,0,0,0)');gB.addColorStop(1,'#000000');
        ctx.fillStyle=gB;ctx.fillRect(0,0,w,h);
        if(svCur){svCur.style.left=`${Math.max(0,Math.min(100,hsv.s*100))}%`;svCur.style.top=`${Math.max(0,Math.min(100,(1-hsv.v)*100))}%`;}
      }else if(pickerMode==='spectrum'){
        const gH=ctx.createLinearGradient(0,0,w,0);
        gH.addColorStop(0,'#ff0000');gH.addColorStop(1/6,'#ffff00');gH.addColorStop(2/6,'#00ff00');
        gH.addColorStop(3/6,'#00ffff');gH.addColorStop(4/6,'#0000ff');gH.addColorStop(5/6,'#ff00ff');gH.addColorStop(1,'#ff0000');
        ctx.fillStyle=gH;ctx.fillRect(0,0,w,h);
        const gV=ctx.createLinearGradient(0,0,0,h);
        gV.addColorStop(0,'#ffffff');gV.addColorStop(0.5,'rgba(255,255,255,0)');
        gV.addColorStop(0.5,'rgba(0,0,0,0)');gV.addColorStop(1,'#000000');
        ctx.fillStyle=gV;ctx.fillRect(0,0,w,h);
        const [r,g,b]=hexToRgb(color);const hsl=rgbToHsl(r,g,b);
        if(svCur){svCur.style.left=`${Math.max(0,Math.min(100,(hsl.h/360)*100))}%`;svCur.style.top=`${Math.max(0,Math.min(100,(1-hsl.l)*100))}%`;}
      }else if(pickerMode==='rgbwheel'||pickerMode==='rybwheel'){
        const img=ctx.createImageData(w,h),d=img.data;
        const cx=w/2,cy=h/2,rad=Math.min(cx,cy)-3;
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
          const dx=x-cx,dy=y-cy,dist=Math.hypot(dx,dy);
          if(dist>rad)continue;
          let ang=(Math.atan2(dy,dx)*180/Math.PI+360)%360;
          const rgbH=pickerMode==='rybwheel'?rybHueToRgbHue(ang):ang;
          const [r,g,b]=hsvToRgb(rgbH,dist/rad,hsv.v);
          const i=(y*w+x)*4;d[i]=r;d[i+1]=g;d[i+2]=b;d[i+3]=255;
        }
        ctx.putImageData(img,0,0);
        const dispH=pickerMode==='rybwheel'?rgbHueToRybHue(hsv.h):hsv.h;
        const radAng=dispH*Math.PI/180,px=cx+Math.cos(radAng)*hsv.s*rad,py=cy+Math.sin(radAng)*hsv.s*rad;
        if(svCur){svCur.style.left=`${(px/w)*100}%`;svCur.style.top=`${(py/h)*100}%`;}
      }else if(pickerMode==='normal'){
        const img=ctx.createImageData(w,h),d=img.data;
        const cx=w/2,cy=h/2,rad=Math.min(cx,cy)-3;
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
          const nx=(x-cx)/rad,ny=-(y-cy)/rad,r2=nx*nx+ny*ny;
          if(r2>1)continue;
          const nz=Math.sqrt(Math.max(0,1-r2));
          const i=(y*w+x)*4;
          d[i]=Math.round(128+127*nx);d[i+1]=Math.round(128+127*ny);d[i+2]=Math.round(128+127*nz);d[i+3]=255;
        }
        ctx.putImageData(img,0,0);
        const [r,g]=hexToRgb(color);
        const nx=(r-128)/127,ny=(g-128)/127;
        const px=cx+nx*rad,py=cy-ny*rad;
        if(svCur){svCur.style.left=`${Math.max(0,Math.min(100,(px/w)*100))}%`;svCur.style.top=`${Math.max(0,Math.min(100,(py/h)*100))}%`;}
      }
    }
    const hueCv=document.getElementById('ed-hue-canvas') as HTMLCanvasElement|null;
    if(hueCv){
      const hctx=hueCv.getContext('2d')!;
      if(pickerMode==='rgbwheel'||pickerMode==='rybwheel'){
        hueRendered=false;
        const [fr,fg,fb]=hsvToRgb(hsv.h,hsv.s,1);
        const g=hctx.createLinearGradient(0,0,hueCv.width,0);
        g.addColorStop(0,'#000000');g.addColorStop(1,`rgb(${fr},${fg},${fb})`);
        hctx.fillStyle=g;hctx.fillRect(0,0,hueCv.width,hueCv.height);
        const hCur=document.getElementById('ed-hue-cursor');
        if(hCur)hCur.style.left=`clamp(4px, ${Math.max(0,Math.min(100,hsv.v*100))}%, calc(100% - 4px))`;
      }else{
        if(!hueRendered){
        const g=hctx.createLinearGradient(0,0,hueCv.width,0);
        g.addColorStop(0,'#ff0000');g.addColorStop(1/6,'#ffff00');g.addColorStop(2/6,'#00ff00');
        g.addColorStop(3/6,'#00ffff');g.addColorStop(4/6,'#0000ff');g.addColorStop(5/6,'#ff00ff');g.addColorStop(1,'#ff0000');
        hctx.fillStyle=g;hctx.fillRect(0,0,hueCv.width,hueCv.height);
        hueRendered=true;
        }
        const hCur=document.getElementById('ed-hue-cursor');
        if(hCur)hCur.style.left=`clamp(4px, ${Math.max(0,Math.min(100,(hsv.h/360)*100))}%, calc(100% - 4px))`;
      }
    }
    const aCv=document.getElementById('ed-alpha-canvas') as HTMLCanvasElement|null;
    if(aCv){
      const actx=aCv.getContext('2d')!;
      actx.clearRect(0,0,aCv.width,aCv.height);
      const [r,g,b]=hexToRgb(color);
      const ag=actx.createLinearGradient(0,0,aCv.width,0);
      ag.addColorStop(0,`rgba(${r},${g},${b},0)`);ag.addColorStop(1,`rgba(${r},${g},${b},1)`);
      actx.fillStyle=ag;actx.fillRect(0,0,aCv.width,aCv.height);
      const aCur=document.getElementById('ed-alpha-cursor');
      if(aCur)aCur.style.left=`clamp(4px, ${Math.max(0,Math.min(100,(colorAlpha/255)*100))}%, calc(100% - 4px))`;
    }
    renderColorPop();
  }
  function renderColorPop(){
    const pop=document.getElementById('ed-color-pop');
    if(!pop||pop.hidden)return;
    const targetHex=colorPopTarget==='fg'?color:bgColor;
    const [r,g,b]=hexToRgb(targetHex);
    const hexIn=document.getElementById('ed-pop-hex') as HTMLInputElement|null;
    if(hexIn&&document.activeElement!==hexIn)hexIn.value=targetHex.slice(1);
    const sw=document.getElementById('ed-pop-swatch');
    if(sw)sw.style.background=targetHex;
    for(const btn of Array.from(pop.querySelectorAll<HTMLButtonElement>('.csp-tabs button[data-cmode]'))){
      btn.setAttribute('aria-pressed',String(btn.dataset.cmode===colorPopMode));
    }
    const applyHex=(nextHex:string)=>{
      if(colorPopTarget==='fg')setColor(nextHex);
      else setBgColor(nextHex,-1);
    };
    const box=document.getElementById('ed-pop-channels');
    if(!box)return;
    box.replaceChildren();
    const addRow=(label:string,val:number,max:number,gradStops:[number,string][],onVal:(v:number)=>void,checker=false)=>{
      const row=document.createElement('div');row.className='csp-row';
      const sp=document.createElement('span');sp.textContent=label;
      const track=document.createElement('div');track.className='csp-track'+(checker?' pal-alpha-bg':'');
      const cv=document.createElement('canvas');cv.width=180;cv.height=16;
      const ctx=cv.getContext('2d')!;
      const gr=ctx.createLinearGradient(0,0,cv.width,0);
      for(const [pos,col] of gradStops)gr.addColorStop(pos,col);
      ctx.fillStyle=gr;ctx.fillRect(0,0,cv.width,cv.height);
      const cur=document.createElement('div');cur.className='csp-track-cur';
      cur.style.left=`clamp(2px, ${(val/Math.max(1,max))*100}%, calc(100% - 2px))`;
      track.append(cv,cur);
      const num=document.createElement('input');num.type='number';num.min='0';num.max=String(max);num.value=String(Math.round(val));
      const pick=(e:PointerEvent)=>{
        const rect=track.getBoundingClientRect();
        const ratio=Math.max(0,Math.min(1,(e.clientX-rect.left)/Math.max(1,rect.width)));
        onVal(Math.round(ratio*max));
      };
      track.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();track.setPointerCapture(e.pointerId);pick(e);};
      track.onpointermove=e=>{if(track.hasPointerCapture(e.pointerId))pick(e);};
      num.onchange=()=>{const n=Math.max(0,Math.min(max,Number(num.value)||0));onVal(n);};
      row.append(sp,track,num);box.append(row);
    };
    if(colorPopMode==='rgb'){
      addRow('R',r,255,[[0,`rgb(0,${g},${b})`],[1,`rgb(255,${g},${b})`]],v=>applyHex(rgbToHex(v,g,b)));
      addRow('G',g,255,[[0,`rgb(${r},0,${b})`],[1,`rgb(${r},255,${b})`]],v=>applyHex(rgbToHex(r,v,b)));
      addRow('B',b,255,[[0,`rgb(${r},${g},0)`],[1,`rgb(${r},${g},255)`]],v=>applyHex(rgbToHex(r,g,v)));
    }else if(colorPopMode==='hsv'){
      const curHsv=rgbToHsv(r,g,b);
      addRow('H',curHsv.h,360,[[0,'#f00'],[1/6,'#ff0'],[2/6,'#0f0'],[3/6,'#0ff'],[4/6,'#00f'],[5/6,'#f0f'],[1,'#f00']],v=>{const [nr,ng,nb]=hsvToRgb(v%360,curHsv.s,curHsv.v);applyHex(rgbToHex(nr,ng,nb));});
      const [s0r,s0g,s0b]=hsvToRgb(curHsv.h,0,curHsv.v),[s1r,s1g,s1b]=hsvToRgb(curHsv.h,1,curHsv.v);
      addRow('S',Math.round(curHsv.s*100),100,[[0,`rgb(${s0r},${s0g},${s0b})`],[1,`rgb(${s1r},${s1g},${s1b})`]],v=>{const [nr,ng,nb]=hsvToRgb(curHsv.h,v/100,curHsv.v);applyHex(rgbToHex(nr,ng,nb));});
      const [v1r,v1g,v1b]=hsvToRgb(curHsv.h,curHsv.s,1);
      addRow('V',Math.round(curHsv.v*100),100,[[0,'#000'],[1,`rgb(${v1r},${v1g},${v1b})`]],v=>{const [nr,ng,nb]=hsvToRgb(curHsv.h,curHsv.s,v/100);applyHex(rgbToHex(nr,ng,nb));});
    }else if(colorPopMode==='hsl'){
      const curHsl=rgbToHsl(r,g,b);
      addRow('H',curHsl.h,360,[[0,'#f00'],[1/6,'#ff0'],[2/6,'#0f0'],[3/6,'#0ff'],[4/6,'#00f'],[5/6,'#f0f'],[1,'#f00']],v=>{const [nr,ng,nb]=hslToRgb(v%360,curHsl.s,curHsl.l);applyHex(rgbToHex(nr,ng,nb));});
      const [s0r,s0g,s0b]=hslToRgb(curHsl.h,0,curHsl.l),[s1r,s1g,s1b]=hslToRgb(curHsl.h,1,curHsl.l);
      addRow('S',Math.round(curHsl.s*100),100,[[0,`rgb(${s0r},${s0g},${s0b})`],[1,`rgb(${s1r},${s1g},${s1b})`]],v=>{const [nr,ng,nb]=hslToRgb(curHsl.h,v/100,curHsl.l);applyHex(rgbToHex(nr,ng,nb));});
      const [lmr,lmg,lmb]=hslToRgb(curHsl.h,curHsl.s,0.5);
      addRow('L',Math.round(curHsl.l*100),100,[[0,'#000'],[0.5,`rgb(${lmr},${lmg},${lmb})`],[1,'#fff']],v=>{const [nr,ng,nb]=hslToRgb(curHsl.h,curHsl.s,v/100);applyHex(rgbToHex(nr,ng,nb));});
    }else if(colorPopMode==='gray'){
      const gray=Math.round(0.299*r+0.587*g+0.114*b);
      addRow('V',gray,255,[[0,'#000'],[1,'#fff']],v=>applyHex(rgbToHex(v,v,v)));
    }
    addRow('A',colorAlpha,255,[[0,`rgba(${r},${g},${b},0)`],[1,`rgba(${r},${g},${b},1)`]],v=>{colorAlpha=v;renderColorPicker();},true);
    if(colorPopMode==='mask'){
      const btn=document.createElement('button');btn.type='button';btn.className='btn-sm';btn.textContent=t('editor.palette.transparentMask');
      btn.onclick=()=>{colorAlpha=0;renderColorPicker();};
      box.append(btn);
    }
  }
  function syncFgBgBars(){
    const fgBar=document.getElementById('ed-fg-bar');
    const hexEl=document.getElementById('ed-hex') as HTMLInputElement|null;
    if(fgBar){fgBar.style.background=color;}
    if(hexEl){hexEl.value=color;hexEl.style.color=contrastInk(color);}
    const bgBar=document.getElementById('ed-bg-bar');
    const bgLbl=document.getElementById('ed-bg-label');
    if(bgBar){bgBar.style.background=bgColor;}
    if(bgLbl){
      bgLbl.textContent=bgIdx>=0?`Idx-${bgIdx}`:bgColor;
      bgLbl.style.color=contrastInk(bgColor);
    }
  }
  function setBgColor(hex:string,idx=-1){
    if(!/^#[0-9a-fA-F]{6}$/.test(hex))return;
    bgColor=hex.toLowerCase();
    bgIdx=idx;
    syncFgBgBars();
    renderPaletteUI();
  }
  function swapFgBg(){
    const prevFg=color,prevFgIdx=fgIdx;
    color=bgColor;fgIdx=bgIdx;
    bgColor=prevFg;bgIdx=prevFgIdx;
    const [r,g,b]=hexToRgb(color);hsv=rgbToHsv(r,g,b);
    el<HTMLInputElement>('ed-color').value=color;
    syncFgBgBars();renderColorPicker();renderPaletteUI();
  }
  function renderPaletteUI(){
    const def=getActivePaletteDef();
    const nameEl=document.getElementById('ed-pal-name');
    if(nameEl&&def)nameEl.textContent=paletteName(def);
    const sel=el<HTMLSelectElement>('wb-palette-select');
    if(sel){
      sel.replaceChildren(...palettes.map(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=paletteName(p);return o;}));
      sel.value=activePaletteId;
      window.uiDropdown?.sync(sel);
    }
    const presetList=document.getElementById('ed-pal-preset-list');
    if(presetList){
      presetList.replaceChildren();
      for(const p of palettes){
        const b=document.createElement('button');b.type='button';
        b.className='pal-preset-item'+(p.id===activePaletteId?' active':'');
        const lbl=document.createElement('span');lbl.textContent=paletteName(p);
        const dots=document.createElement('span');dots.className='pal-preset-dots';
        for(const c of p.colors.slice(0,5)){const d=document.createElement('i');d.style.background=c;dots.append(d);}
        b.append(lbl,dots);
        b.onclick=()=>{activePaletteId=p.id;fgIdx=-1;closePalPopovers();renderPaletteUI();};
        presetList.append(b);
      }
    }
    const pal=el('wb-palette');
    if(!pal)return;
    pal.replaceChildren();
    const cols=getActivePalette();
    cols.forEach((c,idx)=>{
      const sw=document.createElement('button');
      const norm=c.toLowerCase();
      sw.type='button';
      sw.className='wb-swatch'+(norm===color?' active-fg':'')+(norm===bgColor?' active-bg':'');
      sw.style.background=norm;sw.title=t('editor.palette.swatchHint',{index:idx,color:norm});sw.setAttribute('aria-label',norm);
      sw.onclick=()=>{fgIdx=idx;setColor(norm,true);};
      sw.oncontextmenu=e=>{e.preventDefault();setBgColor(norm,idx);};
      if(!palLocked){
        sw.draggable=true;
        sw.ondragstart=e=>{e.dataTransfer?.setData('text/plain',String(idx));};
        sw.ondragover=e=>e.preventDefault();
        sw.ondrop=e=>{
          e.preventDefault();
          const from=Number(e.dataTransfer?.getData('text/plain'));
          if(Number.isNaN(from)||from===idx)return;
          const moved=cols.splice(from,1)[0];cols.splice(idx,0,moved);
          renderPaletteUI();
        };
      }
      pal.append(sw);
    });
    if(!palLocked){
      const add=document.createElement('button');add.type='button';add.className='wb-swatch-add';
      add.textContent='+';add.title=t('editor.palette.addForeground');
      add.onclick=()=>{cols.push(color);fgIdx=cols.length-1;renderPaletteUI();};
      pal.append(add);
    }
  }

  function saveCurrentTab(){
    if(!currentKey||!tabs.has(currentKey))return;
    const t=tabs.get(currentKey)!;
    flushHistory();
    t.width=width;t.height=height;t.doc=doc;t.activeFrame=activeFrame;t.frameTime=frameTime;
    t.activeLayerId=activeLayerId;
    t.selection=selection;t.refImage=refImage;t.dirty=dirty;t.compareMode=compareMode;t.overlayAlpha=overlayAlpha;
    t.mirrorAxisX=mirrorAxisX;t.mirrorAxisY=mirrorAxisY;t.mirrorScope=mirrorScope;t.mirrorBounds={...mirrorBounds};
    t.showGrid=showGrid;Object.assign(t.mirrorFlags,mirrorFlags);Object.assign(t.tileFlags,tileFlags);
    t.atlas={on:atlasOn,width:atlasW,height:atlasH};t.referenceSelection=referenceSelection;
  }
  function renderTabs(){
    for(const [id] of dockDocuments){
      drawDock?.updateTab({id,kind:'document'});
    }
  }
  function activateTab(key:string,refresh=false){
    const t=tabs.get(key);
    if(!t||key===currentKey&&!refresh)return;
    const previous=viewport;
    if(key!==currentKey){finishFloating(true);anchor=null;cancelViewportGesture();closePixelFilters();closePalPopovers();previous?.releasePointers();}
    stopAnim();
    saveCurrentTab();
    if(previous!==t.viewport)previous?.setActive(false);
    viewport=t.viewport;
    viewport.setActive(true);
    currentKey=key;doc=t.doc;width=doc.width;height=doc.height;activeFrame=t.activeFrame;frameTime=t.frameTime;
    activeLayerId=t.activeLayerId;tagId='';previewFrame='';statusNote='';
    selection=t.selection;refImage=t.refImage;dirty=t.dirty;compareMode=t.compareMode;overlayAlpha=t.overlayAlpha;
    referenceSelection=t.referenceSelection;referenceGesture=null;referenceClipboard=overlayReference();
    mirrorAxisX=t.mirrorAxisX;mirrorAxisY=t.mirrorAxisY;mirrorScope=t.mirrorScope;mirrorBounds={...t.mirrorBounds};
    showGrid=t.showGrid;Object.assign(mirrorFlags,t.mirrorFlags);Object.assign(tileFlags,t.tileFlags);
    atlasOn=t.atlas.on;atlasW=t.atlas.width;atlasH=t.atlas.height;
    saveMetaHandler=t.onSaveMeta||null;previewPixels=null;levelsActive=false;
    el('ed-title').textContent=t.displayName??(key.split('/').pop()||key);
    el('ed-path').textContent=window.i18n.shortPath(t.localPath??(t.source==='project'?key:''));
    el('ed-compare').closest('label')!.hidden=t.source!=='project';
    el('ed-save-as').hidden=t.source==='project';
    syncZoomUI();
    syncMirrorInputs();
    el<HTMLSelectElement>('ed-compare').disabled=!refImage;
    el<HTMLSelectElement>('ed-compare').value=refImage?compareMode:'off';
    window.uiDropdown?.sync(el<HTMLSelectElement>('ed-compare'));
    el('ed-overlay-wrap').hidden=!(refImage&&compareMode==='overlay');
    const ftEl=document.getElementById('ed-anim-ft') as HTMLInputElement|null;
    if(ftEl)ftEl.value=String(frameTime);
    renderTabs();renderLayers();renderFrames();renderAll();syncButtons();window.dispatchEvent(new Event('texturetabchange'));
    if(previous&&previous!==viewport)scheduleCanvas(previous);
  }
  async function saveTabByKey(key:string){
    if(key===currentKey){finishFloating(true);saveCurrentTab();}
    const tab=tabs.get(key);if(!tab||tab.busy)return false;
    if(tab.source!=='project')return saveLocalTab(tab);
    if(tab.mode==='project')return saveProjectTab(tab);
    return saveRawTab(tab);
  }
  async function canCloseDocument(t:TabState,report?:(decision:'save'|'discard')=>void):Promise<boolean>{
    const key=t.key;
    if(key===currentKey){finishFloating(true);saveCurrentTab();}
    const editing=()=>key===currentKey&&(gesture&&!EditorCore.isSelectionTool(tool)||floating);
    if(t.busy||editing()||confirmingCloseAll||el<HTMLDialogElement>('unsaved-dialog').open)return false;
    if(EditorCore.needsDocumentSave(t)){
      const revision=t.revision;
      const ans=await confirmUnsaved({key:t.pendingExport&&!t.dirty?'dialog.unsaved.namedPendingExport':'dialog.unsaved.namedTexture',vars:{name:t.displayName??(key.split('/').pop()||key)}});
      const unchanged=()=>tabs.get(key)===t&&revision===t.revision&&!t.busy&&!editing();
      if(ans==='cancel'||!unchanged())return false;
      if(ans==='discard'){report?.(ans);return true;}
      try{
        if(!await saveForClose(t))return false;
        saveCurrentTab();
        if(!unchanged()||EditorCore.needsDocumentSave(t))return false;
        report?.(ans);
        return true;
      }catch(error){showError(error);}
      return false;
    }
    return true;
  }
  async function approveTextureChanges(keys:string[]):Promise<TextureChangeApproval|null>{
    const documents=[...new Set(keys)].map(key=>tabs.get(key)).filter((tab):tab is TabState=>!!tab&&tab.source==='project');
    const approved:Array<{document:TabState;key:string;revision:number;discard:boolean}>=[];
    let saved=false;
    for(const document of documents){
      let discard=false;
      if(!await canCloseDocument(document,decision=>{
        if(decision==='save')saved=true;
        else discard=true;
      }))return null;
      approved.push({document,key:document.key,revision:document.revision,discard});
    }
    if(approved.some(({document,key,revision})=>tabs.get(key)!==document||document.revision!==revision||document.busy))return null;
    return {saved,async closeAfterWrite(keys){
      for(const {document,key,revision,discard} of approved){
        if((discard||keys.includes(key))&&tabs.get(key)===document&&document.revision===revision)await closeTab(key,true);
      }
    }};
  }
  function closeTab(key:string,force=false){
    const tab=tabs.get(key);
    return tab&&drawDock?drawDock.close(tab.viewport.id,force):Promise.resolve(false);
  }
  function clearActiveDocument(){
    stopAnim();cancelViewportGesture();
    viewport?.setActive(false);
    viewport=undefined;currentKey='';saveMetaHandler=null;dirty=false;pending=null;selection=null;floating=null;refImage=null;
    width=16;height=16;doc={width,height,layers:[],frames:[],buffers:[],cels:[],tags:[]};
    activeFrame=0;activeLayerId='';referenceSelection=null;referenceClipboard=false;statusNote='';
    el('ed-layers').replaceChildren();el('ed-frames').replaceChildren();
    syncButtons();window.dispatchEvent(new Event('texturetabchange'));
  }

  const inSelection=(x:number,y:number)=>EditorCore.contains(selection,x,y);
  const loadImage=(url:string)=>new Promise<HTMLImageElement>((resolve,reject)=>{
    const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error(t('editor.imageLoadError')));img.src=url;
  });

  function flushHistory(){
    const change=pending,t=tabs.get(currentKey);pending=null;
    if(!change||!t)return;
    const selectionChange=EditorCore.equalSelection(change.selectionBefore,selection)?undefined:{before:change.selectionBefore,after:selection};
    if(change.kind==='structure')t.history.push({kind:'structure',before:change.before,after:doc,selection:selectionChange,cell:change.cell});
    else{
      const buffer=change.kind==='pixels'?getBuffer(change.bufferId):undefined;
      const patch=change.kind==='newCel'?timeline.newCelChange(doc,change.target):buffer&&timeline.pixelChange(buffer,change.before);
      if(!patch){
        if(change.kind==='newCel')timeline.deleteCel(doc,change.target.layerId,change.target.frameId);
        if(selectionChange)t.history.push({kind:'selection',...selectionChange});
        return;
      }
      t.history.push({...patch,selection:selectionChange,cell:change.cell});
    }
    markDirty();
  }
  function setSelection(next:EditorCore.Selection){
    flushHistory();
    if(!EditorCore.equalSelection(selection,next)){
      tabs.get(currentKey)?.history.push({kind:'selection',before:selection,after:next});
      selection=next;
    }
    renderAll();syncButtons();
  }
  function markDirty(){
    const t=tabs.get(currentKey);dirty=true;
    if(t){t.dirty=true;t.revision++;t.documentDirty=Boolean(t.palette?.length||doc.layers.length>1||doc.layers.some(layer=>layer.kind!=='layer'||layer.locked||!layer.visible||layer.opacity!==1||layer.blend!=='normal')||doc.tags.length||new Set(doc.cels.map(cel=>cel.bufferId)).size<doc.cels.length);}
  }
  function pushUndo(cell?:EditorCore.CellIdentity){
    flushHistory();const cel=activeCel(),buffer=cel&&getBuffer(cel.bufferId);
    pending=buffer?{kind:'pixels',bufferId:buffer.id,before:buffer.rgba.slice(),selectionBefore:selection,cell}:
      {kind:'newCel',target:{layerId:activeLayerId,frameId:frameId()},selectionBefore:selection,cell};
  }
  function pushFullUndo(cell?:EditorCore.CellIdentity){flushHistory();pending={kind:'structure',before:timeline.snapshot(doc),selectionBefore:selection,cell};}
  function applyHistory(direction:'undo'|'redo'){
    const t=tabs.get(currentKey);if(!t)return;
    cancelViewportGesture();finishFloating(false);cancelLevelsPreview();flushHistory();
    let previous=frameId();
    if(!t.history[direction](doc,(kind,restored,restoredFloating,cell)=>{
      const target=cell&&timeline.historyCell(doc,cell);
      if(target){activeFrame=target.frameIndex;activeLayerId=target.layerId;previous=doc.frames[activeFrame].id;}
      if(restored!==undefined)selection=restored;
      if(restoredFloating!==undefined)floating=target?restoredFloating:null;
      if(kind!=='selection'&&kind!=='floating')markDirty();
    })){syncButtons();return;}
    width=doc.width;height=doc.height;activeFrame=Math.max(0,doc.frames.findIndex(frame=>frame.id===previous));
    if(!activeDef())activeLayerId=doc.layers.at(-1)?.id??'';
    anchor=null;refreshTimeline();
  }
  const undo=()=>applyHistory('undo'),redo=()=>applyHistory('redo');
  function syncButtons(){
    const tab=tabs.get(currentKey);
    el('ed-file-mode').hidden=!tab?.project;el('ed-file-mode').textContent=tab?.mode==='project'?t('editor.mode.projectFile'):t('editor.mode.originalImage');
    el('ed-mode-switch').hidden=!tab?.project;el('ed-mode-switch').textContent=tab?.mode==='project'?t('resource.openOriginalImage'):tab?.project?.exists?t('editor.mode.switchProject'):t('editor.mode.convertToProject');
    el('ed-project-retry').hidden=!tab?.pendingExport;
    el<HTMLButtonElement>('ed-undo').disabled=!tab?.history.canUndo;
    el<HTMLButtonElement>('ed-redo').disabled=!tab?.history.canRedo;
    const hover=viewport?.hover;
    const pos=hover?` · (${hover.x}, ${hover.y})`:'';
    const note=typeof statusNote==='function'?statusNote():statusNote;
    const status=el('ed-status');
    status.title=status.textContent=viewport?t('editor.status.summary',{width,height,zoom:formatZoom(viewport.zoom),position:pos,selection:selection?t('editor.status.selection',{width:selection.bbox.w,height:selection.bbox.h}):'',dirty:dirty?(tab?.documentDirty?t('editor.status.documentDirty'):t('editor.status.unsaved')):'',note:note?` · ${note}`:''}):note;
    if(tab){tab.dirty=dirty;drawDock?.updateTab({id:tab.viewport.id,kind:'document'});}
  }
  function setColor(hex:string,syncHsv=true){
    if(!/^#[0-9a-fA-F]{6}$/.test(hex))return;
    color=hex.toLowerCase();
    if(syncHsv){const [r,g,b]=hexToRgb(color);hsv=rgbToHsv(r,g,b);}
    if(!palLocked&&fgIdx>=0){
      const cols=getActivePalette();
      if(cols[fgIdx])cols[fgIdx]=color;
    }
    el<HTMLInputElement>('ed-color').value=color;
    el<HTMLInputElement>('ed-hex').value=color;
    syncFgBgBars();
    renderColorPicker();
    renderPaletteUI();
  }
  function setTool(next:Tool){
    if(next!==tool){cancelViewportGesture();finishFloating(true);}
    tool=next;
    const meta=EditorCore.toolMetadata[next],button=el('ed-tools').querySelector<HTMLButtonElement>(`[data-slot="${meta.slot}"] [data-tool]`);
    if(button)updateToolButton(button,next);
    el('ed-tools').querySelectorAll<HTMLButtonElement>('[data-tool]').forEach(btn=>btn.setAttribute('aria-pressed',String(btn.dataset.tool===next)));
    document.querySelectorAll<HTMLElement>('.ed-tool-options [data-tool-property]').forEach(control=>{
      control.hidden=!meta.properties.includes(control.dataset.toolProperty as (typeof meta.properties)[number]);
    });
    refreshPointerTools();
  }
  let toolDrawer:HTMLDivElement|undefined,drawerTimer=0,drawerSlot=-1;
  function updateToolButton(button:HTMLButtonElement,id:Tool){
    const item=EditorCore.toolMetadata[id],label=`keybind.${item.action}`;
    button.dataset.tool=id;button.dataset.icon=item.icon;button.dataset.i18nAriaLabel=label;button.dataset.i18nTitle=label;
    window.i18n.apply(button);
    const combo=shortcuts?.bindings[item.action];
    button.setAttribute('aria-label',t(label));button.title=combo?`${t(label)} (${combo})`:t(label);
    button.innerHTML=window.i18n.icon(item.icon);
    button.setAttribute('aria-pressed',String(tool===id));
  }
  function closeToolDrawer(){
    clearTimeout(drawerTimer);
    if(toolDrawer)toolDrawer.hidden=true;
    el('ed-tools').querySelector(`[data-slot="${drawerSlot}"] [aria-expanded]`)?.setAttribute('aria-expanded','false');
    drawerSlot=-1;
  }
  function showToolDrawer(slot:number){
    const group=EditorCore.toolSlots[slot];
    if(!toolDrawer||group.length<2){closeToolDrawer();return;}
    closeToolDrawer();
    const wrapper=el('ed-tools').querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    if(!wrapper.getClientRects().length)return;
    drawerSlot=slot;
    wrapper.querySelector('[aria-expanded]')?.setAttribute('aria-expanded','true');
    toolDrawer.replaceChildren(...group.map(({id})=>{
      const button=document.createElement('button');button.type='button';button.className='icon-btn';
      updateToolButton(button,id);
      button.onclick=()=>{setTool(id);closeToolDrawer();};
      return button;
    }));
    const bounds=wrapper.getBoundingClientRect();
    toolDrawer.hidden=false;
    toolDrawer.style.left=`${Math.max(0,Math.min(bounds.right,window.innerWidth-toolDrawer.offsetWidth))}px`;
    toolDrawer.style.top=`${Math.max(0,Math.min(bounds.top,window.innerHeight-toolDrawer.offsetHeight))}px`;
  }
  function bindToolSlots(){
    const rail=el('ed-tools');
    const clear=el('ed-clear-sel');
    toolDrawer=document.createElement('div');toolDrawer.className='ed-tool-drawer';toolDrawer.hidden=true;
    toolDrawer.setAttribute('role','toolbar');document.body.append(toolDrawer);
    for(const [slot,group] of EditorCore.toolSlots.entries()){
      const wrapper=document.createElement('div');wrapper.className='ed-tool-slot';wrapper.dataset.slot=String(slot);
      const button=document.createElement('button');button.type='button';button.className='icon-btn';
      updateToolButton(button,group[0].id);
      button.onclick=()=>setTool(button.dataset.tool as Tool);
      wrapper.append(button);
      if(group.length>1){
        const toggle=document.createElement('button');toggle.type='button';toggle.className='ed-tool-disclosure';
        toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-label',t('editor.tools.variants'));
        toggle.onclick=()=>drawerSlot===slot?closeToolDrawer():showToolDrawer(slot);
        wrapper.onpointerenter=()=>{clearTimeout(drawerTimer);drawerTimer=window.setTimeout(()=>showToolDrawer(slot),350);};
        wrapper.onpointerleave=()=>clearTimeout(drawerTimer);
        wrapper.onpointerdown=event=>{if(event.target!==toggle){clearTimeout(drawerTimer);drawerTimer=window.setTimeout(()=>showToolDrawer(slot),350);}};
        wrapper.onpointerup=wrapper.onpointercancel=()=>clearTimeout(drawerTimer);
        wrapper.append(toggle);
      }
      rail.insertBefore(wrapper,clear);
    }
    document.addEventListener('pointerdown',event=>{if(!(event.target as HTMLElement).closest('#ed-tools,.ed-tool-drawer'))closeToolDrawer();});
    window.addEventListener('resize',closeToolDrawer);
    setTool(tool);
  }

  function drawChecker(ctx:CanvasRenderingContext2D,w:number,h:number,step:number){
    EditorCore.drawChecker(ctx,w,h,step,document.documentElement.dataset.theme==='dark'?'dark':'light');
  }
  function compositeLayers(overrideActive?:Uint8ClampedArray<ArrayBuffer>|null){
    const target=viewport!;
    const key=[doc,tabs.get(currentKey)?.revision,frameId(),width,height,overrideActive??null,overrideActive?activeLayerId:null];
    if(key.every((value,index)=>value===target.compositionKey[index]))return target.composite;
    target.compositionKey=key;
    const cel=activeCel(),id='@preview';
    const view=overrideActive?{...doc,buffers:[...doc.buffers,{id,width,height,rgba:overrideActive}],cels:[...doc.cels.filter(item=>item!==cel),{layerId:activeLayerId,frameId:frameId(),bufferId:id,x:0,y:0,opacity:cel?.opacity??1}]}:doc;
    return drawFrame(target.composite,view,frameId(),'edit');
  }
  function drawFrame(target:HTMLCanvasElement,document:Doc,id:string,purpose:'edit'|'export'){
    if(target.width!==document.width)target.width=document.width;if(target.height!==document.height)target.height=document.height;
    target.getContext('2d')!.putImageData(new ImageData(EditorCore.composeFrame(document,id,purpose),document.width,document.height),0,0);return target;
  }
  function layerTree(parent:string|null=null,depth=0,collapsed=true,reverse=false):{layer:LayerDef;depth:number}[]{
    const children=doc.layers.filter(layer=>layer.parentId===parent);if(reverse)children.reverse();
    return children.flatMap(layer=>[{layer,depth},...layer.kind==='group'&&(!collapsed||!layer.collapsed)?layerTree(layer.id,depth+1,collapsed,reverse):[]]);
  }
  function editStructure(edit:()=>void){finishFloating(true);cancelLevelsPreview();pushFullUndo();edit();flushHistory();refreshTimeline();}
  function refreshTimeline(){renderLayers();renderFrames();renderAll();syncButtons();}
  function selectCell(id:string,index:number){finishFloating(true);cancelLevelsPreview();flushHistory();anchor=null;cancelViewportGesture();previewPixels=null;activeLayerId=id;activeFrame=index;refreshTimeline();}
  function siblings(){return doc.layers.filter(layer=>layer.parentId===activeDef()?.parentId);}
  function newLayer(kind:LayerDef['kind'],parentId:string|null):LayerDef{return {id:uid('layer'),name:kind==='group'?t('editor.layer.newGroup'):t('editor.layer.add'),parentId,kind,visible:true,locked:false,opacity:1,blend:'normal'};}
  function addLayer(kind:LayerDef['kind']){if(!currentKey)return;const parent=activeDef();editStructure(()=>{const layer=timeline.addLayer(doc,newLayer(kind,parent?.kind==='group'?parent.id:parent?.parentId??null));if(parent?.kind==='group')parent.collapsed=false;activeLayerId=layer.id;});}
  function moveSibling(delta:number){const layer=activeDef(),list=siblings();if(!layer)return;const index=list.indexOf(layer)+delta;if(index>=0&&index<list.length)editStructure(()=>timeline.moveLayer(doc,layer.id,layer.parentId,index));}
  function mergePair(){const layer=activeDef(),list=siblings();return layer?[list[list.indexOf(layer)-1],layer]:[];}
  function canMerge(){const [below,above]=mergePair();return !!below&&!!above&&[below,above].every(layer=>layer.kind==='layer'&&layer.blend==='normal'&&!timeline.isLayerEffectivelyLocked(doc,layer.id));}
  function mergeLayers(){if(!canMerge())return;const [below,above]=mergePair();editStructure(()=>{
    const view={...doc,layers:[below,above].map(layer=>({...layer,parentId:null}))};
    const result=doc.frames.map(frame=>({frame,rgba:EditorCore.composeFrame(view,frame.id,'export')}));
    timeline.removeLayer(doc,above.id);below.opacity=1;below.visible=true;
    for(const {frame,rgba} of result){timeline.clearCel(doc,below.id,frame.id);if(!rgba.some(Boolean))continue;const cel=timeline.createCel(doc,below.id,frame.id,uid('buffer'));getBuffer(cel.bufferId)!.rgba.set(rgba);}
    activeLayerId=below.id;
  });}
  function setDuration(ms:number){if(!currentKey||!Number.isFinite(ms)||ms<1)return;editStructure(()=>{doc.frames[activeFrame].durationMs=Math.min(65535,Math.round(ms));});}
  function renderPreview(){
    if(el('ed-preview').hidden||!currentKey)return;
    const target=el<HTMLCanvasElement>('ed-preview-canvas'),scale=Number(el<HTMLSelectElement>('ed-preview-scale').value)||1;
    drawFrame(target,doc,previewFrame||frameId(),'export');
    target.style.width=`${width*scale}px`;target.style.height=`${height*scale}px`;
  }
  function showError(error:unknown){statusNote=error instanceof Error?error.message:String(error);syncButtons();}
  async function invoke<T>(action:string,...args:unknown[]):Promise<T>{const result=await window.studio[action](...args);if(!result.ok)throw new Error(result.error);return result.value as T;}
  type Shortcuts={bindings:Record<string,string>;defaults:{id:string;labelKey:string;labelVars?:MessageVars;groupId:string;groupKey:string;combo:string}[]};
  let shortcuts:Shortcuts|undefined,shortcutLoad:Promise<void>|undefined;
  let draft:Record<string,string>={},recording='',brushToast=0;
  const shortcutDialog=()=>el<HTMLDialogElement>('ed-keybindings');
  function loadShortcuts(){return shortcutLoad??=invoke<Shortcuts>('keybindings:load').then(result=>{shortcuts=result;syncToolTitles();}).catch(error=>{shortcutLoad=undefined;showError(error);});}
  function syncToolTitles(){
    const bindings=shortcuts?.bindings;
    for(const button of Array.from(document.querySelectorAll<HTMLButtonElement>('#ed-tools button[data-tool],#ed-clear-sel'))){
      const id=button.dataset.tool?`tool.${button.dataset.tool}`:'edit.deselect';
      const label=t(`keybind.${id}`),combo=bindings?.[id];
      button.removeAttribute('data-i18n-title');button.title=combo?`${label} (${combo})`:label;
    }
  }
  function eventCombo(event:KeyboardEvent|WheelEvent){
    const key='key' in event?event.key===' '?'Space':event.key.length===1?event.key.toUpperCase():event.key:'Wheel';
    if(['Control','Alt','Shift','Meta','Dead','Unidentified'].includes(key))return '';
    return [event.ctrlKey?'Ctrl':'',event.altKey?'Alt':'',event.shiftKey?'Shift':'',event.metaKey?'Meta':'',key].filter(Boolean).join('+');
  }
  function renderShortcuts(){
    const list=el('ed-keybindings-list'),groups=new Map<string,HTMLFieldSetElement>(),counts=new Map<string,number>();
    for(const value of Object.values(draft))if(value)counts.set(value,(counts.get(value)??0)+1);
    list.replaceChildren();
    for(const {id,labelKey,labelVars,groupId:group,groupKey} of shortcuts?.defaults??[]){
      let fieldset=groups.get(group);
      if(!fieldset){fieldset=document.createElement('fieldset');const heading=document.createElement('legend');heading.textContent=t(groupKey);fieldset.append(heading);groups.set(group,fieldset);list.append(fieldset);}
      const row=document.createElement('label'),button=document.createElement('button');button.type='button';button.dataset.binding=id;
      button.textContent=recording===id?t('editor.keybindings.recordPrompt'):draft[id]||t('editor.keybindings.unassigned');button.toggleAttribute('data-conflict',Boolean(draft[id]&&(counts.get(draft[id])??0)>1));
      button.onclick=()=>{recording=id;renderShortcuts();};row.append(t(labelKey,labelVars),button);fieldset.append(row);if(recording===id)button.focus();
    }
    const conflict=[...counts.values()].some(count=>count>1);
    el<HTMLButtonElement>('ed-keybindings-save').disabled=conflict;
    el('ed-keybindings-status').textContent=conflict?t('editor.keybindings.conflict'):recording?t('editor.keybindings.cancelRecording'):'';
  }
  async function openShortcuts(){await loadShortcuts();if(!shortcuts||shortcutDialog().open)return;draft={...shortcuts.bindings};recording='';shortcutDialog().showModal();renderShortcuts();}
  function recordShortcut(event:KeyboardEvent|WheelEvent){
    if(!shortcutDialog().open||!recording)return false;
    event.preventDefault();event.stopPropagation();const combo=eventCombo(event);
    if(combo==='Escape'){recording='';renderShortcuts();return true;}
    const valid=recording==='brush.wheelMod'?/^(Ctrl|Alt|Shift)\+Wheel$/.test(combo):/^(?:(?:Ctrl|Alt|Shift|Meta)\+)*(?:[A-Z0-9\[\]'.,;=\/`\\-]|Space|Enter|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2]))$/.test(combo);
    if(valid){draft[recording]=combo;recording='';renderShortcuts();}
    else if(combo)el('ed-keybindings-status').textContent=recording==='brush.wheelMod'?t('editor.keybindings.wheelPrompt'):t('editor.keybindings.invalidCombo');
    return true;
  }
  function bindShortcuts(){
    window.addEventListener('localechange',()=>{syncToolTitles();if(shortcutDialog().open)renderShortcuts();});
    el('ed-keybindings-btn').onclick=()=>void openShortcuts();
    el('ed-keybindings-close').onclick=()=>shortcutDialog().close();
    shortcutDialog().addEventListener('wheel',recordShortcut,{passive:false});
    for(const action of ['save','reset'] as const)el(`ed-keybindings-${action}`).onclick=async()=>{
      try{
        const result=await invoke<{ok:boolean;bindings:Record<string,string>}>(`keybindings:${action}`,draft);
        if(!result.ok){el('ed-keybindings-status').textContent=t('editor.keybindings.saveConflict');return;}
        if(shortcuts)shortcuts.bindings=result.bindings;
        syncToolTitles();
        draft={...result.bindings};recording='';renderShortcuts();
        el('ed-keybindings-status').textContent=action==='reset'?t('editor.keybindings.defaultsRestored'):t('editor.keybindings.saved');
      }catch(error){el('ed-keybindings-status').textContent=String(error);}
    };
    el('ed-keybindings-dir').onclick=()=>void invoke('keybindings:openDir').catch(error=>{el('ed-keybindings-status').textContent=String(error);});
  }
  function adjustBrush(delta:number){
    const input=option('ed-brush-size'),size=Math.max(1,Math.min(64,(Math.round(Number(input.value))||1)+delta));
    input.value=String(size);scheduleCanvas();
    const toast=el('ed-brush-toast');clearTimeout(brushToast);toast.hidden=true;void toast.offsetWidth;
    toast.textContent=t('editor.brush.sizeNotice',{size:size});toast.hidden=false;brushToast=window.setTimeout(()=>{toast.hidden=true;},900);
  }
  async function savePng(tab:TabState){
    if(tab.busy)return false;
    tab.busy=true;
    try{
      const revision=tab.revision,ms=tab.doc.frames.map(frame=>frame.durationMs);
      await tab.onSave(tab.key,exportTabDataUrl(tab));
      const meta=tab.onSaveMeta?await invoke<{warnings:string[]}>('mcmeta:write',tab.key,{frameDurationsMs:ms},tab.project?.root,tab.project?.version):null;
      if(tab.revision===revision&&!tab.documentDirty)tab.dirty=false;
      if(currentKey===tab.key){dirty=tab.dirty;statusNote=()=>[t('editor.export.pngExported'),...(meta?.warnings??[])].join(' · ');syncButtons();}
      renderTabs();return true;
    }finally{tab.busy=false;}
  }
  async function saveRawTab(tab:TabState){
    if(tab.project&&tab.documentDirty){
      const action=await confirmUnsaved({key:tab.project.exists?'dialog.unsaved.flattenExisting':'dialog.unsaved.flattenOrConvert'});
      if(action==='cancel'||tab.project.exists&&action!=='save')return false;
      if(!tab.project.exists&&action==='save'){tab.mode='project';return saveProjectTab(tab);}
    }
    const revision=tab.revision;if(!await savePng(tab))return false;
    if(tab.project&&tab.revision===revision){tab.dirty=false;tab.documentDirty=false;if(currentKey===tab.key){dirty=false;syncButtons();}}
    return true;
  }
  async function exportSaved(tab:TabState,revision:string){
    const project=tab.project!;
    try{
      let result=await project.export(tab.key,{revision,expectedFingerprint:project.fingerprint});
      if(result.conflict){
        const action=await confirmUnsaved({key:'dialog.unsaved.originalChanged'});
        if(action==='save')result=await project.export(tab.key,{revision,forceOverwrite:true});
      }
      if(!result.conflict)tab.pendingExport=undefined;
      if(currentKey===tab.key&&tabs.get(tab.key)===tab){statusNote=()=>result.conflict?t('editor.export.pending'):[t('editor.export.projectAndImageSaved'),...(result.warnings??[])].join(' · ');syncButtons();}
    }catch(error){if(currentKey===tab.key&&tabs.get(tab.key)===tab){statusNote=()=>t('editor.export.pendingError',{detail:String(error)});syncButtons();}}
  }
  async function saveProjectTab(tab:TabState){
    if(!tab.project||tab.busy)return false;
    tab.busy=true;
    try{
      const generation=tab.revision,snapshot=structuredClone({doc:tab.doc,palette:tab.palette,exportSettings:tab.exportSettings});
      const {revision}=await tab.project.save(tab.key,snapshot);
      tab.project.exists=true;tab.pendingExport=revision;
      if(tab.revision===generation){tab.dirty=false;tab.documentDirty=false;if(currentKey===tab.key&&tabs.get(tab.key)===tab)dirty=false;}
      await exportSaved(tab,revision);return !tab.dirty;
    }finally{tab.busy=false;}
  }
  function encodeAseTab(tab:TabState):AseDoc{
    const source=tab.doc,tree=treeFor(source),indices=new Map(tree.map(({layer},index)=>[layer.id,index])),buffers=new Map(source.buffers.map(buffer=>[buffer.id,buffer]));
    return {width:source.width,height:source.height,palette:tab.palette,layers:tree.map(({layer,depth})=>({name:layer.name,type:Number(layer.kind==='group'),childLevel:depth,blendMode:Number(Object.keys(blends).find(key=>blends[Number(key)]===layer.blend)??0),opacity:Math.round(layer.opacity*255),visible:layer.visible,locked:layer.locked,reference:layer.kind==='reference'})),
      frames:source.frames.map(frame=>({durationMs:frame.durationMs,cels:source.cels.filter(cel=>cel.frameId===frame.id).map(cel=>{const buffer=buffers.get(cel.bufferId)!;return {layerIndex:indices.get(cel.layerId)!,bufferId:cel.bufferId,width:buffer.width,height:buffer.height,pixels:new Uint8Array(buffer.rgba),x:cel.x,y:cel.y,opacity:Math.round(cel.opacity*255)};})})),
      tags:source.tags.map(tag=>({name:tag.name,from:tag.fromFrameIndex,to:tag.toFrameIndex,direction:directions.indexOf(tag.direction),color:tag.color?hexToRgb(tag.color):undefined}))};
  }
  async function saveLocalTab(tab:TabState,saveAs=false){
    if(tab.busy)return false;
    const revision=tab.revision,name=tab.displayName??'texture';
    tab.busy=true;
    let release:(()=>void)|undefined;
    try{
      const format=await EditorCore.localSaveFormat(tab.doc,tab.localPath,saveAs,confirmFlattenedSave);
      if(!format||tab.revision!==revision)return false;
      const matches=tab.localPath&&(format==='ase'?/\.(ase|aseprite)$/i.test(tab.localPath):/\.png$/i.test(tab.localPath));
      const defaultPath=(tab.localPath??name).replace(/\.(png|ase|aseprite)$/i,'')+
        (format==='ase'?'.aseprite':format==='either'&&/\.(ase|aseprite)$/i.test(tab.localPath??'')?'.aseprite':'.png');
      const target=!saveAs&&matches&&tab.localIdentity?{filePath:tab.localPath!,identity:tab.localIdentity}:
        await invoke<{filePath:string;identity:string}|null>('local:pick-save',defaultPath,format);
      if(!target||tab.revision!==revision)return false;
      release=localTargets.claim(target.identity,tab,tabs.values())??undefined;
      if(!release)throw new Error(t('editor.local.targetInUse'));
      const flattened=/\.png$/i.test(target.filePath);
      let payload:{png:string}|{ase:AseDoc};
      if(flattened){
        const png=document.createElement('canvas');
        png.width=tab.doc.width;png.height=tab.doc.height;
        const pixels=EditorCore.composeFrame(tab.doc,tab.doc.frames[tab.activeFrame]?.id??tab.doc.frames[0].id,'export');
        png.getContext('2d')!.putImageData(new ImageData(pixels,png.width,png.height),0,0);
        payload={png:png.toDataURL('image/png')};
      }else payload={ase:encodeAseTab(tab)};
      const saved=await invoke<{filePath:string;identity:string}>('local:save',target.filePath,payload);
      tab.source='local';tab.localPath=saved.filePath;tab.localIdentity=saved.identity;tab.displayName=saved.filePath.split(/[\\/]/).pop();
      if(tab.revision===revision){tab.dirty=false;tab.documentDirty=false;}
      if(currentKey===tab.key){
        dirty=tab.dirty;el('ed-title').textContent=tab.displayName??name;el('ed-path').textContent=window.i18n.shortPath(saved.filePath);
        statusNote=()=>t(flattened&&(tab.doc.layers.length>1||tab.doc.frames.length>1)?'editor.local.flattened':'editor.documentSaved');syncButtons();
      }
      renderTabs();return !tab.dirty;
    }finally{release?.();tab.busy=false;}
  }
  async function exportAse(tab:TabState){
    if(tab.busy)return false;
    const revision=tab.revision,defaultPath=(tab.displayName??tab.key.split('/').pop()??'texture').replace(/\.(png|ase|aseprite)$/i,'')+'.aseprite';
    tab.busy=true;
    try{
      const target=await invoke<{filePath:string;identity:string}|null>('local:pick-save',defaultPath,'ase');
      if(!target||tab.revision!==revision)return false;
      const saved=await localTargets.writeCopy(target.identity,tabs.values(),()=>
        invoke<{filePath:string}>('local:save',target.filePath,{ase:encodeAseTab(tab)}));
      if(!saved)throw new Error(t('editor.local.targetInUse'));
      if(tab.key===currentKey){statusNote=()=>t('editor.local.aseCopyExported');syncButtons();}
      return true;
    }finally{tab.busy=false;}
  }
  function treeFor(source:Doc,parent:string|null=null,depth=0):{layer:LayerDef;depth:number}[]{return source.layers.filter(layer=>layer.parentId===parent).flatMap(layer=>[{layer,depth},...layer.kind==='group'?treeFor(source,layer.id,depth+1):[]]);}
  function decodeAse(source:AseDoc,warnings:string[]):Doc{
    const groups:string[]=[];
    const layers:LayerDef[]=source.layers.map(layer=>{
      const id=uid('layer'),parentId=groups[layer.childLevel-1]??null;groups.length=layer.childLevel;if(layer.type===1)groups.push(id);
      if(!blends[layer.blendMode])warnings.push(t('editor.import.unsupportedBlend',{name:layer.name}));
      return {id,parentId,name:layer.name,kind:layer.type===1?'group':layer.reference?'reference':'layer',blend:blends[layer.blendMode]??'normal',opacity:layer.opacity/255,visible:layer.visible,locked:layer.locked};
    });
    const buffers=new Map<string,EditorCore.PixelBuffer>(),cels:EditorCore.CelDef[]=[];
    const frames=source.frames.map(frame=>{
      const id=uid('frame');for(const cel of frame.cels){
        const layer=layers[cel.layerIndex];if(!layer||layer.kind==='group')continue;
        const bufferId=String(cel.bufferId);if(!buffers.has(bufferId))buffers.set(bufferId,{id:bufferId,width:cel.width,height:cel.height,rgba:new Uint8ClampedArray(cel.pixels)});
        cels.push({layerId:layer.id,frameId:id,bufferId,x:cel.x,y:cel.y,opacity:cel.opacity/255});
      }return {id,durationMs:frame.durationMs};
    });
    const tags=source.tags.map(tag=>{if(!directions[tag.direction])warnings.push(t('editor.import.unsupportedDirection',{name:tag.name}));return {id:uid('tag'),name:tag.name,fromFrameIndex:tag.from,toFrameIndex:tag.to,direction:directions[tag.direction]??'pingpong',color:tag.color?rgbToHex(tag.color[0],tag.color[1],tag.color[2]):undefined};});
    return {width:source.width,height:source.height,layers,frames,buffers:[...buffers.values()],cels,tags};
  }
  function bindTimeline(){
    const click=(id:string,action:()=>void)=>{el(id).onclick=()=>{if(currentKey)action();};};
    const asyncClick=(id:string,action:(tab:TabState)=>Promise<void>)=>click(id,()=>{
      finishFloating(true);saveCurrentTab();const button=el<HTMLButtonElement>(id);button.disabled=true;
      void action(tabs.get(currentKey)!).catch(showError).finally(()=>{button.disabled=false;});
    });
    click('ed-layer-group',()=>addLayer('group'));
    click('ed-layer-lock',()=>{const layer=activeDef();if(layer)editStructure(()=>timeline.setLayerLocked(doc,layer.id,!layer.locked));});
    click('ed-layer-reference',()=>{const layer=activeDef();if(layer&&layer.kind!=='group')editStructure(()=>{layer.kind=layer.kind==='reference'?'layer':'reference';});});
    el<HTMLSelectElement>('ed-layer-blend').onchange=event=>{const layer=activeDef(),value=(event.target as HTMLSelectElement).value as EditorCore.BlendMode;if(layer)editStructure(()=>{layer.blend=value;});};
    click('ed-anim-link-copy',()=>editStructure(()=>{timeline.duplicateFrame(doc,frameId(),uid('frame'),true);activeFrame++;}));
    click('ed-anim-link-cel',()=>{
      const source=doc.frames[activeFrame-1],cel=source&&timeline.getCel(doc,activeLayerId,source.id);
      if(!cel){showError(t('editor.animation.noPreviousCel'));return;}
      if(writable())editStructure(()=>{timeline.linkCel(doc,cel,frameId());});
    });
    click('ed-anim-unlink',()=>{const cel=activeCel();if(cel&&writable())editStructure(()=>timeline.unlinkCel(doc,cel,uid('buffer')));});
    option('ed-anim-ms').onchange=()=>setDuration(Number(option('ed-anim-ms').value));
    for(const id of ['ed-onion-prev','ed-onion-next'])option(id).onchange=()=>{option(id).value=String(Math.max(1,Math.min(3,Math.floor(Number(option(id).value)||1))));renderCanvas();};
    el<HTMLSelectElement>('ed-tag').onchange=event=>{tagId=(event.target as HTMLSelectElement).value;stopAnim();renderFrames();renderPreview();};
    click('ed-tag-add',()=>{
      const start=Number(option('ed-tag-start').value)-1,end=Number(option('ed-tag-end').value)-1;
      if(start<0||end<start||end>=doc.frames.length||!Number.isInteger(start)||!Number.isInteger(end)){showError(t('editor.animation.invalidTagFrames'));return;}
      editStructure(()=>{tagId=uid('tag');timeline.setTag(doc,{id:tagId,name:option('ed-tag-name').value.trim()||t('editor.animation.newTag'),fromFrameIndex:start,toFrameIndex:end,direction:el<HTMLSelectElement>('ed-tag-direction').value as EditorCore.AnimTag['direction']});});
    });
    click('ed-tag-delete',()=>editStructure(()=>{timeline.removeTag(doc,tagId);tagId='';stopAnim();}));
    const preview=el('ed-preview'),handle=el('ed-preview-handle');
    click('ed-preview-toggle',()=>{preview.hidden=!preview.hidden;if(preview.hidden)stopAnim();renderPreview();});
    click('ed-preview-close',()=>{preview.hidden=true;stopAnim();});
    el('ed-preview-scale').onchange=renderPreview;
    handle.onpointerdown=event=>{
      if(event.button!==0)return;handle.setPointerCapture(event.pointerId);
      const bounds=preview.getBoundingClientRect(),offsetX=event.clientX-bounds.left,offsetY=event.clientY-bounds.top;
      handle.onpointermove=move=>{
        if(!handle.hasPointerCapture(move.pointerId))return;
        preview.style.right='auto';preview.style.left=`${Math.max(0,Math.min(innerWidth-preview.offsetWidth,move.clientX-offsetX))}px`;
        preview.style.top=`${Math.max(0,Math.min(innerHeight-preview.offsetHeight,move.clientY-offsetY))}px`;
      };
    };
    const applyImport=(tab:TabState,source:Doc,warnings:string[])=>{
      if(currentKey!==tab.key)return false;
      editStructure(()=>{Object.assign(doc,source);width=doc.width;height=doc.height;activeFrame=0;activeLayerId=doc.layers.find(layer=>layer.kind==='layer')?.id??doc.layers[0]?.id??'';selection=null;tagId='';stopAnim();});
      statusNote=()=>[t('editor.import.complete'),...warnings].join(' · ');fitImported();return true;
    };
    asyncClick('ed-ase-import',async tab=>{
      const result=await invoke<{doc:AseDoc;warnings:string[]}|null>('ase:open');if(!result||currentKey!==tab.key)return;
      const warnings=[...result.warnings],source=decodeAse(result.doc,warnings);
      if(!applyImport(tab,source,warnings))return;
      tab.palette=result.doc.palette;tab.documentDirty=true;
      if(tab.palette?.length){const id='ase-import';palettes=palettes.filter(item=>item.id!==id);palettes.unshift({id,name:t('editor.palette.imported'),colors:tab.palette.flatMap(entry=>entry?[rgbToHex(entry.rgba[0],entry.rgba[1],entry.rgba[2])]:[])});activePaletteId=id;renderPaletteUI();}
      syncButtons();
    });
    asyncClick('ed-ase-export',async tab=>{await exportAse(tab);});
    const order=()=>el<HTMLSelectElement>('ed-sheet-order').value;
    asyncClick('ed-sheet-import',async tab=>{
      const result=await invoke<{width:number;height:number;frames:{data:Uint8Array}[];warnings:string[]}|null>('spritesheet:import',{cellW:Number(option('ed-sheet-width').value),cellH:Number(option('ed-sheet-height').value),order:order()});
      if(result)applyImport(tab,EditorCore.projectFrames(result.frames.map(frame=>[{id:1,visible:true,opacity:1,name:t('editor.layer.first'),pixels:new Uint8ClampedArray(frame.data)}]),result.width,result.height,200),result.warnings);
    });
    asyncClick('ed-sheet-export',async tab=>{
      const {doc}=tab,result=await invoke('spritesheet:export',doc.frames.map(frame=>EditorCore.composeFrame(doc,frame.id,'export')),doc.width,doc.height,{columns:Number(option('ed-sheet-columns').value),order:order()});
      if(result&&tab.key===currentKey){statusNote=()=>t('editor.sheet.exported');syncButtons();}
    });
  }
  function fitImported(){applyZoom(computeFitZoom(width,height));syncMirrorInputs();refreshTimeline();}
  function renderLayers(){
    const list=el('ed-layers');list.replaceChildren();
    const cur=activeDef();if(!cur)return;
    for(const {layer,depth} of layerTree(null,0,true,true)){
      const row=document.createElement('div');
      row.className='layer-item'+(layer.id===cur.id?' active':'')+(layer.visible?'':' hidden-layer');
      row.setAttribute('role','option');row.setAttribute('aria-selected',String(layer.id===cur.id));
      const vis=document.createElement('button');vis.type='button';vis.className='layer-vis';
      const visIcon=window.i18n?.icon(layer.visible?'eye':'eyeOff');
      if(visIcon)vis.innerHTML=visIcon;else vis.textContent=layer.visible?t('editor.layer.visibleGlyph'):t('editor.layer.hiddenGlyph');
      vis.title=layer.visible?t('editor.layer.hide'):t('editor.layer.show');vis.setAttribute('aria-label',vis.title);
      row.style.paddingInlineStart=`${depth*12}px`;
      vis.onclick=e=>{e.stopPropagation();editStructure(()=>{layer.visible=!layer.visible;});};
      const thumb=document.createElement('button');thumb.type='button';thumb.className='layer-thumb';
      thumb.textContent=layer.kind==='group'?(layer.collapsed?'▸':'▾'):layer.kind==='reference'?t('editor.layer.referenceGlyph'):timeline.isLayerEffectivelyLocked(doc,layer.id)?t('editor.layer.lockedGlyph'):'◇';
      if(layer.kind==='group'){thumb.setAttribute('aria-expanded',String(!layer.collapsed));thumb.onclick=event=>{event.stopPropagation();layer.collapsed=!layer.collapsed;renderLayers();renderFrames();};}
      else thumb.tabIndex=-1;
      const name=document.createElement('span');name.className='layer-name';name.textContent=layer.name;
      name.title=t('editor.layer.renameHint');
      name.ondblclick=e=>{
        e.stopPropagation();
        const input=document.createElement('input');input.type='text';input.className='layer-rename';input.value=layer.name;
        const commit=()=>{
          const next=input.value.trim();
          if(next&&next!==layer.name){editStructure(()=>{layer.name=next;});return;}
          renderLayers();
        };
        input.onblur=commit;
        input.onkeydown=ev=>{if(ev.key==='Enter'){ev.preventDefault();input.blur();}else if(ev.key==='Escape'){ev.preventDefault();renderLayers();}};
        name.replaceWith(input);input.focus();input.select();
      };
      const alpha=document.createElement('span');alpha.className='layer-alpha';alpha.textContent=`${Math.round(layer.opacity*100)}%`;
      row.append(vis,thumb,name,alpha);
      row.onclick=()=>{if(activeLayerId!==layer.id)selectCell(layer.id,activeFrame);};
      list.append(row);
    }
    const pct=Math.round(cur.opacity*100);
    const opacity=el<HTMLInputElement>('ed-layer-opacity');
    opacity.value=String(pct);SharedControls.syncRange(opacity);
    el('ed-layer-opacity-val').textContent=`${pct}%`;
    const levels=siblings(),idx=levels.indexOf(cur);
    el<HTMLButtonElement>('ed-layer-del').disabled=doc.layers.length<=1;
    el<HTMLButtonElement>('ed-layer-up').disabled=idx>=levels.length-1;
    el<HTMLButtonElement>('ed-layer-down').disabled=idx<=0;
    el<HTMLButtonElement>('ed-layer-merge').disabled=!canMerge();
    const blend=el<HTMLSelectElement>('ed-layer-blend');
    blend.value=cur.blend;window.uiDropdown.sync(blend);
    el('ed-layer-lock').setAttribute('aria-pressed',String(cur.locked));
    el('ed-layer-reference').setAttribute('aria-pressed',String(cur.kind==='reference'));
    el<HTMLButtonElement>('ed-layer-reference').disabled=cur.kind==='group';
  }
  function exportTabDataUrl(t:TabState):string{
    const count=t.doc.frames.length;
    const out=document.createElement('canvas');out.width=t.width;out.height=t.height*count;
    const octx=out.getContext('2d')!;
    for(let index=0;index<count;index++){
      octx.putImageData(new ImageData(EditorCore.composeFrame(t.doc,t.doc.frames[index].id,'export'),t.width,t.height),0,index*t.height);
    }
    return out.toDataURL('image/png');
  }
  function renderFrames(){
    const strip=document.getElementById('ed-frames');
    if(!strip)return;
    const table=document.createElement('table'),header=table.createTHead().insertRow(),body=table.createTBody();header.insertCell().textContent=t('editor.animation.layerFrame');
    doc.frames.forEach((frame,index)=>{
      const button=document.createElement('button');button.type='button';button.textContent=`${index+1} · ${frame.durationMs} ms`;
      button.onclick=()=>selectCell(activeLayerId,index);header.insertCell().append(button);
    });
    const counts=new Map<string,number>(),cells=new Map<string,Map<string,EditorCore.CelDef>>();
    for(const cel of doc.cels){counts.set(cel.bufferId,(counts.get(cel.bufferId)??0)+1);const record=cells.get(cel.layerId)??new Map();record.set(cel.frameId,cel);cells.set(cel.layerId,record);}
    for(const {layer,depth} of layerTree(null,0,true,true)){
      const row=body.insertRow(),name=row.insertCell();name.textContent=layer.name;name.style.paddingInlineStart=`${depth*12+4}px`;
      doc.frames.forEach((frame,index)=>{
        const cel=cells.get(layer.id)?.get(frame.id),linked=!!cel&&(counts.get(cel.bufferId)??0)>1;
        const cell=document.createElement('button');cell.type='button';cell.dataset.cel=linked?'linked':cel?'filled':'empty';cell.textContent=linked?'🔗':cel?'●':'·';
        cell.setAttribute('aria-label',t('editor.animation.celDescription',{layer:layer.name,frame:index+1,kind:linked?t('editor.animation.linkedCel'):cel?t('editor.animation.regularCel'):t('editor.animation.emptyCel')}));
        cell.setAttribute('aria-pressed',String(layer.id===activeLayerId&&index===activeFrame));cell.onclick=()=>selectCell(layer.id,index);
        row.insertCell().append(cell);
      });
    }
    strip.replaceChildren(table);
    const ms=doc.frames[activeFrame]?.durationMs??200;frameTime=Math.max(1,Math.round(ms/50));
    option('ed-anim-ms').value=String(ms);option('ed-anim-ft').value=String(frameTime);
    el<HTMLButtonElement>('ed-anim-del').disabled=doc.frames.length<=1;
    el<HTMLButtonElement>('ed-anim-link-cel').disabled=activeFrame===0||!timeline.getCel(doc,activeLayerId,doc.frames[activeFrame-1].id);
    el<HTMLButtonElement>('ed-anim-unlink').disabled=(counts.get(activeCel()?.bufferId??'')??0)<2;
    const tags=el<HTMLSelectElement>('ed-tag');tags.replaceChildren(new Option(t('editor.animation.allFrames'),''),...doc.tags.map(tag=>new Option(tag.name,tag.id)));
    if(!doc.tags.some(tag=>tag.id===tagId))tagId='';tags.value=tagId;
    el<HTMLButtonElement>('ed-tag-delete').disabled=!tagId;
    const tag=doc.tags.find(item=>item.id===tagId);if(tag){option('ed-tag-name').value=tag.name;option('ed-tag-start').value=String(tag.fromFrameIndex+1);option('ed-tag-end').value=String(tag.toFrameIndex+1);el<HTMLSelectElement>('ed-tag-direction').value=tag.direction;}
  }
  function activeView(){
    return {width,height,compareMode,refImage,tileFlags,showGrid,atlas:{on:atlasOn,width:atlasW,height:atlasH},selection:selectionPreview===undefined?selection:selectionPreview,referenceSelection:referenceGesture&&EditorCore.isSelectionTool(referenceGesture.tool)?referenceGesture.candidate:referenceSelection,mirrorFlags,mirrorScope,mirrorAxisX,mirrorAxisY,mirrorBounds,overlayAlpha};
  }
  function sizeCanvasPlanes(target:EditorCore.Viewport,state:ReturnType<typeof activeView>){
    const {width,height,compareMode,refImage,tileFlags}=state,zoom=target.zoom;
    const w=Math.max(1,Math.round(width*zoom)),h=Math.max(1,Math.round(height*zoom));
    const showSide=compareMode==='side'&&Boolean(refImage);
    target.element('ed-ref-wrap').hidden=!showSide;target.element('ed-cur-tag').hidden=!showSide;
    for(const [plane,pw,ph] of [[target.plane,w*(tileFlags.x?3:1),h*(tileFlags.y?3:1)],[target.referencePlane,w,h]] as const){
      plane.style.width=`${pw}px`;plane.style.height=`${ph}px`;
    }
  }
  function visibleContext(viewport:EditorCore.Viewport,target:HTMLCanvasElement,plane:HTMLElement){
    const rect=plane.getBoundingClientRect(),stage=viewport.stage,bounds=stage.getBoundingClientRect();
    const left=Math.max(0,Math.floor(bounds.left+stage.clientLeft-rect.left)),top=Math.max(0,Math.floor(bounds.top+stage.clientTop-rect.top));
    const w=Math.min(4096,Math.ceil(Math.min(rect.width,bounds.left+stage.clientLeft+stage.clientWidth-rect.left))-left);
    const h=Math.min(4096,Math.ceil(Math.min(rect.height,bounds.top+stage.clientTop+stage.clientHeight-rect.top))-top);
    if(w<=0||h<=0){target.hidden=true;if(target.width!==1)target.width=1;if(target.height!==1)target.height=1;return null;}
    target.hidden=false;target.style.left=`${left}px`;target.style.top=`${top}px`;
    if(target.width!==w)target.width=w;if(target.height!==h)target.height=h;
    const ctx=target.getContext('2d')!;ctx.setTransform(1,0,0,1,-left,-top);ctx.imageSmoothingEnabled=false;
    return {ctx,left,top,w,h};
  }
  function scheduleCanvas(target=viewport,tab=target&&dockDocuments.get(target.id)){
    if(!target||!tab||target.frameRequest)return;
    target.frameRequest=requestAnimationFrame(()=>{
      target.frameRequest=0;
      if(target===viewport&&target.wheelSteps){
        let next=target.zoom;const direction=target.wheelSteps>0?1:-1;
        for(let step=0;step<Math.min(ZOOM_STEPS.length,Math.abs(target.wheelSteps));step++){
          next=direction>0?ZOOM_STEPS.find(value=>value>next+0.001)??MAX_ZOOM:ZOOM_STEPS.filter(value=>value<next-0.001).at(-1)??MIN_ZOOM;
        }
        target.wheelSteps=0;applyZoom(next,target.wheelAnchor);
      }else renderCanvas(target,tab);
    });
  }
  const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
  function animateSelection(target:EditorCore.Viewport,visible:boolean){
    if(!visible||document.hidden||reducedMotion.matches||!target.stage.clientWidth||!target.stage.clientHeight){
      clearTimeout(target.antsTimer);target.antsTimer=0;return;
    }
    if(!target.antsTimer)target.antsTimer=window.setTimeout(()=>{
      target.antsTimer=0;target.antsPhase=(target.antsPhase+1)%8;scheduleCanvas(target);
    },95);
  }
  function hoverInk(target:EditorCore.Viewport,regions?:EditorCore.Rect[]):{composed:{tiles:Map<Rect,Uint8ClampedArray<ArrayBuffer>>};outline?:EditorCore.Selection;edges?:EditorCore.MaskEdge[]}|undefined{
    const layer=activeDef(),end=gesture?gestureEnd:target.hover;
    if(!end||(!target.inkInside&&!gesture)||floating||filterPixels||previewPixels||target.panStart||draggingMirror||layer?.kind!=='layer'||timeline.isLayerEffectivelyLocked(doc,layer.id)||!inkTools.has(tool))return;
    if(!gesture&&(altGraphDown||effectiveTool(tool,{alt:altDown,shift:shiftDown,pan:spaceDown})!==tool||overlayReference()))return;
    if(tool==='gradient'&&regions){
      const regionKey=JSON.stringify(regions),base=target.compositionKey,prior=target.gradientPreview;
      let workspace=prior?.base===base&&prior.regions===regionKey?prior.workspace:undefined;
      if(!workspace){
        const context=target.composite.getContext('2d')!;
        workspace=new Map(regions.map(region=>[region,{
          rgba:new Uint8ClampedArray(region.w*region.h*4),composition:new Map(),
          before:context.getImageData(region.x,region.y,region.w,region.h).data,
        }]));
        target.gradientPreview={base,regions:regionKey,workspace};
      }
      const shade=Number(option('ed-shade').value);
      const {tiles,edges}=EditorCore.composeGradientPreview(doc,frameId(),layer.id,{
        start:gesture?.start??end,end,selection,read:activePixelReader(),alphaLock:option('ed-alpha-lock').checked,
        foreground:[...hexToRgb(color),colorAlpha],background:[...hexToRgb(bgColor),255],shade,palette:shade?getActivePalette().map(hexToRgb):[],
      },workspace);
      return {composed:{tiles},edges};
    }
    target.gradientPreview=undefined;
    const preview=canvasCandidate(target,end);
    preview.composed??=EditorCore.composeInkCandidate(doc,frameId(),layer.id,activePixelReader(),preview.candidate);
    if(EditorCore.shouldOutlineInk(tool as EditorCore.InkTool,colorAlpha,preview.composed.changed))preview.outline??=EditorCore.candidateOutline(preview.candidate);
    return {composed:preview.composed,outline:preview.outline};
  }
  function renderCanvas(target=viewport,tab=target&&dockDocuments.get(target.id)){
    if(!target||!tab)return;
    const active=target===viewport,state=active?activeView():tab,zoom=target.zoom;
    const {width,height,tileFlags,compareMode,refImage,referenceSelection,overlayAlpha,showGrid,selection,mirrorFlags,mirrorScope,mirrorAxisX,mirrorAxisY,mirrorBounds,atlas:{on:atlasOn,width:atlasW,height:atlasH}}=state;
    const w=Math.max(1,Math.round(width*zoom)),h=Math.max(1,Math.round(height*zoom));
    const cols=tileFlags.x?3:1;
    const rows=tileFlags.y?3:1;
    const ox=Math.floor(cols/2)*w,oy=Math.floor(rows/2)*h;
    animateSelection(target,Boolean(selection||active&&floating||referenceSelection&&compareMode!=='off'));
    sizeCanvasPlanes(target,state);
    if(compareMode==='side'&&refImage){
      const view=visibleContext(target,target.reference,target.referencePlane);
      if(view){paintChecker(view,zoom);view.ctx.drawImage(refImage,0,0,w,h);paintReferenceSelection(view.ctx,w,h,referenceSelection,refImage,target.antsPhase);}
    }
    const view=visibleContext(target,target.canvas,target.plane);if(!view)return;
    const {ctx,left,top}=view;
    paintChecker(view,zoom);
    let comp=target.composite;
    if(active)comp=compositeLayers(floatingPreview()??filterPixels??previewPixels);
    else{
      const frame=tab.doc.frames[tab.activeFrame]?.id,key=[tab.doc,tab.revision,frame];
      if(!key.every((value,index)=>value===target.compositionKey[index])){
        target.compositionKey=key;
        drawFrame(comp,tab.doc,frame,'edit');
      }
    }
    const regions=active&&tool==='gradient'?EditorCore.visibleSpriteRegions({x:left,y:top,w:view.w,h:view.h},w,h,width,height,cols,rows):undefined;
    const ink=active?hoverInk(target,regions):undefined,stepX=w/width,stepY=h/height;
    for(let ry=0;ry<rows;ry++)for(let rx=0;rx<cols;rx++){
      if((rx+1)*w<=left||rx*w>=left+view.w||(ry+1)*h<=top||ry*h>=top+view.h)continue;
      const isCenter=rx*w===ox&&ry*h===oy;
      ctx.save();ctx.globalAlpha=isCenter?1:0.55;
      ctx.drawImage(comp,rx*w,ry*h,w,h);
      ctx.restore();
      for(const [region,pixels] of ink?.composed?.tiles??[]){
        const x=rx*w+region.x*stepX,y=ry*h+region.y*stepY,tileW=region.w*stepX,tileH=region.h*stepY;
        if(x+tileW<=left||x>=left+view.w||y+tileH<=top||y>=top+view.h)continue;
        const surface=target.inkSurface;
        if(surface.width!==region.w)surface.width=region.w;
        if(surface.height!==region.h)surface.height=region.h;
        surface.getContext('2d')!.putImageData(new ImageData(pixels,region.w,region.h),0,0);
        ctx.save();ctx.beginPath();ctx.rect(x,y,tileW,tileH);ctx.clip();
        paintChecker(view,zoom);ctx.globalAlpha=isCenter?1:.55;ctx.drawImage(surface,x,y,tileW,tileH);ctx.restore();
      }
    }
    if(active&&onionSkin){
      ctx.drawImage(onionPreview(),ox,oy,w,h);
    }
    if(compareMode==='overlay'&&refImage){
      ctx.save();ctx.globalAlpha=overlayAlpha;ctx.drawImage(refImage,ox,oy,w,h);ctx.restore();
      if(target.element<HTMLSelectElement>('ed-compare-target').value==='reference')paintReferenceSelection(ctx,w,h,referenceSelection,refImage,target.antsPhase,ox,oy);
    }
    if(ink?.outline||ink?.edges?.length)for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
      if(ink.edges)EditorCore.strokeMaskEdges(ctx,ink.edges,col*w,row*h,stepX,stepY,0);
      else if(ink.outline)EditorCore.strokeMask(ctx,ink.outline,col*w,row*h,stepX,stepY,0);
    }
    if(showGrid&&zoom>=6){
      ctx.strokeStyle=document.documentElement.dataset.theme==='dark'?'rgba(255,255,255,0.12)':'rgba(0,0,0,0.12)';
      ctx.lineWidth=1;ctx.beginPath();
      for(let x=Math.max(1,Math.ceil((left-ox)/zoom));x<width&&ox+x*zoom<=left+view.w;x++){ctx.moveTo(ox+x*zoom+0.5,oy);ctx.lineTo(ox+x*zoom+0.5,oy+h);}
      for(let y=Math.max(1,Math.ceil((top-oy)/zoom));y<height&&oy+y*zoom<=top+view.h;y++){ctx.moveTo(ox,oy+y*zoom+0.5);ctx.lineTo(ox+w,oy+y*zoom+0.5);}
      ctx.stroke();
    }
    if(atlasOn&&atlasW>=2&&atlasH>=2){
      ctx.save();ctx.strokeStyle='rgba(245,158,11,0.75)';ctx.lineWidth=1.5;ctx.beginPath();
      for(let x=atlasW;x<width;x+=atlasW){ctx.moveTo(ox+x*zoom+0.5,oy);ctx.lineTo(ox+x*zoom+0.5,oy+h);}
      for(let y=atlasH;y<height;y+=atlasH){ctx.moveTo(ox,oy+y*zoom+0.5);ctx.lineTo(ox+w,oy+y*zoom+0.5);}
      ctx.stroke();ctx.restore();
    }
    if(tileFlags.x||tileFlags.y){
      ctx.save();ctx.strokeStyle='rgba(56,189,248,0.85)';ctx.lineWidth=1.5;ctx.strokeRect(ox+0.5,oy+0.5,w-1,h-1);ctx.restore();
    }
    if(active&&filterBounds){
      const bounds=filterBounds;
      ctx.save();ctx.strokeStyle='#eab308';ctx.setLineDash([4,3]);
      ctx.strokeRect(ox+bounds.x*zoom,oy+bounds.y*zoom,bounds.w*zoom,bounds.h*zoom);ctx.restore();
    }
    EditorCore.strokeMask(ctx,active&&floating?floatingMask:selection,ox,oy,stepX,stepY,target.antsPhase);
    if(Object.values(mirrorFlags).some(Boolean)){
      const mb=active?getActiveMirrorBounds():mirrorScope==='custom'?mirrorBounds:mirrorScope==='selection'?selection?.bbox:null;
      const axPx=ox+mirrorAxisX*zoom,ayPx=oy+mirrorAxisY*zoom;
      ctx.save();
      if(mb&&mirrorScope!=='canvas'){
        ctx.strokeStyle='rgba(168,85,247,0.85)';ctx.lineWidth=1.5;ctx.setLineDash([4,3]);
        ctx.strokeRect(ox+mb.x*zoom+0.5,oy+mb.y*zoom+0.5,mb.w*zoom-1,mb.h*zoom-1);
      }
      const clipRect=mb||{x:0,y:0,w:width,h:height};
      const bx0=ox+clipRect.x*zoom,by0=oy+clipRect.y*zoom,bw0=clipRect.w*zoom,bh0=clipRect.h*zoom;
      ctx.save();
      ctx.beginPath();ctx.rect(bx0,by0,bw0,bh0);ctx.clip();
      ctx.strokeStyle='rgba(56,189,248,0.88)';ctx.lineWidth=1.5;ctx.setLineDash([5,4]);
      ctx.beginPath();
      if(mirrorFlags.x){ctx.moveTo(axPx+0.5,by0);ctx.lineTo(axPx+0.5,by0+bh0);}
      if(mirrorFlags.y){ctx.moveTo(bx0,ayPx+0.5);ctx.lineTo(bx0+bw0,ayPx+0.5);}
      const diagSpan=Math.max(w,h)*2;
      if(mirrorFlags.d1){ctx.moveTo(axPx-diagSpan,ayPx-diagSpan);ctx.lineTo(axPx+diagSpan,ayPx+diagSpan);}
      if(mirrorFlags.d2){ctx.moveTo(axPx+diagSpan,ayPx-diagSpan);ctx.lineTo(axPx-diagSpan,ayPx+diagSpan);}
      ctx.stroke();
      ctx.restore();
      const drawHandle=(hx:number,hy:number,fill:string)=>{
        ctx.save();ctx.setLineDash([]);ctx.fillStyle=fill;ctx.strokeStyle='#0f172a';ctx.lineWidth=1.5;
        ctx.beginPath();ctx.arc(hx,hy,5,0,Math.PI*2);ctx.fill();ctx.stroke();ctx.restore();
      };
      if(mirrorFlags.x){drawHandle(axPx,Math.max(oy+6,Math.min(oy+h-6,by0+6)),'#38bdf8');drawHandle(axPx,Math.max(oy+6,Math.min(oy+h-6,by0+bh0-6)),'#38bdf8');}
      if(mirrorFlags.y){drawHandle(Math.max(ox+6,Math.min(ox+w-6,bx0+6)),ayPx,'#38bdf8');drawHandle(Math.max(ox+6,Math.min(ox+w-6,bx0+bw0-6)),ayPx,'#38bdf8');}
      if((mirrorFlags.x&&mirrorFlags.y)||mirrorFlags.d1||mirrorFlags.d2){drawHandle(axPx,ayPx,'#a855f7');}
      ctx.restore();
    }
  }
  function paintChecker(view:NonNullable<ReturnType<typeof visibleContext>>,zoom:number){
    const {ctx,left,top,w,h}=view;
    const step=Math.max(4,Math.floor(zoom/2)),period=step*2,startX=left-left%period,startY=top-top%period;
    ctx.save();ctx.translate(startX,startY);drawChecker(ctx,left+w-startX,top+h-startY,step);ctx.restore();
  }
  let floatingKey:unknown[]=[],floatingPixels:Uint8ClampedArray<ArrayBuffer>|null=null,floatingMask:EditorCore.Selection=null;
  function floatingPreview(){
    if(!floating){floatingKey=[];floatingPixels=null;floatingMask=null;return null;}
    const key=[floating,floating.x,floating.y,floating.flipX,floating.flipY,floating.scale,floating.angle];
    if(!key.every((value,index)=>value===floatingKey[index])){
      floatingKey=key;floatingPixels=EditorCore.renderFloating(activePixels(),width,height,floating,mask=>{floatingMask=mask;});
    }
    return floatingPixels;
  }
  const onionCanvas=document.createElement('canvas');
  let onionKey:unknown[]=[];
  function onionPreview(){
    const before=Number(option('ed-onion-prev').value),after=Number(option('ed-onion-next').value);
    const key=[doc,tabs.get(currentKey)?.revision,activeFrame,before,after];
    if(!key.every((value,index)=>value===onionKey[index])){
      onionKey=key;onionCanvas.width=width;onionCanvas.height=height;
      onionCanvas.getContext('2d')!.putImageData(new ImageData(timeline.computeOnionSkin(doc,activeFrame,before,after,0.28),width,height),0,0);
    }
    return onionCanvas;
  }
  function renderHistogram(){
    const hc=histCanvas(),ctx=hc.getContext('2d')!;
    const {bins,peak}=EditorCore.histogram(previewPixels||activePixels(),width,height,inSelection);
    ctx.clearRect(0,0,hc.width,hc.height);
    ctx.fillStyle=document.documentElement.dataset.theme==='dark'?'#89b8cd':'#2f5d73';
    for(let i=0;i<256;i++){
      const bh=Math.round((bins[i]/peak)*hc.height);
      if(bh>0)ctx.fillRect(i,hc.height-bh,1,bh);
    }
  }
  function renderAll(){flushHistory();renderCanvas();renderHistogram();updateRecolorCount();renderPreview();syncButtons();}
  function resizeCanvas(w:number,h:number,left:number,top:number){
    for(const cel of doc.cels){cel.x+=left;cel.y+=top;}
    width=doc.width=w;height=doc.height=h;
  }
  function trimBounds(){
    const layers=doc.frames.map(frame=>[{visible:true,opacity:1,id:1,name:'',pixels:EditorCore.composeFrame(doc,frame.id,'export')}]);
    return EditorCore.trimBounds(layers,width,height);
  }

  function floodFill(sx:number,sy:number){
    if(viewport&&writable()&&commitCandidate(canvasCandidate(viewport,{x:sx,y:sy},null).candidate))refreshTimeline();
  }
  function pointOf(event:Pick<PointerEvent,'clientX'|'clientY'>,target:EditorCore.Viewport,state:{width:number;height:number;tileFlags:{x:boolean;y:boolean}},unwrapped=false){
    const {width,height,tileFlags}=state,rect=target.plane.getBoundingClientRect();
    const cols=tileFlags.x?3:1;
    const rows=tileFlags.y?3:1;
    const rawX=Math.floor((event.clientX-rect.left)/(rect.width/(width*cols)));
    const rawY=Math.floor((event.clientY-rect.top)/(rect.height/(height*rows)));
    const x=tileFlags.x?(unwrapped?Math.max(-width,Math.min(2*width-1,rawX-width)):((rawX%width)+width)%width):Math.max(0,Math.min(width-1,rawX));
    const y=tileFlags.y?(unwrapped?Math.max(-height,Math.min(2*height-1,rawY-height)):((rawY%height)+height)%height):Math.max(0,Math.min(height-1,rawY));
    return {x,y};
  }

  function recolorTargets(){
    const source=hexToRgb(el<HTMLInputElement>('ed-recolor-src').value);
    const useSelection=el<HTMLSelectElement>('ed-recolor-scope').value==='selection';
    return EditorCore.recolorTargets(activePixels(),width,height,source,(x,y)=>!useSelection||inSelection(x,y));
  }
  function updateRecolorCount(){
    const count=recolorTargets().length;
    el('ed-recolor-count').textContent=t('editor.recolor.affectedCount',{count:count});
  }
  function applyRecolor(){
    if(!writable())return;
    cancelLevelsPreview();
    const hits=recolorTargets();if(!hits.length)return;
    const destination=hexToRgb(el<HTMLInputElement>('ed-recolor-dst').value);
    pushUndo();
    const pixels=activePixels();EditorCore.replaceColors(pixels,hits,destination);writePixels(pixels);refreshTimeline();
  }

  function readLevels(){
    const inB=Number(el<HTMLInputElement>('ed-lv-in-b').value);
    const inW=Math.max(inB+1,Number(el<HTMLInputElement>('ed-lv-in-w').value));
    const gamma=Math.max(0.1,Number(el<HTMLInputElement>('ed-lv-gamma').value));
    const outB=Number(el<HTMLInputElement>('ed-lv-out-b').value);
    const outW=Number(el<HTMLInputElement>('ed-lv-out-w').value);
    return {inB,inW,gamma,outB,outW};
  }
  function computeLevels(){
    return EditorCore.computeLevels(activePixels(),width,height,inSelection,readLevels());
  }
  function previewLevels(){
    levelsActive=true;
    const lv=readLevels();
    el('ed-lv-vals').textContent=t('editor.levels.values',{black:lv.inB,gamma:lv.gamma.toFixed(2),white:lv.inW,outBlack:lv.outB,outWhite:lv.outW});
    previewPixels=computeLevels();
    renderCanvas();renderHistogram();
  }
  function cancelLevelsPreview(){
    if(!levelsActive)return;
    levelsActive=false;previewPixels=null;
    el<HTMLInputElement>('ed-lv-in-b').value='0';
    el<HTMLInputElement>('ed-lv-gamma').value='1';
    el<HTMLInputElement>('ed-lv-in-w').value='255';
    el<HTMLInputElement>('ed-lv-out-b').value='0';
    el<HTMLInputElement>('ed-lv-out-w').value='255';
    el('ed-lv-vals').textContent=t('editor.levels.initialValues');
    renderAll();
  }
  function applyLevels(){
    if(!writable())return;
    if(!previewPixels)previewPixels=computeLevels();
    pushUndo();
    writePixels(previewPixels);
    cancelLevelsPreview();
  }

  function exportDataUrl(){
    return compositeLayers(null).toDataURL('image/png');
  }

  function closePixelFilters(){
    filterPixels=null;filterBounds=null;el<HTMLDetailsElement>('ed-filter-panel').open=false;
  }
  function bindPixelFilters(){
    const panel=el<HTMLDetailsElement>('ed-filter-panel');
    const kind=option('ed-filter-kind');
    const clear=()=>{filterPixels=null;filterBounds=null;};
    const preview=()=>{
      clear();
      if(!panel.open||!currentKey){if(currentKey)renderCanvas();return;}
      const selected=option('ed-filter-selection').checked?selection:null;
      const number=(name:string)=>Number(option(`ed-filter-${name}`).value);
      const checked=(name:string)=>option(`ed-filter-${name}`).checked;
      const source=activePixels();
      panel.querySelectorAll<HTMLElement>('[data-filter]').forEach(node=>{node.hidden=node.dataset.filter!==kind.value;});
      el('ed-filter-scope').hidden=kind.value==='trim';
      const status=el('ed-filter-status');status.textContent='';
      if(kind.value==='outline')filterPixels=EditorCore.outline(source,width,height,selected,[...hexToRgb(option('ed-filter-ink').value),255],number('width'),checked('diagonal'));
      if(kind.value==='color')filterPixels=EditorCore.adjustColor(source,width,height,selected,number('hue'),number('sat'),number('light'),option('ed-filter-color-mode').value==='hsv'?'hsv':'hsl');
      if(kind.value==='dither'){
        const twoColor=checked('two-color');
        const palette=(twoColor?[bgColor,color]:getActivePalette()).map(hexToRgb);
        filterPixels=EditorCore.bayerDither(source,width,height,selected,palette,number('matrix') as 2|4|8,number('strength')/100,twoColor);
      }
      if(kind.value==='trim'){
        const bounds=trimBounds();
        status.textContent=bounds?t('editor.filter.trimBounds',{width:bounds.w,height:bounds.h}):t('editor.filter.noTrimNeeded');
        if(bounds&&(bounds.w!==width||bounds.h!==height))filterBounds=bounds;
      }
      (el('ed-filter-apply') as HTMLButtonElement).disabled=!filterPixels&&!filterBounds;
      renderCanvas();
    };
    panel.oninput=preview;
    panel.ontoggle=preview;
    el('ed-filter-cancel').onclick=()=>{panel.open=false;clear();renderCanvas();};
    el('ed-filter-apply').onclick=()=>{
      if(!writable())return;
      finishFloating(true);cancelLevelsPreview();preview();
      if(filterBounds){
        const bounds=filterBounds;pushFullUndo();
        resizeCanvas(bounds.w,bounds.h,-bounds.x,-bounds.y);selection=null;anchor=null;syncMirrorInputs();
      }else if(filterPixels&&filterPixels.some((byte,index)=>byte!==activePixels()[index])){
        pushUndo();writePixels(filterPixels);
      }
      panel.open=false;clear();renderLayers();renderFrames();renderAll();syncButtons();
    };
  }
  let drawDock:ReturnType<typeof WorkbenchDock.mount>|undefined;
  const isCanvasTab=(tab:WorkbenchDock.Tab)=>tab.kind==='document'||tab.kind==='canvas';
  function persistDrawLayout(layout:WorkbenchDock.Node):WorkbenchDock.Node{
    let hasCanvas=false;
    function visit(node:WorkbenchDock.Node):WorkbenchDock.Node{
      if(!('tabs' in node))return {...node,first:visit(node.first),second:visit(node.second)};
      const tabs=node.tabs.flatMap(tab=>{
        if(!isCanvasTab(tab))return [tab];
        if(hasCanvas)return [];
        hasCanvas=true;
        return [canvasPlaceholder];
      });
      const active=node.tabs.find(tab=>tab.id===node.active);
      return {...node,tabs,active:active&&isCanvasTab(active)?canvasPlaceholder.id:node.active};
    }
    return visit(layout);
  }
  function bindDrawDock(){
    if(drawDock)return;
    const entries=new Map([
      ['palette',{node:el('wb-left'),title:'editor.palette.panel'}],
      ['canvas',{node:el('wb-empty'),title:'dock.canvas'}],
      ['properties',{node:el('wb-right'),title:'editor.colorTools'}],
      ['layers',{node:el('wb-layers-panel'),title:'editor.dock.layersAndTimeline'}],
      ['resources',{node:el('wb-resources-panel'),title:'editor.dock.resourcePicker'}],
    ]);
    const group=(...ids:string[]):WorkbenchDock.Node=>({tabs:ids.map(id=>({id,kind:id})),active:ids[0]});
    const documentGroup=():WorkbenchDock.Node=>{
      const tabs=[...dockDocuments.keys()].map(id=>({id,kind:'document'}));
      return tabs.length?{tabs,active:viewport?.id??tabs[0].id}:group('canvas');
    };
    drawDock=WorkbenchDock.mount(el('draw-dock'),{
      storageKey:'layout:dock:draw',
      initial:()=>({axis:'y',ratio:.7,
        first:{axis:'x',ratio:.18,first:group('palette'),
          second:{axis:'x',ratio:.74,first:documentGroup(),second:group('properties')}},
        second:group('layers','resources'),
      }),
      persist:persistDrawLayout,
      valid:tab=>tab.kind==='document'?dockDocuments.has(tab.id):tab.id===tab.kind&&entries.has(tab.id),
      title:tab=>{
        const doc=dockDocuments.get(tab.id);
        return doc?doc.displayName??(doc.key.split('/').pop()||doc.key):t(entries.get(tab.id)!.title);
      },
      content:tab=>dockDocuments.get(tab.id)?.viewport.root??entries.get(tab.id)!.node,
      canAdd:isCanvasTab,
      add:tab=>{drawDock?.activate(tab.id);newFileHandler?.();},
      canDrop:(tab,target)=>isCanvasTab(tab)?target.some(isCanvasTab):target.some(entry=>!isCanvasTab(entry)),
      dirty:tab=>{const document=dockDocuments.get(tab.id);return Boolean(document&&EditorCore.needsDocumentSave(document));},
      canClose:tab=>tab.kind==='document',
      onBeforeClose:tab=>canCloseDocument(dockDocuments.get(tab.id)!),
      replacementOnClose:()=>tabs.size===1?canvasPlaceholder:undefined,
      disposeTab:tab=>{
        const document=dockDocuments.get(tab.id);
        if(!document)return;
        if(currentKey===document.key)clearActiveDocument();
        document.viewport.dispose();
        tabs.delete(document.key);dockDocuments.delete(tab.id);
      },
      onActivate:tab=>{
        const document=dockDocuments.get(tab.id);
        if(document)activateTab(document.key);
        else if(!currentKey&&tabs.size){
          const available=[...tabs.values()].find(item=>item.viewport.root.getClientRects().length)??tabs.values().next().value!;
          drawDock?.activate(available.viewport.id);
        }
      },
    });
    if([...entries.keys()].some(id=>!drawDock!.tabs().some(tab=>tab.id===id)))drawDock.reset();
  }

  function bindEvents(){
    bindDrawDock();
    bindPixelFilters();
    const options=el<HTMLTemplateElement>('ed-m1-options');
    if(!el('ed-brush-size')){
      const controls=options.content.cloneNode(true) as DocumentFragment;
      window.i18n.apply(controls);
      el('wb-shared-tools').append(controls);
      window.uiDropdown.enhanceAll(el('wb-shared-tools'));
    }
    el('ed-brush-grab').onclick=()=>{
      if(!selection)return;
      const {bbox,mask}=selection;if(bbox.w>64||bbox.h>64)return;
      customBrush=Array.from(mask.entries()).filter(([,selected])=>selected).map(([index])=>({x:index%bbox.w-Math.floor(bbox.w/2),y:Math.floor(index/bbox.w)-Math.floor(bbox.h/2)}));
      option('ed-brush-shape').value='custom';
    };
    option('ed-rotate').oninput=()=>{const item=beginFloating();if(item){item.angle=Number(option('ed-rotate').value)||0;renderCanvas();}};
    option('ed-transform-scale').oninput=()=>{const item=beginFloating();if(item){item.scale=Math.max(0.1,Math.min(8,Number(option('ed-transform-scale').value)||1));renderCanvas();}};
    el('ed-transform-ok').onclick=()=>finishFloating(true);
    el('ed-transform-cancel').onclick=()=>finishFloating(false);
    el('ed-selection-crop').onclick=()=>{
      if(!selection||floating||referenceClipboard||overlayReference())return;
      cancelViewportGesture();
      flushHistory();
      const {bbox}=selection,before=timeline.canvasGeometry(doc),selectionBefore=selection;
      resizeCanvas(bbox.w,bbox.h,-bbox.x,-bbox.y);selection=null;anchor=null;
      tabs.get(currentKey)?.history.push({kind:'canvas',before,after:timeline.canvasGeometry(doc),selection:{before:selectionBefore,after:null}});
      markDirty();refreshTimeline();
    };
    if(initialized)return;initialized=true;bindTimeline();bindShortcuts();void loadShortcuts();bindToolSlots();
    document.querySelectorAll<HTMLButtonElement>('[data-selection-mode]').forEach(button=>{
      button.onclick=()=>{
        selectionMode=button.dataset.selectionMode as EditorCore.SelectionMode;
        document.querySelectorAll('[data-selection-mode]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
      };
    });
    document.querySelectorAll<HTMLButtonElement>('[data-selection-command]').forEach(button=>{
      button.onclick=()=>selectionCommand(button.dataset.selectionCommand as Parameters<typeof selectionCommand>[0]);
    });
    el('ed-gesture-confirm').onclick=()=>confirmStagedGesture();
    el('ed-gesture-cancel').onclick=cancelViewportGesture;
    el<HTMLInputElement>('ed-color').oninput=e=>setColor((e.target as HTMLInputElement).value);
    el<HTMLInputElement>('ed-hex').onchange=e=>setColor((e.target as HTMLInputElement).value.trim());
    bindSharedTools();
  }
  function fitView(){
    if(!viewport)return;
    viewport.panX=0;viewport.panY=0;
    viewport.wrap.style.transform='';
    viewport.stage.scrollTo(0,0);
    applyZoom(computeFitZoom(width,height),null);
  }
  let openSpriteSizeDialog:()=>void,openCanvasSizeDialog:()=>void;
  function bindViewportBar(target:EditorCore.Viewport){
    const el=<T extends HTMLElement=HTMLElement>(id:string)=>(target.element<T>(id)??document.getElementById(id)) as T;
    el('ed-flip-x').onclick=()=>{const item=beginFloating();if(item){item.flipX=!item.flipX;renderCanvas();}};
    el('ed-flip-y').onclick=()=>{const item=beginFloating();if(item){item.flipY=!item.flipY;renderCanvas();}};
    const zoomInput=el<HTMLInputElement>('ed-zoom-input');
    const commitZoomInput=()=>{
      const parsed=parseZoomInput(zoomInput.value);
      if(parsed!==null)applyZoom(parsed);
      else syncZoomUI();
    };
    zoomInput.onchange=commitZoomInput;
    zoomInput.onkeydown=e=>{
      if(e.key==='Enter'){e.preventDefault();commitZoomInput();zoomInput.blur();}
      else if(e.key==='Escape'){syncZoomUI();zoomInput.blur();}
    };
    zoomInput.onfocus=()=>zoomInput.select();
    el('ed-zoom-in').onclick=()=>stepZoom(1);
    el('ed-zoom-out').onclick=()=>stepZoom(-1);
    el('ed-zoom-preset-btn').onclick=e=>{e.stopPropagation();toggleBarMenu('ed-zoom-menu');};
    for(const zbtn of Array.from(el('ed-zoom-menu').querySelectorAll<HTMLButtonElement>('button[data-zoom]'))){
      zbtn.onclick=()=>{
        const v=Number(zbtn.dataset.zoom);
        if(Number.isFinite(v)&&v>0)applyZoom(v);
        el('ed-zoom-menu').hidden=true;
      };
    }
    const fitBtn=el('ed-fit');if(fitBtn)fitBtn.onclick=fitView;
    el<HTMLInputElement>('ed-grid').onchange=e=>{showGrid=(e.target as HTMLInputElement).checked;renderCanvas();};
    const toggleBarMenu=(menuId:string)=>{
      const node=el(menuId),next=!node.hidden;
      closePalPopovers();
      node.hidden=next;
    };
    const syncMirrorUI=()=>{
      const parts:string[]=[];
      if(mirrorFlags.x)parts.push('X');
      if(mirrorFlags.y)parts.push('Y');
      if(mirrorFlags.d1)parts.push('\\');
      if(mirrorFlags.d2)parts.push('/');
      el('ed-mirror-tag').textContent=parts.length?parts.join('+'):t('editor.mirror.off');
      el('ed-mirror-btn').classList.toggle('active',parts.length>0);
      renderCanvas();
    };
    el('ed-mirror-btn').onclick=e=>{e.stopPropagation();toggleBarMenu('ed-mirror-menu');};
    el<HTMLInputElement>('ed-mir-x').onchange=e=>{mirrorFlags.x=(e.target as HTMLInputElement).checked;syncMirrorUI();};
    el<HTMLInputElement>('ed-mir-y').onchange=e=>{mirrorFlags.y=(e.target as HTMLInputElement).checked;syncMirrorUI();};
    el<HTMLInputElement>('ed-mir-d1').onchange=e=>{mirrorFlags.d1=(e.target as HTMLInputElement).checked;syncMirrorUI();};
    el<HTMLInputElement>('ed-mir-d2').onchange=e=>{mirrorFlags.d2=(e.target as HTMLInputElement).checked;syncMirrorUI();};
    el<HTMLInputElement>('ed-mir-ax').onchange=e=>{
      const v=parseFloat((e.target as HTMLInputElement).value);
      mirrorAxisX=Number.isFinite(v)?Math.max(0,Math.min(width,Math.round(v*2)/2)):width/2;
      syncMirrorInputs();renderCanvas();
    };
    el<HTMLInputElement>('ed-mir-ay').onchange=e=>{
      const v=parseFloat((e.target as HTMLInputElement).value);
      mirrorAxisY=Number.isFinite(v)?Math.max(0,Math.min(height,Math.round(v*2)/2)):height/2;
      syncMirrorInputs();renderCanvas();
    };
    el('ed-mir-center').onclick=()=>{
      const mb=getActiveMirrorBounds()||{x:0,y:0,w:width,h:height};
      mirrorAxisX=Math.round((mb.x+mb.w/2)*2)/2;
      mirrorAxisY=Math.round((mb.y+mb.h/2)*2)/2;
      syncMirrorInputs();renderCanvas();
    };
    for(const r of Array.from(target.root.querySelectorAll<HTMLInputElement>('input[name$="-ed-mir-scope"]'))){
      r.onchange=()=>{
        if(!r.checked)return;
        mirrorScope=r.value as MirrorScope;
        if(mirrorScope==='custom'&&mirrorBounds.w===16&&mirrorBounds.h===16&&(width!==16||height!==16)){
          mirrorBounds={x:0,y:0,w:width,h:height};
        }
        syncMirrorInputs();renderCanvas();
      };
    }
    const bindMirBound=(id:string,key:'x'|'y'|'w'|'h')=>{
      el<HTMLInputElement>(id).onchange=e=>{
        const v=parseInt((e.target as HTMLInputElement).value,10);
        if(Number.isFinite(v))mirrorBounds[key]=v;
        syncMirrorInputs();renderCanvas();
      };
    };
    bindMirBound('ed-mir-bx','x');bindMirBound('ed-mir-by','y');bindMirBound('ed-mir-bw','w');bindMirBound('ed-mir-bh','h');
    el('ed-mir-from-sel').onclick=()=>{
      if(!selection)return;
      mirrorBounds={...selection.bbox};
      mirrorAxisX=Math.round((mirrorBounds.x+mirrorBounds.w/2)*2)/2;
      mirrorAxisY=Math.round((mirrorBounds.y+mirrorBounds.h/2)*2)/2;
      syncMirrorInputs();renderCanvas();
    };
    el('ed-mir-center-bounds').onclick=()=>{
      const b=clampMirrorBounds(mirrorBounds);
      mirrorAxisX=Math.round((b.x+b.w/2)*2)/2;
      mirrorAxisY=Math.round((b.y+b.h/2)*2)/2;
      syncMirrorInputs();renderCanvas();
    };

    const syncTileUI=()=>{
      const tag=(tileFlags.x&&tileFlags.y)?'XY':tileFlags.x?'X':tileFlags.y?'Y':t('editor.mirror.off');
      el('ed-tile-tag').textContent=tag;
      el('ed-tile-btn').classList.toggle('active',tileFlags.x||tileFlags.y);
      renderCanvas();
    };
    el('ed-tile-btn').onclick=e=>{e.stopPropagation();toggleBarMenu('ed-tile-menu');};
    el<HTMLInputElement>('ed-tile-x').onchange=e=>{tileFlags.x=(e.target as HTMLInputElement).checked;syncTileUI();};
    el<HTMLInputElement>('ed-tile-y').onchange=e=>{tileFlags.y=(e.target as HTMLInputElement).checked;syncTileUI();};

    const syncAtlasUI=()=>{
      el('ed-atlas-tag').textContent=atlasOn?`${atlasW}×${atlasH}`:t('editor.mirror.off');
      el('ed-atlas-btn').classList.toggle('active',atlasOn);
      el('ed-atlas-export').hidden=!atlasOn;
      renderCanvas();
    };
    el('ed-atlas-btn').onclick=e=>{e.stopPropagation();toggleBarMenu('ed-atlas-menu');};
    el<HTMLInputElement>('ed-atlas-on').onchange=e=>{atlasOn=(e.target as HTMLInputElement).checked;syncAtlasUI();};
    el<HTMLInputElement>('ed-atlas-w').onchange=e=>{atlasW=Math.max(2,Math.min(512,Math.round(Number((e.target as HTMLInputElement).value)||16)));(e.target as HTMLInputElement).value=String(atlasW);if(atlasOn)syncAtlasUI();};
    el<HTMLInputElement>('ed-atlas-h').onchange=e=>{atlasH=Math.max(2,Math.min(512,Math.round(Number((e.target as HTMLInputElement).value)||16)));(e.target as HTMLInputElement).value=String(atlasH);if(atlasOn)syncAtlasUI();};
    for(const pbtn of Array.from(el('ed-atlas-menu').querySelectorAll<HTMLButtonElement>('button[data-atlas-preset]'))){
      pbtn.onclick=()=>{
        const s=Number(pbtn.dataset.atlasPreset)||16;
        atlasW=s;atlasH=s;atlasOn=true;
        el<HTMLInputElement>('ed-atlas-on').checked=true;
        el<HTMLInputElement>('ed-atlas-w').value=String(s);
        el<HTMLInputElement>('ed-atlas-h').value=String(s);
        syncAtlasUI();
      };
    }
    // Sprite Size & Canvas Size dialogs
    el('ed-size-btn').onclick=e=>{e.stopPropagation();toggleBarMenu('ed-size-menu');};
    const epx2x=(src:Uint8ClampedArray,sw:number,sh:number)=>{
      const dw=sw*2,dh=sh*2,out=new Uint8ClampedArray(dw*dh*4);
      const eq=(i1:number,i2:number)=>src[i1]===src[i2]&&src[i1+1]===src[i2+1]&&src[i1+2]===src[i2+2]&&src[i1+3]===src[i2+3];
      const cp=(di:number,si:number)=>{out[di]=src[si];out[di+1]=src[si+1];out[di+2]=src[si+2];out[di+3]=src[si+3];};
      for(let y=0;y<sh;y++)for(let x=0;x<sw;x++){
        const p=(y*sw+x)*4;
        const a=(Math.max(0,y-1)*sw+x)*4,b=(y*sw+Math.min(sw-1,x+1))*4;
        const c=(y*sw+Math.max(0,x-1))*4,d=(Math.min(sh-1,y+1)*sw+x)*4;
        const p1=(eq(c,a)&&!eq(c,d)&&!eq(a,b))?a:p;
        const p2=(eq(a,b)&&!eq(a,c)&&!eq(b,d))?b:p;
        const p3=(eq(d,c)&&!eq(d,b)&&!eq(c,a))?c:p;
        const p4=(eq(b,d)&&!eq(b,a)&&!eq(d,c))?d:p;
        cp(((y*2)*dw+x*2)*4,p1);cp(((y*2)*dw+x*2+1)*4,p2);
        cp(((y*2+1)*dw+x*2)*4,p3);cp(((y*2+1)*dw+x*2+1)*4,p4);
      }
      return {data:out,w:dw,h:dh};
    };
    const eagle2x=(src:Uint8ClampedArray,sw:number,sh:number)=>{
      const dw=sw*2,dh=sh*2,out=new Uint8ClampedArray(dw*dh*4);
      const at=(x:number,y:number)=>(Math.max(0,Math.min(sh-1,y))*sw+Math.max(0,Math.min(sw-1,x)))*4;
      const eq=(i1:number,i2:number)=>src[i1]===src[i2]&&src[i1+1]===src[i2+1]&&src[i1+2]===src[i2+2]&&src[i1+3]===src[i2+3];
      const cp=(di:number,si:number)=>{out[di]=src[si];out[di+1]=src[si+1];out[di+2]=src[si+2];out[di+3]=src[si+3];};
      for(let y=0;y<sh;y++)for(let x=0;x<sw;x++){
        const c=at(x,y),s=at(x-1,y-1),t=at(x,y-1),u=at(x+1,y-1),v=at(x-1,y),w2=at(x+1,y),x2=at(x-1,y+1),y2=at(x,y+1),z=at(x+1,y+1);
        cp(((y*2)*dw+x*2)*4,(eq(v,s)&&eq(s,t))?s:c);
        cp(((y*2)*dw+x*2+1)*4,(eq(t,u)&&eq(u,w2))?u:c);
        cp(((y*2+1)*dw+x*2)*4,(eq(v,x2)&&eq(x2,y2))?x2:c);
        cp(((y*2+1)*dw+x*2+1)*4,(eq(w2,z)&&eq(z,y2))?z:c);
      }
      return {data:out,w:dw,h:dh};
    };
    const resamplePixels=(src:Uint8ClampedArray<ArrayBuffer>,sw:number,sh:number,dw:number,dh:number,algo:string):Uint8ClampedArray<ArrayBuffer>=>{
      let cur:Uint8ClampedArray=src,cw=sw,ch=sh;
      if(algo==='epx'||algo==='eagle'){
        const fn=algo==='epx'?epx2x:eagle2x;
        while(cw*2<=dw&&ch*2<=dh){const r=fn(cur,cw,ch);cur=r.data;cw=r.w;ch=r.h;}
      }
      if(cw===dw&&ch===dh)return new Uint8ClampedArray(cur);
      const out=new Uint8ClampedArray(dw*dh*4);
      if(algo==='bilinear'){
        const c1=document.createElement('canvas');c1.width=cw;c1.height=ch;
        c1.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(cur),cw,ch),0,0);
        const c2=document.createElement('canvas');c2.width=dw;c2.height=dh;
        const ctx2=c2.getContext('2d')!;ctx2.imageSmoothingEnabled=true;ctx2.imageSmoothingQuality='high';
        ctx2.drawImage(c1,0,0,dw,dh);
        return new Uint8ClampedArray(ctx2.getImageData(0,0,dw,dh).data);
      }
      for(let y=0;y<dh;y++){
        const sy=Math.min(ch-1,Math.floor((y*ch)/dh));
        for(let x=0;x<dw;x++){
          const sx=Math.min(cw-1,Math.floor((x*cw)/dw));
          const si=(sy*cw+sx)*4,di=(y*dw+x)*4;
          out[di]=cur[si];out[di+1]=cur[si+1];out[di+2]=cur[si+2];out[di+3]=cur[si+3];
        }
      }
      return out;
    };
    const spriteSizeDialog=()=>{
      closePalPopovers();
      if(!currentKey)return;
      const dlg=el<HTMLDialogElement>('sprite-size-dialog');
      const wIn=el<HTMLInputElement>('ss-w'),hIn=el<HTMLInputElement>('ss-h');
      const pwIn=el<HTMLInputElement>('ss-pw'),phIn=el<HTMLInputElement>('ss-ph');
      const lock=el<HTMLInputElement>('ss-lock');
      wIn.value=String(width);hIn.value=String(height);
      pwIn.value='100';phIn.value='100';
      const syncFromPx=(changed:'w'|'h')=>{
        let nw=Math.max(1,Math.min(2048,Math.round(Number(wIn.value)||width)));
        let nh=Math.max(1,Math.min(2048,Math.round(Number(hIn.value)||height)));
        if(lock.checked){
          if(changed==='w'){nh=Math.max(1,Math.min(2048,Math.round(nw*(height/width))));hIn.value=String(nh);}
          else{nw=Math.max(1,Math.min(2048,Math.round(nh*(width/height))));wIn.value=String(nw);}
        }
        pwIn.value=String(Math.round((nw/width)*100));
        phIn.value=String(Math.round((nh/height)*100));
      };
      const syncFromPct=(changed:'w'|'h')=>{
        const pw=Math.max(1,Math.min(10000,Number(pwIn.value)||100));
        const ph=Math.max(1,Math.min(10000,Number(phIn.value)||100));
        const p=changed==='w'?pw:ph;
        if(lock.checked){pwIn.value=String(p);phIn.value=String(p);}
        const nw=Math.max(1,Math.min(2048,Math.round(width*((lock.checked?p:pw)/100))));
        const nh=Math.max(1,Math.min(2048,Math.round(height*((lock.checked?p:ph)/100))));
        wIn.value=String(nw);hIn.value=String(nh);
      };
      wIn.oninput=()=>syncFromPx('w');hIn.oninput=()=>syncFromPx('h');
      pwIn.oninput=()=>syncFromPct('w');phIn.oninput=()=>syncFromPct('h');
      el('ss-close').onclick=()=>dlg.close();
      el('ss-cancel').onclick=()=>dlg.close();
      el('ss-ok').onclick=()=>{
        const nw=Math.max(1,Math.min(2048,Math.round(Number(wIn.value)||width)));
        const nh=Math.max(1,Math.min(2048,Math.round(Number(hIn.value)||height)));
        const algo=el<HTMLSelectElement>('ss-algo').value;
        dlg.close();
        if(nw===width&&nh===height)return;
        cancelLevelsPreview();pushFullUndo();
        for(const buffer of doc.buffers){
          const bw=Math.max(1,Math.round(buffer.width*nw/width)),bh=Math.max(1,Math.round(buffer.height*nh/height));
          buffer.rgba=resamplePixels(buffer.rgba,buffer.width,buffer.height,bw,bh,algo);buffer.width=bw;buffer.height=bh;
        }
        for(const cel of doc.cels){cel.x=Math.round(cel.x*nw/width);cel.y=Math.round(cel.y*nh/height);}
        resizeCanvas(nw,nh,0,0);selection=null;
        renderLayers();renderFrames();fitView();renderAll();
      };
      if(!dlg.open)dlg.showModal();
    };
    el('ed-open-sprite-size').onclick=spriteSizeDialog;

    let csAnchorX=1,csAnchorY=1;
    const canvasSizeDialog=()=>{
      closePalPopovers();
      if(!currentKey)return;
      const dlg=el<HTMLDialogElement>('canvas-size-dialog');
      const wIn=el<HTMLInputElement>('cs-w'),hIn=el<HTMLInputElement>('cs-h');
      const lIn=el<HTMLInputElement>('cs-left'),tIn=el<HTMLInputElement>('cs-top'),rIn=el<HTMLInputElement>('cs-right'),bIn=el<HTMLInputElement>('cs-bottom');
      wIn.value=String(width);hIn.value=String(height);
      lIn.value='0';tIn.value='0';rIn.value='0';bIn.value='0';
      const syncBordersFromSize=()=>{
        const nw=Math.max(1,Math.min(2048,Math.round(Number(wIn.value)||width)));
        const nh=Math.max(1,Math.min(2048,Math.round(Number(hIn.value)||height)));
        const dw=nw-width,dh=nh-height;
        const left=csAnchorX===0?0:csAnchorX===1?Math.floor(dw/2):dw;
        const top=csAnchorY===0?0:csAnchorY===1?Math.floor(dh/2):dh;
        lIn.value=String(left);rIn.value=String(dw-left);
        tIn.value=String(top);bIn.value=String(dh-top);
      };
      const syncSizeFromBorders=()=>{
        const left=Math.round(Number(lIn.value)||0),right=Math.round(Number(rIn.value)||0);
        const top=Math.round(Number(tIn.value)||0),bottom=Math.round(Number(bIn.value)||0);
        wIn.value=String(Math.max(1,Math.min(2048,width+left+right)));
        hIn.value=String(Math.max(1,Math.min(2048,height+top+bottom)));
      };
      for(const abtn of Array.from(document.querySelectorAll<HTMLButtonElement>('#cs-anchor button'))){
        abtn.classList.toggle('active',Number(abtn.dataset.ax)===csAnchorX&&Number(abtn.dataset.ay)===csAnchorY);
        abtn.onclick=()=>{
          csAnchorX=Number(abtn.dataset.ax)||0;csAnchorY=Number(abtn.dataset.ay)||0;
          for(const b2 of Array.from(document.querySelectorAll<HTMLButtonElement>('#cs-anchor button'))){
            b2.classList.toggle('active',b2===abtn);
          }
          syncBordersFromSize();
        };
      }
      wIn.oninput=syncBordersFromSize;hIn.oninput=syncBordersFromSize;
      lIn.oninput=syncSizeFromBorders;tIn.oninput=syncSizeFromBorders;rIn.oninput=syncSizeFromBorders;bIn.oninput=syncSizeFromBorders;
      el('cs-close').onclick=()=>dlg.close();
      el('cs-cancel').onclick=()=>dlg.close();
      el('cs-ok').onclick=()=>{
        const left=Math.round(Number(lIn.value)||0),top=Math.round(Number(tIn.value)||0);
        const nw=Math.max(1,Math.min(2048,Math.round(Number(wIn.value)||width)));
        const nh=Math.max(1,Math.min(2048,Math.round(Number(hIn.value)||height)));
        dlg.close();
        if(nw===width&&nh===height&&left===0&&top===0)return;
        cancelLevelsPreview();pushFullUndo();
        resizeCanvas(nw,nh,left,top);selection=null;
        renderLayers();renderFrames();fitView();renderAll();
      };
      if(!dlg.open)dlg.showModal();
    };
    el('ed-open-canvas-size').onclick=canvasSizeDialog;
    openSpriteSizeDialog=spriteSizeDialog;
    openCanvasSizeDialog=canvasSizeDialog;
    el('ed-atlas-export').onclick=async()=>{
      if(!atlasOn||atlasW<2||atlasH<2||!currentKey)return;
      const comp=drawFrame(scratchCanvas,doc,frameId(),'export');
      const cols=Math.floor(width/atlasW),rows=Math.floor(height/atlasH);
      const slices:{name:string;dataUrl:string}[]=[];
      const base=currentKey.split('/').pop()!.replace(/\.png$/i,'');
      const tmp=document.createElement('canvas');tmp.width=atlasW;tmp.height=atlasH;
      const tctx=tmp.getContext('2d')!;
      for(let r=0;r<rows;r++){
        for(let c=0;c<cols;c++){
          tctx.clearRect(0,0,atlasW,atlasH);
          tctx.drawImage(comp,c*atlasW,r*atlasH,atlasW,atlasH,0,0,atlasW,atlasH);
          const d=tctx.getImageData(0,0,atlasW,atlasH).data;
          let hasAlpha=false;
          for(let i=3;i<d.length;i+=4){if(d[i]>0){hasAlpha=true;break;}}
          if(hasAlpha)slices.push({name:`${base}_${r}_${c}.png`,dataUrl:tmp.toDataURL('image/png')});
        }
      }
      if(!slices.length)return;
      await (window as any).studio.exportSlices(slices);
    };
    el<HTMLSelectElement>('ed-compare').onchange=e=>{
      compareMode=(e.target as HTMLSelectElement).value as 'off'|'side'|'overlay';
      referenceClipboard=false;referenceSelection=null;referenceGesture=null;
      el('ed-overlay-wrap').hidden=compareMode!=='overlay';
      if(compareMode==='side')fitView();
      renderCanvas();
    };
    el<HTMLSelectElement>('ed-compare-target').onchange=()=>{referenceClipboard=overlayReference();renderCanvas();};
    el<HTMLInputElement>('ed-overlay-alpha').oninput=e=>{overlayAlpha=Number((e.target as HTMLInputElement).value)/100;renderCanvas();};
  }
  function bindSharedTools(){
    el<HTMLSelectElement>('wb-palette-select').onchange=e=>{activePaletteId=(e.target as HTMLSelectElement).value;renderPaletteUI();};
    el('ed-pal-lock').onclick=()=>{
      palLocked=!palLocked;
      const btn=el('ed-pal-lock');
      btn.setAttribute('aria-pressed',String(palLocked));
      btn.dataset.icon=palLocked?'lock':'unlock';
      btn.innerHTML=(window as any).i18n?.icon(palLocked?'lock':'unlock')||'';
      renderPaletteUI();
    };
    const bindPop=(btnId:string,menuId:string)=>{
      el(btnId).onclick=e=>{
        e.stopPropagation();
        const m=el(menuId),was=m.hidden;
        closePalPopovers();m.hidden=!was;
      };
    };
    bindPop('ed-pal-sort-btn','ed-pal-sort-menu');
    bindPop('ed-pal-preset-btn','ed-pal-preset-menu');
    bindPop('ed-pal-menu-btn','ed-pal-menu');
    window.addEventListener('click',e=>{
      if(!(e.target as HTMLElement|null)?.closest?.('.pal-pop-wrap,.bar-pop-wrap'))closePalPopovers();
    });
    el('ed-pal-sort-hue').onclick=()=>{
      const cols=getActivePalette();
      cols.sort((a,b)=>{const ha=rgbToHsv(...hexToRgb(a)),hb=rgbToHsv(...hexToRgb(b));return ha.h-hb.h||ha.v-hb.v;});
      closePalPopovers();renderPaletteUI();
    };
    el('ed-pal-sort-luma').onclick=()=>{
      const cols=getActivePalette();
      const lum=(hex:string)=>{const [r,g,b]=hexToRgb(hex);return 0.299*r+0.587*g+0.114*b;};
      cols.sort((a,b)=>lum(a)-lum(b));
      closePalPopovers();renderPaletteUI();
    };
    el('ed-pal-sort-rev').onclick=()=>{getActivePalette().reverse();closePalPopovers();renderPaletteUI();};
    el('ed-pal-grad').onclick=()=>{
      const [r1,g1,b1]=hexToRgb(color),[r2,g2,b2]=hexToRgb(bgColor);
      const cols:string[]=[];
      for(let i=0;i<12;i++){
        const t=i/11;
        cols.push(rgbToHex(Math.round(r1+(r2-r1)*t),Math.round(g1+(g2-g1)*t),Math.round(b1+(b2-b1)*t)));
      }
      const id='grad-temp';
      palettes=palettes.filter(p=>p.id!==id);
      palettes.unshift({id,name:t('editor.palette.foregroundBackgroundGradient'),colors:cols});
      activePaletteId=id;fgIdx=0;bgIdx=11;closePalPopovers();renderPaletteUI();
    };
    // Palette swatch size, picker mode, save preset, set default
    const palGrid=el('wb-palette');
    palGrid.dataset.size=palSwatchSize;
    for(const sbtn of Array.from(document.querySelectorAll<HTMLButtonElement>('#ed-pal-menu button[data-pal-size]'))){
      sbtn.onclick=()=>{
        const sz=(sbtn.dataset.palSize||'m') as 's'|'m'|'l';
        palSwatchSize=sz;palGrid.dataset.size=sz;
        for(const b2 of Array.from(document.querySelectorAll<HTMLButtonElement>('#ed-pal-menu button[data-pal-size]')))b2.classList.toggle('checked',b2===sbtn);
        closePalPopovers();
      };
    }
    for(const mbtn of Array.from(document.querySelectorAll<HTMLButtonElement>('#ed-pal-menu button[data-pm]'))){
      mbtn.onclick=()=>{
        pickerMode=(mbtn.dataset.pm||'tint') as typeof pickerMode;
        for(const b2 of Array.from(document.querySelectorAll<HTMLButtonElement>('#ed-pal-menu button[data-pm]')))b2.classList.toggle('checked',b2===mbtn);
        hueRendered=false;renderColorPicker();closePalPopovers();
      };
    }
    el('ed-pal-save-preset').onclick=()=>{
      closePalPopovers();
      const box=el('ed-save-pal-box');box.hidden=false;
      const inp=el<HTMLInputElement>('ed-save-pal-name');
      const cur=palettes.find(p=>p.id===activePaletteId);
      inp.value=cur?cur.name:t('editor.palette.custom');inp.focus();inp.select();
    };
    el('ed-save-pal-cancel').onclick=()=>{el('ed-save-pal-box').hidden=true;};
    el('ed-save-pal-ok').onclick=async()=>{
      const name=el<HTMLInputElement>('ed-save-pal-name').value.trim()||t('editor.palette.custom');
      const cols=getActivePalette();
      const res=await (window as any).studio.saveCustomPalette(name,cols).catch(()=>null);
      if(res?.ok&&res.value?.list){setPalettes(res.value.list);const last=res.value.list[res.value.list.length-1];if(last){activePaletteId=last.id;renderPaletteUI();}}
      el('ed-save-pal-box').hidden=true;
    };
    el('ed-pal-set-default').onclick=()=>{
      try{localStorage.setItem('rpm-default-palette',activePaletteId);}catch{}
      closePalPopovers();
    };
    el('ed-pal-card-toggle').onclick=()=>{const box=el('ed-card-box');box.hidden=!box.hidden;closePalPopovers();};
    el('ed-pal-dir').onclick=()=>{closePalPopovers();if(openPalettesDirHandler)openPalettesDirHandler();};
    el('ed-pal-gpl').onclick=async()=>{
      closePalPopovers();
      const data=await (window as any).studio.importGplPalette().catch(()=>null);
      if(data?.list){setPalettes(data.list);const last=data.list[data.list.length-1];if(last){activePaletteId=last.id;renderPaletteUI();}}
    };
    el('ed-card-gen').onclick=async()=>{
      const a=el<HTMLInputElement>('ed-card-a').value,b=el<HTMLInputElement>('ed-card-b').value;
      const data=await (window as any).studio.savePaletteCard(t('editor.palette.cardName',{start:a,end:b}),a,b,12).catch(()=>null);
      if(data?.list){setPalettes(data.list);const last=data.list[data.list.length-1];if(last){activePaletteId=last.id;renderPaletteUI();}}
      el('ed-card-box').hidden=true;
    };
    el('ed-pal-extract').onclick=()=>{
      closePalPopovers();
      if(!currentKey)return;
      const comp=compositeLayers(null);
      const data=comp.getContext('2d')!.getImageData(0,0,width,height).data;
      const seen=new Set<string>();const cols:string[]=[];
      for(let i=0;i<data.length;i+=4){
        if(data[i+3]<128)continue;
        const hex=rgbToHex(data[i],data[i+1],data[i+2]);
        if(!seen.has(hex)){seen.add(hex);cols.push(hex);if(cols.length>=32)break;}
      }
      if(!cols.length)return;
      const id='extracted';
      palettes=palettes.filter(p=>p.id!==id);
      palettes.unshift({id,name:t('editor.palette.extracted'),colors:cols});
      activePaletteId=id;renderPaletteUI();
    };
    el('ed-palswap-apply').onclick=()=>{
      if(!currentKey)return;
      const palColors=getActivePalette().map(hexToRgb);
      if(!palColors.length)return;
      const mode=el<HTMLSelectElement>('ed-palswap-mode').value;
      const scope=el<HTMLSelectElement>('ed-palswap-scope').value;
      if(!writable())return;cancelLevelsPreview();pushUndo();
      const pixels=activePixels();EditorCore.mapPalette(pixels,width,height,palColors,mode,(x,y)=>scope!=='selection'||inSelection(x,y));writePixels(pixels);
      renderLayers();renderFrames();renderAll();
    };
    el('ed-anim-play').onclick=()=>{
      if(animTimer){stopAnim();return;}
      const order=timeline.getTagPlaybackOrder(doc,tagId||undefined);if(!order.length)return;
      const btn=el('ed-anim-play');
      const ic=window.i18n?.icon('pause');if(ic)btn.innerHTML=ic;
      btn.setAttribute('aria-pressed','true');
      el('ed-preview').hidden=false;
      let cursor=0;const tick=()=>{previewFrame=order[cursor++%order.length];const frame=doc.frames.find(item=>item.id===previewFrame);if(!frame){stopAnim();return;}renderPreview();animTimer=window.setTimeout(tick,frame.durationMs);};tick();
    };
    el('ed-anim-onion').onclick=()=>{
      onionSkin=!onionSkin;
      el('ed-anim-onion').setAttribute('aria-pressed',String(onionSkin));
      renderCanvas();
    };
    el<HTMLInputElement>('ed-anim-ft').onchange=e=>{
      setDuration(Number((e.target as HTMLInputElement).value)*50);
    };
    el('ed-anim-add').onclick=()=>{
      if(!currentKey)return;
      editStructure(()=>{timeline.addFrame(doc,{id:uid('frame'),durationMs:doc.frames[activeFrame].durationMs},activeFrame+1);activeFrame++;});
    };
    el('ed-anim-dup').onclick=()=>{
      if(!currentKey)return;
      editStructure(()=>{timeline.duplicateFrame(doc,frameId(),uid('frame'));activeFrame++;});
    };
    el('ed-anim-del').onclick=()=>{
      if(!currentKey||doc.frames.length<=1)return;
      editStructure(()=>{timeline.removeFrame(doc,frameId());activeFrame=Math.max(0,activeFrame-1);});
    };
    renderPaletteUI();
    el('ed-undo').onclick=undo;
    el('ed-redo').onclick=redo;
    el('ed-clear-sel').onclick=deselect;
    el('ed-recolor-pick').onclick=()=>{el<HTMLInputElement>('ed-recolor-src').value=color;updateRecolorCount();};
    el<HTMLInputElement>('ed-recolor-src').oninput=updateRecolorCount;
    el<HTMLSelectElement>('ed-recolor-scope').onchange=updateRecolorCount;
    el('ed-recolor-apply').onclick=applyRecolor;
    for(const id of ['ed-lv-in-b','ed-lv-gamma','ed-lv-in-w','ed-lv-out-b','ed-lv-out-w']){
      el<HTMLInputElement>(id).oninput=previewLevels;
    }
    el('ed-levels-apply').onclick=applyLevels;
    const updateMergeStat=()=>{
      const tol=Number(el<HTMLInputElement>('ed-merge-tol').value)||18;
      const res=computeColorMerge(activePixels(),tol);
      el('ed-merge-stat').textContent=t('editor.mergeColors.stats',{tolerance:tol,before:res.before,after:res.after});
    };
    el<HTMLInputElement>('ed-merge-tol').oninput=updateMergeStat;
    el('ed-merge-card').addEventListener('toggle',()=>{if((el('ed-merge-card') as HTMLDetailsElement).open)updateMergeStat();});
    el('ed-merge-apply').onclick=()=>{
      const tol=Number(el<HTMLInputElement>('ed-merge-tol').value)||18;
      const res=computeColorMerge(activePixels(),tol);
      if(res.after>=res.before)return;
      if(!writable())return;pushUndo();writePixels(res.out);
      renderAll();
      updateMergeStat();
    };
    el('ed-levels-reset').onclick=cancelLevelsPreview;
    el('ed-layer-add').onclick=()=>{
      addLayer('layer');
    };
    el('ed-layer-dup').onclick=()=>{
      const src=activeDef();if(!src||src.kind==='group')return;
      editStructure(()=>{
        const id=uid('layer');timeline.addLayer(doc,{...src,id,name:t('editor.layer.copyName',{name:src.name})});
        for(const cel of doc.cels.filter(item=>item.layerId===src.id)){
          const old=getBuffer(cel.bufferId)!,bufferId=uid('buffer');doc.buffers.push({...old,id:bufferId,rgba:old.rgba.slice()});doc.cels.push({...cel,layerId:id,bufferId});
        }
        activeLayerId=id;
      });
    };
    el('ed-layer-up').onclick=()=>{
      moveSibling(1);
    };
    el('ed-layer-down').onclick=()=>{
      moveSibling(-1);
    };
    el('ed-layer-merge').onclick=()=>{
      mergeLayers();
    };
    el('ed-layer-del').onclick=()=>{
      if(!activeDef()||doc.layers.length<=1)return;
      editStructure(()=>{timeline.removeLayer(doc,activeLayerId);if(!doc.layers.length)timeline.addLayer(doc,newLayer('layer',null));activeLayerId=doc.layers.at(-1)!.id;});
    };
    let opacityUndoSaved=false;
    el<HTMLInputElement>('ed-layer-opacity').oninput=e=>{
      const layer=activeDef();if(!layer)return;
      if(!opacityUndoSaved){pushFullUndo();opacityUndoSaved=true;}
      const val=Number((e.target as HTMLInputElement).value);
      layer.opacity=val/100;
      if(viewport)viewport.compositionKey=[];
      onionKey=[];
      el('ed-layer-opacity-val').textContent=`${val}%`;
      renderLayers();renderCanvas();
    };
    el<HTMLInputElement>('ed-layer-opacity').onchange=()=>{opacityUndoSaved=false;flushHistory();refreshTimeline();};
    el('ed-close').onclick=()=>close();
    el('ed-save').onclick=async()=>{
      if(!currentKey)return;
      const tab=tabs.get(currentKey)!;if(tab.busy)return;
      cancelLevelsPreview();
      const btn=el<HTMLButtonElement>('ed-save');btn.disabled=true;
      try{await saveTabByKey(currentKey);}catch(error){showError(error);}
      finally{btn.disabled=false;}
    };
    el('ed-save-as').onclick=()=>{const tab=tabs.get(currentKey);if(tab&&tab.source!=='project'){finishFloating(true);saveCurrentTab();void saveLocalTab(tab,true).catch(showError);}};
    el('ed-mode-switch').onclick=()=>{const tab=tabs.get(currentKey);if(!tab?.project)return;
      if(tab.mode==='raw'&&!tab.project.exists){tab.mode='project';markDirty();syncButtons();return;}
      void tab.project.reopen(tab.key,tab.mode==='project'?'raw':'project').catch(showError);
    };
    el('ed-project-retry').onclick=async()=>{const tab=tabs.get(currentKey);if(!tab?.pendingExport||tab.busy)return;tab.busy=true;try{await exportSaved(tab,tab.pendingExport);}finally{tab.busy=false;renderTabs();}};
    syncFgBgBars();
    renderColorPicker();
    const bindSlider=(wrapId:string,onMove:(rx:number,ry:number)=>void)=>{
      const wrap=el(wrapId);
      const update=(e:PointerEvent)=>{
        const rect=wrap.getBoundingClientRect();
        const rx=Math.max(0,Math.min(1,(e.clientX-rect.left)/Math.max(1,rect.width)));
        const ry=Math.max(0,Math.min(1,(e.clientY-rect.top)/Math.max(1,rect.height)));
        onMove(rx,ry);
      };
      wrap.onpointerdown=e=>{
        if(e.button!==0)return;
        e.preventDefault();wrap.setPointerCapture(e.pointerId);update(e);
      };
      wrap.onpointermove=e=>{if(wrap.hasPointerCapture(e.pointerId))update(e);};
    };
    bindSlider('ed-sv-wrap',(rx,ry)=>{
      if(pickerMode==='tint'){
        hsv.s=rx;hsv.v=1-ry;
        const [r,g,b]=hsvToRgb(hsv.h,hsv.s,hsv.v);
        setColor(rgbToHex(r,g,b),false);
      }else if(pickerMode==='spectrum'){
        const [r,g,b]=hslToRgb(Math.round(rx*359),1,1-ry);
        setColor(rgbToHex(r,g,b),true);
      }else if(pickerMode==='rgbwheel'||pickerMode==='rybwheel'){
        const cv=el<HTMLCanvasElement>('ed-sv-canvas');
        const dx=(rx-0.5)*cv.width,dy=(ry-0.5)*cv.height,rad=Math.min(cv.width,cv.height)/2-3;
        const dist=Math.min(1,Math.hypot(dx,dy)/Math.max(1,rad));
        const ang=(Math.atan2(dy,dx)*180/Math.PI+360)%360;
        hsv.h=Math.round(pickerMode==='rybwheel'?rybHueToRgbHue(ang):ang);
        hsv.s=dist;
        const [r,g,b]=hsvToRgb(hsv.h,hsv.s,hsv.v);
        setColor(rgbToHex(r,g,b),false);
      }else if(pickerMode==='normal'){
        const cv=el<HTMLCanvasElement>('ed-sv-canvas');
        const rad=Math.min(cv.width,cv.height)/2-3;
        let nx=((rx-0.5)*cv.width)/Math.max(1,rad),ny=-((ry-0.5)*cv.height)/Math.max(1,rad);
        const len=Math.hypot(nx,ny);if(len>1){nx/=len;ny/=len;}
        const nz=Math.sqrt(Math.max(0,1-nx*nx-ny*ny));
        setColor(rgbToHex(Math.round(128+127*nx),Math.round(128+127*ny),Math.round(128+127*nz)),true);
      }
    });
    bindSlider('ed-hue-wrap',(rx)=>{
      if(pickerMode==='rgbwheel'||pickerMode==='rybwheel'){
        hsv.v=rx;
      }else{
        hsv.h=Math.round(rx*359);
      }
      const [r,g,b]=hsvToRgb(hsv.h,hsv.s,hsv.v);
      setColor(rgbToHex(r,g,b),false);
    });
    bindSlider('ed-alpha-wrap',(rx)=>{
      colorAlpha=Math.round(rx*255);
      renderColorPicker();
    });
    const openColorPop=(target:'fg'|'bg',anchor:HTMLElement)=>{
      const pop=el('ed-color-pop');
      if(!pop.hidden&&colorPopTarget===target){pop.hidden=true;return;}
      colorPopTarget=target;pop.hidden=false;
      const rect=anchor.getBoundingClientRect();
      pop.style.left=`${Math.min(window.innerWidth-336,rect.right+8)}px`;
      pop.style.top=`${Math.max(12,Math.min(window.innerHeight-240,rect.top-110))}px`;
      renderColorPop();
    };
    el('ed-fg-bar').onclick=e=>{
      e.stopPropagation();openColorPop('fg',el('ed-fg-bar'));
    };
    el('ed-bg-bar').onclick=e=>{e.stopPropagation();openColorPop('bg',el('ed-bg-bar'));};
    el('ed-bg-bar').oncontextmenu=e=>{e.preventDefault();swapFgBg();};
    el('ed-pop-close').onclick=()=>{el('ed-color-pop').hidden=true;};
    for(const tbtn of Array.from(document.querySelectorAll<HTMLButtonElement>('#ed-color-pop .csp-tabs button[data-cmode]'))){
      tbtn.onclick=()=>{colorPopMode=(tbtn.dataset.cmode||'rgb') as typeof colorPopMode;renderColorPop();};
    }
    el<HTMLInputElement>('ed-pop-hex').onchange=e=>{
      const raw=(e.target as HTMLInputElement).value.trim().replace(/^#/,'');
      if(/^[0-9a-fA-F]{6}$/.test(raw)){
        if(colorPopTarget==='fg')setColor('#'+raw);else setBgColor('#'+raw,-1);
      }
    };
    document.addEventListener('click',e=>{
      const pop=document.getElementById('ed-color-pop');
      if(pop&&!pop.hidden&&!(e.target as HTMLElement).closest('#ed-color-pop,#ed-fg-bar,#ed-bg-bar'))pop.hidden=true;
    });
    bindEditorKeys();
  }
  function editorInputBlocked(){
    return !isOpen()||Boolean(document.querySelector('dialog[open]')||document.activeElement?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
  }
  function pointerTool(target:EditorCore.Viewport,event:PointerEvent,reference=false){
    return effectiveTool(tool,{alt:event.altKey,shift:event.shiftKey,altGraph:event.getModifierState('AltGraph'),pan:spaceDown,middle:Boolean(target.panStart||event.button===1||(event.buttons&4)),reference});
  }
  function cursorToolIcon(selected:Tool){
    return EditorCore.toolMetadata[selected].icon;
  }
  function refreshPointerTools(){
    for(const {viewport:target} of tabs.values()){
      if(!target.cursorPoint)continue;
      if(editorInputBlocked()||altGraphDown)target.hideCursor();
      else target.moveCursor(target.cursorPoint,cursorToolIcon(effectiveTool(tool,{alt:altDown,shift:shiftDown,pan:spaceDown,middle:Boolean(target.panStart),reference:target.cursorReference})));
      if(target===viewport)scheduleCanvas(target);
    }
  }
  function deselect(){
    cancelViewportGesture();finishFloating(true);
    if(referenceClipboard||overlayReference()){referenceSelection=null;renderAll();return;}
    setSelection(null);
  }
  function selectionCommand(command:'all'|'invert'|'expand'|'contract'|'border'){
    if(!currentKey)return;
    cancelViewportGesture();finishFloating(true);
    const reference=referenceClipboard||overlayReference(),data=reference?referenceData():null;
    if(reference&&!data)return;
    const w=data?.width??width,h=data?.height??height,source=reference?referenceSelection:selection;
    const next=command==='all'?EditorCore.createRectSelection({x:0,y:0,w,h}):command==='invert'?EditorCore.invertSelection(source,w,h):EditorCore.modifySelection(source,w,h,command);
    if(reference){referenceSelection=next;renderAll();}else setSelection(next);
  }
  function eraseSelection(){
    if(floating){
      if(!writable())return false;
      cancelViewportGesture();cancelLevelsPreview();
      const item=floating;
      const cell={layerId:activeLayerId,frameId:frameId()};
      if(item.source){
        pushUndo(cell);writePixels(EditorCore.discardFloatingPixels(activePixels(),width,item.source));selection=null;
      }else{
        flushHistory();tabs.get(currentKey)?.history.push({kind:'floating',before:item,after:null,cell});
      }
      finishFloating(false);
      return true;
    }
    if(!selection||referenceClipboard||overlayReference()||!writable())return false;
    cancelViewportGesture();cancelLevelsPreview();
    const {bbox,mask}=selection,pixels=activePixels().slice();
    let changed=false;
    for(let row=0;row<bbox.h;row++)for(let col=0;col<bbox.w;col++)if(mask[row*bbox.w+col]){
      const offset=((bbox.y+row)*width+bbox.x+col)*4;
      if(pixels[offset+3]){pixels.fill(0,offset,offset+4);changed=true;}
    }
    if(changed){pushUndo();writePixels(pixels);refreshTimeline();}
    return changed;
  }
  function confirmStagedGesture(){
    if(!gesture)return;
    if(polygonTool()){
      if(gesture.points.length<3)return;
      updateGesture(gesture.points.at(-1)!);
    }else if(tool==='curve'){
      if(!gesture.fixedEnd)return;
      gesture.placingSecondControl=false;
    }else return;
    confirmGesture();
  }
  function pickCanvasColor(point:EditorCore.Point){
    const pixel=activePixelReader()(point.x,point.y);
    const next=rgbToHex(pixel[0],pixel[1],pixel[2]);
    if(color===next&&colorAlpha===pixel[3])return;
    colorAlpha=pixel[3];setColor(next);
    el<HTMLInputElement>('ed-recolor-src').value=color;updateRecolorCount();
  }
  function bindViewportInput(target:EditorCore.Viewport,tab:TabState){
    const {stage,canvas:cv,reference}=target,signal=target.events.signal;
    const focus=()=>{
      if(target!==viewport)drawDock?.activate(target.id);
      return target===viewport;
    };
    const zoomPointer=(event:PointerEvent)=>{
      if(event.button!==0&&event.button!==2)return;
      event.preventDefault();event.stopPropagation();
      const zoomOut=event.button===2||(event.altKey&&!event.getModifierState('AltGraph'));
      stepZoom(zoomOut?-1:1,{x:event.clientX,y:event.clientY,reference:event.currentTarget===reference});
    };
    const cursor=(event:PointerEvent)=>{
      const referenceSurface=event.target===reference||event.target===cv&&target===viewport&&overlayReference();
      const stageBounds=stage.getBoundingClientRect();
      if(editorInputBlocked()||event.getModifierState('AltGraph')||event.clientX<stageBounds.left||event.clientX>=stageBounds.right||event.clientY<stageBounds.top||event.clientY>=stageBounds.bottom||
        !target.panStart&&event.target!==cv&&event.target!==reference){target.hideCursor();return;}
      target.cursorReference=referenceSurface;
      target.moveCursor({x:event.clientX,y:event.clientY},cursorToolIcon(pointerTool(target,event,referenceSurface)));
    };
    target.root.addEventListener('pointerdown',focus,{capture:true,signal});
    target.root.addEventListener('focusin',focus,{capture:true,signal});
    stage.addEventListener('wheel',event=>{
      if(!focus())return;
      event.preventDefault();
      if(!event.deltaY)return;
      if(shortcuts?.bindings['brush.wheelMod']===eventCombo(event)){adjustBrush(event.deltaY<0?1:-1);return;}
      target.wheelSteps+=event.deltaY<0?1:-1;target.wheelAnchor={x:event.clientX,y:event.clientY,reference:event.target===reference};scheduleCanvas(target,tab);
    },{passive:false,signal});
    stage.addEventListener('scroll',()=>scheduleCanvas(target,tab),{passive:true,signal});
    stage.addEventListener('pointerdown',event=>{
      const selected=pointerTool(target,event);
      if(selected==='hand'&&(event.button===0||event.button===1)){
        event.preventDefault();
        stage.setPointerCapture(event.pointerId);
        target.panStart={pointer:event.pointerId,x:event.clientX,y:event.clientY,ox:target.panX,oy:target.panY};
        stage.classList.add('panning');
      }
      cursor(event);
    },{signal});
    stage.addEventListener('pointermove',event=>{
      cursor(event);
      const start=target.panStart;
      if(start?.pointer!==event.pointerId)return;
      target.panX=start.ox+(event.clientX-start.x);
      target.panY=start.oy+(event.clientY-start.y);
      target.wrap.style.transform=`translate(${target.panX}px,${target.panY}px)`;
      scheduleCanvas(target,tab);
    },{signal});
    stage.addEventListener('lostpointercapture',event=>{
      if(target.panStart?.pointer!==event.pointerId)return;
      target.panStart=null;stage.classList.remove('panning');cursor(event);scheduleCanvas(target,tab);
    },{signal});
    stage.addEventListener('pointerleave',()=>target.hideCursor(),{signal});
    stage.addEventListener('pointercancel',()=>target.hideCursor(),{signal});
    stage.addEventListener('contextmenu',event=>{if(tool==='zoom')event.preventDefault();},{signal});

    reference.onpointerdown=event=>{
      if(!focus())return;
      const selected=pointerTool(target,event,true);
      if(selected==='zoom')zoomPointer(event);
      else if(selected!=='hand')startReferencePointer(event,true,target);
    };
    reference.onpointermove=event=>{if(target===viewport)updateReferencePointer(event,true,target);};
    reference.onpointerup=event=>{if(target===viewport)releaseReferenceGesture(event,true,target);target.pointer=undefined;};
    reference.onlostpointercapture=reference.onpointercancel=event=>{
      if(!target.pointer&&event.type==='lostpointercapture')return;
      target.pointer=undefined;if(target===viewport)cancelViewportGesture();
    };
    reference.ondblclick=()=>{if(target===viewport&&referenceGesture?.tool==='polygonLasso'&&referenceGesture.points.length>=3)finishReferenceGesture();};
    const hitMirrorHandle=(event:PointerEvent):'x'|'y'|'xy'|null=>{
      if(!hasAnyMirror())return null;
      const rect=target.plane.getBoundingClientRect(),zoom=target.zoom;
      const w=Math.max(1,Math.round(width*zoom)),h=Math.max(1,Math.round(height*zoom));
      const cols=tileFlags.x?3:1,rows=tileFlags.y?3:1;
      const ox=Math.floor(cols/2)*w,oy=Math.floor(rows/2)*h;
      const cx=event.clientX-rect.left;
      const cy=event.clientY-rect.top;
      const mb=getActiveMirrorBounds()||{x:0,y:0,w:width,h:height};
      const bx0=ox+mb.x*zoom,by0=oy+mb.y*zoom,bw0=mb.w*zoom,bh0=mb.h*zoom;
      const axPx=ox+mirrorAxisX*zoom,ayPx=oy+mirrorAxisY*zoom;
      const near=(x1:number,y1:number)=>Math.hypot(cx-x1,cy-y1)<=9;
      if(((mirrorFlags.x&&mirrorFlags.y)||mirrorFlags.d1||mirrorFlags.d2)&&near(axPx,ayPx))return 'xy';
      if(mirrorFlags.x&&(near(axPx,Math.max(oy+6,Math.min(oy+h-6,by0+6)))||near(axPx,Math.max(oy+6,Math.min(oy+h-6,by0+bh0-6)))))return 'x';
      if(mirrorFlags.y&&(near(Math.max(ox+6,Math.min(ox+w-6,bx0+6)),ayPx)||near(Math.max(ox+6,Math.min(ox+w-6,bx0+bw0-6)),ayPx)))return 'y';
      return null;
    };
    cv.onpointerdown=event=>{
      if(!focus())return;
      const referenceSurface=overlayReference(),selected=pointerTool(target,event,referenceSurface);
      if(selected==='zoom'){zoomPointer(event);return;}
      if(selected==='hand'||event.button!==0)return;
      if(referenceSurface){startReferencePointer(event,false,target);return;}
      referenceClipboard=false;
      closePixelFilters();
      event.preventDefault();cv.setPointerCapture(event.pointerId);target.pointer={target:cv,id:event.pointerId};
      target.inkInside=true;shiftDown=event.shiftKey;
      const pt=pointOf(event,target,activeView());
      if(selected==='eyedropper'){
        target.pickPointer=event.pointerId;
        pickCanvasColor(pt);scheduleCanvas(target,tab);return;
      }
      const mh=hitMirrorHandle(event);
      if(mh){draggingMirror=mh;return;}
      if(floating&&!EditorCore.floatingContains(floating,pt.x,pt.y))finishFloating(true);
      if(tool==='move'){
        if(!floating&&(!selection||!inSelection(pt.x,pt.y)))return;
        const item=beginFloating();if(item)moveOrigin={x:pt.x-item.x,y:pt.y-item.y};return;
      }
      if(tool==='fill'){cancelLevelsPreview();floodFill(pt.x,pt.y);return;}
      if(!EditorCore.isSelectionTool(tool)&&!writable())return;
      const startPoint=pointOf(event,target,activeView(),wrapGesture());
      if(gesture&&(polygonTool()||tool==='curve'&&gesture.fixedEnd)){
        if(tool==='curve'&&gesture.firstControl)gesture.placingSecondControl=true;
        updateGesture(startPoint);return;
      }
      cancelLevelsPreview();
      gesture={start:startPoint,points:polygonTool()?[startPoint]:[],before:selection,mode:selectionModeFor(event),seed:Math.floor(Math.random()*4294967296)};
      const start=event.shiftKey&&(tool==='pencil'||tool==='eraser')?currentAnchor():null;
      if(start)gesture.points.push(start);
      updateGesture(startPoint);
    };
    cv.onpointermove=event=>{
      if(target!==viewport)return;
      if(target.pickPointer===event.pointerId&&!event.buttons){target.pickPointer=undefined;return;}
      if(target.pickPointer===event.pointerId){pickCanvasColor(pointOf(event,target,activeView()));return;}
      if(overlayReference()){updateReferencePointer(event,false,target);return;}
      if(target.panStart)return;
      const rect=cv.getBoundingClientRect();
      target.inkInside=event.clientX>=rect.left&&event.clientX<rect.right&&event.clientY>=rect.top&&event.clientY<rect.bottom;
      const nextAlt=event.altKey&&!event.getModifierState('AltGraph');
      if(altDown!==nextAlt){altDown=nextAlt;scheduleCanvas(target,tab);}
      if(draggingMirror){
        const rect=target.plane.getBoundingClientRect(),zoom=target.zoom;
        const w=Math.max(1,Math.round(width*zoom)),h=Math.max(1,Math.round(height*zoom));
        const cols=tileFlags.x?3:1,rows=tileFlags.y?3:1;
        const ox=Math.floor(cols/2)*w,oy=Math.floor(rows/2)*h;
        const cx=event.clientX-rect.left-ox;
        const cy=event.clientY-rect.top-oy;
        if(draggingMirror==='x'||draggingMirror==='xy'){
          mirrorAxisX=Math.max(0,Math.min(width,Math.round((cx/zoom)*2)/2));
        }
        if(draggingMirror==='y'||draggingMirror==='xy'){
          mirrorAxisY=Math.max(0,Math.min(height,Math.round((cy/zoom)*2)/2));
        }
        syncMirrorInputs();scheduleCanvas();return;
      }
      if(!gesture){
        const mh=hitMirrorHandle(event);
        cv.style.cursor=mh==='xy'?'move':mh==='x'?'ew-resize':mh==='y'?'ns-resize':'';
      }
      const pt=pointOf(event,target,activeView()),hover=target.hover;
      if(floating&&moveOrigin){floating.x=pt.x-moveOrigin.x;floating.y=pt.y-moveOrigin.y;renderCanvas();return;}
      if(gesture){updateGesture(pointOf(event,target,activeView(),wrapGesture()));return;}
      if(!hover||hover.x!==pt.x||hover.y!==pt.y||shiftDown!==event.shiftKey){
        target.hover=pt;shiftDown=event.shiftKey;
        scheduleCanvas();syncButtons();
      }
    };
    cv.onpointerup=event=>{
      if(target!==viewport)return;
      target.pointer=undefined;
      if(target.pickPointer===event.pointerId){target.pickPointer=undefined;return;}
      if(referenceGesture){releaseReferenceGesture(event,false,target);return;}
      if(moveOrigin){moveOrigin=null;return;}
      if(gesture){
        const pt=pointOf(event,target,activeView(),wrapGesture());updateGesture(pt);
        if(polygonTool()){
          const last=gesture.points.at(-1);
          if(last?.x!==pt.x||last.y!==pt.y)gesture.points.push(pt);
          return;
        }
        if(tool==='curve'){
          if(!gesture.fixedEnd){gesture.fixedEnd=pt;return;}
          if(!gesture.firstControl){gesture.firstControl=pt;return;}
        }
        confirmGesture(target);return;
      }
      if(draggingMirror){draggingMirror=null;return;}
    };
    cv.ondblclick=event=>{
      if(target!==viewport)return;
      if(referenceGesture?.tool==='polygonLasso'&&referenceGesture.points.length>=3){event.preventDefault();finishReferenceGesture();}
      else if(gesture&&polygonTool()){event.preventDefault();confirmStagedGesture();}
    };
    cv.onlostpointercapture=cv.onpointercancel=event=>{
      if(!target.pointer&&event.type==='lostpointercapture')return;
      target.pointer=undefined;target.pickPointer=undefined;if(target===viewport)cancelViewportGesture();
    };
    cv.onpointerleave=()=>{target.inkInside=false;target.inkPreview=undefined;target.hideCursor();if(target.hover){target.hover=null;if(target===viewport)syncButtons();}scheduleCanvas(target,tab);};
  }
  function cancelViewportGesture(){
    referenceGesture=null;
    if(gesture){gesture=null;gestureEnd=null;selectionPreview=undefined;previewPixels=null;renderAll();syncButtons();}
    if(viewport){viewport.inkPreview=undefined;scheduleCanvas();}
    draggingMirror=null;moveOrigin=null;
  }
  function clearPointerTools(){
    spaceDown=false;shiftDown=false;altDown=false;altGraphDown=false;panKey='';
    for(const {viewport:target} of tabs.values()){
      target.releasePointers();
      if(document.hidden||!drawingPage)animateSelection(target,false);
      scheduleCanvas(target);
    }
    cancelViewportGesture();
  }
  function setPageActive(active:boolean){
    if(drawingPage===active)return;
    drawingPage=active;
    if(!active)clearPointerTools();
  }
  function bindEditorKeys(){
    const updateModifiers=(event:KeyboardEvent)=>{
      const nextAltGraph=event.getModifierState('AltGraph');
      const nextAlt=event.altKey&&!nextAltGraph,nextShift=event.shiftKey;
      const changed=nextAlt!==altDown||nextAltGraph!==altGraphDown||nextShift!==shiftDown;
      altDown=nextAlt;altGraphDown=nextAltGraph;shiftDown=nextShift;
      if(changed)refreshPointerTools();
    };
    window.addEventListener('blur',clearPointerTools);
    document.addEventListener('focusin',()=>{if(editorInputBlocked())clearPointerTools();});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)clearPointerTools();
      else for(const {viewport:target} of tabs.values())scheduleCanvas(target);
    });
    reducedMotion.addEventListener('change',()=>{
      for(const {viewport:target} of tabs.values()){if(reducedMotion.matches)animateSelection(target,false);scheduleCanvas(target);}
    });
    window.addEventListener('keydown',event=>{
      if(recordShortcut(event)||event.defaultPrevented||editorInputBlocked())return;
      updateModifiers(event);
      if(altGraphDown)return;
      const combo=eventCombo(event),bindings=shortcuts?.bindings;
      const id=combo?(Object.keys(bindings??{}).find(key=>bindings?.[key]===combo)??(combo==='Ctrl+Shift+Z'&&bindings?.['edit.redo']==='Ctrl+Y'?'edit.redo':undefined)):undefined;
      if(id==='file.new'||id==='edit.keybindings'){event.preventDefault();if(id==='file.new')newFileHandler?.();else void openShortcuts();return;}
      if(!currentKey)return;
      if(event.key==='Escape'&&(referenceGesture||gesture||floating)){
        event.preventDefault();closeToolDrawer();cancelViewportGesture();finishFloating(false);return;
      }
      if(event.key==='Escape'&&toolDrawer&&!toolDrawer.hidden){event.preventDefault();closeToolDrawer();return;}
      if(event.key==='Enter'&&referenceGesture?.tool==='polygonLasso'&&referenceGesture.points.length>=3){event.preventDefault();finishReferenceGesture();return;}
      if(event.key==='Escape'&&(referenceClipboard||overlayReference())&&referenceSelection){event.preventDefault();referenceSelection=null;renderCanvas();return;}
      if(event.key==='Enter'&&floating){event.preventDefault();finishFloating(true);return;}
      if(event.key==='Escape'&&selection){event.preventDefault();setSelection(null);return;}
      if(event.key==='Enter'&&gesture&&(polygonTool()||tool==='curve')){
        event.preventDefault();confirmStagedGesture();return;
      }
      if((event.key==='Delete'||event.key==='Backspace')&&(floating||!id)){
        if(eraseSelection())event.preventDefault();
        return;
      }
      if(!id)return;
      event.preventDefault();
      if(id.startsWith('tool.')){setTool(id.slice(5) as Tool);showToolDrawer(EditorCore.toolMetadata[tool].slot);return;}
      if(id.startsWith('view.zoom')){
        const point=viewport?.cursorPoint;
        applyZoom(2**(Number(id.slice(-1))-1),point?{...point,reference:viewport?.cursorReference&&compareMode==='side'}:undefined);
        return;
      }
      switch(id){
        case 'brush.dec':adjustBrush(-1);break;
        case 'brush.inc':adjustBrush(1);break;
        case 'size.sprite':openSpriteSizeDialog();break;
        case 'size.canvas':openCanvasSizeDialog();break;
        case 'view.fit':fitView();break;
        case 'view.grid':option('ed-grid').click();break;
        case 'view.pan':spaceDown=true;panKey=event.code||event.key;viewport?.stage.classList.add('space-pan');refreshPointerTools();break;
        case 'edit.undo':undo();break;
        case 'edit.redo':redo();break;
        case 'edit.deselect':deselect();break;
        case 'edit.selectAll':selectionCommand('all');break;
        case 'edit.invertSelection':selectionCommand('invert');break;
        case 'edit.eraseSelection':eraseSelection();break;
        case 'edit.swapColors':swapFgBg();break;
        case 'edit.copy':case 'edit.cut':case 'edit.paste':void clipboardSelection(id==='edit.copy'?'c':id==='edit.cut'?'x':'v').catch(showError);break;
        case 'edit.hsl':option('ed-filter-kind').value='color';el<HTMLDetailsElement>('ed-filter-panel').open=true;option('ed-filter-kind').dispatchEvent(new Event('input',{bubbles:true}));break;
        case 'file.save':el('ed-save').click();break;
      }
    });
    window.addEventListener('keyup',event=>{
      if(spaceDown&&(event.code||event.key)===panKey){
        spaceDown=false;panKey='';for(const {viewport:target} of tabs.values())target.stage.classList.remove('space-pan');
        refreshPointerTools();
      }
      if(!editorInputBlocked())updateModifiers(event);
    });
  }

  async function open(options:PixelEditorOptions){
    bindEvents();
    const epoch=openEpoch;
    await loadShortcuts();
    if(epoch!==openEpoch)return false;
    if(options.onClose)closeHandler=options.onClose;
    const mode=options.mode==='project'?'project':'raw',existing=tabs.get(options.key);
    if(existing&&(existing.mode!==mode||existing.project?.root!==options.project?.root||existing.project?.version!==options.project?.version)){
      if(existing.busy||!await closeTab(options.key))return false;
    }
    if(tabs.has(options.key)){
      tabs.get(options.key)!.onSave=options.onSave;
      tabs.get(options.key)!.onSaveMeta=options.onSaveMeta;
      drawDock?.activate(tabs.get(options.key)!.viewport.id);
      if(currentKey===options.key)activateTab(options.key,true);
      return true;
    }
    saveCurrentTab();
    const loadedRef=options.refUrl?await loadImage(options.refUrl).catch(()=>null):null;
    let w=16,h=16,initFrames:Layer[][]=[];
    let initFrameTime=4;
    let hasAnimMeta=false;
    if(options.metaText){
      try{
        const parsed=JSON.parse(options.metaText);
        if(parsed?.animation){hasAnimMeta=true;if(typeof parsed.animation.frametime==='number')initFrameTime=parsed.animation.frametime;}
      }catch{}
    }
    if(options.srcUrl){
      const img=await loadImage(options.srcUrl);
      const iw=img.naturalWidth||16,ih=img.naturalHeight||16;
      if(hasAnimMeta&&ih>iw&&ih%iw===0){
        w=iw;h=iw;
        const count=ih/iw;
        const off=document.createElement('canvas');off.width=w;off.height=h;
        const ctx=off.getContext('2d')!;
        for(let f=0;f<count;f++){
          ctx.clearRect(0,0,w,h);ctx.drawImage(img,0,f*h,w,h,0,0,w,h);
          initFrames.push([{id:1,name:t('editor.layer.first'),visible:true,opacity:1,pixels:new Uint8ClampedArray(ctx.getImageData(0,0,w,h).data)}]);
        }
      }else{
        w=iw;h=ih;
        const off=document.createElement('canvas');off.width=w;off.height=h;
        const ctx=off.getContext('2d')!;ctx.drawImage(img,0,0);
        initFrames.push([{id:1,name:t('editor.layer.first'),visible:true,opacity:1,pixels:new Uint8ClampedArray(ctx.getImageData(0,0,w,h).data)}]);
      }
    }else{
      w=Math.max(1,Math.min(4096,Math.round(options.initWidth||loadedRef?.naturalWidth||16)));
      h=Math.max(1,Math.min(4096,Math.round(options.initHeight||loadedRef?.naturalHeight||16)));
      const px=new Uint8ClampedArray(w*h*4);
      if(options.initBg&&/^#[0-9a-fA-F]{6}$/.test(options.initBg)){
        const [r,g,b]=hexToRgb(options.initBg);
        for(let i=0;i<px.length;i+=4){px[i]=r;px[i+1]=g;px[i+2]=b;px[i+3]=255;}
      }
      initFrames.push([{id:1,name:t('editor.layer.first'),visible:true,opacity:1,pixels:px}]);
    }
    let durations=initFrames.map(()=>initFrameTime*50);
    if(hasAnimMeta&&options.onSaveMeta){
      const parsed=await invoke<{frameOrder:number[];frameDurationsMs:number[]}>('mcmeta:read',options.key,initFrames.length).catch(()=>null);
      if(parsed?.frameOrder.length){initFrames=parsed.frameOrder.map(index=>initFrames[index]);durations=parsed.frameDurationsMs;}
    }
    const snapshot=options.initialDocument??(mode==='project'?options.project?.snapshot:undefined);
    const initialDoc=snapshot?.doc??EditorCore.projectFrames(initFrames,w,h,initFrameTime*50);
    if(!snapshot)initialDoc.frames.forEach((frame,index)=>{frame.durationMs=durations[index];});
    else{
      w=initialDoc.width;h=initialDoc.height;
      for(const items of [initialDoc.layers,initialDoc.frames,initialDoc.tags,initialDoc.buffers])for(const item of items){const value=Number(/-(\d+)$/.exec(item.id)?.[1]);if(Number.isSafeInteger(value)&&value<Number.MAX_SAFE_INTEGER)serial=Math.max(serial,value);}
      for(const buffer of initialDoc.buffers)buffer.rgba=new Uint8ClampedArray(buffer.rgba);
    }
    if(epoch!==openEpoch)return false;
    const duplicate=tabs.get(options.key);
    if(duplicate){drawDock?.activate(duplicate.viewport.id);return true;}
    const firstTab=tabs.size===0,source=viewport?.id,id=`doc-${++documentSequence}`;
    const target=new EditorCore.Viewport(id,()=>{
      if(!target.stage.clientWidth||!target.stage.clientHeight){
        animateSelection(target,false);
        if(target===viewport){finishFloating(true);cancelViewportGesture();stopAnim();saveCurrentTab();}
        target.releasePointers();
      }else scheduleCanvas(target);
    });
    target.zoom=computeFitZoom(w,h,viewport,false);
    const tab:TabState={
      key:options.key,width:w,height:h,
      viewport:target,referenceSelection:null,showGrid:true,mirrorFlags:{x:false,y:false,d1:false,d2:false},tileFlags:{x:false,y:false},atlas:{on:false,width:16,height:16},
      doc:initialDoc,activeFrame:0,frameTime:initFrameTime,
      activeLayerId:initialDoc.layers.find(layer=>layer.kind==='layer')?.id??initialDoc.layers[0]?.id??'',history:new timeline.History(),documentDirty:false,revision:0,selection:null,
      mode,project:options.project,palette:snapshot?.palette,exportSettings:options.project?.snapshot?.exportSettings,
      source:options.source,displayName:options.displayName,localPath:options.localPath,localIdentity:options.localIdentity,
      refImage:loadedRef,dirty:Boolean(options.initDirty),compareMode:'off',overlayAlpha:0.45,
      mirrorAxisX:w/2,mirrorAxisY:h/2,mirrorScope:'canvas',mirrorBounds:{x:0,y:0,w,h},
      onSave:options.onSave,onSaveMeta:options.onSaveMeta
    };
    bindViewportBar(target);bindViewportInput(target,tab);
    tabs.set(options.key,tab);dockDocuments.set(id,tab);
    const dockTab={id,kind:'document'};
    const added=firstTab?drawDock?.replaceTab(canvasPlaceholder.id,dockTab):drawDock?.add(dockTab,source);
    if(!added){
      tabs.delete(options.key);dockDocuments.delete(id);target.dispose();
      throw new Error(t('editor.documentTabLimit'));
    }
    setColor(color);
    if(firstTab){fitView();drawDock?.activate('layers');}
    return true;
  }
  function hasDirty():boolean{
    saveCurrentTab();
    return Array.from(tabs.values()).some(EditorCore.needsDocumentSave);
  }
  async function saveForClose(tab:TabState){
    if(tab.busy)return false;
    if(tab.dirty)return saveTabByKey(tab.key);
    if(!tab.pendingExport)return true;
    tab.busy=true;
    try{await exportSaved(tab,tab.pendingExport);return !tab.pendingExport;}
    finally{tab.busy=false;renderTabs();}
  }
  async function confirmCloseAll(message:MessageRef,discardChanges=false,projectOnly=false):Promise<boolean>{
    if(confirmingCloseAll||el<HTMLDialogElement>('unsaved-dialog').open)return false;
    const selected=()=>projectOnly?EditorCore.projectDocuments(tabs):tabs;
    const activeIncluded=()=>selected().has(currentKey);
    const editing=()=>activeIncluded()&&Boolean(gesture&&!EditorCore.isSelectionTool(tool)||floating);
    const flush=()=>{if(activeIncluded())saveCurrentTab();};
    if(activeIncluded())finishFloating(true);
    flush();
    if(editing())return false;
    const snapshot=EditorCore.snapshotDocuments(selected());
    if(snapshot.some(({document})=>document.busy))return false;
    if(!snapshot.some(({document})=>EditorCore.needsDocumentSave(document)))return true;
    confirmingCloseAll=true;
    try{
      const answer=await confirmUnsaved(message);
      flush();
      if(answer==='cancel'||editing()||!EditorCore.documentsCanClose(selected(),snapshot,true))return false;
      if(answer==='save'){
        const saved=await EditorCore.saveDocumentsForClose(selected(),snapshot,flush,saveForClose)&&!editing()&&EditorCore.documentsCanClose(selected(),snapshot);
        if(!saved)showError(new Error(t('editor.saveCancelled')));
        return saved;
      }
      if(discardChanges){
        for(const {document} of snapshot){document.dirty=false;document.pendingExport=undefined;}
        dirty=false;renderTabs();syncButtons();
      }
      return true;
    }catch(error){
      showError(error);return false;
    }finally{
      confirmingCloseAll=false;
    }
  }
  async function close():Promise<boolean>{
    if(!await confirmCloseAll({key:'dialog.unsaved.closeWorkbench'},true))return false;
    stopAnim();
    if(closeHandler)closeHandler();
    return true;
  }
  function isOpen(){return drawingPage&&!workbench().closest('[hidden],[inert]')&&workbench().checkVisibility({visibilityProperty:true});}
  function activeKey(){return currentKey;}
  function resetTabs(){
    openEpoch++;
    const keep=tabs.get(currentKey);
    for(const key of EditorCore.projectDocuments(tabs).keys())void closeTab(key,true);
    if(keep&&keep.source!=='project'&&currentKey!==keep.key)drawDock?.activate(keep.viewport.id);
  }
  async function openLocal(file:LocalTexture){
    const existing=Array.from(tabs.values()).find(tab=>tab.localIdentity===file.identity);
    if(existing){drawDock?.activate(existing.viewport.id);return true;}
    const release=localTargets.claim(file.identity,undefined,tabs.values());
    if(!release)throw new Error(t('editor.local.targetInUse'));
    try{
      const warnings=[...(file.warnings??[])],ase=file.doc as AseDoc|undefined;
      const opened=await open({key:`local:${crypto.randomUUID()}`,source:'local',displayName:file.filePath.split(/[\\/]/).pop(),
        localPath:file.filePath,localIdentity:file.identity,srcUrl:file.srcUrl??null,refUrl:null,onSave:async()=>{},
        initialDocument:ase?{doc:decodeAse(ase,warnings),palette:ase.palette}:undefined});
      if(opened&&warnings.length){statusNote=warnings.join(' · ');syncButtons();}
      return opened;
    }finally{release();}
  }
  function setPalettes(list:PaletteDef[],onOpenDir?:()=>void){
    if(list.length){
      palettes=list;
      let defId='';try{defId=localStorage.getItem('rpm-default-palette')||'';}catch{}
      activePaletteId=(defId&&list.some(p=>p.id===defId))?defId:list[0].id;
    }
    openPalettesDirHandler=onOpenDir||null;
    renderPaletteUI();
  }
  window.addEventListener('localechange',()=>{
    if(unsavedMessage)el('unsaved-msg').textContent=window.i18n.tRef(unsavedMessage);
    drawDock?.refresh();
    syncButtons();
    if(currentKey){renderLayers();renderFrames();}
    renderPaletteUI();
  });
  function textureTargetOccupant(from:string|null,to:string){
    if(to!==from&&tabs.has(to))return to;
    const target=to.toLowerCase();
    for(const key of tabs.keys())if(key!==from&&key.toLowerCase()===target)return key;
  }
  async function rebindTextures(changes:Array<{from:string;to:string|null}>){
    const bindings=changes.flatMap(({from,to})=>{
      const tab=tabs.get(from);
      return tab&&from!==to?[{from,to,tab}]:[];
    });
    const relocating=new Set(bindings.map(({from})=>from)),targets=new Set<string>();
    for(const {from,to} of bindings){
      if(to===null)continue;
      const occupant=textureTargetOccupant(from,to),identity=to.toLowerCase();
      if((occupant&&!relocating.has(occupant))||targets.has(identity))throw new Error(t('resource.error.openTextureTarget',{path:to}));
      targets.add(identity);
    }
    for(const {from,to,tab} of bindings){
      if(to===null&&tabs.get(from)===tab)await closeTab(from,true);
    }
    const moves=bindings.filter((binding):binding is {from:string;to:string;tab:TabState}=>binding.to!==null&&tabs.get(binding.from)===binding.tab);
    const moving=new Set(moves.map(({from})=>from));
    for(const {from,to} of moves){
      const occupant=textureTargetOccupant(from,to);
      if(occupant&&!moving.has(occupant))throw new Error(t('resource.error.openTextureTarget',{path:to}));
    }
    const active=moves.find(move=>move.from===currentKey);
    if(active){finishFloating(true);saveCurrentTab();}
    for(const {from} of moves)tabs.delete(from);
    for(const {to,tab} of moves){
      tab.key=to;tabs.set(to,tab);
      if(tab===active?.tab)continue;
      tab.viewport.element('ed-title').textContent=tab.displayName??(to.split('/').pop()||to);
      tab.viewport.element('ed-path').textContent=window.i18n.shortPath(to);
    }
    if(active){currentKey=active.to;activateTab(active.to,true);}
    else if(moves.length)renderTabs();
  }
  window.pixelEditor={
    open,openLocal,close,isOpen,activeKey,resetTabs,hasDirty,confirmCloseAll,setPageActive,setPalettes,
    hasStandalone:()=>Array.from(tabs.values()).some(tab=>tab.source!=='project'),
    setNewFileHandler:(fn:()=>void)=>{newFileHandler=fn;},
    getBgColor:()=>bgColor,
    showResourcesIfEmpty:hasProject=>{if(!tabs.size){bindEvents();drawDock?.activate(hasProject?'resources':'canvas');}},
    approveTextureChanges,
    textureTargetOccupant,
    openProjectTexturePaths:()=>[...EditorCore.projectDocuments(tabs).keys()],
    rebindTexture:(from,to)=>rebindTextures([{from,to}]),
    rebindTextures,
  };
})();
