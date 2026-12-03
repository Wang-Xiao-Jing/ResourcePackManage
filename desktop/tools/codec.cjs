const {t,localizedError}=require('../locales.cjs');
const zlib = require('node:zlib');

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf,{maxPixels=Infinity,maxWidth=Infinity,maxHeight=Infinity,strict=false}={}) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(sig)) throw localizedError('tool.codec.invalidPng');
  if(buf.length<33||buf.readUInt32BE(8)!==13||buf.toString('ascii',12,16)!=='IHDR')throw localizedError('tool.codec.missingIhdr');
  const width=buf.readUInt32BE(16),height=buf.readUInt32BE(20),bitDepth=buf[24],colorType=buf[25],interlace=buf[28];
  if(!width||!height||width>maxWidth||height>maxHeight||width>maxPixels/height)throw localizedError('tool.codec.pngSizeLimit');
  if(buf[26]||buf[27]||interlace>1)throw localizedError('tool.codec.invalidPng');
  const depths={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]}[colorType];
  if(!depths?.includes(bitDepth))throw localizedError('tool.codec.pngDepth',{depth:bitDepth});
  if(strict&&crc32(buf.subarray(12,29))!==buf.readUInt32BE(29))throw localizedError('tool.codec.invalidPng');
  let offset=33,ended=false;
  let palette = null, trns = null;
  const idats = [];
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    if(length>buf.length-offset-12)throw localizedError('tool.codec.invalidPng');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if(strict&&crc32(buf.subarray(offset+4,offset+8+length))!==buf.readUInt32BE(offset+8+length))throw localizedError('tool.codec.invalidPng');
    offset += 12 + length;
    if(type==='IHDR')throw localizedError('tool.codec.invalidPng');
    if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND'){ended=length===0;break;}
  }
  if(strict&&(!ended||offset!==buf.length))throw localizedError('tool.codec.invalidPng');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  if(!idats.length||(colorType===3&&(!palette?.length||palette.length%3||palette.length>768)))throw localizedError('tool.codec.invalidPng');
  const bps = bitDepth === 16 ? 2 : 1;
  const bits=channels*bitDepth,bpp=Math.ceil(bits/8),rgbaLength=width*height*4;
  const passes=(interlace?[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]]:[[0,0,1,1]])
    .map(([left,top,stepX,stepY])=>{
      const columns=Math.ceil((width-left)/stepX),rows=Math.ceil((height-top)/stepY);
      return {left,top,stepX,stepY,columns,rows,stride:Math.ceil(columns*bits/8)};
    }).filter(pass=>pass.columns>0&&pass.rows>0);
  const expected=passes.reduce((total,pass)=>total+pass.rows*(pass.stride+1),0);
  if(!Number.isSafeInteger(expected)||expected>0x7fffffff||!Number.isSafeInteger(rgbaLength)||rgbaLength>0x7fffffff)
    throw localizedError('tool.codec.pngDecodedLimit');
  const raw=zlib.inflateSync(Buffer.concat(idats),{maxOutputLength:expected});
  if(raw.length!==expected)throw localizedError('tool.codec.pngDecodedLength');
  const rgba=new Uint8Array(rgbaLength),sampleMax=(1<<bitDepth)-1;
  const transparentGray=trns?.length===2?trns.readUInt16BE(0):-1;
  const transparentRgb=trns?.length===6?[trns.readUInt16BE(0),trns.readUInt16BE(2),trns.readUInt16BE(4)]:null;
  const sample=(line,index)=>bps===2?(line[index*2]<<8)|line[index*2+1]:line[index];
  let pos = 0;
  for(const {left,top,stepX,stepY,columns,rows,stride} of passes){
  const recon = new Uint8Array(rows * stride);
  for (let y = 0; y < rows; y++) {
    const filter = raw[pos++];
    if(filter>4)throw localizedError('tool.codec.invalidPng');
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[pos++];
      const a = x >= bpp ? recon[rowStart + x - bpp] : 0;
      const b = y > 0 ? recon[rowStart - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[rowStart - stride + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(a, b, c)) & 0xff;
      recon[rowStart + x] = val;
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const si=y*stride+x*bpp,di=((top+y*stepY)*width+left+x*stepX)*4;
      const packed=bitDepth<8?(recon[y*stride+Math.floor(x*bitDepth/8)]>>>(8-bitDepth-x*bitDepth%8))&sampleMax:undefined;
      if (colorType === 6) {
        rgba[di] = recon[si]; rgba[di + 1] = recon[si + bps];
        rgba[di + 2] = recon[si + 2 * bps]; rgba[di + 3] = recon[si + 3 * bps];
      } else if (colorType === 2) {
        rgba[di] = recon[si]; rgba[di + 1] = recon[si + bps];
        rgba[di + 2] = recon[si + 2 * bps];
        const index=si/bps;
        rgba[di + 3] = transparentRgb&&transparentRgb.every((value,channel)=>value===sample(recon,index+channel))?0:255;
      } else if (colorType === 4) {
        const g = recon[si];
        rgba[di] = g; rgba[di + 1] = g; rgba[di + 2] = g; rgba[di + 3] = recon[si + bps];
      } else if (colorType === 0) {
        const g=packed===undefined?recon[si]:packed*255/sampleMax;
        rgba[di] = g; rgba[di + 1] = g; rgba[di + 2] = g;
        rgba[di + 3]=(packed??sample(recon,si/bps))===transparentGray?0:255;
      } else if (colorType === 3 && palette) {
        const idx = packed??recon[si];
        if(idx*3+2>=palette.length)throw localizedError('tool.codec.invalidPng');
        rgba[di] = palette[idx * 3] || 0; rgba[di + 1] = palette[idx * 3 + 1] || 0;
        rgba[di + 2] = palette[idx * 3 + 2] || 0; rgba[di + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  }
  return { width, height, data: rgba };
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', zlib.deflateSync(raw, { level: 6 })), makeChunk('IEND', Buffer.alloc(0))]);
}

function decodeBmp(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) throw localizedError('tool.codec.invalidBmp');
  const dataOffset = buf.readUInt32LE(10), width = buf.readInt32LE(18);
  const rawHeight = buf.readInt32LE(22), height = Math.abs(rawHeight), topDown = rawHeight < 0;
  const bpp = buf.readUInt16LE(28);
  if (bpp !== 24 && bpp !== 32) throw localizedError('tool.codec.bmpDepth',{depth:bpp});
  const bytesPerPixel = bpp / 8, rowSize = Math.floor((bpp * width + 31) / 32) * 4;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcY = topDown ? y : (height - 1 - y), rowStart = dataOffset + srcY * rowSize;
    for (let x = 0; x < width; x++) {
      const si = rowStart + x * bytesPerPixel, di = (y * width + x) * 4;
      rgba[di] = buf[si + 2]; rgba[di + 1] = buf[si + 1]; rgba[di + 2] = buf[si];
      rgba[di + 3] = bytesPerPixel === 4 ? buf[si + 3] : 255;
    }
  }
  return { width, height, data: rgba };
}

function encodeBmp(width, height, rgba) {
  const rowSize = width * 4, pixelSize = rowSize * height, buf = Buffer.alloc(54 + pixelSize);
  buf[0] = 0x42; buf[1] = 0x4d;
  buf.writeUInt32LE(54 + pixelSize, 2); buf.writeUInt32LE(54, 10); buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18); buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26); buf.writeUInt16LE(32, 28); buf.writeUInt32LE(pixelSize, 34);
  for (let y = 0; y < height; y++) {
    const dstRow = 54 + (height - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4, di = dstRow + x * 4;
      buf[di] = rgba[si + 2]; buf[di + 1] = rgba[si + 1]; buf[di + 2] = rgba[si]; buf[di + 3] = rgba[si + 3];
    }
  }
  return buf;
}

function lzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize, eoiCode = clearCode + 1, out = [];
  let bitBuf = 0, bitCount = 0;
  const emit = (code, size) => {
    bitBuf |= (code << bitCount); bitCount += size;
    while (bitCount >= 8) { out.push(bitBuf & 0xff); bitBuf >>>= 8; bitCount -= 8; }
  };
  let codeSize = minCodeSize + 1, nextCode = eoiCode + 1, dict = new Map();
  emit(clearCode, codeSize);
  if (!indices.length) { emit(eoiCode, codeSize); if (bitCount > 0) out.push(bitBuf & 0xff); return Buffer.from(out); }
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i], key = (prefix << 8) | k;
    if (dict.has(key)) prefix = dict.get(key);
    else {
      emit(prefix, codeSize);
      if (nextCode < 4096) {
        dict.set(key, nextCode++);
        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
      } else { emit(clearCode, codeSize); dict = new Map(); codeSize = minCodeSize + 1; nextCode = eoiCode + 1; }
      prefix = k;
    }
  }
  emit(prefix, codeSize); emit(eoiCode, codeSize);
  if (bitCount > 0) out.push(bitBuf & 0xff);
  return Buffer.from(out);
}

function quantizeFramesTo256(frames) {
  const palette = [[0, 0, 0]], map = new Map(), indexedFrames = [];
  for (const frame of frames) {
    const idx = new Uint8Array(frame.width * frame.height);
    for (let i = 0, p = 0; i < frame.data.length; i += 4, p++) {
      if (frame.data[i + 3] < 128) { idx[p] = 0; continue; }
      const r = frame.data[i], g = frame.data[i + 1], b = frame.data[i + 2];
      const key = (r << 16) | (g << 8) | b;
      let ci = map.get(key);
      if (ci === undefined) {
        if (palette.length < 256) { ci = palette.length; palette.push([r, g, b]); map.set(key, ci); }
        else {
          let best = 1, bestDist = Infinity;
          for (let j = 1; j < palette.length; j++) {
            const dr = r - palette[j][0], dg = g - palette[j][1], db = b - palette[j][2];
            const d = dr * dr + dg * dg + db * db;
            if (d < bestDist) { bestDist = d; best = j; }
          }
          ci = best;
        }
      }
      idx[p] = ci;
    }
    indexedFrames.push(idx);
  }
  while (palette.length < 256) palette.push([0, 0, 0]);
  return { palette, indexedFrames };
}

