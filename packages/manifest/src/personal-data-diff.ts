import type { Manifest, PersonalDataEntry } from './types.js';

export interface PersonalDataChange { kind: 'added' | 'removed' | 'changed'; id: string; breaking: false; widening?: true; detail: string }

type Facet = readonly [name: string, of: (entry: PersonalDataEntry) => string | undefined, absent?: string];

const FACETS: readonly Facet[] = [
  ['subjectType', (e) => e.subjectType],
  ['category', (e) => e.category],
  ['erase', (e) => e.erase, 'blank'],
  ['erasedValue', (e) => e.erasedValue],
  ['retention', (e) => e.retention],
  ['retentionFrom', (e) => e.retentionFrom],
  ['purpose', (e) => e.purpose],
];

const shown = ([, of, absent]: Facet, entry: PersonalDataEntry): string => of(entry) ?? absent ?? 'none';

const keyOf = (e: PersonalDataEntry): string => (e.subject === true ? `subject ${e.model}` : e.column === undefined ? `model ${e.model}` : `column ${e.model}.${e.column}`);

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const YEARS = /^\s*(\d+)\s*y\s*$/i;
const DURATION = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)\s*$/i;

/** The grammar `@spinajs/privacy` reads a retention with (`parseDuration` of `@spinajs/durable` plus whole years of 365 days); manifest depends on neither. */
function retentionMs(value: string): number | undefined {
  const years = YEARS.exec(value);
  if (years) return Number(years[1]) * 365 * UNIT_MS.d;
  const m = DURATION.exec(value);
  return m ? Math.round(parseFloat(m[1]) * UNIT_MS[m[2].toLowerCase()]) : undefined;
}

function retentionLoosened(before: string | undefined, after: string | undefined): boolean {
  if (before === after) return false;
  if (before === undefined) return false;
  if (after === undefined) return true;
  const [b, a] = [retentionMs(before), retentionMs(after)];
  return b === undefined || a === undefined || a > b;
}

/** Export, erasure or retention may now reach less of the person's data than before, or the diff cannot tell. */
const loosened = (before: PersonalDataEntry, after: PersonalDataEntry): boolean =>
  (before.erase === 'delete' && after.erase !== 'delete') ||
  retentionLoosened(before.retention, after.retention) ||
  before.retentionFrom !== after.retentionFrom ||
  (after.category === 'credential' && before.category !== 'credential');

/** An added `@PersonalData.Model` with `retentionFrom` moves the start of each existing column retention that names none. */
const movesInheritedStart = (entry: PersonalDataEntry, before: Map<string, PersonalDataEntry>, head: Manifest): boolean =>
  entry.subject !== true &&
  entry.column === undefined &&
  entry.retentionFrom !== undefined &&
  (head.personalData ?? []).some((c) => c.model === entry.model && c.column !== undefined && c.retention !== undefined && c.retentionFrom === undefined && before.get(keyOf(c))?.retention !== undefined);

function described(entry: PersonalDataEntry): string {
  const stated = FACETS.flatMap(([name, of]) => {
    const value = of(entry);
    return value === undefined ? [] : [`${name} ${value}`];
  });
  return stated.length > 0 ? ` (${stated.join(', ')})` : '';
}

/** The personal-data rows of a manifest diff. A loosened or removed declaration widens; none breaks a client. */
export function personalDataChanges(base: Manifest, head: Manifest): PersonalDataChange[] {
  const before = new Map((base.personalData ?? []).map((e) => [keyOf(e), e]));
  const after = new Map((head.personalData ?? []).map((e) => [keyOf(e), e]));
  const out: PersonalDataChange[] = [];
  for (const [id, entry] of before) {
    if (!after.has(id)) out.push({ kind: 'removed', id, breaking: false, widening: true, detail: entry.subject === true ? 'no longer a data subject' : 'no longer personal data: export, erasure and retention skip it' });
  }
  for (const [id, entry] of after) {
    const old = before.get(id);
    if (old === undefined) {
      out.push({ kind: 'added', id, breaking: false, ...(movesInheritedStart(entry, before, head) ? { widening: true as const } : {}), detail: `${entry.subject === true ? 'now a data subject' : 'now personal data'}${described(entry)}` });
      continue;
    }
    const moved = FACETS.filter((f) => shown(f, old) !== shown(f, entry)).map((f) => `${f[0]} changed from ${shown(f, old)} to ${shown(f, entry)}`);
    if (moved.length > 0) out.push({ kind: 'changed', id, breaking: false, ...(loosened(old, entry) ? { widening: true as const } : {}), detail: moved.join('; ') });
  }
  return out;
}
