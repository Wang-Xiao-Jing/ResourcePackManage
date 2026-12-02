const {t,localizedError}=require('../locales.cjs');
const {toolSummary}=require('./codec.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

const TEXT_EXTS = new Set(['.json', '.mcmeta', '.txt', '.properties', '.lang', '.fsh', '.vsh']);

async function collectFiles(targetDir, recursive = true, extFilter = '') {
  const results = [];
  const exts = extFilter
    ? new Set(extFilter.split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean).map(s => s.startsWith('.') ? s : `.${s}`))
    : null;

  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive) await walk(full);
      } else if (entry.isFile()) {
        if (!exts || exts.has(path.extname(entry.name).toLowerCase())) results.push(full);
      }
    }
  }
  await walk(targetDir);
  results.sort((a, b) => a.localeCompare(b));
  return results;
}

function computeNewName(fileName, options) {
  const ext = path.extname(fileName);
  const base = fileName.slice(0, fileName.length - ext.length);
  const mode = options.mode || 'fix';
  if (mode === 'fix') {
    const prefix = options.prefix || '';
    const suffix = options.suffix || '';
    return `${prefix}${base}${suffix}${ext}`;
  }
  if (mode === 'replace') {
    const find = options.find || '';
    if (!find) return fileName;
    const rep = options.replace ?? '';
    const target = options.includeExt ? fileName : base;
    const next = options.caseSensitive
      ? target.split(find).join(rep)
      : target.replace(new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), rep);
    return options.includeExt ? next : `${next}${ext}`;
  }
  if (mode === 'regex') {
    const pattern = options.pattern || '';
    if (!pattern) return fileName;
    const flags = options.flags || 'g';
    const re = new RegExp(pattern, flags);
    const rep = options.replace ?? '';
    const target = options.includeExt ? fileName : base;
    const next = target.replace(re, rep);
    return options.includeExt ? next : `${next}${ext}`;
  }
  return fileName;
}

async function preview(payload) {
  const targetDir = payload.targetDir;
  if (!targetDir) throw localizedError('tool.error.targetRequired');
  const files = await collectFiles(targetDir, payload.recursive !== false, payload.extFilter || '');
  const dstCounts = new Map();
  const items = [];

  for (const src of files) {
    const dir = path.dirname(src);
    const oldName = path.basename(src);
    const newName = computeNewName(oldName, payload);
    const dst = path.join(dir, newName);
    const nameChanged = oldName !== newName;
    let textChanges = 0;
    if (payload.replaceContent && payload.mode === 'replace' && payload.find && TEXT_EXTS.has(path.extname(src).toLowerCase())) {
      const content = await fs.readFile(src, 'utf8').catch(() => '');
      if (content) {
        const re = new RegExp(payload.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), payload.caseSensitive ? 'g' : 'gi');
        const matches = content.match(re);
        if (matches) textChanges = matches.length;
      }
    }
    if (!nameChanged && !textChanges) continue;
    const key = dst.toLowerCase();
    dstCounts.set(key, (dstCounts.get(key) || 0) + 1);
    items.push({
      src,
      dst,
      relSrc: path.relative(targetDir, src),
      relDst: path.relative(targetDir, dst),
      nameChanged,
      textChanges,
      conflict: false,
    });
  }

  const srcSet = new Set(files.map(f => f.toLowerCase()));
  for (const item of items) {
    if (!item.nameChanged) continue;
    const dstKey = item.dst.toLowerCase();
    const srcKey = item.src.toLowerCase();
    if ((dstCounts.get(dstKey) || 0) > 1) {
      item.conflict = true;
      item.reason = t('tool.rename.duplicateDestination');
    } else if (dstKey !== srcKey && srcSet.has(dstKey)) {
      item.conflict = true;
      item.reason = t('project.error.destinationExists');
    }
  }

  const conflicts = items.filter(i => i.conflict).length;
  return {
    toolId: 'rename',
    items,
    ...toolSummary('tool.rename.preview',{files:files.length,count:items.length,conflicts:conflicts ? t('tool.rename.conflicts',{count:conflicts}) : ''}),
  };
}

async function execute(payload, signal, onProgress) {
  const plan = await preview(payload);
  const valid = plan.items.filter(i => !i.conflict);
  let done = 0, renamed = 0, contentUpdated = 0, skipped = plan.items.length - valid.length;

  for (const item of valid) {
    if (signal?.aborted) throw localizedError('tool.error.cancelled');
    let finalPath = item.src;
    if (item.nameChanged) {
      if (item.src.toLowerCase() === item.dst.toLowerCase()) {
        const tmp = `${item.src}.tmp_${Date.now()}`;
        await fs.rename(item.src, tmp);
        await fs.rename(tmp, item.dst);
      } else {
        await fs.rename(item.src, item.dst);
      }
      finalPath = item.dst;
      renamed++;
    }
    if (item.textChanges > 0 && payload.find) {
      const content = await fs.readFile(finalPath, 'utf8');
      const re = new RegExp(payload.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), payload.caseSensitive ? 'g' : 'gi');
      const next = content.replace(re, payload.replace ?? '');
      if (next !== content) {
        await fs.writeFile(finalPath, next, 'utf8');
        contentUpdated++;
      }
    }
    done++;
    if (onProgress) onProgress({ done, total: valid.length });
  }
  return {
    renamed,
    contentUpdated,
    skipped,
    ...toolSummary('tool.rename.executed',{renamed:renamed,updated:contentUpdated,skipped:skipped ? t('tool.rename.skipped',{count:skipped}) : ''}),
  };
}

module.exports = { preview, execute, collectFiles };
