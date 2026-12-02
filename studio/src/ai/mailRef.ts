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

/** Read the links and pack the screenshots for the prompt. Links that fail are reported, the rest still count. */
export async function loadMailRefs(links: string[], shots: AiImage[], onStatus?: (m: string) => void): Promise<{ refs: MailRefs | null; errors: string[] }> {
  const parts: string[] = []; const errors: string[] = []; const heading: string[] = []; const body: string[] = [];
  for (const [i, url] of links.entries()) {
    onStatus?.(`Đọc mail cũ ${i + 1}/${links.length}…`);
    try { const r = readEmail(await fetchHtml(url)); parts.push(`PAST EMAIL ${i + 1} (${url}):\n${r.text}`); heading.push(...r.heading); body.push(...r.body); }
    catch (e) { errors.push(`${url}: ${(e as Error).message}`); }
  }
  const images = shots.slice(0, MAX_SHOT_PIECES);
  if (!parts.length && !images.length) return { refs: null, errors };
  return { refs: { text: parts.join('\n\n'), images, count: parts.length + (images.length ? 1 : 0), fonts: { heading: [...new Set(heading)], body: [...new Set(body)] } }, errors };
}

/** Prompt block: these are emails the client really sent, so the new one continues the series. */
export function refsBlock(r: MailRefs | null | undefined): string {
  if (!r) return '';
  return `PAST EMAILS THIS CLIENT ALREADY SENT (given by the user so the new email follows what they did before — this wins over trends, recipes and the house-style note about layout):
- Keep their STRUCTURE: the same kinds of sections in the same order (header, hero, intro, product/feature blocks, CTA, sign-off, footer), the same layout patterns (single column vs grid, image/text split, card vs full-bleed), similar section count and length.
- Keep their LOOK: header/logo and footer treatment, type pairing and sizes, colour roles, button shape, photo style, spacing.
- New content: write this email's own copy from the brief; never copy their sentences, offers or dates. The three directions may differ in details (hero composition, accents) but all must read as the next email in this series.
${r.text ? `\n${r.text}\n` : ''}${r.images.length ? `\nThe last ${r.images.length} attachment(s) are screenshots of their past emails (pieces top to bottom), reference only — not usable images.` : ''}`;
}
