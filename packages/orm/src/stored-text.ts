import type { OrmDriver } from './driver.js';

// No principalKey() or resourceKey() of authz starts with it: they write the `%` of a type as `%25`.
const MARK = '%nul:';

const keepsNul = (driver: OrmDriver): boolean => driver.storesText('\0');

/**
 * What a text column holds for `text`: the text itself, or where the database has no NUL in text, a marked copy with
 * `%00` in its place. A text that starts with the mark is escaped too, so no two texts share a stored form.
 */
export function storedText(driver: OrmDriver, text: string): string {
  if (keepsNul(driver) || !(text.includes('\0') || text.startsWith(MARK))) return text;
  return MARK + text.replace(/%/g, '%25').replaceAll('\0', '%00');
}

/** The inverse of `storedText`; of a copy its column cut, what is left of the text. */
export function originalText(driver: OrmDriver, stored: string): string {
  if (!stored.startsWith(MARK) || keepsNul(driver)) return stored;
  return stored.slice(MARK.length).replace(/%(?:00|25)/g, (e) => (e === '%00' ? '\0' : '%'));
}
