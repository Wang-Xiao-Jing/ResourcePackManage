const {t,localizedError}=require('../locales.cjs');
const {toolSummary,collectWarnings}=require('./codec.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { decodePng, encodePng, encodeGif, decodeGif } = require('./codec.cjs');
const { collectFiles } = require('./rename.cjs');

function splitStripFrames(img, frameHeight) {
  const fh = frameHeight && frameHeight > 0 ? frameHeight : img.width;
  const count = Math.max(1, Math.floor(img.height / fh));
  const frames = [];
  const stride = img.width * 4;
  for (let f = 0; f < count; f++) {
    const data = new Uint8Array(img.width * fh * 4);
    const start = f * fh * stride;
    data.set(img.data.subarray(start, start + data.length));
    frames.push({ width: img.width, height: fh, data });
  }
  return frames;
}

function blendFrames(a, b, t) {
  const out = new Uint8Array(a.data.length);
  const inv = 1 - t;
  for (let i = 0; i < out.length; i += 4) {
    out[i] = Math.round(a.data[i] * inv + b.data[i] * t);
    out[i + 1] = Math.round(a.data[i + 1] * inv + b.data[i + 1] * t);
    out[i + 2] = Math.round(a.data[i + 2] * inv + b.data[i + 2] * t);
    out[i + 3] = Math.round(a.data[i + 3] * inv + b.data[i + 3] * t);
  }
  return { width: a.width, height: a.height, data: out };
}

function interpolateFrames(frames, steps = 4) {
  if (frames.length <= 1 || steps <= 1) return frames;
  const result = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i];
    const next = frames[(i + 1) % frames.length];
    result.push(cur);
    for (let s = 1; s < steps; s++) {
      result.push(blendFrames(cur, next, s / steps));
    }
  }
  return result;
}

async function preview(payload) {
  const action = payload.action || 'generate';
  const targetDir = payload.targetDir;
  if (!targetDir) throw localizedError('tool.error.targetRequired');

  if (action === 'generate') {
    const files = (await collectFiles(targetDir, payload.recursive !== false, '.png'));
    const items = [];
    for (const src of files) {
      const buf = await fs.readFile(src);
      try {
        const img = decodePng(buf);
        if (img.height > img.width && img.height % img.width === 0) {
          items.push({
            src,
            dst: `${src}.mcmeta`,
            relSrc: path.relative(targetDir, src),
            relDst: `${path.relative(targetDir, src)}.mcmeta`,
            ops: t('tool.mcmeta.generateOperation',{count:img.height / img.width,ticks:payload.frametime || 2,interpolation:payload.interpolate ? t('tool.mcmeta.interpolation') : ''}),
            conflict: false,
          });
        }
      } catch {}
    }
    return { toolId: 'mcmeta', items, ...toolSummary('tool.mcmeta.generatePreview',{count:items.length}) };
  }

  if (action === 'to_strip') {
    const files = await collectFiles(targetDir, false, '.png');
    const outName = (payload.outputName || 'animated_strip.png').replace(/\.png$/i, '') + '.png';
    const dst = path.join(payload.outputDir || targetDir, outName);
    return {
      toolId: 'mcmeta',
      items: files.length ? [{ src: targetDir, dst, relSrc: t('tool.mcmeta.sequenceFrames',{count:files.length}), relDst: path.basename(dst), ops: t('tool.mcmeta.packOperation'), conflict: false }] : [],
      ...toolSummary('tool.mcmeta.packPreview',{count:files.length,file:path.basename(dst)}),
    };
  }

  if (action === 'split_strip') {
    const files = await collectFiles(targetDir, payload.recursive !== false, '.png');
    const items = [];
    for (const src of files) {
      try {
        const img = decodePng(await fs.readFile(src));
        if (img.height > img.width && img.height % img.width === 0) {
          const base = path.basename(src, '.png');
          items.push({ src, dst: path.join(path.dirname(src), `${base}_frames`), relSrc: path.relative(targetDir, src), relDst: t('tool.mcmeta.unpackDestination',{base:base,count:img.height / img.width}), ops: t('tool.mcmeta.unpackStrip'), conflict: false });
        }
      } catch {}
    }
    return { toolId: 'mcmeta', items, ...toolSummary('tool.mcmeta.unpackPreview',{count:items.length}) };
  }

  if (action === 'export_gif') {
    const files = await collectFiles(targetDir, payload.recursive !== false, '.png');
    const items = [];
    for (const src of files) {
      try {
        const img = decodePng(await fs.readFile(src));
        if (img.height > img.width && img.height % img.width === 0) {
          const dst = src.replace(/\.png$/i, '.gif');
          items.push({
            src, dst,
            relSrc: path.relative(targetDir, src),
            relDst: path.relative(targetDir, dst),
            ops: t('tool.mcmeta.gifOperation',{interpolation:payload.interpolate ? t('tool.mcmeta.gifInterpolation',{factor:payload.interpSteps || 4}) : ''}),
            conflict: false,
          });
        }
      } catch {}
    }
    return { toolId: 'mcmeta', items, ...toolSummary('tool.mcmeta.gifPreview',{count:items.length}) };
  }

  if (action === 'extract_gif') {
    const files = await collectFiles(targetDir, payload.recursive !== false, '.gif');
    const items = files.map(src => {
      const dst = src.replace(/\.gif$/i, '.png');
      return { src, dst, relSrc: path.relative(targetDir, src), relDst: path.relative(targetDir, dst), ops: t('tool.mcmeta.importOperation'), conflict: false };
    });
    return { toolId: 'mcmeta', items, ...toolSummary('tool.mcmeta.importPreview',{count:items.length}) };
  }

  throw localizedError('tool.mcmeta.unknownAction',{action:action});
}

