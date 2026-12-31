import { isObjectLike, quote } from '@spinajs/util';

export const describeError = (e: unknown): string => (e instanceof Error ? e.message : quote(e));

export const constructorName = (v: unknown): string => (isObjectLike(v) && typeof v.constructor === 'function' ? v.constructor.name : String(v));
