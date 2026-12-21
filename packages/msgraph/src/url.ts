/** A loop, as presets.ts of authn-oidc does: a regex over a run of slashes backtracks. */
export function trimSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

/** `fetch` refuses such a URL with a TypeError that quotes it. */
export function hasCredentials(url: URL): boolean {
  return url.username !== '' || url.password !== '';
}
