import type { SourceRef } from '@spinajs/manifest';

/** Locale-independent ordering, so output is byte-identical on every machine. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const compareSource = (a: SourceRef, b: SourceRef): number => compareCodeUnits(a.file, b.file) || a.line - b.line || a.col - b.col;

export function sortBySource<T extends { source: SourceRef }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => compareSource(a.source, b.source));
}
