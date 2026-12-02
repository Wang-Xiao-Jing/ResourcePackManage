const {localizedError}=require('./locales.cjs');
const {deflateSync,inflateSync}=require('node:zlib');
const magic=Buffer.from([82,80,77,84,69,88,0,1]);
const limits={side:4096,frames:4096,header:4*1024*1024,bytes:128*1024*1024};
const modes=['normal','multiply','screen','overlay','soft-light','darken','lighten','difference'];
const defaults={version:1,handler:'flatten',options:{}};
function check(value,key){if(!value)throw localizedError(key);}
const integer=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;
const side=value=>integer(value,1,limits.side);
const opacity=value=>Number.isFinite(value)&&value>=0&&value<=1;
const id=value=>typeof value==='string'&&value.length>0&&value.length<=256;
function mapIds(items){check(Array.isArray(items),'textureProject.error.invalidList');const map=new Map();for(const item of items){check(item&&id(item.id)&&!map.has(item.id),'textureProject.error.invalidId');map.set(item.id,item);}return map;}
function checkPortable(value){
  if(typeof value==='string')check(!/^(?:[a-z]:[\\/]|[\\/])/i.test(value),'textureProject.error.absolutePath');
  else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){checkPortable(key);checkPortable(item);}
}
function validate(doc){
  check(doc&&side(doc.width)&&side(doc.height),'textureProject.error.canvasLimit');
  const layers=mapIds(doc.layers),frames=mapIds(doc.frames),buffers=mapIds(doc.buffers);mapIds(doc.tags);
  check(integer(frames.size,1,limits.frames),'textureProject.error.frameLimit');
  const done=new Set();
  for(const layer of layers.values()){
    check(typeof layer.name==='string'&&['layer','group','reference'].includes(layer.kind)&&modes.includes(layer.blend)&&opacity(layer.opacity)&&typeof layer.visible==='boolean'&&typeof layer.locked==='boolean','textureProject.error.invalidLayer');
    let current=layer;const trail=new Set();
    while(current&&!done.has(current.id)){
      check(!trail.has(current.id),'textureProject.error.layerCycle');trail.add(current.id);
      if(current.parentId===null)break;
      current=layers.get(current.parentId);check(current?.kind==='group','textureProject.error.parentGroup');
    }
    for(const key of trail)done.add(key);
  }
  for(const frame of frames.values())check(integer(frame.durationMs,1,2147483647),'textureProject.error.frameDuration');
  let size=0;for(const buffer of buffers.values()){
    check(side(buffer.width)&&side(buffer.height),'textureProject.error.bufferSize');size+=buffer.width*buffer.height*4;check(size<=limits.bytes,'textureProject.error.decompressionLimit');
  }
  check(Array.isArray(doc.cels),'textureProject.error.celList');const cells=new Map();
  for(const cel of doc.cels){
    check(cel&&layers.has(cel.layerId)&&layers.get(cel.layerId).kind!=='group'&&frames.has(cel.frameId)&&buffers.has(cel.bufferId)&&opacity(cel.opacity)&&integer(cel.x,-2147483648,2147483647)&&integer(cel.y,-2147483648,2147483647),'textureProject.error.invalidCel');
    const used=cells.get(cel.layerId)??new Set();check(!used.has(cel.frameId),'textureProject.error.duplicateCel');used.add(cel.frameId);cells.set(cel.layerId,used);
  }
  for(const tag of doc.tags)check(typeof tag.name==='string'&&integer(tag.fromFrameIndex,0,frames.size-1)&&integer(tag.toFrameIndex,tag.fromFrameIndex,frames.size-1)&&['forward','reverse','pingpong'].includes(tag.direction),'editor.timeline.invalidTagRange');
  return size;
}
function encode(snapshot){
  const {doc,palette=[],exportSettings=defaults}=snapshot;const size=validate(doc);
  const {width,height}=doc;
  const select=(items,keys)=>items.map(item=>Object.fromEntries(keys.filter(key=>Object.hasOwn(item,key)).map(key=>[key,item[key]])));
  const header={schemaVersion:1,width,height,
    layers:select(doc.layers,['id','name','kind','blend','opacity','visible','locked','parentId','collapsed']),frames:select(doc.frames,['id','durationMs']),
    cels:select(doc.cels,['layerId','frameId','bufferId','x','y','opacity']),tags:select(doc.tags,['id','name','direction','fromFrameIndex','toFrameIndex','color']),
    buffers:select(doc.buffers,['id','width','height']),palette,exportSettings};
  validateOptions(header);checkPortable(header);
  const metadata=Buffer.from(JSON.stringify(header));check(metadata.length<=limits.header,'textureProject.error.headerLimit');
  const pixels=Buffer.allocUnsafe(size);let offset=0;
  for(const buffer of doc.buffers){const length=buffer.width*buffer.height*4;check(ArrayBuffer.isView(buffer.rgba)&&buffer.rgba.BYTES_PER_ELEMENT===1&&buffer.rgba.byteLength===length,'textureProject.error.rgbaLength');pixels.set(buffer.rgba,offset);offset+=length;}
  const compressed=deflateSync(pixels),prefix=Buffer.alloc(12);magic.copy(prefix);prefix.writeUInt32LE(metadata.length,8);
  check(prefix.length+metadata.length+compressed.length<=limits.bytes,'textureProject.error.fileLimit');return Buffer.concat([prefix,metadata,compressed]);
}
function validateOptions({palette,exportSettings}){
  check(Array.isArray(palette)&&exportSettings?.version===1&&id(exportSettings.handler)&&exportSettings.options&&typeof exportSettings.options==='object'&&!Array.isArray(exportSettings.options),'textureProject.error.exportSettings');
}
function decode(bytes){
  bytes=Buffer.from(bytes);check(bytes.length<=limits.bytes&&bytes.length>=12,'textureProject.error.fileTruncated');check(bytes.subarray(0,8).equals(magic),'textureProject.error.magic');
  const length=bytes.readUInt32LE(8);check(length>0&&length<=limits.header&&12+length<bytes.length,'textureProject.error.headerTruncated');
  const {schemaVersion,palette,exportSettings,...doc}=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(12,12+length)));
  check(schemaVersion===1,'textureProject.error.unknownVersion');validateOptions({palette,exportSettings});checkPortable({doc,palette,exportSettings});const size=validate(doc);
  const compressed=bytes.subarray(12+length),result=inflateSync(compressed,{maxOutputLength:Math.max(1,size),info:true});
  check(result.buffer.length===size&&result.engine.bytesWritten===compressed.length,'textureProject.error.compressedLength');
  let offset=0;for(const buffer of doc.buffers){const length=buffer.width*buffer.height*4;buffer.rgba=new Uint8ClampedArray(result.buffer.subarray(offset,offset+length));offset+=length;}
  return {doc,palette,exportSettings};
}
const exporters=new Map();
function registerExporter(key,handler){check(/^[a-z][a-z0-9-]*$/.test(key)&&typeof handler==='function'&&!exporters.has(key),'textureProject.error.exporterDuplicate');exporters.set(key,handler);}
const getExporter=key=>exporters.get(key),listExporters=()=>[...exporters.keys()];
function runExportPipeline(snapshot,settings=snapshot.exportSettings??defaults){validateOptions({palette:snapshot.palette??[],exportSettings:settings});const handler=getExporter(settings.handler);check(handler,'textureProject.error.unknownExporter');return handler(snapshot,settings.options);}
registerExporter('flatten',({doc})=>{
  const {width,height,frames}=doc;check(width*height*frames.length*4<=limits.bytes,'textureProject.error.exportPixelLimit');
  const core={};require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'ui/build/editor/blend.js'),'utf8'),core);
  const pixels=new Uint8Array(width*height*frames.length*4);
  frames.forEach((frame,index)=>pixels.set(core.EditorCore.composeFrame(doc,frame.id,'export'),index*width*height*4));
  return {width,height:height*frames.length,pixels,frameDurationsMs:frames.map(frame=>frame.durationMs)};
});
module.exports={encode,decode,registerExporter,getExporter,listExporters,runExportPipeline,limits};
