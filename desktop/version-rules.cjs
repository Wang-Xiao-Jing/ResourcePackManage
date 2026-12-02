const releaseGroups = [
  [1,'1.6.1 1.6.2 1.6.4 1.7.2 1.7.3 1.7.4 1.7.5 1.7.6 1.7.7 1.7.8 1.7.9 1.7.10 1.8 1.8.1 1.8.2 1.8.3 1.8.4 1.8.5 1.8.6 1.8.7 1.8.8 1.8.9'],
  [2,'1.9 1.9.1 1.9.2 1.9.3 1.9.4 1.10 1.10.1 1.10.2'],
  [3,'1.11 1.11.1 1.11.2 1.12 1.12.1 1.12.2'],
  [4,'1.13 1.13.1 1.13.2 1.14 1.14.1 1.14.2 1.14.3 1.14.4'],
  [5,'1.15 1.15.1 1.15.2 1.16 1.16.1'],[6,'1.16.2 1.16.3 1.16.4 1.16.5'],
  [7,'1.17 1.17.1'],[8,'1.18 1.18.1 1.18.2'],[9,'1.19 1.19.1 1.19.2'],
  [12,'1.19.3'],[13,'1.19.4'],[15,'1.20 1.20.1'],[18,'1.20.2'],[22,'1.20.3 1.20.4'],
  [32,'1.20.5 1.20.6'],[34,'1.21 1.21.1'],[42,'1.21.2 1.21.3'],[46,'1.21.4'],[55,'1.21.5'],
  [63,'1.21.6'],[64,'1.21.7 1.21.8'],[[69,0],'1.21.9 1.21.10'],[[75,0],'1.21.11'],
  [[84,0],'26.1 26.1.1 26.1.2'],[[88,0],'26.2'],[[97,1],'26.3']
];
const profiles = Object.freeze(Object.fromEntries(releaseGroups.flatMap(([format, versions]) =>
  versions.split(' ').map(version => [version, Array.isArray(format) ? Object.freeze([...format]) : format])
)));
function resolveVersionFormat(versionId) {
  return typeof versionId==='string'&&Object.hasOwn(profiles,versionId)?profiles[versionId]:undefined;
}
function overlayDirectory(value){
  return typeof value==='string'&&/^[-_A-Za-z0-9.]+$/.test(value)&&!/[.]$/.test(value)&&
    !/^(?:assets|\.rpm-projects)$/i.test(value)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}
function normalizeFormatTuple(format, asUpperBound = false) {
  const parts = Array.isArray(format) ? format : [format];
  if (parts.length < 1 || parts.length > 2 || ![...parts].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff)) return null;
  return [parts[0], parts[1] ?? (asUpperBound ? 0x7fffffff : 0)];
}
function compareFormat(left, right) {
  const a = normalizeFormatTuple(left), b = normalizeFormatTuple(right);
  if (!a || !b) return NaN;
  return a[0]-b[0] || a[1]-b[1];
}
function versionFeatures(formatOrVersion) {
  const version = typeof formatOrVersion === 'string' ? formatOrVersion : null;
  const [major, minor] = normalizeFormatTuple(version ? resolveVersionFormat(version) : formatOrVersion) ?? [0,0];
  return {major,minor,lowercasePaths:major>=3,flattenedTextures:major>=4,langFormat:major>=4?'json':'lang',
    legacyMixedCaseLang:major<=2,jsonTextDescription:major>1||major===1&&!!version&&!/^1\.(?:6\.|7\.2$)/.test(version),hexTextColors:major>=5&&!/^1\.15(?:\.|$)/.test(version??''),
    packFilter:major>=9,atlases:major>=12,packOverlays:major>=18,guiSprites:major>=18,postEffect:major>=42,
    equipmentDir:major>=46?'equipment':major>=42?'models/equipment':null,
    clientItemsAndEquipment:major>=46,shadowColorComponent:major>=46,majorMinorFormat:major>=65};
}
const STANDARD_ASSET_CATEGORIES = Object.freeze([
  ['atlases',12,'fileAtlas'],['blockstates',1,'fileBlockstate'],['equipment',46,'fileModel'],
  ['font',4,'fileFont'],['items',46,'fileModel'],['lang',1,'fileLang'],['models',1,'fileModel'],
  ['particles',5,'fileAtlas'],['post_effect',42,'fileShader'],['shaders',1,'fileShader'],
  ['sounds',1,'fileAudio'],['texts',1,'fileText'],['textures',1,'fileTexture'],
  ['sounds.json',1,'fileAudio'],['gpu_warnlist.json',6,'fileText'],['regional_compliancies.json',34,'fileText']
].map(([key,minMajor,iconKey]) => Object.freeze({key,minMajor,iconKey})));
function classifyResourceIcon(key, kind) {
  const normalized = key.toLowerCase();
  if (normalized === 'pack.mcmeta') return 'filePackMeta';
  if (normalized === 'pack.png') return 'packInfo';
  if (normalized.endsWith('.mcmeta')) return 'fileMcmeta';
  if (normalized.endsWith('.png')) return 'fileTexture';
  if (/\.ogg$|\/sounds\.json$/.test(normalized)) return 'fileAudio';
  const category = /^(?:[^/]+\/)?assets\/[^/]+\/([^/]+)\//.exec(normalized)?.[1];
  const descriptor = STANDARD_ASSET_CATEGORIES.find(entry => entry.key === category);
  if (['lang','blockstates','models','items','equipment'].includes(category)) return descriptor.iconKey;
  if (['shaders','post_effect'].includes(category)||/\.(fsh|vsh|glsl)$/.test(normalized)) return 'fileShader';
  if (category==='font'||/\.(ttf|otf|unihex)$/.test(normalized)) return 'fileFont';
  if (['atlases','particles'].includes(category)) return descriptor.iconKey;
  return kind === 'text' ? 'fileText' : 'fileBinary';
}
function parseLangFile(text) {
  return Object.fromEntries(text.replace(/^\uFEFF/,'').split(/\r\n|\r|\n/).flatMap(line => {
    const separator = line.indexOf('=');
    return separator > 0 && !line.startsWith('#') ? [[line.slice(0,separator),line.slice(separator+1)]] : [];
  }));
}
function serializeLangFile(entries, previousText = '') {
  const pending = new Map(Object.entries(entries)), original = new Map(Object.entries(entries));
  const eol = previousText.match(/\r\n|\r|\n/)?.[0] ?? '\n';
  const previous = previousText.replace(/^\uFEFF/,'');
  const lines = previous ? previous.split(/\r\n|\r|\n/) : [];
  if (lines.at(-1) === '') lines.pop();
  const result = lines.flatMap(line => {
    const separator = line.indexOf('='), key = line.slice(0,separator);
    if (separator <= 0 || line.startsWith('#') || !original.has(key)) return [line];
    pending.delete(key);
    const value = original.get(key);
    return value === null ? [] : [`${key}=${value}`];
  });
  for (const [key,value] of pending) if (value !== null) result.push(`${key}=${value}`);
  return result.length ? result.join(eol)+eol : '';
}
function listVersionProfiles() {
  return {versions:Object.entries(profiles).map(([id,format]) => ({id,format,features:versionFeatures(id)})),
    categories:STANDARD_ASSET_CATEGORIES};
}
module.exports = {profiles,resolveVersionFormat,normalizeFormatTuple,compareFormat,versionFeatures,overlayDirectory,
  STANDARD_ASSET_CATEGORIES,classifyResourceIcon,parseLangFile,serializeLangFile,listVersionProfiles};
