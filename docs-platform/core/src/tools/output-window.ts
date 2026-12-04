export interface OutputWindow {
  text: string;
  start: number;
  end: number;
  total: number;
  nextOffset?: number;
}

export function takeWindow(text: string, offset: number, maxChars: number): OutputWindow {
  const total = text.length;
  const start = Math.min(Math.max(0, Math.trunc(offset)), total);
  if (total - start <= maxChars) return { text: text.slice(start), start, end: total, total };
  const end = start + boundary(text.slice(start, start + maxChars), maxChars);
  return { text: text.slice(start, end), start, end, total, nextOffset: end };
}

function boundary(window: string, maxChars: number): number {
  const minimum = Math.floor(maxChars / 2);
  const heading = window.lastIndexOf('\n#');
  if (heading >= minimum) return heading + 1;
  const paragraph = window.lastIndexOf('\n\n');
  if (paragraph >= minimum) return paragraph + 2;
  const line = window.lastIndexOf('\n');
  return line >= minimum ? line + 1 : maxChars;
}
