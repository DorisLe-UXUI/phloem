// Past emails a client already sent, given as "view in browser" links or screenshots: the AI designer follows their
// structure (section order, layout pattern, header/footer, button style) so a new email continues the series.
import type { AiImage } from './client';
import { relay } from './site';
import { getSession, expired } from '../auth/core';

export interface MailRefs { text: string; images: AiImage[]; count: number; /** font families their headlines / copy use, most used first */ fonts: { heading: string[]; body: string[] } }

const MAX_SHOT_PIECES = 8, PIECE_H = 1600, SHOT_W = 600;

/** A screenshot → JPEG pieces 600px wide, at most 1600px tall each, so a long email stays readable to the model. */
export async function shotPieces(file: Blob, name: string): Promise<AiImage[]> {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, SHOT_W / bmp.width), w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const out: AiImage[] = [];
  for (let y = 0; y < h && out.length < 4; y += PIECE_H) {
    const ph = Math.min(PIECE_H, h - y);
    const c = document.createElement('canvas'); c.width = w; c.height = ph;
    const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, w, ph);
    x.drawImage(bmp, 0, y / s, bmp.width, ph / s, 0, 0, w, ph);
    out.push({ name: `${name}-${out.length + 1}.jpg`, mime: 'image/jpeg', base64: c.toDataURL('image/jpeg', 0.82).split(',')[1] });
  }
  bmp.close();
  return out;
}

async function fetchHtml(url: string): Promise<string> {
  const r = relay();
  if (!r) throw new Error('Cần relay để đọc link mail cũ (Cài đặt → Relay URL).');
  const res = await fetch(`${r.url}/mailref`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...r.headers }, body: JSON.stringify({ url }), signal: AbortSignal.timeout(40_000) });
  if (res.status === 401) throw getSession() ? expired() : new Error('Đăng nhập tài khoản relay để AI đọc link mail cũ.');
  if (res.status === 404) throw new Error('Relay chưa có chức năng đọc mail cũ (cần deploy relay mới).');
  const j = await res.json().catch(() => ({})) as { html?: string; error?: string };
  if (!res.ok || !j.html) throw new Error(j.error || `relay ${res.status}`);
  return j.html;
}

/** The HTML body of a saved email (.eml from Gmail "Download message", or a plain .html file). */
export function htmlFromEmailFile(text: string): string {
  if (/^\s*</.test(text) && /<html|<table|<body/i.test(text.slice(0, 5000))) return text;
  const decodeQP = (t: string) => { const bytes: number[] = []; const src = t.replace(/=\r?\n/g, ''); for (let i = 0; i < src.length; i++) { const c = src[i]; if (c === '=' && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) { bytes.push(parseInt(src.slice(i + 1, i + 3), 16)); i += 2; } else { const code = src.charCodeAt(i); if (code < 128) bytes.push(code); else for (const b of new TextEncoder().encode(c)) bytes.push(b); } } return new TextDecoder('utf-8').decode(new Uint8Array(bytes)); };
  const decodeB64 = (t: string) => { try { const bin = atob(t.replace(/\s+/g, '')); return new TextDecoder('utf-8').decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))); } catch { return ''; } };
  // every part that says text/html; the largest one is the email
  let best = '';
  const parts = text.split(/\r?\n--[^\r\n]+\r?\n/);
  for (const p of parts) {
    const head = p.split(/\r?\n\r?\n/)[0] || '';
    if (!/content-type:\s*text\/html/i.test(head)) continue;
    const body = p.slice(head.length).replace(/^\r?\n\r?\n/, '');
    const enc = /content-transfer-encoding:\s*([\w-]+)/i.exec(head)?.[1]?.toLowerCase();
    const html = enc === 'base64' ? decodeB64(body) : enc === 'quoted-printable' ? decodeQP(body) : body;
    if (html.length > best.length) best = html;
  }
  if (!best) throw new Error('Không thấy nội dung HTML trong file mail.');
  return best;
}

