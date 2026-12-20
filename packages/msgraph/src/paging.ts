/** `$top` of a Graph collection, kept inside 1 to 999. */
export function pageSize(top: number): string {
  return String(Math.min(Math.max(Math.trunc(top), 1), 999));
}
