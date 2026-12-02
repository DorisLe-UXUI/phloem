// Repairs the JSON mistakes language models make most: a stray " inside a string, raw new lines in strings,
// trailing commas, // comments and an answer cut off mid-way. Used only after JSON.parse has failed.

/** Best-effort fix of almost-JSON. The result still has to pass JSON.parse. */
export function repairJson(src: string): string {
  let out = '';
  let inStr = false;
  const stack: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') { out += ch + (src[i + 1] ?? ''); i++; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      if (ch === '"') {
        // a real closing quote is followed by , } ] or : (after spaces); anything else is a quote inside the text
        let j = i + 1; while (j < src.length && /[ \t\r\n]/.test(src[j])) j++;
        const next = src[j];
        if (next === undefined || next === ',' || next === '}' || next === ']' || next === ':') { inStr = false; out += ch; }
        else out += '\\"';
        continue;
      }
      out += ch; continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '{' || ch === '[') { stack.push(ch === '{' ? '}' : ']'); out += ch; continue; }
    if (ch === '}' || ch === ']') { out = out.replace(/,\s*$/, ''); stack.pop(); out += ch; continue; }
    out += ch;
  }
  // cut off: close the open string, drop a dangling key or comma, then close every open bracket
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, '').replace(/,?\s*"[^"]*"\s*:\s*$/, '');
  while (stack.length) out += stack.pop();
  return out;
}

/** JSON.parse, then the repaired text when that fails. Throws the original error if neither parses. */
export function parseLooseJson<T = unknown>(text: string): T {
  try { return JSON.parse(text) as T; }
  catch (e) {
    try { return JSON.parse(repairJson(text)) as T; } catch { throw e; }
  }
}
