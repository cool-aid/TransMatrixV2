export function join(...parts: string[]): string {
  return parts.reduce((acc, part) => {
    if (!part) return acc;
    const left = acc.replace(/\/+$/, '');
    const right = part.replace(/^\/+/, '');
    return left ? `${left}/${right}` : right;
  }, '');
}

export const resolve = join;
export default { join, resolve };
