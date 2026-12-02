const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { crc32, deflateSync } = require('node:zlib');
const { encodePng, decodePng, decodeGif, parseGpl, generatePaletteCard } = require('../tools/codec.cjs');
const { autoCrop, flipRotate, grayscale, pixelScale } = require('../tools/image-batch.cjs');
const { toolPreview, toolExecute } = require('../tools/index.cjs');

function makeRgba(w, h, fill) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fill(x, y);
      const i = (y * w + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    }
  }
  return { width: w, height: h, data };
}

function pngFixture({width,height,depth,type=0,interlace=0,scanlines,palette,transparency}){
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);
  header[8]=depth;header[9]=type;header[12]=interlace;
  const chunk=(name,contents)=>{
    const typeAndData=Buffer.concat([Buffer.from(name),Buffer.from(contents)]),bounds=Buffer.alloc(8);
    bounds.writeUInt32BE(contents.length,0);bounds.writeUInt32BE(crc32(typeAndData),4);
    return Buffer.concat([bounds.subarray(0,4),typeAndData,bounds.subarray(4)]);
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    ...(palette?[chunk('PLTE',palette)]:[]),...(transparency?[chunk('tRNS',transparency)]:[]),
    chunk('IDAT',deflateSync(Buffer.from(scanlines))),chunk('IEND',[]),
  ]);
}

test('PNG 支持 1/2/4 位灰度和索引采样，先限制宽高及像素总量',()=>{
  const gray=pngFixture({width:5,height:1,depth:1,scanlines:[0,0b10101000],transparency:[0,0]});
  const pixels=(...values)=>values.flatMap(([gray,alpha=255])=>[gray,gray,gray,alpha]);
  assert.deepEqual([...decodePng(gray).data],pixels([255],[0,0],[255],[0,0],[255]));
  const indexed=pngFixture({width:4,height:1,depth:2,type:3,scanlines:[0,0b00011011],
    palette:[0,0,0,255,0,0,0,255,0,0,0,255],transparency:[0,123]});
  assert.deepEqual([...decodePng(indexed).data],[0,0,0,0,255,0,0,123,0,255,0,255,0,0,255,255]);
  const gray4=pngFixture({width:3,height:1,depth:4,scanlines:[0,0x07,0xf0]});
  assert.deepEqual([...decodePng(gray4).data],pixels([0],[119],[255]));
  for(const limits of [{maxWidth:4},{maxHeight:0},{maxPixels:4}]){
    assert.throws(()=>decodePng(gray,limits),{code:'tool.codec.pngSizeLimit'});
  }
});

test('Adam7 依序还原各遍像素，并在每遍独立处理 PNG 行滤波',()=>{
  const interlaced=pngFixture({width:3,height:3,depth:8,interlace:1,scanlines:[
    0,10, 0,30, 1,70,20, 0,20,2,60, 1,40,10,10,
  ]});
  assert.deepEqual([...decodePng(interlaced).data],[10,20,30,40,50,60,70,80,90].flatMap(gray=>[gray,gray,gray,255]));
});

test('codec: PNG/GPL/PaletteCard roundtrip', () => {
  const img = makeRgba(4, 4, (x, y) => [x * 60, y * 60, 120, x === 0 ? 0 : 255]);
  const decoded = decodePng(encodePng(img.width, img.height, img.data));
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 4);
  assert.deepEqual(Array.from(decoded.data), Array.from(img.data));

  const gpl = parseGpl('GIMP Palette\nName: TestGPL\n# comment\n255 0 128 Pink\n0 255 0 Green\n');
  assert.equal(gpl.name, 'TestGPL');
  assert.deepEqual(gpl.colors, ['#ff0080', '#00ff00']);

  const card = generatePaletteCard('#000000', '#ffffff', 12);
  assert.equal(card.length, 12);
  assert.equal(card[0], '#000000');
  assert.equal(card[11], '#ffffff');
});

test('image-batch algorithms: autoCrop, flipRotate, grayscale, pixelScale (NEAREST/EPX/EAGLE)', () => {
  const padded = makeRgba(4, 4, (x, y) => (x === 1 && y === 2) ? [200, 100, 50, 255] : [0, 0, 0, 0]);
  const cropped = autoCrop(padded, { mode: 'transparent', tolerance: 0, padding: 0 });
  assert.equal(cropped.width, 1);
  assert.equal(cropped.height, 1);

  const rot = flipRotate(makeRgba(2, 3, (x, y) => [x * 50, y * 50, 0, 255]), { rotate: 90, flipH: true });
  assert.equal(rot.width, 3);
  assert.equal(rot.height, 2);

  const gray = grayscale(makeRgba(2, 2, () => [255, 0, 0, 128]));
  assert.equal(gray.data[0], gray.data[1]);
  assert.equal(gray.data[1], gray.data[2]);
  assert.equal(gray.data[3], 128);

  const base = makeRgba(2, 2, (x, y) => x === y ? [255, 0, 0, 255] : [0, 0, 255, 255]);
  assert.equal(pixelScale(base, { scale: 2, algo: 'nearest' }).width, 4);
  assert.equal(pixelScale(base, { scale: 2, algo: 'epx' }).width, 4);
  assert.equal(pixelScale(base, { scale: 4, algo: 'eagle' }).width, 8);
});

test('tools: rename preview/execute + image-batch + mcmeta strip & gif roundtrip', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rpm-tools-p1-'));
  try {
    // 1. Rename (fix + replace + content replace)
    const renameDir = path.join(dir, 'rename');
    await fs.mkdir(renameDir, { recursive: true });
    await fs.writeFile(path.join(renameDir, 'stone.json'), '{"tex":"stone"}', 'utf8');
    const p1 = await toolPreview('rename', { targetDir: renameDir, mode: 'replace', find: 'stone', replace: 'cobble', replaceContent: true });
    assert.equal(p1.items.length, 1);
    assert.equal(p1.items[0].textChanges, 1);
    await toolExecute('rename', { targetDir: renameDir, mode: 'replace', find: 'stone', replace: 'cobble', replaceContent: true });
    const content = await fs.readFile(path.join(renameDir, 'cobble.json'), 'utf8');
    assert.equal(content, '{"tex":"cobble"}');

    // 2. MCMeta strip + GIF export + GIF extract
    const animDir = path.join(dir, 'anim');
    await fs.mkdir(animDir, { recursive: true });
    const strip = makeRgba(4, 8, (x, y) => y < 4 ? [255, 0, 0, 255] : [0, 255, 0, 255]);
    const stripPath = path.join(animDir, 'fire.png');
    await fs.writeFile(stripPath, encodePng(strip.width, strip.height, strip.data));

    await toolExecute('mcmeta', { targetDir: animDir, action: 'generate', frametime: 4, interpolate: true });
    const meta = JSON.parse(await fs.readFile(`${stripPath}.mcmeta`, 'utf8'));
    assert.equal(meta.animation.frametime, 4);
    assert.equal(meta.animation.interpolate, true);

    await toolExecute('mcmeta', { targetDir: animDir, action: 'export_gif', interpolate: true, interpSteps: 2 });
    const gifBuf = await fs.readFile(path.join(animDir, 'fire.gif'));
    const decodedGif = decodeGif(gifBuf);
    assert.equal(decodedGif.width, 4);
    assert.equal(decodedGif.height, 4);
    assert.equal(decodedGif.frames.length, 4);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
