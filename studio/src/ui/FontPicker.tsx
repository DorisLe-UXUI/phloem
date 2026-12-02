// Canva-style font picker: Phloem's curated fonts plus every Google Font (~1,750; those without Vietnamese marked), searchable, filtered
// by kind, each name previewed in its own face (only the glyphs of the name are fetched until the font is picked).
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FONTS } from '../model/types';
import { addFontFile, ensureFont, loadFontCatalog, previewFont, removeFont, uploadedFonts, type GFont } from '../render/fonts';
import { toast, useStore } from '../store';
import { Icon } from './icons';

type Kind = 'all' | 'sans' | 'serif' | 'display' | 'script' | 'mono';
const KINDS: { v: Kind; label: string }[] = [{ v: 'all', label: 'Tất cả' }, { v: 'display', label: 'Tiêu đề' }, { v: 'sans', label: 'Không chân' }, { v: 'serif', label: 'Có chân' }, { v: 'script', label: 'Viết tay' }, { v: 'mono', label: 'Mono' }];
const CUR_KIND: Record<string, Kind> = { sans: 'sans', display: 'display', serif: 'serif', rounded: 'sans', script: 'script', mono: 'mono', system: 'sans' };

export function FontPicker({ value, onChange, extra = [] }: { value: string; onChange: (family: string) => void; extra?: { v: string; label: string }[] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [cat, setCat] = useState<GFont[]>([]);
  const [n, setN] = useState(60);
  const box = useRef<HTMLDivElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  useStore(); // re-render when a brand font is added
  const mine = uploadedFonts().filter((u) => !q.trim() || u.family.toLowerCase().includes(q.trim().toLowerCase()));
  const upload = async (files: File[]) => { let last = ''; for (const f of files) { try { last = await addFontFile(f); } catch (e) { toast((e as Error).message, 'err'); } } if (last) { toast(`Đã thêm font ${files.length > 1 ? `${files.length} file` : last}. Font nằm ở đầu danh sách.`, 'ok'); onChange(last); } };
  useEffect(() => { if (open && !cat.length) void loadFontCatalog().then(setCat); }, [open]);
  useEffect(() => { if (!open) return; const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); }; window.addEventListener('mousedown', h); return () => window.removeEventListener('mousedown', h); }, [open]);
  useEffect(() => setN(60), [q, kind]);
  const all = useMemo(() => {
    const curated = FONTS.filter((f) => f.vi).map((f) => ({ f: f.family, c: CUR_KIND[f.cat] || 'sans', star: true, vi: true }));
    const seen = new Set(curated.map((x) => x.f));
    return [...curated, ...cat.filter((g) => !seen.has(g.f)).map((g) => ({ f: g.f, c: g.c, star: false, vi: !!g.v }))];
  }, [cat]);
  const list = all.filter((x) => (kind === 'all' || x.c === kind) && (!q.trim() || x.f.toLowerCase().includes(q.trim().toLowerCase())));
  const label = extra.find((e) => e.v === value)?.label || value;
  return (
    <div class="fontpick" ref={box}>
      <button class="fp-btn" onClick={() => setOpen(!open)} style={{ fontFamily: extra.some((e) => e.v === value) ? undefined : `'${value}'` }} title="Chọn font (toàn bộ Google Fonts, hơn 1.700 font)">
        <span class="grow">{label}</span><Icon name="chevron" size={12} />
      </button>
      {open && (
        <div class="fp-pop" onKeyDown={(e) => e.stopPropagation()}>
          <input class="in" autoFocus placeholder={`Tìm trong ${all.length} font…`} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          <div class="fp-kinds">{KINDS.map((k) => <button key={k.v} class={`chip ${kind === k.v ? 'on' : ''}`} onClick={() => setKind(k.v)}>{k.label}</button>)}</div>
          <div class="fp-list" onScroll={(e) => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 200 && n < list.length) setN(n + 60); }}>
            <div class="fp-up"><button class="fp-item" onClick={() => fileIn.current?.click()} style={{ fontFamily: 'system-ui' }}><span>＋ Tải font thương hiệu lên (.woff2 .otf .ttf)</span><em>chuẩn 100%</em></button>
              <input ref={fileIn} type="file" accept=".woff2,.woff,.otf,.ttf" multiple style={{ display: 'none' }} onChange={(e) => { const fs = Array.from((e.target as HTMLInputElement).files || []); (e.target as HTMLInputElement).value = ''; void upload(fs); }} /></div>
            {kind === 'all' && mine.map((u) => <button key={u.family} class={`fp-item ${value === u.family ? 'on' : ''}`} onClick={() => { onChange(u.family); setOpen(false); }} style={{ fontFamily: `'${u.family}', system-ui` }}><span>{u.family}</span><em style={{ fontFamily: 'system-ui' }} title="Font đã tải lên máy này. Bấm × để gỡ." onClick={(e) => { e.stopPropagation(); void removeFont(u.family); }}>đã tải lên ×</em></button>)}
            {!q && kind === 'all' && extra.map((e) => <button key={e.v} class={`fp-item ${value === e.v ? 'on' : ''}`} onClick={() => { onChange(e.v); setOpen(false); }}><span>{e.label}</span><em>thương hiệu</em></button>)}
            {list.slice(0, n).map((x) => <FontRow key={x.f} family={x.f} star={x.star} vi={x.vi} on={value === x.f} pick={() => { ensureFont(x.f); onChange(x.f); setOpen(false); }} />)}
            {!list.length && <div class="dim small" style={{ padding: 10 }}>{cat.length ? 'Không có font nào khớp.' : 'Đang tải danh sách font…'}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function FontRow({ family, star, vi, on, pick }: { family: string; star: boolean; vi: boolean; on: boolean; pick: () => void }) {
  const el = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const b = el.current; if (!b) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { previewFont(family); io.disconnect(); } });
    io.observe(b); return () => io.disconnect();
  }, [family]);
  return <button ref={el} class={`fp-item ${on ? 'on' : ''}`} onClick={pick} style={{ fontFamily: `'${family}', system-ui` }}><span>{family}</span>{star && <em>★</em>}{!vi && <em title="Font này không có dấu tiếng Việt: hợp với email tiếng Anh" style={{ fontFamily: 'system-ui' }}>không dấu</em>}</button>;
}
