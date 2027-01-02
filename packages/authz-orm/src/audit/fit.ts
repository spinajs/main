import { truncate } from '@spinajs/util';

// A value longer than its column fails the whole insert on some databases, and the row or batch would be lost.
// PostgreSQL text holds no NUL.
export const fit = (s: string, max: number): string => truncate(s, max, '', { codePoints: true }).replaceAll('\0', '\uFFFD');