async function execute(payload, signal, onProgress) {
  const action = payload.action || 'generate';
  const plan = await preview(payload);
  let done = 0, count = 0;

  if (action === 'generate') {
    for (const item of plan.items) {
      if (signal?.aborted) throw localizedError('tool.error.cancelled');
      const meta = { animation: { frametime: Math.max(1, Number(payload.frametime || 2)) } };
      if (payload.interpolate) meta.animation.interpolate = true;
      await fs.writeFile(item.dst, JSON.stringify(meta, null, 2) + '\n', 'utf8');
      count++; done++;
      if (onProgress) onProgress({ done, total: plan.items.length });
    }
    return { count, ...toolSummary('tool.mcmeta.generated',{count:count}) };
  }

  if (action === 'to_strip') {
    const files = await collectFiles(payload.targetDir, false, '.png');
    if (!files.length) throw localizedError('tool.mcmeta.emptySequence');
    const imgs = [];
    for (const f of files) imgs.push(decodePng(await fs.readFile(f)));
    const w = imgs[0].width, h = imgs[0].height;
    const strip = new Uint8Array(w * h * imgs.length * 4);
    for (let i = 0; i < imgs.length; i++) {
      if (imgs[i].width !== w || imgs[i].height !== h) throw localizedError('tool.mcmeta.frameMismatch',{file:path.basename(files[i])});
      strip.set(imgs[i].data, i * w * h * 4);
    }
    const dst = plan.items[0].dst;
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.writeFile(dst, encodePng(w, h * imgs.length, strip));
    const meta = { animation: { frametime: Math.max(1, Number(payload.frametime || 2)) } };
    if (payload.interpolate) meta.animation.interpolate = true;
    await fs.writeFile(`${dst}.mcmeta`, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    return { count: 1, ...toolSummary('tool.mcmeta.packed',{count:imgs.length,file:path.basename(dst)}) };
  }

  if (action === 'split_strip') {
    for (const item of plan.items) {
      if (signal?.aborted) throw localizedError('tool.error.cancelled');
      const img = decodePng(await fs.readFile(item.src));
      const frames = splitStripFrames(img);
      await fs.mkdir(item.dst, { recursive: true });
      for (let i = 0; i < frames.length; i++) {
        const name = `${String(i).padStart(3, '0')}.png`;
        await fs.writeFile(path.join(item.dst, name), encodePng(frames[i].width, frames[i].height, frames[i].data));
      }
      count++; done++;
      if (onProgress) onProgress({ done, total: plan.items.length });
    }
    return { count, ...toolSummary('tool.mcmeta.unpacked',{count:count}) };
  }

  if (action === 'export_gif') {
    for (const item of plan.items) {
      if (signal?.aborted) throw localizedError('tool.error.cancelled');
      const img = decodePng(await fs.readFile(item.src));
      let frametime = Math.max(1, Number(payload.frametime || 2));
      let useInterp = Boolean(payload.interpolate);
      try {
        const meta = JSON.parse(await fs.readFile(`${item.src}.mcmeta`, 'utf8'));
        if (meta?.animation?.frametime) frametime = Number(meta.animation.frametime);
        if (meta?.animation?.interpolate !== undefined) useInterp = Boolean(meta.animation.interpolate);
      } catch {}
      let frames = splitStripFrames(img);
      const steps = useInterp ? Math.max(2, Number(payload.interpSteps || 4)) : 1;
      if (steps > 1) frames = interpolateFrames(frames, steps);
      const delayCs = Math.max(2, Math.round((frametime * 5) / steps));
      await fs.writeFile(item.dst, encodeGif(frames, delayCs));
      count++; done++;
      if (onProgress) onProgress({ done, total: plan.items.length });
    }
    return { count, ...toolSummary('tool.mcmeta.gifExported',{count:count}) };
  }

  if (action === 'extract_gif') {
    for (const item of plan.items) {
      if (signal?.aborted) throw localizedError('tool.error.cancelled');
      const g = decodeGif(await fs.readFile(item.src));
      if (!g.frames.length) continue;
      const strip = new Uint8Array(g.width * g.height * g.frames.length * 4);
      for (let i = 0; i < g.frames.length; i++) strip.set(g.frames[i].data, i * g.width * g.height * 4);
      await fs.writeFile(item.dst, encodePng(g.width, g.height * g.frames.length, strip));
      const ft = Math.max(1, Math.round((g.frames[0].delayCs || 10) / 5));
      await fs.writeFile(`${item.dst}.mcmeta`, JSON.stringify({ animation: { frametime: ft } }, null, 2) + '\n', 'utf8');
      count++; done++;
      if (onProgress) onProgress({ done, total: plan.items.length });
    }
    return { count, ...toolSummary('tool.mcmeta.gifImported',{count:count}) };
  }

  return { count: 0, ...toolSummary('tool.noOperation') };
}

function metadata(raw){
  const value=(typeof raw==='string'?(raw.trim()?JSON.parse(raw):{}):raw)??{};
  const animation=value.animation??{};
  if(typeof value!=='object'||Array.isArray(value)||typeof animation!=='object'||Array.isArray(animation))throw localizedError('tool.mcmeta.invalidMetadata');
  return {value,animation};
}
function ticks(value){if(!Number.isInteger(value)||value<1||value>2147483647)throw localizedError('tool.mcmeta.invalidTicks');return value;}
function frameIndex(value,count){if(!Number.isInteger(value)||value<0||value>=count)throw localizedError('tool.mcmeta.invalidFrameIndex');return value;}
function parseAnimationMcmeta(rawJson,frameCount){
  if(!Number.isInteger(frameCount)||frameCount<0||frameCount>65536)throw localizedError('tool.mcmeta.invalidFrameCount');
  const {value,animation}=metadata(rawJson);
  const {frames,frametime,interpolate,...extra}=animation;
  const {animation:ignored,...top}=value;
  const frametimeTicks=ticks(frametime??1),frameOrder=[],frameDurationsMs=[];
  if(frames!==undefined&&!Array.isArray(frames))throw localizedError('tool.mcmeta.invalidFrames');
  for(const entry of frames?.length?frames:Array.from({length:frameCount},(_,index)=>index)){
    const object=entry!==null&&typeof entry==='object';
    frameOrder.push(frameIndex(object?entry.index:entry,frameCount));
    frameDurationsMs.push(ticks(object?entry.time??frametimeTicks:frametimeTicks)*50);
  }
  return {frameDurationsMs,frameOrder,interpolate:interpolate===true,frametimeTicks,extraMeta:{...top,...(Object.keys(extra).length?{animation:extra}:{})}};
}
function mergeAnimationMcmeta(existingJson,frameDurationsMs,opts={}){
  const {value,animation}=metadata(existingJson),warnings=collectWarnings();
  const {frames,frametime,interpolate,...extra}=animation;
  const useInterpolation=opts.interpolate??(interpolate===true);
  const order=opts.frameOrder??frameDurationsMs.map((_,index)=>index);
  if(order.length!==frameDurationsMs.length)throw localizedError('tool.mcmeta.frameOrderMismatch');
  const count=opts.frameCount??frameDurationsMs.length;
  const durations=frameDurationsMs.map((duration,index)=>{
    if(!Number.isFinite(duration)||duration<0)throw localizedError('tool.mcmeta.invalidDuration');
    frameIndex(order[index],count);
    const rounded=ticks(Math.max(1,Math.round(duration/50)));
    if(rounded*50!==duration)warnings.addMessage('tool.mcmeta.roundedDuration',{frame:index+1,duration:duration,ticks:rounded,rounded:rounded*50});
    return rounded;
  });
  const result={...value};delete result.animation;
  const natural=order.length===count&&order.every((entry,index)=>entry===index);
  if(durations.length>1||useInterpolation||Object.keys(extra).length||(!natural&&durations.length)){
    result.animation={...extra,...(useInterpolation?{interpolate:true}:{})};
    if(durations.length&&durations.every(duration=>duration===durations[0])){
      result.animation.frametime=durations[0];if(!natural)result.animation.frames=order;
    }else if(durations.length)result.animation.frames=order.map((index,position)=>({index,time:durations[position]}));
  }
  return {jsonText:JSON.stringify(result,null,2)+'\n',...warnings.result()};
}
module.exports = { preview, execute, splitStripFrames, interpolateFrames, parseAnimationMcmeta, mergeAnimationMcmeta };
