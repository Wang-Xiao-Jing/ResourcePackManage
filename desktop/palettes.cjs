const fs = require('node:fs/promises');
const path = require('node:path');

async function loadPalettes(userDir) {
  const map = new Map();
  for (const [directory, custom] of [[path.join(__dirname, 'palettes'), false], [userDir, true]]) {
    let files;
    try { files = await fs.readdir(directory, {withFileTypes: true}); }
    catch (error) { if (custom && error.code === 'ENOENT') continue; throw error; }
    const list = files.filter(item => item.isFile() && /\.json$/i.test(item.name)).sort((a, b) => a.name.localeCompare(b.name));
    const entries = await Promise.all(list.map(async file => {
      try {
        const raw = JSON.parse((await fs.readFile(path.join(directory, file.name), 'utf8')).replace(/^\uFEFF/, ''));
        return {file, raw};
      } catch (error) {
        if (!custom) throw error;
        console.warn(`色板 ${file.name} 加载失败：${error.message}`);
        return null;
      }
    }));
    for (const entry of entries) {
      if (!entry) continue;
      const {file, raw} = entry;
      const meta = raw._meta || {};
      const id = String(meta.id || file.name.slice(0, -5)).trim();
      if (!id) continue;
      const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id;
      const colors = Array.isArray(raw.colors)
        ? raw.colors.map(c => String(c).trim()).filter(c => /^#[0-9a-fA-F]{6}$/.test(c))
        : [];
      if (!colors.length) continue;
      const nameKey=!custom&&typeof meta.nameKey==='string'?meta.nameKey:undefined;
      map.set(id, {id, name, custom, colors,...(nameKey?{nameKey}:{})});
    }
  }
  const order = ['mc-classic', 'sweetie-16', 'pico-8', 'endesga-32', 'resurrect-64', 'warm-wood'];
  const list = [...map.values()].sort((a, b) => {
    const ia = order.indexOf(a.id), ib = order.indexOf(b.id);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  return {userDir, list};
}

module.exports = {loadPalettes};
