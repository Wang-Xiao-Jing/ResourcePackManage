const {t,localizedError}=require('../locales.cjs');
const {toolSummary}=require('./codec.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { decodePng, encodePng, decodeBmp, encodeBmp, encodeGif, decodeGif } = require('./codec.cjs');
const { collectFiles } = require('./rename.cjs');

const IMAGE_EXTS = new Set(['.png', '.bmp', '.gif', '.jpg', '.jpeg', '.webp']);

function loadImageFromBuffer(buf, ext) {
  const lower = ext.toLowerCase();
  if (lower === '.png') return decodePng(buf);
  if (lower === '.bmp') return decodeBmp(buf);
  if (lower === '.gif') {
    const g = decodeGif(buf);
    if (!g.frames.length) throw localizedError('tool.image.emptyGif');
    return { width: g.width, height: g.height, data: g.frames[0].data };
  }
  try {
    const { nativeImage } = require('electron');
    const img = nativeImage.createFromBuffer(buf);
    if (!img.isEmpty()) {
      const { width, height } = img.getSize();
      const bgra = img.toBitmap();
      const rgba = new Uint8Array(width * height * 4);
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = bgra[i + 2]; rgba[i + 1] = bgra[i + 1]; rgba[i + 2] = bgra[i]; rgba[i + 3] = bgra[i + 3];
      }
      return { width, height, data: rgba };
    }
  } catch {}
  throw localizedError('tool.image.decodeFormat',{format:ext});
}

function encodeImageToBuffer(img, targetExt) {
  const lower = targetExt.toLowerCase();
  if (lower === '.png') return encodePng(img.width, img.height, img.data);
  if (lower === '.bmp') return encodeBmp(img.width, img.height, img.data);
  if (lower === '.gif') return encodeGif([img], 10);
  if (lower === '.jpg' || lower === '.jpeg') {
    const { nativeImage } = require('electron');
    const ni = nativeImage.createFromBuffer(encodePng(img.width, img.height, img.data));
    return ni.toJPEG(92);
  }
  throw localizedError('tool.image.encodeFormat',{format:targetExt});
}

function autoCrop(img, options = {}) {
  const { width, height, data } = img;
  const mode = options.mode || 'transparent';
  const tol = Number(options.tolerance ?? 10);
  const pad = Math.max(0, Number(options.padding ?? 0));
  const bgR = data[0], bgG = data[1], bgB = data[2], bgA = data[3];

  const isBg = (i) => {
    if (mode === 'transparent') return data[i + 3] <= tol;
    if (data[i + 3] === 0 && bgA === 0) return true;
    return Math.abs(data[i] - bgR) <= tol && Math.abs(data[i + 1] - bgG) <= tol && Math.abs(data[i + 2] - bgB) <= tol && Math.abs(data[i + 3] - bgA) <= tol;
  };

  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isBg((y * width + x) * 4)) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return img;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(width - 1, maxX + pad);
  maxY = Math.min(height - 1, maxY + pad);
  const nw = maxX - minX + 1, nh = maxY - minY + 1;
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const srcStart = ((minY + y) * width + minX) * 4;
    out.set(data.subarray(srcStart, srcStart + nw * 4), y * nw * 4);
  }
  return { width: nw, height: nh, data: out };
}

function flipRotate(img, options = {}) {
  let { width, height, data } = img;
  let cur = new Uint8Array(data);
  if (options.flipH) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const si = (y * width + x) * 4, di = (y * width + (width - 1 - x)) * 4;
        next[di] = cur[si]; next[di + 1] = cur[si + 1]; next[di + 2] = cur[si + 2]; next[di + 3] = cur[si + 3];
      }
    }
    cur = next;
  }
  if (options.flipV) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < height; y++) {
      next.set(cur.subarray(y * width * 4, (y + 1) * width * 4), (height - 1 - y) * width * 4);
    }
    cur = next;
  }
  const rot = ((Number(options.rotate || 0) % 360) + 360) % 360;
  if (rot === 90 || rot === 270) {
    const nw = height, nh = width, next = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const si = (y * width + x) * 4;
        const dx = rot === 90 ? (height - 1 - y) : y;
        const dy = rot === 90 ? x : (width - 1 - x);
        const di = (dy * nw + dx) * 4;
        next[di] = cur[si]; next[di + 1] = cur[si + 1]; next[di + 2] = cur[si + 2]; next[di + 3] = cur[si + 3];
      }
    }
    return { width: nw, height: nh, data: next };
  }
  if (rot === 180) {
    const next = new Uint8Array(cur.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const si = (y * width + x) * 4, di = ((height - 1 - y) * width + (width - 1 - x)) * 4;
        next[di] = cur[si]; next[di + 1] = cur[si + 1]; next[di + 2] = cur[si + 2]; next[di + 3] = cur[si + 3];
      }
    }
    return { width, height, data: next };
  }
  return { width, height, data: cur };
}

