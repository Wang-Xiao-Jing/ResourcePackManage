const {t,localizedError}=require('../locales.cjs');
const {inflateSync,deflateSync}=require('node:zlib');
const {decodePng,encodePng,collectWarnings}=require('./codec.cjs');
const LIMITS={maxWidth:4096,maxHeight:4096,maxFrames:4096,maxDecodedBytes:128*1024*1024,maxFileBytes:128*1024*1024};
function integer(value,min,max,label){if(!Number.isSafeInteger(value)||value<min||value>max)throw localizedError('tool.aseprite.invalidRange',{field:t(label)});return value;}
function reader(buffer){
  let offset=0;
  const take=size=>{if(size<0||size>buffer.length-offset)throw localizedError('tool.aseprite.truncated');const value=buffer.subarray(offset,offset+size);offset+=size;return value;};
  const u16=()=>take(2).readUInt16LE();
  return {take,u16,u8:()=>take(1)[0],i16:()=>take(2).readInt16LE(),u32:()=>take(4).readUInt32LE(),str:()=>take(u16()).toString('utf8'),left:()=>buffer.length-offset};
}
function decodeAse(bytes,limits={}){
  const cap={...LIMITS,...limits};
  integer(bytes.length,128,cap.maxFileBytes,'tool.aseprite.fileSize');
  const input=reader(Buffer.from(bytes)),header=reader(input.take(128));
  if(header.u32()!==bytes.length||header.u16()!==0xa5e0)throw localizedError('tool.aseprite.invalidHeader');
  const count=integer(header.u16(),1,cap.maxFrames,'tool.aseprite.frameCount');
  const width=integer(header.u16(),1,cap.maxWidth,'tool.aseprite.width'),height=integer(header.u16(),1,cap.maxHeight,'tool.aseprite.height');
  const depth=header.u16(),flags=header.u32(),speed=header.u16();header.take(8);const transparent=header.u8();
  if(![8,16,32].includes(depth))throw localizedError('tool.aseprite.unsupportedDepth');
  const warnings=collectWarnings(),layers=[],frames=[],tags=[],palette=[];
  let decoded=0,nextBuffer=0,modern=false;
  if(flags&~3)warnings.addMessage('tool.aseprite.headerFlags');
  if(depth!==32)warnings.addMessage('tool.aseprite.convertedDepth',{depth:depth});
  for(let frameIndex=0;frameIndex<count;frameIndex++){
    const frame=reader(input.take(input.u32()-4));
    if(frame.u16()!==0xf1fa)throw localizedError('tool.aseprite.frameSignature');
    const oldCount=frame.u16(),durationMs=frame.u16()||speed||100;
    frame.take(2);const chunks=frame.u32()||oldCount;
    const cels=[],pending=[],legacy=[];
    for(let chunkIndex=0;chunkIndex<chunks;chunkIndex++){
      const chunk=reader(frame.take(frame.u32()-4)),type=chunk.u16();
      if(type===0x2004){
        const layerFlags=chunk.u16(),layerType=chunk.u16(),childLevel=chunk.u16();chunk.take(4);
        const blendMode=chunk.u16(),opacity=chunk.u8();chunk.take(3);const name=chunk.str();
        if(layerType>1)warnings.addMessage('tool.aseprite.unsupportedLayer',{type:layerType});
        if(blendMode>18)warnings.addMessage('tool.aseprite.unknownBlend',{mode:blendMode});
        layers.push({name,type:layerType,childLevel,blendMode,opacity:(flags&1)&&(layerType!==1||(flags&2))?opacity:255,flags:layerFlags,visible:!!(layerFlags&1),locked:!(layerFlags&2),reference:!!(layerFlags&64)});
      }else if(type===0x2005){
        const layerIndex=chunk.u16(),x=chunk.i16(),y=chunk.i16(),opacity=chunk.u8(),celType=chunk.u16(),zIndex=chunk.i16();chunk.take(5);
        const cel={layerIndex,x,y,opacity,zIndex};
        if(celType===1){pending.push({cel,linkedFrame:chunk.u16()});cels.push(cel);continue;}
        if(celType!==0&&celType!==2){warnings.addMessage('tool.aseprite.unsupportedCel',{type:celType});continue;}
        const celWidth=integer(chunk.u16(),1,cap.maxWidth,'tool.aseprite.celWidth'),celHeight=integer(chunk.u16(),1,cap.maxHeight,'tool.aseprite.celHeight');
        const pixels=celWidth*celHeight,expected=pixels*(depth/8);
        decoded+=pixels*4;integer(decoded,1,cap.maxDecodedBytes,'tool.aseprite.decodedBytes');
        const payload=chunk.take(chunk.left());
        const raw=celType===2?inflateSync(payload,{maxOutputLength:expected}):payload;
        if(raw.length!==expected)throw localizedError('tool.aseprite.celLength');
        Object.assign(cel,{width:celWidth,height:celHeight,bufferId:nextBuffer++});
        pending.push({cel,raw});cels.push(cel);
      }else if(type===0x2019){
        modern=true;
        const size=integer(chunk.u32(),1,65536,'tool.aseprite.paletteSize'),first=chunk.u32(),last=chunk.u32();chunk.take(8);
        integer(first,0,size-1,'tool.aseprite.paletteStart');integer(last,first,size-1,'tool.aseprite.paletteEnd');palette.length=size;
        for(let index=first;index<=last;index++){
          const entryFlags=chunk.u16(),rgba=[...chunk.take(4)];
          palette[index]={rgba,...(entryFlags&1?{name:chunk.str()}:{})};
          if(entryFlags&~1)warnings.addMessage('tool.aseprite.paletteFlags');
        }
      }else if(type===0x0004||type===0x0011){legacy.push({chunk,type});}
      else if(type===0x2018){
        const total=chunk.u16();chunk.take(8);
        for(let index=0;index<total;index++){
          const from=integer(chunk.u16(),0,count-1,'tool.aseprite.tagStart'),to=integer(chunk.u16(),from,count-1,'tool.aseprite.tagEnd');
          const direction=chunk.u8(),repeat=chunk.u16();chunk.take(6);const color=[...chunk.take(3)];chunk.take(1);
          if(direction>3)warnings.addMessage('tool.aseprite.unknownDirection',{direction:direction});
          tags.push({from,to,direction,repeat,color,name:chunk.str()});
        }
      }else warnings.addMessage('tool.aseprite.unknownChunk',{type:type.toString(16).padStart(4,'0')});
    }
    if(frame.left())throw localizedError('tool.aseprite.frameTrailing');
    if(!modern)for(const {chunk,type} of legacy){
      const packets=chunk.u16();let index=0;
      for(let packet=0;packet<packets;packet++){
        index+=chunk.u8();const colors=chunk.u8()||256;integer(index+colors,1,256,'tool.aseprite.legacyPaletteRange');
        for(let entry=0;entry<colors;entry++)palette[index++]={rgba:[...chunk.take(3)].map(value=>type===0x0011?Math.round(value*255/63):value).concat(255)};
      }
    }
    for(const {cel,raw,linkedFrame} of pending){
      const layer=layers[cel.layerIndex];if(!layer)throw localizedError('tool.aseprite.layerIndexInvalid');
      if(!raw){
        const target=frames[linkedFrame]?.cels.find(item=>item.layerIndex===cel.layerIndex);
        if(!target)throw localizedError('tool.aseprite.linkedCelInvalid');
        Object.assign(cel,{width:target.width,height:target.height,bufferId:target.bufferId,pixels:target.pixels});continue;
      }
      if(depth===32){cel.pixels=new Uint8Array(raw);continue;}
      cel.pixels=new Uint8Array(cel.width*cel.height*4);
      for(let index=0;index<cel.width*cel.height;index++){
        if(depth===16){const gray=raw[index*2];cel.pixels.set([gray,gray,gray,raw[index*2+1]],index*4);continue;}
        const color=palette[raw[index]]?.rgba;
        if(raw[index]===transparent&&!(layer.flags&8))continue;
        if(color)cel.pixels.set(color,index*4);else warnings.addMessage('tool.aseprite.missingPaletteEntry');
      }
    }
    frames.push({durationMs,cels});
  }
  if(input.left())throw localizedError('tool.aseprite.fileTrailing');
  return {doc:{width,height,layers,frames,palette,tags},...warnings.result()};
}

