import { InvalidOperation } from '@spinajs/exceptions';

import type { Erasure } from './erase.js';
import type { Row } from './rows.js';
import { valueOf } from './rows.js';

// The self-check after each step, run inside the step's transaction and the capture read scope. The writes run as the
// caller, so a filter of the app may have kept a row from them; the check reads past it and fails the step instead.

function unchanged(e: Erasure, model: string, left: readonly Row[], what: string): InvalidOperation {
  const pk = e.rows.pk(model);
  const keys = left.map((r) => e.rows.keyTextOf(model, valueOf(r, pk)));
  return new InvalidOperation(`privacy: the self-check found ${model} rows ${keys.join(', ')} ${what}; a filter of the caller kept them from the write`);
}

/** Drivers return booleans as 0/1 and may return numbers as text. */
export function holds(stored: unknown, erased: string | number | boolean | null): boolean {
  // undefined: the column did not come back, which proves nothing.
  if (erased === null) return stored === null;
  if (typeof erased === 'boolean') return stored === erased || stored === Number(erased);
  return stored === erased || String(stored) === String(erased);
}

export async function checkBlanked(e: Erasure, model: string, keys: readonly unknown[]): Promise<void> {
  const spec = e.registry.personal(e.rows.model(model));
  if (!spec) return;
  const pk = e.rows.pk(model);
  const found = await e.rows.where(model, pk, keys, [pk, ...spec.columns.map((c) => c.column)]);
  const left = found.filter((r) => spec.columns.some((c) => !holds(valueOf(r, c.column), e.registry.erasedValueOf(spec, c, e.rows.keyTextOf(model, valueOf(r, pk))))));
  if (left.length > 0) throw unchanged(e, model, left, 'still hold personal data');
}

export async function checkDeleted(e: Erasure, model: string, keys: readonly unknown[]): Promise<void> {
  const pk = e.rows.pk(model);
  const left = await e.rows.where(model, pk, keys, [pk]);
  if (left.length > 0) throw unchanged(e, model, left, 'are not deleted');
}

export async function checkNullified(e: Erasure, model: string, column: string, keys: readonly unknown[]): Promise<void> {
  const pk = e.rows.pk(model);
  const left = (await e.rows.where(model, pk, keys, [pk, column])).filter((r) => valueOf(r, column) !== null);
  if (left.length > 0) throw unchanged(e, model, left, `still reference deleted rows through ${column}`);
}