function grayscale(img) {
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.data.length; i += 4) {
    const l = Math.round(0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]);
    out[i] = l; out[i + 1] = l; out[i + 2] = l; out[i + 3] = img.data[i + 3];
  }
  return { width: img.width, height: img.height, data: out };
}

function samePixel(data, i1, i2) {
  return data[i1] === data[i2] && data[i1 + 1] === data[i2 + 1] && data[i1 + 2] === data[i2 + 2] && data[i1 + 3] === data[i2 + 3];
}

function copyPixel(dst, di, src, si) {
  dst[di] = src[si]; dst[di + 1] = src[si + 1]; dst[di + 2] = src[si + 2]; dst[di + 3] = src[si + 3];
}

function epx2x(img) {
  const { width: w, height: h, data } = img;
  const nw = w * 2, nh = h * 2, out = new Uint8Array(nw * nh * 4);
  const idx = (x, y) => (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const P = idx(x, y), A = idx(x, y - 1), B = idx(x + 1, y), C = idx(x - 1, y), D = idx(x, y + 1);
      let p1 = P, p2 = P, p3 = P, p4 = P;
      if (!samePixel(data, A, D) && !samePixel(data, C, B)) {
        if (samePixel(data, C, A)) p1 = A;
        if (samePixel(data, A, B)) p2 = B;
        if (samePixel(data, D, C)) p3 = C;
        if (samePixel(data, B, D)) p4 = D;
      }
      copyPixel(out, ((y * 2) * nw + x * 2) * 4, data, p1);
      copyPixel(out, ((y * 2) * nw + x * 2 + 1) * 4, data, p2);
      copyPixel(out, ((y * 2 + 1) * nw + x * 2) * 4, data, p3);
      copyPixel(out, ((y * 2 + 1) * nw + x * 2 + 1) * 4, data, p4);
    }
  }
  return { width: nw, height: nh, data: out };
}

function eagle2x(img) {
  const { width: w, height: h, data } = img;
  const nw = w * 2, nh = h * 2, out = new Uint8Array(nw * nh * 4);
  const idx = (x, y) => (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const C = idx(x, y);
      const S = idx(x - 1, y - 1), T = idx(x, y - 1), U = idx(x + 1, y - 1);
      const V = idx(x - 1, y), W = idx(x + 1, y);
      const X = idx(x - 1, y + 1), Y = idx(x, y + 1), Z = idx(x + 1, y + 1);
      const p1 = (samePixel(data, V, S) && samePixel(data, S, T)) ? S : C;
      const p2 = (samePixel(data, T, U) && samePixel(data, U, W)) ? U : C;
      const p3 = (samePixel(data, V, X) && samePixel(data, X, Y)) ? X : C;
      const p4 = (samePixel(data, W, Z) && samePixel(data, Z, Y)) ? Z : C;
      copyPixel(out, ((y * 2) * nw + x * 2) * 4, data, p1);
      copyPixel(out, ((y * 2) * nw + x * 2 + 1) * 4, data, p2);
      copyPixel(out, ((y * 2 + 1) * nw + x * 2) * 4, data, p3);
      copyPixel(out, ((y * 2 + 1) * nw + x * 2 + 1) * 4, data, p4);
    }
  }
  return { width: nw, height: nh, data: out };
}

function nearestScale(img, scale) {
  const s = Math.max(1, Math.round(scale));
  if (s === 1) return img;
  const nw = img.width * s, nh = img.height * s, out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const sy = Math.floor(y / s);
    for (let x = 0; x < nw; x++) {
      copyPixel(out, (y * nw + x) * 4, img.data, (sy * img.width + Math.floor(x / s)) * 4);
    }
  }
  return { width: nw, height: nh, data: out };
}