function number(value,size,signed=false){
  const result=Buffer.alloc(size);
  if(signed)result.writeIntLE(integer(value,-32768,32767,'tool.aseprite.signedField'),0,size);
  else result.writeUIntLE(integer(value,0,2**(size*8)-1,'tool.aseprite.unsignedField'),0,size);
  return result;
}
const byte=value=>number(value,1),word=value=>number(value,2),dword=value=>number(value,4),short=value=>number(value,2,true);
function string(value){const data=Buffer.from(value??'','utf8');return Buffer.concat([word(data.length),data]);}
function pack(type,parts){const data=Buffer.concat(parts);return Buffer.concat([dword(data.length+6),word(type),data]);}
function encodeAse(doc){
  const {layers,frames,palette=[],tags=[]}=doc;
  const width=integer(doc.width,1,LIMITS.maxWidth,'tool.aseprite.width'),height=integer(doc.height,1,LIMITS.maxHeight,'tool.aseprite.height');
  integer(frames.length,1,LIMITS.maxFrames,'tool.aseprite.frameCount');integer(palette.length,0,65536,'tool.aseprite.paletteSize');
  const header=Buffer.alloc(128),initial=[],seen=new Map();let decoded=0,fileSize=128;
  header.writeUInt16LE(0xa5e0,4);header.writeUInt16LE(frames.length,6);header.writeUInt16LE(width,8);header.writeUInt16LE(height,10);header.writeUInt16LE(32,12);
  header.writeUInt32LE(3,14);header.writeUInt16LE(frames[0].durationMs??100,18);header.writeUInt16LE(palette.length<=65535?palette.length:0,32);header[34]=header[35]=1;
  for(const layer of layers){
    let flags=layer.flags??3;
    for(const [value,bit] of [[layer.visible,1],[layer.locked===undefined?undefined:!layer.locked,2],[layer.reference,64]])if(value!==undefined)flags=value?flags|bit:flags&~bit;
    initial.push(pack(0x2004,[word(flags),word(integer(layer.type??0,0,1,'tool.aseprite.layerType')),word(layer.childLevel??0),Buffer.alloc(4),word(layer.blendMode??0),byte(layer.opacity??255),Buffer.alloc(3),string(layer.name)]));
  }
  if(palette.length)initial.push(pack(0x2019,[dword(palette.length),dword(0),dword(palette.length-1),Buffer.alloc(8),...Array.from(palette,entry=>{
    const rgba=entry?.rgba??[0,0,0,0];if(rgba.length!==4)throw localizedError('tool.aseprite.paletteRgba');
    return Buffer.concat([word(entry?.name!==undefined?1:0),...rgba.map(byte),...(entry?.name!==undefined?[string(entry.name)]:[])]);
  })]));
  if(tags.length)initial.push(pack(0x2018,[word(tags.length),Buffer.alloc(8),...tags.map(tag=>Buffer.concat([
    word(integer(tag.from,0,frames.length-1,'tool.aseprite.tagStart')),word(integer(tag.to,tag.from,frames.length-1,'tool.aseprite.tagEnd')),byte(integer(tag.direction??0,0,3,'tool.aseprite.direction')),word(tag.repeat??0),Buffer.alloc(6),Buffer.from(tag.color??[0,0,0]),byte(0),string(tag.name),
  ]))]));
  const frameBytes=frames.map((frame,index)=>{
    const chunks=index===0?initial:[],used=new Set();
    for(const cel of frame.cels){
      const layerIndex=integer(cel.layerIndex,0,layers.length-1,'tool.aseprite.layerIndex');
      if(used.has(layerIndex)||layers[layerIndex].type===1)throw localizedError('tool.aseprite.duplicateLayer');used.add(layerIndex);
      const celWidth=integer(cel.width,1,LIMITS.maxWidth,'tool.aseprite.celWidth'),celHeight=integer(cel.height,1,LIMITS.maxHeight,'tool.aseprite.celHeight');
      if(cel.pixels?.length!==celWidth*celHeight*4)throw localizedError('tool.aseprite.celLength');
      const data=Buffer.from(cel.pixels.buffer,cel.pixels.byteOffset,cel.pixels.byteLength);
      const layerBuffers=seen.get(layerIndex)??new Map();seen.set(layerIndex,layerBuffers);
      const original=cel.bufferId==null?undefined:layerBuffers.get(cel.bufferId);
      if(original&&(original.width!==celWidth||original.height!==celHeight||!original.data.equals(data)))throw localizedError('tool.aseprite.bufferMismatch');
      let payload;
      if(original)payload=[word(original.index)];
      else{
        decoded+=data.length;integer(decoded,1,LIMITS.maxDecodedBytes,'tool.aseprite.decodedBytes');
        if(cel.bufferId!=null)layerBuffers.set(cel.bufferId,{index,width:celWidth,height:celHeight,data});
        payload=[word(celWidth),word(celHeight),deflateSync(data)];
      }
      chunks.push(pack(0x2005,[word(layerIndex),short(cel.x??0),short(cel.y??0),byte(cel.opacity??255),word(original?1:2),short(cel.zIndex??0),Buffer.alloc(5),...payload]));
    }
    const size=16+chunks.reduce((sum,chunk)=>sum+chunk.length,0);fileSize+=size;integer(fileSize,128,LIMITS.maxFileBytes,'tool.aseprite.fileSize');
    return Buffer.concat([dword(size),word(0xf1fa),word(Math.min(chunks.length,65535)),word(frame.durationMs??100),word(0),dword(chunks.length),...chunks]);
  });
  header.writeUInt32LE(fileSize);return Buffer.concat([header,...frameBytes]);
}

