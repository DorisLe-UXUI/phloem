// Builds studio/data/gfonts.json: every Google Font, most popular first, with its upright weights; v:1 = draws Vietnamese.
// Run: node dev/gfonts-index.mjs   (re-run now and then to pick up new fonts)
import { writeFile } from 'node:fs/promises';

const r = await fetch('https://fonts.google.com/metadata/fonts');
const meta = JSON.parse((await r.text()).replace(/^\)\]\}'\n?/, ''));
const CAT = { 'Sans Serif': 'sans', Serif: 'serif', Display: 'display', Handwriting: 'script', Monospace: 'mono' };
const fonts = meta.familyMetadataList
  .filter((f) => !f.isBrandFont)
  .sort((a, b) => a.popularity - b.popularity)
  .map((f) => ({ f: f.family, c: CAT[f.category] || 'sans', w: Object.keys(f.fonts).filter((k) => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b), ...(f.subsets.includes('vietnamese') ? { v: 1 } : {}) }));
await writeFile(new URL('../studio/data/gfonts.json', import.meta.url), JSON.stringify({ source: 'Google Fonts (SIL Open Font License / Apache 2.0)', count: fonts.length, fonts }));
console.log(`${fonts.length} Google Fonts (${fonts.filter((f) => f.v).length} with Vietnamese) → studio/data/gfonts.json`);
