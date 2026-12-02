const {t,localizedError}=require('../locales.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const renameTool = require('./rename.cjs');
const imageBatchTool = require('./image-batch.cjs');
const mcmetaTool = require('./mcmeta.cjs');
const { parseGpl, generatePaletteCard } = require('./codec.cjs');

const TOOLS = {
  rename: renameTool,
  'image-batch': imageBatchTool,
  mcmeta: mcmetaTool,
};

const activeJobs = new Map();

async function toolPreview(toolId, payload) {
  const tool = TOOLS[toolId];
  if (!tool) throw localizedError('tool.index.unknownTool',{tool:toolId});
  return tool.preview(payload || {});
}

async function toolExecute(toolId, payload, onProgress) {
  const tool = TOOLS[toolId];
  if (!tool) throw localizedError('tool.index.unknownTool',{tool:toolId});
  const jobId = payload?.jobId || crypto.randomUUID();
  const controller = new AbortController();
  activeJobs.set(jobId, controller);
  try {
    const result = await tool.execute(payload || {}, controller.signal, (p) => {
      if (onProgress) onProgress({ jobId, toolId, ...p });
    });
    return { jobId, ...result };
  } finally {
    activeJobs.delete(jobId);
  }
}

function toolCancel(jobId) {
  if (!jobId) {
    for (const ctrl of activeJobs.values()) ctrl.abort();
    activeJobs.clear();
    return true;
  }
  const ctrl = activeJobs.get(jobId);
  if (!ctrl) return false;
  ctrl.abort();
  activeJobs.delete(jobId);
  return true;
}

async function importGplPalette(filePath, userPalettesDir) {
  const text = await fs.readFile(filePath, 'utf8');
  const parsed = parseGpl(text);
  if (!parsed.colors.length) throw localizedError('tool.index.emptyGpl');
  const base = path.basename(filePath, path.extname(filePath)).replace(/[^a-zA-Z0-9_-]/g, '_') || 'gpl_palette';
  const id = `gpl_${base}_${Date.now().toString(36)}`;
  await fs.mkdir(userPalettesDir, { recursive: true });
  const out = { id, name: parsed.name || base, colors: parsed.colors };
  await fs.writeFile(path.join(userPalettesDir, `${id}.json`), JSON.stringify(out, null, 2) + '\n', 'utf8');
  return out;
}

async function savePaletteCard(name, hexA, hexB, steps, userPalettesDir) {
  const colors = generatePaletteCard(hexA, hexB, steps || 12);
  const id = `card_${Date.now().toString(36)}`;
  await fs.mkdir(userPalettesDir, { recursive: true });
  const out = { id, name: name || t('editor.palette.cardName',{start:hexA,end:hexB}), colors };
  await fs.writeFile(path.join(userPalettesDir, `${id}.json`), JSON.stringify(out, null, 2) + '\n', 'utf8');
  return out;
}

async function exportSlices(targetDir, slices) {
  await fs.mkdir(targetDir, { recursive: true });
  let count = 0;
  for (const s of slices) {
    const match = /^data:image\/png;base64,(.+)$/.exec(s.dataUrl || '');
    if (!match) continue;
    await fs.writeFile(path.join(targetDir, s.name), Buffer.from(match[1], 'base64'));
    count++;
  }
  return { count, targetDir };
}

module.exports = { toolPreview, toolExecute, toolCancel, importGplPalette, savePaletteCard, exportSlices };
