/**
 * Minimal browser-safe `path` shim for kuromoji's DictionaryLoader so URL schemes
 * like `chrome-extension://<id>/kuromoji-dict/` are preserved intact when joining filenames.
 */
export function join(...parts: string[]): string {
  if (parts.length === 0) return '';
  let result = parts[0] ?? '';
  for (let i = 1; i < parts.length; i += 1) {
    const next = parts[i] ?? '';
    if (!next) continue;
    const left = result.replace(/\/+$/, '');
    const right = next.replace(/^\/+/, '');
    result = left ? `${left}/${right}` : right;
  }
  return result;
}

export function resolve(...parts: string[]): string {
  return join(...parts);
}

export default { join, resolve };
