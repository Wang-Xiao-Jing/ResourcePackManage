const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { loadIcons } = require('../icons.cjs');
const { loadThemes } = require('../themes.cjs');
const { loadPalettes } = require('../palettes.cjs');

test('loadIcons loads bundled SVG icons and merges user overrides', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rp-icons-'));
  try {
    await fs.writeFile(path.join(dir, 'custom.svg'), '<svg viewBox="0 0 16 16"></svg>');
    const res = await loadIcons(dir);
    assert.ok(res.icons.pencil && res.icons.pencil.includes('<svg'));
    assert.ok(res.icons.settings && res.icons.settings.includes('<svg'));
    assert.ok(res.icons.custom && res.icons.custom.includes('<svg'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('loadThemes loads bundled themes and merges user theme JSON', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rp-themes-'));
  try {
    await fs.writeFile(
      path.join(dir, 'sunset.json'),
      JSON.stringify({ _meta: { id: 'sunset', name: '日落', base: 'dark' }, tokens: { '--accent': '#ff7b54' } })
    );
    const res = await loadThemes(dir);
    assert.ok(res.list.some((t) => t.id === 'dark'));
    assert.ok(res.list.some((t) => t.id === 'light'));
    assert.ok(res.list.some((t) => t.id === 'sunset' && t.name === '日落'));
    assert.equal(res.themes.sunset.tokens['--accent'], '#ff7b54');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('loadPalettes loads bundled palettes and merges user palette JSON', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rp-palettes-'));
  try {
    await fs.writeFile(
      path.join(dir, 'custom.json'),
      JSON.stringify({ _meta: { id: 'custom', name: '自定义色板' }, colors: ['#112233', '#445566'] })
    );
    const res = await loadPalettes(dir);
    assert.ok(res.list.some((p) => p.id === 'mc-classic'));
    assert.ok(res.list.some((p) => p.id === 'pico-8'));
    assert.ok(res.list.some((p) => p.id === 'custom' && p.colors.length === 2));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
