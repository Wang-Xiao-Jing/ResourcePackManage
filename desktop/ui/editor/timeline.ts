namespace EditorCore.Timeline{
  function timelineErrorText(key:string){return typeof window==='undefined'?key:window.i18n.t(key);}
  export function findCel(doc:SpriteDocument,layerId:string,frameId:string){return doc.cels.find(cel=>cel.layerId===layerId&&cel.frameId===frameId);}
  export const getCel=findCel;
  function prune(doc:SpriteDocument){const used=new Set(doc.cels.map(cel=>cel.bufferId));doc.buffers=doc.buffers.filter(buffer=>used.has(buffer.id));}
  function isCell(doc:TimelineDoc,layerId:string,frameId:string){return doc.frames.some(frame=>frame.id===frameId)&&doc.layers.some(layer=>layer.id===layerId&&layer.kind!=='group');}
  export function setCel(doc:TimelineDoc,cel:CelDef){
    if(!isCell(doc,cel.layerId,cel.frameId)||!doc.buffers.some(buffer=>buffer.id===cel.bufferId))throw new Error(timelineErrorText('editor.timeline.invalidCelOrBuffer'));
    const index=doc.cels.findIndex(item=>item.layerId===cel.layerId&&item.frameId===cel.frameId),result={...cel};
    if(index<0)doc.cels.push(result);else doc.cels[index]=result;
    prune(doc);return result;
  }
  export function deleteCel(doc:SpriteDocument,layerId:string,frameId:string){
    doc.cels=doc.cels.filter(cel=>cel.layerId!==layerId||cel.frameId!==frameId);prune(doc);
  }
  export const clearCel=deleteCel;
  export function createCel(doc:SpriteDocument,layerId:string,frameId:string,bufferId:string){
    if(findCel(doc,layerId,frameId)||doc.buffers.some(buffer=>buffer.id===bufferId)||!isCell(doc,layerId,frameId))throw new Error(timelineErrorText('editor.timeline.invalidCelOrDuplicateBuffer'));
    const {width,height}=doc;doc.buffers.push({id:bufferId,width,height,rgba:new Uint8ClampedArray(width*height*4)});
    const cel={layerId,frameId,bufferId,x:0,y:0,opacity:1};doc.cels.push(cel);return cel;
  }
  export function unlinkCel(doc:SpriteDocument,cel:Cel,id:string){
    const buffer=doc.buffers.find(item=>item.id===cel.bufferId);
    if(!doc.cels.includes(cel)||!buffer||doc.buffers.some(item=>item.id===id))throw new Error(timelineErrorText('editor.timeline.invalidBuffer'));
    doc.buffers.push({...buffer,id,rgba:buffer.rgba.slice()});cel.bufferId=id;prune(doc);
  }
  export function linkCel(doc:TimelineDoc,source:CelDef,frameId:string,layerId=source.layerId){
    if(!doc.cels.includes(source))throw new Error(timelineErrorText('editor.timeline.invalidSourceCel'));
    if(frameId===source.frameId&&layerId===source.layerId)return source;
    const target=findCel(doc,layerId,frameId);
    return setCel(doc,{...(target??source),layerId,frameId,bufferId:source.bufferId});
  }
  export function copyCel(doc:SpriteDocument,source:Cel,frameId:string,newBufferId?:string){
    if(!doc.cels.includes(source)||frameId===source.frameId||!isCell(doc,source.layerId,frameId))throw new Error(timelineErrorText('editor.timeline.invalidSourceOrTarget'));
    if(newBufferId===undefined)return setCel(doc,{...source,frameId});
    const buffer=doc.buffers.find(item=>item.id===source.bufferId);
    if(!buffer||doc.buffers.some(item=>item.id===newBufferId))throw new Error(timelineErrorText('editor.timeline.invalidBuffer'));
    doc.buffers.push({...buffer,id:newBufferId,rgba:buffer.rgba.slice()});
    return setCel(doc,{...source,frameId,bufferId:newBufferId});
  }
  export function addFrame(doc:TimelineDoc,frame:FrameDef,index=doc.frames.length){
    if(!Number.isFinite(frame.durationMs)||frame.durationMs<=0||doc.frames.some(item=>item.id===frame.id)||!Number.isInteger(index)||index<0||index>doc.frames.length)throw new Error(timelineErrorText('editor.timeline.invalidFrameOrIndex'));
    const result={...frame};doc.frames.splice(index,0,result);
    for(const tag of doc.tags){if(tag.fromFrameIndex>=index)tag.fromFrameIndex++;if(tag.toFrameIndex>=index)tag.toFrameIndex++;}
    return result;
  }
  export function removeFrame(doc:TimelineDoc,frameId:string){
    const index=doc.frames.findIndex(frame=>frame.id===frameId);if(index<0)return false;
    doc.frames.splice(index,1);doc.cels=doc.cels.filter(cel=>cel.frameId!==frameId);prune(doc);
    doc.tags=doc.tags.filter(tag=>tag.fromFrameIndex!==index||tag.toFrameIndex!==index);
    for(const tag of doc.tags){if(tag.fromFrameIndex>index)tag.fromFrameIndex--;if(tag.toFrameIndex>=index)tag.toFrameIndex--;}
    return true;
  }
  export function duplicateFrame(doc:TimelineDoc,sourceId:string,frameId:string,linked=false){
    const index=doc.frames.findIndex(frame=>frame.id===sourceId);if(index<0)throw new Error(timelineErrorText('editor.timeline.invalidSourceFrame'));
    const frame=addFrame(doc,{...doc.frames[index],id:frameId},index+1);
    const buffers=new Map<string,string>(),existing=new Map(doc.buffers.map(buffer=>[buffer.id,buffer]));
    for(const cel of doc.cels.filter(item=>item.frameId===sourceId)){
      let bufferId=cel.bufferId;
      if(!linked){
        const previous=buffers.get(bufferId);
        if(previous!==undefined)bufferId=previous;
        else{
          const buffer=existing.get(bufferId)!;let id=`${frameId}:${bufferId}`;
          while(existing.has(id))id+=':';
          const copy={...buffer,id,rgba:buffer.rgba.slice()};existing.set(id,copy);doc.buffers.push(copy);buffers.set(bufferId,id);bufferId=id;
        }
      }
      doc.cels.push({...cel,frameId,bufferId});
    }
    return frame;
  }
  function getLayer(doc:TimelineDoc,id:string){const layer=doc.layers.find(item=>item.id===id);if(!layer)throw new Error(timelineErrorText('editor.timeline.missingLayer'));return layer;}
  export function addLayer(doc:TimelineDoc,layer:LayerDef){
    if(doc.layers.some(item=>item.id===layer.id)||layer.parentId!==null&&getLayer(doc,layer.parentId).kind!=='group')throw new Error(timelineErrorText('editor.timeline.invalidLayerOrParent'));
    const result={...layer};doc.layers.push(result);return result;
  }
  export function moveLayer(doc:TimelineDoc,layerId:string,parentId:string|null,siblingIndex?:number){
    const layer=getLayer(doc,layerId);
    if(parentId!==null&&getLayer(doc,parentId).kind!=='group')throw new Error(timelineErrorText('editor.timeline.invalidParentGroup'));
    const visited=new Set([layerId]);
    for(let ancestor=parentId;ancestor!==null;ancestor=getLayer(doc,ancestor).parentId){
      if(visited.has(ancestor))throw new Error(timelineErrorText('editor.timeline.cyclicGroup'));visited.add(ancestor);
    }
    const remaining=doc.layers.filter(item=>item!==layer),siblings=remaining.filter(item=>item.parentId===parentId),position=siblingIndex??siblings.length;
    if(!Number.isInteger(position)||position<0||position>siblings.length)throw new Error(timelineErrorText('editor.timeline.invalidLayerIndex'));
    const index=position<siblings.length?remaining.indexOf(siblings[position]):siblings.length?remaining.indexOf(siblings[position-1])+1:remaining.length;
    layer.parentId=parentId;remaining.splice(index,0,layer);doc.layers=remaining;
  }
  export function removeLayer(doc:TimelineDoc,layerId:string){
    if(!doc.layers.some(layer=>layer.id===layerId))return false;
    const children=new Map<string,string[]>();
    for(const layer of doc.layers){if(layer.parentId===null)continue;const siblings=children.get(layer.parentId)??[];siblings.push(layer.id);children.set(layer.parentId,siblings);}
    const removed=new Set([layerId]);for(const id of removed)for(const child of children.get(id)??[])removed.add(child);
    doc.layers=doc.layers.filter(layer=>!removed.has(layer.id));doc.cels=doc.cels.filter(cel=>!removed.has(cel.layerId));prune(doc);return true;
  }
  export function setLayerLocked(doc:TimelineDoc,layerId:string,locked:boolean){getLayer(doc,layerId).locked=locked;}
  export function isLayerEffectivelyLocked(doc:TimelineDoc,layerId:string){
    const visited=new Set<string>();
    for(let layer=doc.layers.find(item=>item.id===layerId);layer;layer=doc.layers.find(item=>item.id===layer?.parentId)){
      if(layer.locked||visited.has(layer.id))return true;
      visited.add(layer.id);
    }
    return false;
  }
  export const isLocked=isLayerEffectivelyLocked;
  export function frameSequence(tag:AnimTag,frameCount:number){
    const first=Math.max(0,tag.fromFrameIndex),last=Math.min(frameCount-1,tag.toFrameIndex);
    const sequence=Array.from({length:Math.max(0,last-first+1)},(_,index)=>first+index);
    if(tag.direction==='reverse')sequence.reverse();
    if(tag.direction==='pingpong')sequence.push(...sequence.slice(1,-1).reverse());
    return sequence;
  }
  export function setTag(doc:SpriteDocument,tag:AnimTag){
    if(!Number.isInteger(tag.fromFrameIndex)||!Number.isInteger(tag.toFrameIndex)||tag.fromFrameIndex<0||tag.toFrameIndex>=doc.frames.length||tag.fromFrameIndex>tag.toFrameIndex)throw new Error(timelineErrorText('editor.timeline.invalidTagRange'));
    const index=doc.tags.findIndex(item=>item.id===tag.id);
    if(index<0)doc.tags.push({...tag});else doc.tags[index]={...tag};
  }
  export function removeTag(doc:SpriteDocument,id:string){doc.tags=doc.tags.filter(tag=>tag.id!==id);}
  export function getTagPlaybackOrder(doc:TimelineDoc,tagId?:string){
    if(tagId===undefined)return doc.frames.map(frame=>frame.id);
    const tag=doc.tags.find(item=>item.id===tagId);
    return tag?frameSequence(tag,doc.frames.length).map(index=>doc.frames[index].id):[];
  }
  export function computeOnionSkin(doc:TimelineDoc,frameIndex:number,prevCount:number,nextCount:number,opacity:number){
    if(!Number.isInteger(frameIndex)||frameIndex<0||frameIndex>=doc.frames.length)return new Uint8ClampedArray(doc.width*doc.height*4);
    return EditorCore.composeOnion(doc,frameIndex,Math.max(0,Math.floor(prevCount)),Math.max(0,Math.floor(nextCount)),Math.min(1,Math.max(0,opacity)));
  }
  export type HistoryEntry=TimelineHistoryEntry;
  type RestoreHistory=(kind:HistoryEntry['kind'],selection:Selection|undefined,floating?:FloatingSelection|null,cell?:CellIdentity)=>void;
  export function snapshot(doc:TimelineDoc):TimelineDoc{return structuredClone(doc);}
  export function canvasGeometry(doc:TimelineDoc):CanvasGeometry{
    return {width:doc.width,height:doc.height,positions:doc.cels.map(({x,y})=>({x,y}))};
  }
  export function pixelChange(buffer:PixelBuffer,before?:Uint8ClampedArray):PixelHistoryEntry|null{
    const {id,width,height,rgba}=buffer;
    let left=width,top=height,right=0,bottom=0;
    for(let row=0;row<height;row++)for(let col=0;col<width;col++){
      const offset=(row*width+col)*4;
      if(rgba[offset]===(before?.[offset]??0)&&rgba[offset+1]===(before?.[offset+1]??0)&&
        rgba[offset+2]===(before?.[offset+2]??0)&&rgba[offset+3]===(before?.[offset+3]??0))continue;
      left=Math.min(left,col);top=Math.min(top,row);right=Math.max(right,col+1);bottom=Math.max(bottom,row+1);
    }
    if(left>=right)return null;
    const w=right-left,h=bottom-top;
    const patch=(pixels:Uint8ClampedArray)=>{
      const data=new Uint8ClampedArray(w*h*4);
      for(let row=0;row<h;row++){
        const start=((top+row)*width+left)*4;
        data.set(pixels.subarray(start,start+w*4),row*w*4);
      }
      return data;
    };
    return {kind:'pixels',bufferId:id,dirtyRect:{x:left,y:top,w,h},before:before?patch(before):new Uint8ClampedArray(0),after:patch(rgba)};
  }
  export function newCelChange(doc:TimelineDoc,cell:CellIdentity):Extract<HistoryEntry,{kind:'newCel'}>|null{
    const cel=findCel(doc,cell.layerId,cell.frameId);
    const buffer=cel&&doc.buffers.find(item=>item.id===cel.bufferId),patch=buffer&&pixelChange(buffer);
    return cel&&patch?{kind:'newCel',cel,dirtyRect:patch.dirtyRect,after:patch.after}:null;
  }
  export function historyCell(doc:TimelineDoc,cell:CellIdentity){
    const frameIndex=doc.frames.findIndex(frame=>frame.id===cell.frameId);
    return frameIndex>=0&&doc.layers.some(layer=>layer.id===cell.layerId)?{layerId:cell.layerId,frameIndex}:null;
  }
  export class History{
    private entries:{entry:HistoryEntry;bytes:number}[]=[];
    private cursor=0;
    constructor(private readonly maxBytes=64*1024*1024){}
    get canUndo(){return this.cursor>0;}
    get canRedo(){return this.cursor<this.entries.length;}
    push(entry:HistoryEntry){
      entry=structuredClone(entry);
      const selection=entry.kind==='selection'?entry:entry.selection;
      const maskBytes=(selection?.before?.mask.byteLength??0)+(selection?.after?.mask.byteLength??0);
      let bytes=maskBytes;
      if(entry.kind==='pixels')bytes+=entry.before.byteLength+entry.after.byteLength;
      if(entry.kind==='newCel')bytes+=entry.after.byteLength;
      if(entry.kind==='canvas')bytes+=(entry.before.positions.length+entry.after.positions.length+2)*16;
      if(entry.kind==='floating')bytes+=entry.before.pixels.byteLength+entry.before.mask.byteLength;
      if(entry.kind==='structure')for(const state of [entry.before,entry.after])
        bytes+=state.buffers.reduce((total,buffer)=>total+buffer.rgba.byteLength,0)+JSON.stringify({...state,buffers:[]}).length*2;
      this.entries.splice(this.cursor);this.entries.push({entry,bytes});
      while(this.entries.length>40||this.entries.reduce((sum,item)=>sum+item.bytes,0)>this.maxBytes)this.entries.shift();
      this.cursor=this.entries.length;
    }
    undo(doc:SpriteDocument,restore?:RestoreHistory){return this.step(doc,'before',restore);}
    redo(doc:SpriteDocument,restore?:RestoreHistory){return this.step(doc,'after',restore);}
    private step(doc:SpriteDocument,side:'before'|'after',restore?:RestoreHistory){
      const undo=side==='before',record=this.entries[this.cursor-Number(undo)];
      if(!record)return false;
      const {entry}=record;
      this.apply(doc,entry,side);this.cursor+=undo?-1:1;
      const selection=entry.kind==='selection'?entry:entry.selection;
      restore?.(entry.kind,selection?structuredClone(selection[side]):undefined,entry.kind==='floating'?structuredClone(entry[side]):undefined,
        entry.kind==='selection'?undefined:entry.cell);
      return true;
    }
    private apply(doc:SpriteDocument,entry:HistoryEntry,side:'before'|'after'){
      if(entry.kind==='selection'||entry.kind==='floating')return;
      if(entry.kind==='structure'){Object.assign(doc,structuredClone(entry[side]));return;}
      if(entry.kind==='canvas'){
        const {width,height,positions}=entry[side];
        doc.width=width;doc.height=height;
        doc.cels.forEach((cel,index)=>Object.assign(cel,positions[index]));
        return;
      }
      if(entry.kind==='newCel'){
        const {layerId,frameId,bufferId}=entry.cel;
        if(side==='before'){deleteCel(doc,layerId,frameId);return;}
        Object.assign(createCel(doc,layerId,frameId,bufferId),entry.cel);
      }
      const bufferId=entry.kind==='newCel'?entry.cel.bufferId:entry.bufferId;
      const buffer=doc.buffers.find(item=>item.id===bufferId);if(!buffer)throw new Error(timelineErrorText('editor.timeline.missingHistoryBuffer'));
      const {x,y,w,h}=entry.dirtyRect,data=entry.kind==='newCel'?entry.after:entry[side];
      if(![x,y,w,h].every(Number.isInteger)||x<0||y<0||w<=0||h<=0||x+w>buffer.width||y+h>buffer.height||data.length!==w*h*4)throw new Error(timelineErrorText('editor.timeline.invalidHistoryBounds'));
      for(let row=0;row<h;row++)buffer.rgba.set(data.subarray(row*w*4,(row+1)*w*4),((y+row)*buffer.width+x)*4);
    }
  }
}
