// Loads Google Fonts on demand and bumps a store counter when they arrive (so text re-measures and the board redraws).
import { FONTS } from '../model/types';
import { set } from '../store';

const loaded = new Set<string>();

/** The full Google Fonts catalog (studio/data/gfonts.json, built by dev/gfonts-index.mjs); v = draws Vietnamese. */
export interface GFont { f: string; c: 'sans' | 'serif' | 'display' | 'script' | 'mono'; w: number[]; v?: 1 }
let catalog: GFont[] | null = null;
let catalogLoading: Promise<GFont[]> | null = null;
export function loadFontCatalog(): Promise<GFont[]> {
  if (catalog) return Promise.resolve(catalog);
  if (!catalogLoading) {
    catalogLoading = (async () => {
      for (const u of ['data/gfonts.json', '../studio/data/gfonts.json', 'https://dorisle-uxui.github.io/phloem/studio/data/gfonts.json']) {
        try { const r = await fetch(u); if (r.ok) { catalog = ((await r.json()) as { fonts: GFont[] }).fonts; return catalog; } } catch { /* next */ }
      }
      return (catalog = []);
    })();
  }
  return catalogLoading;
}
export const fontCatalogSync = () => catalog;

/** Google css2 family spec for a font: Phloem's curated list first, then the catalog's real weights (a weight the font
 *  lacks makes Google refuse the whole request). */
export function googleSpec(family: string): string | null {
  if (uploaded.has(family.toLowerCase())) return null;
  const def = FONTS.find((f) => f.family === family);
  if (def) return def.google || null;
  const g = catalog?.find((x) => x.f === family);
  const ws = g ? g.w.filter((w) => w >= 300 && w <= 900) : [];
  return `${family.replace(/ /g, '+')}${ws.length > 1 ? `:wght@${ws.join(';')}` : ''}`;
}

export function ensureFont(family: string) {
  if (!family || loaded.has(family) || uploaded.has(family.toLowerCase()) || /^(brand|heading|Helvetica|Georgia|Courier New|Arial|system-ui)$/i.test(family)) return;
  if (!FONTS.some((f) => f.family === family) && !catalog) { void loadFontCatalog().then(() => ensureFont(family)); return; }
  const spec = googleSpec(family); if (!spec) return;
  loaded.add(family);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${spec}&display=swap`;
  document.head.appendChild(link);
  const weights = (spec.match(/wght@([\d;]+)/)?.[1] || '400').split(';');
  Promise.all(weights.map((w) => document.fonts.load(`${w} 16px "${family}"`).catch(() => []))).then(() => set((s) => ({ fontsLoaded: s.fontsLoaded + 1 })));
}

/** Just enough of a font to draw its own name in a picker (Google's text= subset: a few hundred bytes). */
const previewed = new Set<string>();
export function previewFont(family: string) {
  if (previewed.has(family) || loaded.has(family) || FONTS.some((f) => f.family === family && !f.google)) return;
  previewed.add(family);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, '+')}&text=${encodeURIComponent(family + ' Aa Ạ')}&display=swap`;
  document.head.appendChild(link);
}

