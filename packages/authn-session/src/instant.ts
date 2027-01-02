import { DateTime } from 'luxon';

export const isReadable = (at: unknown): at is DateTime => DateTime.isDateTime(at) && at.isValid;

// Stores write an invalid DateTime as their "no expiry" (SQL NULL, an absent field), so what they get must be a real
// instant; the epoch has passed and every store reads it back as expired.
export const PASSED = DateTime.fromMillis(0, { zone: 'utc' });
