// A brand check that works across realms, through a built-in method that throws on a receiver without the internal slot.
// Throwing is slow, so a cheap Object.prototype.toString test goes first. Not exported from the package index.

const getTime = Date.prototype.getTime;
const toTag = Object.prototype.toString;

/** The time value of any Date, from any realm and also an invalid one ( `NaN` ); `undefined` for anything else. */
export function dateTimeOf(v: unknown): number | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  if (!(v instanceof Date) && toTag.call(v) !== '[object Date]') return undefined;
  try {
    return getTime.call(v);
  } catch {
    return undefined;
  }
}
