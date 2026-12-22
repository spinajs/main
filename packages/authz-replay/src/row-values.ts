export const isText = (v: unknown): v is string => typeof v === 'string';

/** null: no expiry; undefined: not an instant. Images hold the trail's ISO text (a driver's Date is written as ISO, sqlite stores ISO text), so a column the image lacks is not "no expiry". */
export function instantOf(v: unknown): number | null | undefined {
  if (v === null) return null;
  const ms = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isNaN(ms) ? undefined : ms;
}