function grid(index,columns,rows,order){return order==='column-major'?[Math.floor(index/rows),index%rows]:[index%columns,Math.floor(index/columns)];}
function checkOrder(order){if(!['row-major','column-major'].includes(order))throw localizedError('tool.aseprite.sheetOrder');}
function importSpriteSheet(bytes,{cellW,cellH,order='row-major'}){
  checkOrder(order);integer(cellW,1,LIMITS.maxWidth,'tool.aseprite.cellWidth');integer(cellH,1,LIMITS.maxHeight,'tool.aseprite.cellHeight');
  integer(bytes.length,33,LIMITS.maxFileBytes,'tool.aseprite.pngSize');
  const image=decodePng(bytes,{maxPixels:LIMITS.maxDecodedBytes/8});
  const columns=Math.floor(image.width/cellW),rows=Math.floor(image.height/cellH);
  integer(columns*rows,1,LIMITS.maxFrames,'tool.aseprite.sheetFrames');
  const frames=[],warnings=collectWarnings();let transparent=0;
  if(image.width%cellW||image.height%cellH)warnings.addMessage('tool.aseprite.sheetRemainder');
  for(let index=0;index<columns*rows;index++){
    const [col,row]=grid(index,columns,rows,order),data=new Uint8Array(cellW*cellH*4);
    for(let line=0;line<cellH;line++){
      const start=((row*cellH+line)*image.width+col*cellW)*4;data.set(image.data.subarray(start,start+cellW*4),line*cellW*4);
    }
    frames.push({width:cellW,height:cellH,data});
    transparent=data.some((value,offset)=>offset%4===3&&value)?0:transparent+1;
  }
  if(transparent)warnings.addMessage('tool.aseprite.transparentFrames',{count:transparent});
  return {frames,width:cellW,height:cellH,...warnings.result()};
}
function exportSpriteSheet(frames,width,height,{columns=frames.length,order='row-major'}={}){
  checkOrder(order);integer(width,1,LIMITS.maxWidth,'tool.aseprite.frameWidth');integer(height,1,LIMITS.maxHeight,'tool.aseprite.frameHeight');
  integer(frames.length,1,LIMITS.maxFrames,'tool.aseprite.frameCount');integer(columns,1,frames.length,'tool.aseprite.columns');
  const rows=Math.ceil(frames.length/columns),stride=columns*width*4,total=stride*rows*height;
  integer(total,1,LIMITS.maxDecodedBytes/2,'tool.aseprite.sheetBytes');const pixels=new Uint8Array(total);
  frames.forEach((frame,index)=>{
    const data=frame.data??frame; if(data.length!==width*height*4||(frame.width!==undefined&&frame.width!==width)||(frame.height!==undefined&&frame.height!==height))throw localizedError('tool.aseprite.sheetFrameMismatch');
    const [col,row]=grid(index,columns,rows,order);
    for(let line=0;line<height;line++)pixels.set(data.subarray(line*width*4,(line+1)*width*4),(row*height+line)*stride+col*width*4);
  });
  return encodePng(columns*width,rows*height,pixels);
}
module.exports={decodeAse,encodeAse,importSpriteSheet,exportSpriteSheet,LIMITS};
