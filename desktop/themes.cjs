const fs = require('node:fs/promises');
const path = require('node:path');

async function loadThemes(userDir) {
  const map = new Map();
  for (const [directory, custom] of [[path.join(__dirname, 'themes'), false], [userDir, true]]) {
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
        console.warn(`主题 ${file.name} 加载失败：${error.message}`);
        return null;
      }
    }));
    for (const entry of entries) {
      if (!entry) continue;
      const {file, raw} = entry;
      const meta = raw._meta || {};
      const id = String(meta.id || file.name.slice(0, -5)).trim();
      if (!id || id === 'system') continue;
      const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id;
      const base = meta.base === 'dark' ? 'dark' : 'light';
      const prev = map.get(id);
      const tokens = Object.fromEntries(
        Object.entries(raw.tokens || {}).filter(([k, v]) => k.startsWith('--') && typeof v === 'string')
      );
      map.set(id, {
        info: {id, name, base, custom},
        tokens: {...(prev?.tokens || {}), ...tokens},
      });
    }
  }
  const order = ['light', 'dark'];
  const list = [...map.values()]
    .map(item => item.info)
    .sort((a, b) => {
      const ia = order.indexOf(a.id), ib = order.indexOf(b.id);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  const themes = Object.fromEntries([...map].map(([id, item]) => [id, {base: item.info.base, tokens: item.tokens}]));
  return {userDir, list, themes};
}

module.exports = {loadThemes};
