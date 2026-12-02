const {t,localizedError}=require('./locales.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {Worker, isMainThread, workerData} = require('node:worker_threads');
const Zip = require('adm-zip');

function assetKey(key) {
  return typeof key === 'string' && key.startsWith('assets/') && !/\.class$/i.test(key) && key.split('/').every(part=>part && !/[. ]$|[<>:"\\|?*\x00-\x1f]/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

async function extract({jar, directory}) {
  const zip = new Zip(jar), folders = new Set();
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || !assetKey(entry.entryName)) continue;
    const target = path.join(directory, entry.entryName), folder = path.dirname(target);
    if (!folders.has(folder)) { await fs.mkdir(folder,{recursive:true}); folders.add(folder); }
    await fs.writeFile(target, entry.getData());
  }
}

function extractAssets(jar, directory) {
  return new Promise((resolve,reject)=>{
    const worker = new Worker(__filename,{workerData:{jar,directory}});
    worker.once('error',reject);
    worker.once('exit',code=>code ? reject(localizedError('official.error.extractionExit',{code:code})) : resolve());
  });
}

if (!isMainThread && require.main === module) extract(workerData).catch(error=>{throw error;});
module.exports = {assetKey,extractAssets};