function pixelScale(img, options = {}) {
  const scale = Number(options.scale || 2);
  const algo = (options.algo || 'nearest').toLowerCase();
  if (algo === 'epx' && (scale === 2 || scale === 4)) {
    const once = epx2x(img);
    return scale === 4 ? epx2x(once) : once;
  }
  if (algo === 'eagle' && (scale === 2 || scale === 4)) {
    const once = eagle2x(img);
    return scale === 4 ? eagle2x(once) : once;
  }
  return nearestScale(img, scale);
}

async function preview(payload) {
  const targetDir = payload.targetDir;
  if (!targetDir) throw localizedError('tool.error.targetRequired');
  const all = await collectFiles(targetDir, payload.recursive !== false);
  const files = all.filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase()));
  const targetExt = payload.formatConvert ? `.${String(payload.targetFormat || 'png').replace(/^\./, '').toLowerCase()}` : null;
  const outDir = payload.outputDir || targetDir;
  const ops = [];
  if (payload.autoCrop) ops.push(t('tool.image.crop'));
  if (payload.flipH) ops.push(t('editor.flipHorizontal'));
  if (payload.flipV) ops.push(t('editor.flipVertical'));
  if (Number(payload.rotate || 0)) ops.push(t('tool.image.rotate',{degrees:payload.rotate}));
  if (payload.grayscale) ops.push(t('tool.image.grayscale'));
  if (payload.pixelScale) ops.push(t('tool.image.scale',{factor:payload.scale || 2,algorithm:(payload.scaleAlgo || 'nearest').toUpperCase()}));
  if (targetExt) ops.push(t('tool.image.convert',{format:targetExt}));

  const items = files.map(src => {
    const rel = path.relative(targetDir, src);
    const ext = path.extname(rel);
    const nextRel = targetExt ? `${rel.slice(0, rel.length - ext.length)}${targetExt}` : rel;
    return {
      src,
      dst: path.join(outDir, nextRel),
      relSrc: rel,
      relDst: nextRel,
      ops: ops.join(' + ') || t('tool.noOperation'),
      conflict: false,
    };
  });
  return {
    toolId: 'image-batch',
    items,
    ...toolSummary('tool.image.preview',{count:items.length,operations:ops.join(' + ') || t('tool.image.noSelection')}),
  };
}

async function execute(payload, signal, onProgress) {
  const plan = await preview(payload);
  const targetExt = payload.formatConvert ? `.${String(payload.targetFormat || 'png').replace(/^\./, '').toLowerCase()}` : null;
  let done = 0, processed = 0, failed = 0;

  for (const item of plan.items) {
    if (signal?.aborted) throw localizedError('tool.error.cancelled');
    try {
      const buf = await fs.readFile(item.src);
      let img = loadImageFromBuffer(buf, path.extname(item.src));
      if (payload.autoCrop) img = autoCrop(img, { mode: payload.cropMode, tolerance: payload.cropTolerance, padding: payload.cropPadding });
      if (payload.flipH || payload.flipV || Number(payload.rotate || 0)) img = flipRotate(img, { flipH: payload.flipH, flipV: payload.flipV, rotate: payload.rotate });
      if (payload.grayscale) img = grayscale(img);
      if (payload.pixelScale) img = pixelScale(img, { scale: payload.scale, algo: payload.scaleAlgo });
      const outExt = targetExt || path.extname(item.dst) || '.png';
      const outBuf = encodeImageToBuffer(img, outExt);
      await fs.mkdir(path.dirname(item.dst), { recursive: true });
      await fs.writeFile(item.dst, outBuf);
      processed++;
    } catch {
      failed++;
    }
    done++;
    if (onProgress) onProgress({ done, total: plan.items.length });
  }
  return {
    processed,
    failed,
    ...toolSummary('tool.image.executed',{count:processed,failures:failed ? t('tool.image.failed',{count:failed}) : ''}),
  };
}

module.exports = { preview, execute, autoCrop, flipRotate, grayscale, pixelScale, loadImageFromBuffer, encodeImageToBuffer };
