const fs = require('node:fs/promises');
const path = require('node:path');

async function loadIcons(userDir) {
  const icons = {};
  for (const [directory, custom] of [[path.join(__dirname, 'icons'), false], [userDir, true]]) {
    let files;
    try { files = await fs.readdir(directory, {withFileTypes: true}); }
    catch (error) { if (custom && error.code === 'ENOENT') continue; throw error; }
    const list = files.filter(item => item.isFile() && /\.svg$/i.test(item.name)).sort((a, b) => a.name.localeCompare(b.name));
    const loaded = await Promise.all(list.map(async file => {
      try {
        const name = file.name.slice(0, -4);
        const svg = (await fs.readFile(path.join(directory, file.name), 'utf8')).replace(/^\uFEFF/, '').trim();
        return svg.startsWith('<svg') ? [name, svg] : null;
      } catch (error) {
        if (!custom) throw error;
        console.warn(`图标 ${file.name} 加载失败：${error.message}`);
        return null;
      }
    }));
    for (const pair of loaded) if (pair) icons[pair[0]] = pair[1];
  }
  return {userDir, icons};
}

module.exports = {loadIcons};
