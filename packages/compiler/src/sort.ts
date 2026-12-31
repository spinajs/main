import type { SourceRef } from '@spinajs/manifest';
import { compareStrings } from '@spinajs/util';

export const compareSource = (a: SourceRef, b: SourceRef): number => compareStrings(a.file, b.file) || a.line - b.line || a.col - b.col;

export function sortBySource<T extends { source: SourceRef }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => compareSource(a.source, b.source));
}
