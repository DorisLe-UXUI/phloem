// A client's brand kit (logos, product renders, brand elements, badges, lifestyle photos, past emails, licensed fonts)
// loaded into Phloem in one go: every image lands in the client's library tagged with its kit group, every font is
// registered on this device. The AI designer reads the kit whenever an email is made for that client.
import { assets } from '../storage/assets';
import { addFontFile, isUploadedFont, familyFromFile } from '../render/fonts';
import type { AssetSrc } from '../model/types';

export type KitGroup = NonNullable<AssetSrc['kit']>;
export interface KitFile { path: string; kit: KitGroup }

/** Fetch each file from `base` (a folder served over http) and file it under the client. Files already there (same client, group and name) are skipped. */
export async function importKit(base: string, clientId: string, files: KitFile[], fonts: string[] = [], onStatus?: (s: string) => void): Promise<{ added: number; skipped: number; fonts: string[]; failed: string[] }> {
  const root = base.replace(/\/$/, '');
  const have = new Set(assets.all().filter((a) => a.client === clientId && a.src?.kit).map((a) => `${a.src!.kit}/${a.name}`));
  let added = 0, skipped = 0, done = 0; const failed: string[] = [];
  const queue = [...files];
  const work = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const name = f.path.split('/').pop()!;
      if (have.has(`${f.kit}/${name}`)) { skipped++; continue; }
      try {
        const res = await fetch(`${root}/${f.path.split('/').map(encodeURIComponent).join('/')}`);
        if (!res.ok) throw new Error(String(res.status));
        const kind: AssetSrc['kind'] = f.kit === 'logo' ? 'logo' : f.kit === 'email' ? 'reference' : 'upload';
        await assets.add(await res.blob(), name, { client: clientId, project: null, src: { kind, kit: f.kit } });
        added++;
      } catch { failed.push(f.path); }
      onStatus?.(`${++done}/${files.length}`);
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  const fams: string[] = [];
  for (const p of fonts) {
    const name = p.split('/').pop()!;
    if (isUploadedFont(familyFromFile(name))) { fams.push(familyFromFile(name)); continue; }
    try { const res = await fetch(`${root}/${p.split('/').map(encodeURIComponent).join('/')}`); fams.push(await addFontFile(new File([await res.blob()], name))); } catch { failed.push(p); }
  }
  return { added, skipped, fonts: fams, failed };
}
