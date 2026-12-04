export const SNIPPET_LENGTH = 240;

export function makeSnippet(text: string, terms: readonly string[], length = SNIPPET_LENGTH): string {
  if (text.length <= length) return text;
  const lower = text.toLowerCase();
  let hit = -1;
  for (const term of terms) {
    const at = lower.indexOf(term.toLowerCase());
    if (at !== -1 && (hit === -1 || at < hit)) hit = at;
  }
  const lead = Math.floor(length / 4);
  const start = hit <= lead ? 0 : text.lastIndexOf(' ', hit - lead) + 1;
  const end = Math.min(text.length, start + length);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}