function encodeGif(frames, delayCs = 10) {
  if (!frames.length) throw localizedError('tool.codec.noGifFrames');
  const { width, height } = frames[0];
  const { palette, indexedFrames } = quantizeFramesTo256(frames);
  const chunks = [];
  const header = Buffer.alloc(13);
  header.write('GIF89a', 0, 'ascii'); header.writeUInt16LE(width, 6); header.writeUInt16LE(height, 8);
  header[10] = 0xf7;
  chunks.push(header);
  const gct = Buffer.alloc(768);
  for (let i = 0; i < 256; i++) { gct[i * 3] = palette[i][0]; gct[i * 3 + 1] = palette[i][1]; gct[i * 3 + 2] = palette[i][2]; }
  chunks.push(gct);
  chunks.push(Buffer.from([0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00]));
  const delay = Math.max(2, Math.round(delayCs));
  for (let f = 0; f < indexedFrames.length; f++) {
    const gce = Buffer.alloc(8);
    gce[0] = 0x21; gce[1] = 0xf9; gce[2] = 0x04; gce[3] = 0x09;
    gce.writeUInt16LE(delay, 4); gce[6] = 0;
    chunks.push(gce);
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c; desc.writeUInt16LE(width, 5); desc.writeUInt16LE(height, 7);
    chunks.push(desc, Buffer.from([8]));
    const lzw = lzwEncode(indexedFrames[f], 8);
    for (let offset = 0; offset < lzw.length; offset += 255) {
      const sub = lzw.subarray(offset, Math.min(offset + 255, lzw.length));
      chunks.push(Buffer.from([sub.length]), sub);
    }
    chunks.push(Buffer.from([0x00]));
  }
  chunks.push(Buffer.from([0x3b]));
  return Buffer.concat(chunks);
}

