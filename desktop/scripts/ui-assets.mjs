import { access, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const output = new URL('../ui/build/', import.meta.url);
const geist = new URL('../node_modules/@fontsource-variable/geist/', import.meta.url);
await mkdir(output, { recursive: true });
await access(new URL('format-code.js',output));
await copyFile(new URL('../i18n-format.cjs',import.meta.url),new URL('i18n-format.js',output));
await copyFile(new URL('files/geist-latin-wght-normal.woff2', geist), new URL('geist.woff2', output));
await copyFile(new URL('LICENSE', geist), new URL('Geist-LICENSE.txt', output));
for (const name of ['Plus','FolderOpen','Import','Box','Home']) {
  const {default: icon} = await import(`reicon/icons/${name}`);
  await writeFile(fileURLToPath(new URL(`${name}.svg`, output)), icon.toSvg({size:18,weight:'Outline',strokeWidth:1.5}));
}
