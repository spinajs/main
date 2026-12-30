import { InvalidArgument } from '@spinajs/exceptions';
import { parseDuration } from '@spinajs/util';

/** The largest time value of a `Date`; the current time plus it is still a safe integer. */
const MAX_DURATION_MS = 8.64e15;

/** A duration in whole milliseconds, a fraction rounded up: the BIGINT columns take no other. */
export function wholeDuration(value: number | string, field: string): number {
  const ms = Math.ceil(parseDuration(value, field));
  if (ms > MAX_DURATION_MS) throw new InvalidArgument(`${field} is too long, at most ${MAX_DURATION_MS} ms`, field);
  return ms;
}