function lzwDecode(data, minCodeSize, pixelCount,strict=false) {
  const clearCode = 1 << minCodeSize, eoiCode = clearCode + 1, out = new Uint8Array(pixelCount);
  let outPos = 0, bitPos = 0, codeSize = minCodeSize + 1, nextCode = eoiCode + 1;
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4096);
  const readCode = (size) => {
    let val = 0;
    for (let i = 0; i < size; i++) {
      const byteIdx = bitPos >> 3;
      if (byteIdx >= data.length) return eoiCode;
      if (data[byteIdx] & (1 << (bitPos & 7))) val |= (1 << i);
      bitPos++;
    }
    return val;
  };
  let prevCode = -1, firstChar = 0;
  while (outPos < pixelCount) {
    const code = readCode(codeSize);
    if (code === eoiCode) break;
    if (code === clearCode) { codeSize = minCodeSize + 1; nextCode = eoiCode + 1; prevCode = -1; continue; }
    if(strict&&code>nextCode)throw localizedError('tool.codec.invalidGif');
    let cur = code, sp = 0;
    if (cur >= nextCode) { if (prevCode === -1) break; stack[sp++] = firstChar; cur = prevCode; }
    while (cur >= clearCode) { stack[sp++] = suffix[cur]; cur = prefix[cur]; }
    firstChar = cur; stack[sp++] = cur;
    while (sp > 0 && outPos < pixelCount) out[outPos++] = stack[--sp];
    if (prevCode !== -1 && nextCode < 4096) {
      prefix[nextCode] = prevCode; suffix[nextCode] = firstChar; nextCode++;
      if (nextCode >= (1 << codeSize) && codeSize < 12) codeSize++;
    }
    prevCode = code;
  }
  if(strict&&outPos!==pixelCount)throw localizedError('tool.codec.invalidGif');
  return out;
}