/** Brand fonts confirmed on Google Fonts this session (outside the curated list / Vietnamese catalog). */
const extra = new Set<string>();
const googleChecks = new Map<string, Promise<string | null>>();
/** Is this family on Google Fonts? Resolves to its exact name (and remembers it as loadable), else null. */
export function googleHas(name: string): Promise<string | null> {
  const n = name.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ');
  if (!n || /^(serif|sans-serif|monospace|cursive|system-ui|inherit|initial|arial|helvetica|georgia|times new roman|verdana|tahoma|courier new)$/i.test(n)) return Promise.resolve(null);
  const known = knownFont(n); if (known) return Promise.resolve(known);
  const key = n.toLowerCase();
  if (!googleChecks.has(key)) {
    const title = n.replace(/\b\w/g, (c) => c.toUpperCase());
    googleChecks.set(key, (async () => {
      for (const cand of [...new Set([n, title])]) {
        try { const r = await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(cand).replace(/%20/g, '+')}&display=swap`); if (r.ok) { extra.add(cand); return cand; } } catch { /* offline */ }
      }
      return null;
    })());
  }
  return googleChecks.get(key)!;
}

/** The exact family name when Phloem can load it (curated list, Google catalog, or a brand font found on Google), else null. */
export function knownFont(name: string): string | null {
  const low = name.trim().toLowerCase();
  return uploaded.get(low)?.family || FONTS.find((f) => f.family.toLowerCase() === low)?.family || catalog?.find((f) => f.f.toLowerCase() === low)?.f || [...extra].find((f) => f.toLowerCase() === low) || null;
}
export const extraFonts = () => [...extra];

export function ensureFonts(families: string[]) { for (const f of new Set(families)) ensureFont(f); }


// ---------------------------------------------------------------------------------------------------------------
// Brand fonts uploaded by the user (the client's licensed files: Gliker, El Camino…). Kept in the Cache API on this
// device, registered with document.fonts at start, drawn on the canvas and in exported slices exactly.

export interface UploadedFont { family: string; url: string; file: string }
const CACHE = 'phloem-brand-fonts';
const uploaded = new Map<string, UploadedFont>(); // lower-case family → font
export const uploadedFonts = (): UploadedFont[] => [...uploaded.values()];
export const isUploadedFont = (family: string) => uploaded.has(family.trim().toLowerCase());
/** "Gliker-BoldCondensed.woff2" → "Gliker Bold Condensed" */
export function familyFromFile(name: string): string {
  return name.replace(/\.(woff2?|otf|ttf)$/i, '').replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
}
async function register(family: string, blob: Blob, file: string): Promise<void> {
  const buf = await blob.arrayBuffer();
  const face = new FontFace(family, buf, { weight: '1 1000' }); // one file = one look: any weight draws it as designed, never faux-bold
  await face.load();
  document.fonts.add(face);
  uploaded.set(family.toLowerCase(), { family, url: URL.createObjectURL(blob), file });
  loaded.add(family);
  set((st) => ({ fontsLoaded: st.fontsLoaded + 1 }));
}
/** Add a font file; returns its family name. Throws when the file is not a font the browser can read. */
export async function addFontFile(file: File, family = familyFromFile(file.name)): Promise<string> {
  if (!/\.(woff2?|otf|ttf)$/i.test(file.name)) throw new Error('Chỉ nhận file font .woff2, .woff, .otf, .ttf');
  try { await register(family, file, file.name); } catch { throw new Error(`Không đọc được font ${file.name}`); }
  try { const c = await caches.open(CACHE); await c.put(new Request(`/brand-font/${encodeURIComponent(family)}`), new Response(file, { headers: { 'x-file': encodeURIComponent(file.name) } })); } catch { /* not kept after reload */ }
  return family;
}
export async function removeFont(family: string): Promise<void> {
  uploaded.delete(family.toLowerCase());
  try { const c = await caches.open(CACHE); await c.delete(new Request(`/brand-font/${encodeURIComponent(family)}`)); } catch { /* ignore */ }
  set((st) => ({ fontsLoaded: st.fontsLoaded + 1 }));
}
/** Register every saved brand font (call once at start). */
export async function loadUploadedFonts(): Promise<void> {
  try {
    const c = await caches.open(CACHE);
    for (const req of await c.keys()) {
      const fam = decodeURIComponent(new URL(req.url).pathname.replace(/^\/brand-font\//, ''));
      const res = await c.match(req); if (!res) continue;
      try { await register(fam, await res.blob(), decodeURIComponent(res.headers.get('x-file') || fam)); } catch { /* skip broken */ }
    }
  } catch { /* no Cache API */ }
}
/** @font-face rules for uploaded fonts a document uses (same-origin frames can read the blob URLs). */
export function uploadedFontCss(families: string[]): string {
  return families.map((f) => uploaded.get(f.toLowerCase())).filter(Boolean).map((u) => `@font-face{font-family:'${u!.family.replace(/'/g, '')}';src:url(${u!.url});font-display:block}`).join('\n');
}
