interface PixelEditorOptions{
  source:EditorCore.DocumentSource;
  displayName?:string;
  localPath?:string;
  localIdentity?:string;
  initialDocument?:{doc:EditorCore.TimelineDoc;palette?:{rgba:number[];name?:string}[]};
  mode?:'auto'|'project'|'raw';
  project?:{
    root:string;version:string;exists:boolean;snapshot?:TextureProjectSnapshot;fingerprint?:TextureFingerprint;
    save:(key:string,snapshot:TextureProjectSnapshot)=>Promise<{revision:string}>;
    export:(key:string,options:{revision:string;forceOverwrite?:boolean;expectedFingerprint?:TextureFingerprint})=>Promise<{conflict:boolean;warnings?:string[]}>;
    reopen:(key:string,mode:'project'|'raw')=>Promise<void>;
  };
  key:string;
  srcUrl:string|null;
  refUrl:string|null;
  metaText?:string|null;
  initWidth?:number;
  initHeight?:number;
  initBg?:string|null;
  initDirty?:boolean;
  onSave:(key:string,dataUrl:string)=>Promise<void>;
  onSaveMeta?:(key:string,metaText:string|null)=>Promise<void>;
  onClose?:()=>void;
}
interface TextureFingerprint{png:string|null;mcmeta:string|null;}
interface TextureProjectSnapshot{doc:EditorCore.TimelineDoc;palette?:{rgba:number[];name?:string}[];exportSettings?:{version:number;handler:string;options:Record<string,unknown>};}
interface PaletteDef{id:string;name:string;colors:string[];}
namespace EditorCore{
  export type DocumentSource='project'|'local'|'untitled';
  export type BlendMode='normal'|'multiply'|'screen'|'overlay'|'soft-light'|'darken'|'lighten'|'difference';
  export type LayerDef={id:string;name:string;parentId:string|null;kind:'layer'|'group'|'reference';visible:boolean;locked:boolean;collapsed?:boolean;opacity:number;blend:BlendMode};
  export type FrameDef={id:string;durationMs:number};
  export type PixelBuffer={id:string;width:number;height:number;rgba:Uint8ClampedArray<ArrayBuffer>};
  export type CelDef={layerId:string;frameId:string;bufferId:string;x:number;y:number;opacity:number};
  export type Cel=CelDef;
  export type AnimTag={id:string;name:string;fromFrameIndex:number;toFrameIndex:number;direction:'forward'|'reverse'|'pingpong';color?:string};
  export type TimelineDoc={width:number;height:number;layers:LayerDef[];frames:FrameDef[];cels:CelDef[];tags:AnimTag[];buffers:PixelBuffer[]};
  export type SpriteDocument=TimelineDoc;
  export type SelectionChange={before:Selection;after:Selection};
  export type CanvasGeometry={width:number;height:number;positions:{x:number;y:number}[]};
  export type CellIdentity=Pick<CelDef,'layerId'|'frameId'>;
  export type PixelHistoryEntry={kind:'pixels';bufferId:string;dirtyRect:Rect;before:Uint8ClampedArray;after:Uint8ClampedArray};
  export type TimelineHistoryEntry=(PixelHistoryEntry|{kind:'structure';before:TimelineDoc;after:TimelineDoc}|
    {kind:'newCel';cel:CelDef;dirtyRect:Rect;after:Uint8ClampedArray}|
    {kind:'canvas';before:CanvasGeometry;after:CanvasGeometry}|{kind:'floating';before:FloatingSelection;after:null})&{selection?:SelectionChange;cell?:CellIdentity}|({kind:'selection'}&SelectionChange);
  export type Tool='pencil'|'eraser'|'eyedropper'|'fill'|'select'|'line'|'rect'|'ellipse'|'wand'|'lasso'|'move'|'gradient'|'smudge'|'blur'|'hand'|'zoom'|'selectEllipse'|'polygonLasso'|'spray'|'curve'|'rectFilled'|'ellipseFilled'|'contour'|'polygonFill'|'jumble';
  export type MirrorMode='off'|'x'|'y'|'xy'|'diag1'|'diag2';
  export type MirrorScope='canvas'|'selection'|'custom';
  export type TileMode='off'|'x'|'y'|'xy';
  export type Rect={x:number;y:number;w:number;h:number};
  export type Layer={id:number;name:string;visible:boolean;opacity:number;pixels:Uint8ClampedArray<ArrayBuffer>;parentId?:number;kind?:LayerDef['kind'];blend?:BlendMode;locked?:boolean;collapsed?:boolean;};
  export type HistorySnapshot={layers:Layer[];activeLayerId:number;width?:number;height?:number;frames?:Layer[][];activeFrame?:number;};
  export type TabState={
    key:string;
    width:number;
    height:number;
    frames:Layer[][];
    activeFrame:number;
    frameTime:number;
    layers:Layer[];
    activeLayerId:number;
    nextLayerId:number;
    undoStack:HistorySnapshot[];
    redoStack:HistorySnapshot[];
    selection:Selection;
    refImage:HTMLImageElement|null;
    dirty:boolean;
    zoom:number;
    compareMode:'off'|'side'|'overlay';
    overlayAlpha:number;
    mirrorAxisX:number;
    mirrorAxisY:number;
    mirrorScope:MirrorScope;
    mirrorBounds:Rect;
    onSave:(key:string,dataUrl:string)=>Promise<void>;
    onSaveMeta?:(key:string,metaText:string|null)=>Promise<void>;
  };
}