function decodeGif(buf,{firstFrameOnly=false,maxWidth=Infinity,maxHeight=Infinity}={}) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  const sig = buf.toString('ascii', 0, 6);
  if (buf.length<13||sig !== 'GIF87a' && sig !== 'GIF89a') throw localizedError('tool.codec.invalidGif');
  const width = buf.readUInt16LE(6), height = buf.readUInt16LE(8), packed = buf[10];
  if(!width||!height||width>maxWidth||height>maxHeight)throw localizedError('tool.codec.invalidGif');
  let pos = 13, gct = null;
  if (packed & 0x80) { const size = 3 * (1 << ((packed & 7) + 1)); gct = buf.subarray(pos, pos + size); pos += size; }
  const frames = [], canvas = new Uint8Array(width * height * 4);
  let delayCs = 10, transIdx = -1, disposal = 0;
  while (pos < buf.length) {
    const block = buf[pos++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = buf[pos++];
      if (label === 0xf9 && buf[pos] === 4) {
        const flags = buf[pos + 1];
        disposal = (flags >> 2) & 7; delayCs = buf.readUInt16LE(pos + 2) || 10;
        transIdx = (flags & 1) ? buf[pos + 4] : -1; pos += 6;
      } else { while (pos < buf.length) { const n = buf[pos++]; if (n === 0) break; pos += n; } }
    } else if (block === 0x2c) {
      if(pos+9>buf.length)throw localizedError('tool.codec.invalidGif');
      const left = buf.readUInt16LE(pos), top = buf.readUInt16LE(pos + 2);
      const fw = buf.readUInt16LE(pos + 4), fh = buf.readUInt16LE(pos + 6), fPacked = buf[pos + 8];
      if(firstFrameOnly&&(!fw||!fh||left+fw>width||top+fh>height))throw localizedError('tool.codec.invalidGif');
      pos += 9;
      let ct = gct;
      if (fPacked & 0x80) { const size = 3 * (1 << ((fPacked & 7) + 1)); ct = buf.subarray(pos, pos + size); pos += size; }
      const minCodeSize = buf[pos++], subChunks = [];
      while (pos < buf.length) { const n = buf[pos++]; if (n === 0) break; subChunks.push(buf.subarray(pos, pos + n)); pos += n; }
      if(firstFrameOnly&&(!(minCodeSize>=2&&minCodeSize<=8)||!subChunks.length||pos>buf.length))throw localizedError('tool.codec.invalidGif');
      const indices = lzwDecode(Buffer.concat(subChunks), minCodeSize, fw * fh,firstFrameOnly);
      const prevCanvas = disposal === 3 ? new Uint8Array(canvas) : null;
      const rows=[];
      if(fPacked&0x40){
        for(const [start,step] of [[0,8],[4,8],[2,4],[1,2]])for(let row=start;row<fh;row+=step)rows.push(row);
      }else for(let row=0;row<fh;row++)rows.push(row);
      for (const [sourceRow,y] of rows.entries()) {
        for (let x = 0; x < fw; x++) {
          const ci = indices[sourceRow * fw + x];
          if (ci === transIdx) continue;
          const di = ((top + y) * width + (left + x)) * 4;
          if (ct && ci * 3 + 2 < ct.length) {
            canvas[di] = ct[ci * 3]; canvas[di + 1] = ct[ci * 3 + 1]; canvas[di + 2] = ct[ci * 3 + 2]; canvas[di + 3] = 255;
          }
        }
      }
      frames.push({ width, height, data: new Uint8Array(canvas), delayCs });
      if(firstFrameOnly)break;
      if (disposal === 2) {
        for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
          const di = ((top + y) * width + (left + x)) * 4;
          canvas[di] = 0; canvas[di + 1] = 0; canvas[di + 2] = 0; canvas[di + 3] = 0;
        }
      } else if (disposal === 3 && prevCanvas) canvas.set(prevCanvas);
      transIdx = -1; disposal = 0;
    }
  }
  return { width, height, frames };
}

function parseGpl(text) {
  const lines = String(text || '').split(/\r?\n/);
  let name = '';
  const colors = [], seen = new Set();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line === 'GIMP Palette') continue;
    if (line.toLowerCase().startsWith('name:')) { name = line.slice(5).trim(); continue; }
    if (line.toLowerCase().startsWith('columns:')) continue;
    const m = line.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/);
    if (m) {
      const hex = rgbToHex(Math.min(255, +m[1]), Math.min(255, +m[2]), Math.min(255, +m[3]));
      if (!seen.has(hex)) { seen.add(hex); colors.push(hex); }
    }
  }
  return { name: name || t('tool.codec.importedPalette'), colors };
}

function hexToRgb(hex) {
  const clean = String(hex || '#000000').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean.padEnd(6, '0');
  const num = parseInt(full.slice(0, 6), 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function generatePaletteCard(hexA, hexB, steps = 12) {
  const [r1, g1, b1] = hexToRgb(hexA), [r2, g2, b2] = hexToRgb(hexB);
  const count = Math.max(2, Math.min(32, Math.round(steps)));
  const colors = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    colors.push(rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t));
  }
  return colors;
}

function toolMessage(messageKey,vars={}){return {messageKey,vars,message:t(messageKey,vars)};}
function toolSummary(key,vars){const result=toolMessage(key,vars);return {...result,summary:result.message};}
function collectWarnings(){
  const messages=new Map();
  return {
    addMessage(key,vars){messages.set(JSON.stringify([key,vars]),toolMessage(key,vars));},
    result(){const warningMessages=[...messages.values()];return {warnings:warningMessages.map(item=>item.message),warningMessages};}
  };
}
module.exports = { decodePng, encodePng, decodeBmp, encodeBmp, encodeGif, decodeGif, parseGpl, generatePaletteCard, hexToRgb, rgbToHex, toolMessage, toolSummary, collectWarnings };
