/** Whether `path` lies under `prefix`, on a segment boundary. Case-insensitive, as Express matches routes. */
export function underPath(path: string, prefix: string): boolean {
  const p = path.toLowerCase();
  const r = prefix.toLowerCase().replace(/\/+$/, '');
  return r === '' || p === r || p.startsWith(`${r}/`);
}