const clean = (t: string) => t.replace(/\s+/g, ' ').trim();

/** The email read top to bottom as the model needs it: sections, headings, copy, images, buttons, plus colours and fonts. */
export function outlineEmail(html: string): string { return readEmail(html).text; }

export function readEmail(html: string): { text: string; heading: string[]; body: string[] } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript,head,title,meta,link').forEach((n) => n.remove());
  const lines: string[] = []; const colors = new Map<string, number>(); const fonts = new Map<string, number>(); const headF = new Map<string, number>(); const bodyF = new Map<string, number>();
  const familyAt = (el: Element | null): string => { for (let e = el, i = 0; e && i < 8; e = e.parentElement, i++) { const m = /font-family:\s*([^;]+)/i.exec(e.getAttribute('style') || ''); if (m) return m[1].split(',')[0].replace(/['"]/g, '').trim(); const fa = e.getAttribute('face'); if (fa) return fa.split(',')[0].trim(); } return ''; };
  const push = (l: string) => { if (l && lines[lines.length - 1] !== l && lines.length < 160) lines.push(l); };
  const count = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) || 0) + 1);
  const styleOf = (el: Element) => (el.getAttribute('style') || '').toLowerCase();
  const fontPx = (el: Element | null): number => { for (let e = el, i = 0; e && i < 6; e = e.parentElement, i++) { const m = /font-size:\s*([\d.]+)px/.exec(styleOf(e)); if (m) return +m[1]; if (/^H[1-3]$/.test(e.tagName)) return 26; } return 0; };
  const isButton = (a: Element) => { const st = styleOf(a) + styleOf(a.parentElement || a); return /background(-color)?:\s*#|padding|border-radius/.test(st) && clean(a.textContent || '').length < 40; };
  const walk = (el: Element) => {
    const st = styleOf(el);
    const bg = /background(?:-color)?:\s*(#[0-9a-f]{3,6})/.exec(st)?.[1] || el.getAttribute('bgcolor');
    if (bg) count(colors, bg.toLowerCase());
    const ff = /font-family:\s*([^;]+)/.exec(st)?.[1]; if (ff) count(fonts, ff.split(',')[0].replace(/['"]/g, '').trim());
    const tag = el.tagName;
    if ((tag === 'TABLE' || tag === 'SECTION') && el.parentElement?.closest('table') && bg) push(`--- section (bg ${bg}) ---`);
    if (tag === 'IMG') { const w = el.getAttribute('width') || /width:\s*(\d+)/.exec(st)?.[1] || '?'; const h = el.getAttribute('height') || '?'; const alt = clean(el.getAttribute('alt') || ''); if (+w > 0 && +w < 24) return; push(`[image ${w}×${h}${alt ? ` "${alt.slice(0, 80)}"` : ''}${el.closest('a') ? ' (linked)' : ''}]`); return; }
    if (tag === 'A' && isButton(el)) { push(`[button "${clean(el.textContent || '').slice(0, 40)}"]`); return; }
    if (tag === 'A' && !el.querySelector('img,table,div,p')) { const t = clean(el.textContent || ''); if (t) push(`link: ${t.slice(0, 60)}`); return; }
    if (/^(P|H[1-6]|LI|TD|DIV|SPAN)$/.test(tag) && ![...el.children].some((c) => /^(TABLE|DIV|P|H[1-6]|TD|IMG|UL|OL|A)$/.test(c.tagName) && (c.tagName !== 'A' || !!c.closest('p,h1,h2,h3,li')))) {
      const t = clean(el.textContent || ''); if (!t) return;
      const px = fontPx(el); const kind = /^H[1-3]$/.test(tag) || px >= 22 ? 'HEADLINE' : px && px <= 12 ? 'small' : 'text';
      const fam = familyAt(el); if (fam) count(kind === 'HEADLINE' ? headF : bodyF, fam);
      push(`${kind}: ${t.slice(0, kind === 'text' ? 220 : 120)}`); return;
    }
    for (const c of [...el.children]) walk(c);
  };
  if (doc.body) walk(doc.body);
  const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k).join(', ');
  const list = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return { text: `${lines.join('\n')}\nColours used for backgrounds: ${top(colors, 8) || 'n/a'}\nFonts: headlines ${list(headF).slice(0, 2).join(', ') || '?'} · copy ${list(bodyF).slice(0, 2).join(', ') || '?'} · all ${top(fonts, 4) || 'n/a'}`.slice(0, 7000), heading: list(headF), body: list(bodyF) };
}

interface Box { kind: 'band' | 'text' | 'img' | 'btn'; x: number; y: number; w: number; h: number; text?: string; bg?: string; css?: string; font?: string; color?: string; size?: number; weight?: number; align?: string; radius?: number; src?: string }

const hexOf = (c: string): string => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(c); if (!m || (m[4] !== undefined && +m[4] < 0.05)) return ''; return '#' + [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, '0')).join(''); };

/** Lay the email out in a hidden 600px frame and measure it: bands, every text block with its type style, images, buttons. */
export async function measureEmail(html: string, baseUrl: string): Promise<{ boxes: Box[]; width: number; height: number } | null> {
  const clean0 = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+\s*=\s*("[^"]*"|'[^']*')/gi, '');
  const withBase = /<head[^>]*>/i.test(clean0) ? clean0.replace(/<head[^>]*>/i, (m) => `${m}<base href="${baseUrl.replace(/"/g, '')}">`) : `<base href="${baseUrl.replace(/"/g, '')}">${clean0}`;
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-same-origin');
  f.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;height:2000px;border:0;visibility:hidden';
  document.body.appendChild(f);
  try {
    await new Promise<void>((res) => { const t = setTimeout(res, 9000); f.onload = () => { clearTimeout(t); setTimeout(res, 1200); }; f.srcdoc = withBase; });
    const d = f.contentDocument; if (!d?.body) return null;
    const w = f.contentWindow!;
    await (d.fonts?.ready ?? Promise.resolve()).catch(() => null);
    // the email column: the widest table no wider than 700px
    const tables = [...d.querySelectorAll('table')].map((t) => t.getBoundingClientRect()).filter((r) => r.width >= 300 && r.width <= 700 && r.height > 200);
    const col = tables.sort((a, b) => b.width * b.height - a.width * a.height)[0] || d.body.getBoundingClientRect();
    const ox = col.left, oy = col.top, W = Math.round(col.width);
    const boxes: Box[] = [];
    const R = (el: Element) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left - ox), y: Math.round(r.top - oy), w: Math.round(r.width), h: Math.round(r.height) }; };
    const seenBg = new Set<string>();
    for (const el of [...d.body.querySelectorAll('*')].slice(0, 6000)) {
      const cs = w.getComputedStyle(el); const r = R(el);
      if (r.w < 2 || r.h < 2 || cs.display === 'none' || cs.visibility === 'hidden') continue;
      const bg = hexOf(cs.backgroundColor);
      if (bg && r.w >= W * 0.85 && r.h >= 24) { const k = `${r.y}|${r.h}|${bg}`; if (!seenBg.has(k)) { seenBg.add(k); boxes.push({ kind: 'band', ...r, bg }); } }
      if (el.tagName === 'IMG') { if (r.w >= 8 && r.h >= 4) boxes.push({ kind: 'img', ...r, text: (el.getAttribute('alt') || '').slice(0, 60), src: (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src }); continue; }
      const bgUrl = /url\(["']?([^"')]+)["']?\)/.exec(cs.backgroundImage || '')?.[1]; if (bgUrl && r.w >= 40 && r.h >= 20) boxes.push({ kind: 'img', ...r, text: 'background', src: new URL(bgUrl, d.baseURI).href });
      const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      const a = el.closest('a'); const ab = a ? w.getComputedStyle(a) : null; const abg = a ? hexOf(ab!.backgroundColor) || hexOf(w.getComputedStyle(a.parentElement!).backgroundColor) : '';
      const btn = !!a && !!abg && txt.length < 40 && (parseFloat(ab!.paddingTop) > 4 || parseFloat(w.getComputedStyle(a.parentElement!).paddingTop) > 4);
      const style = { font: cs.fontFamily.split(',')[0].replace(/['"]/g, '').trim(), size: Math.round(parseFloat(cs.fontSize)), weight: parseInt(cs.fontWeight, 10) || 400, color: hexOf(cs.color), align: cs.textAlign };
      const css = [cs.textTransform !== 'none' ? cs.textTransform : '', parseFloat(cs.letterSpacing) ? `tracking ${parseFloat(cs.letterSpacing).toFixed(1)}px` : '', cs.fontStyle === 'italic' ? 'italic' : '', /\d/.test(cs.lineHeight) ? `lh ${Math.round(parseFloat(cs.lineHeight))}px` : ''].filter(Boolean).join(' ');
      if (btn) { const ar = R(a!.parentElement && hexOf(w.getComputedStyle(a!.parentElement).backgroundColor) && !hexOf(ab!.backgroundColor) ? a!.parentElement : a!); boxes.push({ kind: 'btn', ...ar, text: txt.slice(0, 40), bg: abg, radius: Math.round(parseFloat(ab!.borderRadius) || 0), css, ...style }); continue; }
      boxes.push({ kind: 'text', ...r, text: txt.slice(0, 160), css, ...style });
    }
    const height = Math.max(0, ...boxes.map((b) => b.y + b.h));
    return { boxes: boxes.filter((b) => b.y >= -4 && b.y < height + 4).sort((p, q) => p.y - q.y || p.x - q.x), width: W, height };
  } catch { return null; }
  finally { f.remove(); }
}

/** The measured layout as lines for the model: y, size and style of every piece, top to bottom. */
function layoutText(m: { boxes: Box[]; width: number; height: number }): string {
  const L = [`MEASURED LAYOUT (${m.width}×${m.height}px, top to bottom; x/y/w/h in px):`];
  for (const b of m.boxes.slice(0, 220)) {
    const at = `y${b.y} x${b.x} ${b.w}×${b.h}`;
    if (b.kind === 'band') L.push(`${at} BAND bg ${b.bg}`);
    else if (b.kind === 'img') L.push(`${at} IMAGE${b.text ? ` "${b.text}"` : ''}`);
    else if (b.kind === 'btn') L.push(`${at} BUTTON "${b.text}" bg ${b.bg} radius ${b.radius} · ${b.font} ${b.size}px/${b.weight} ${b.color}${b.css ? ` ${b.css}` : ''}`);
    else L.push(`${at} TEXT ${b.font} ${b.size}px/${b.weight} ${b.color} ${b.align}${b.css ? ` ${b.css}` : ''}: ${b.text}`);
  }
  return L.join('\n').slice(0, 14000);
}

/** A wireframe picture of the measured email (bands, image boxes, real text in its size and colour), cut in pieces. */
async function pictures(m: { boxes: Box[] }): Promise<Map<string, ImageBitmap>> {
  const r = relay(); const out = new Map<string, ImageBitmap>(); if (!r) return out;
  const srcs = [...new Set(m.boxes.filter((b) => b.kind === 'img' && b.src && /^https?:/.test(b.src)).map((b) => b.src!))].slice(0, 60);
  let i = 0;
  const worker = async () => { while (i < srcs.length) { const u = srcs[i++]; try { const res = await fetch(`${r.url}/image?url=${encodeURIComponent(u)}`, { headers: r.headers, signal: AbortSignal.timeout(20_000) }); if (res.ok) out.set(u, await createImageBitmap(await res.blob())); } catch { /* keep the grey box */ } } };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

/** The past email redrawn from its measurements with its real pictures (most of a designed email is pictures): close to a screenshot. */
export async function wireframe(m: { boxes: Box[]; width: number; height: number }, name: string): Promise<AiImage[]> {
  const pics = await pictures(m);
  const H = Math.min(m.height, 8000), out: AiImage[] = [];
  for (let y0 = 0; y0 < H && out.length < 5; y0 += PIECE_H) {
    const ph = Math.min(PIECE_H, H - y0);
    const c = document.createElement('canvas'); c.width = m.width; c.height = ph; const x = c.getContext('2d')!;
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, m.width, ph); x.translate(0, -y0);
    for (const b of m.boxes) {
      if (b.y + b.h < y0 || b.y > y0 + ph) continue;
      if (b.kind === 'band') { x.fillStyle = b.bg!; x.fillRect(b.x, b.y, b.w, b.h); }
      else if (b.kind === 'img' && b.src && pics.has(b.src)) { const bm = pics.get(b.src)!; if (b.text === 'background') { const sc = Math.max(b.w / bm.width, b.h / bm.height); x.save(); x.beginPath(); x.rect(b.x, b.y, b.w, b.h); x.clip(); x.drawImage(bm, b.x + (b.w - bm.width * sc) / 2, b.y + (b.h - bm.height * sc) / 2, bm.width * sc, bm.height * sc); x.restore(); } else x.drawImage(bm, b.x, b.y, b.w, b.h); }
      else if (b.kind === 'img') { x.fillStyle = 'rgba(120,120,120,.35)'; x.fillRect(b.x, b.y, b.w, b.h); x.strokeStyle = '#777'; x.beginPath(); x.moveTo(b.x, b.y); x.lineTo(b.x + b.w, b.y + b.h); x.moveTo(b.x + b.w, b.y); x.lineTo(b.x, b.y + b.h); x.stroke(); x.fillStyle = '#333'; x.font = '12px sans-serif'; x.fillText(`IMAGE ${b.w}×${b.h}`, b.x + 6, b.y + 16); }
      else {
        if (b.kind === 'btn') { x.fillStyle = b.bg!; const r = Math.min(b.radius || 0, b.h / 2); x.beginPath(); x.roundRect(b.x, b.y, b.w, b.h, r); x.fill(); }
        x.fillStyle = b.color || '#111'; x.font = `${b.weight || 400} ${b.size || 14}px "${b.font}", sans-serif`; x.textBaseline = 'top';
        const t = /uppercase/.test(b.css || '') ? (b.text || '').toUpperCase() : (b.text || '');
        const tx = b.kind === 'btn' || b.align === 'center' ? b.x + b.w / 2 : b.align === 'right' ? b.x + b.w : b.x; x.textAlign = b.kind === 'btn' || b.align === 'center' ? 'center' : b.align === 'right' ? 'right' : 'left';
        // wrap inside the measured box
        const words = t.split(' '); let line = '', ly = b.kind === 'btn' ? b.y + (b.h - (b.size || 14)) / 2 : b.y; const lh = Math.max((b.size || 14) * 1.2, 1);
        for (const wd of words) { const tryL = line ? `${line} ${wd}` : wd; if (x.measureText(tryL).width > b.w && line) { x.fillText(line, tx, ly); line = wd; ly += lh; } else line = tryL; }
        if (line) x.fillText(line, tx, ly);
      }
    }
    out.push({ name: `${name}-${out.length + 1}.jpg`, mime: 'image/jpeg', base64: c.toDataURL('image/jpeg', 0.8).split(',')[1] });
  }
  return out;
}

/** Read the links and pack the screenshots for the prompt. Links that fail are reported, the rest still count. */
export async function loadMailRefs(links: string[], shots: AiImage[], onStatus?: (m: string) => void, files: { name: string; html: string }[] = []): Promise<{ refs: MailRefs | null; errors: string[] }> {
  const parts: string[] = []; const errors: string[] = []; const heading: string[] = []; const body: string[] = []; const wires: AiImage[] = [];
  const sources: { label: string; get: () => Promise<string>; base: string }[] = [
    ...links.map((url) => ({ label: url, get: () => fetchHtml(url), base: url })),
    ...files.map((f) => ({ label: f.name, get: async () => f.html, base: 'https://example.com/' })),
  ];
  for (const [i, src] of sources.entries()) {
    const url = src.label;
    onStatus?.(`Đọc mail cũ ${i + 1}/${sources.length}…`);
    try {
      const html = await src.get(); const r = readEmail(html);
      const m = await measureEmail(html, src.base).catch(() => null);
      if (m && m.boxes.length > 3) {
        parts.push(`PAST EMAIL ${i + 1} (${url}):\n${layoutText(m)}`); onStatus?.(`Chụp lại mail cũ ${i + 1}/${sources.length}…`); wires.push(...await wireframe(m, `past-email-${i + 1}`));
        // measured fonts beat inline-style guesses: headline = the face of the biggest type, copy = the face most text uses
        const texts = m.boxes.filter((b) => b.kind === 'text' && b.font);
        const big = [...texts].sort((a, b) => (b.size || 0) - (a.size || 0)).slice(0, 3).map((b) => b.font!);
        const byUse = new Map<string, number>(); for (const t of texts) if ((t.size || 0) <= 18) byUse.set(t.font!, (byUse.get(t.font!) || 0) + (t.text?.length || 0));
        heading.push(...big); body.push(...[...byUse.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k));
      } else parts.push(`PAST EMAIL ${i + 1} (${url}):\n${r.text}`);
      heading.push(...r.heading); body.push(...r.body);
    }
    catch (e) { errors.push(`${url}: ${(e as Error).message}`); }
  }
  const images = [...wires, ...shots].slice(0, 14);
  if (!parts.length && !images.length) return { refs: null, errors };
  return { refs: { text: parts.join('\n\n'), images, count: parts.length + (images.length ? 1 : 0), fonts: { heading: [...new Set(heading)], body: [...new Set(body)] } }, errors };
}

/** Prompt block: these are emails the client really sent, so the new one continues the series. */
export function refsBlock(r: MailRefs | null | undefined): string {
  if (!r) return '';
  return `PAST EMAILS THIS CLIENT ALREADY SENT — COPY THEIR DESIGN 100% (given by the user; this wins over everything else in these instructions: trends, hero recipes, "three different directions", the house-style note about layout, your own taste):
The new email must look like the next issue of the same newsletter, made by the same designer. Study the attached captures and reproduce, as exactly as you can:
- LAYOUT: the same sections in the same order, band colours, widths, column splits, proportions, paddings and image slots (the MEASURED LAYOUT below gives exact px).
- TYPE: the same faces (or the closest allowed ones), sizes, weights, case, tracking, colours, alignment for every role; their lettering tricks (script lead-ins like a small tilted script word before a big headline, mixed script + bold in one line, condensed display headlines, asterisks, underline bars).
- DEVICES: every recurring decoration you can see — scalloped/zigzag/torn band edges, dotted or diamond dividers, sticker badges and their shapes, starbursts, frames, textures, illustrations style — drawn with SVG/CSS shapes and icons when they are not in the image list.
- BUTTONS: the same shape (pill, blob, rectangle), colour, type and any flourish under the label.
- PHOTO STYLE: how products and people are cropped, cut out, grouped and placed.
Change ONLY the content: this email's own words (from the brief; never their sentences, offers, codes or dates) and this email's pictures in the same slots. The three directions are three near-identical takes on this template (different hero picture or crop, small details) — not three concepts.
${r.text ? `\n${r.text}\n` : ''}${r.images.length ? `\nThe last ${r.images.length} attachment(s) are captures of the past emails (pieces top to bottom; past-email-N = rebuilt from the link with its real pictures, past-email-shot = the user's screenshots): reference only, not usable images.` : ''}`;
}
