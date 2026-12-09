import { canonicalize } from '@spinajs/authz-ir';
import type { OpaqueRef, PolicyIR, Truth } from '@spinajs/authz-ir';
import type { Permission } from '@spinajs/authz';

import { verifyAssertion } from './assertions.js';
import { holderKey } from './graph.js';
import { permissionMatrix } from './matrix.js';
import type { Access, PermissionMatrix } from './matrix.js';
import { reachers } from './monotone.js';
import type { BoundedOptions } from './smt/solve.js';
import { confirm } from './verdict.js';
import type { Counterexample, Verdict } from './verdict.js';
import { bindingViews } from './views.js';
import { outcome } from './witness.js';

export interface PermissionDiffRow {
  /** `holderKey` of the cell (`role:accountant@org`, `invoice#owner`, `anyone:doc#abac_permit_doc_read`), or `opaque` for a part the head policy newly reaches. */
  readonly holder: string;
  readonly permission: Permission;
  readonly before: Access;
  readonly after: Access;
  readonly widening: boolean;
  /**
   * Widenings only. AZV010: a scenario the head policy allows and the base does not. AZV002: no scenario, proven by
   * the exact engine. AZV007: no scenario up to the bound. AZV090: no solver. AZV003: not decided, the scenario found
   * is allowed by the base too, or a new opaque part.
   */
  readonly code?: 'AZV010' | 'AZV002' | 'AZV003' | 'AZV007' | 'AZV090';
  /** The engine that gave the verdict, and its bound when it was the bounded one. */
  readonly engine?: 'exact' | 'bounded';
  readonly bound?: number;
  readonly counterexample?: Counterexample;
  /** What the base policy answers on the scenario the head allows. */
  readonly baseOutcome?: Truth;
  readonly note?: string;
}

export interface PermissionDiff {
  readonly rows: PermissionDiffRow[];
  /** Set when the two policies differ: that no cell does, or that the rows are not the whole change. */
  readonly note?: string;
}

const RANK: Record<Access, number> = { never: 0, conditional: 1, always: 2 };
const OUTSIDE_MATRIX = 'the policies differ, but no holder x permission cell does: the change is outside what the matrix compares';
const NOT_ONLY_CELLS = "the rows are the cells whose rating changed; a change that keeps a cell's rating is not listed";
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** A holder or a permission only the other policy has rates `never` here. */
const cell = (m: PermissionMatrix, holder: string, permission: Permission): Access => (own(m.cells, holder) && own(m.cells[holder], permission) ? m.cells[holder][permission] : 'never');

const opaqueOf = (m: PermissionMatrix, permission: Permission): OpaqueRef[] => (own(m.opaque, permission) ? m.opaque[permission] : []);

/**
 * Holder x permission cells that differ between two policies, sorted by holder then permission. A widening gets a
 * counterexample from `never(holder, permission)` on the head policy when the base policy does not allow it too.
 */
export async function permissionDiff(base: PolicyIR, head: PolicyIR, options: BoundedOptions = {}): Promise<PermissionDiff> {
  const [b, h] = [permissionMatrix(base), permissionMatrix(head)];
  const holders = [...new Set([...Object.keys(b.cells), ...Object.keys(h.cells)])].sort();
  const permissions = [...new Set([...b.permissions, ...h.permissions])].sort();
  const rows: PermissionDiffRow[] = [];
  for (const holder of holders) {
    for (const permission of permissions) {
      const before = cell(b, holder, permission);
      const after = cell(h, holder, permission);
      if (before === after) continue;
      const row = { holder, permission, before, after, widening: RANK[after] > RANK[before] };
      rows.push(row.widening ? await widened(base, head, row, options) : row);
    }
  }
  rows.push(...newlyOpaque(b, h, permissions));
  if (canonicalize(base) === canonicalize(head)) return { rows };
  return { rows, note: rows.length === 0 ? OUTSIDE_MATRIX : NOT_ONLY_CELLS };
}

/** What answers an opaque part may grant anyone, and no cell shows it: a part the head policy newly reaches is a row. */
function newlyOpaque(b: PermissionMatrix, h: PermissionMatrix, permissions: readonly Permission[]): PermissionDiffRow[] {
  const rows: PermissionDiffRow[] = [];
  for (const permission of permissions) {
    const was = opaqueOf(b, permission);
    const added = opaqueOf(h, permission).filter((o) => !was.some((x) => x.kind === o.kind && x.name === o.name));
    if (added.length === 0) continue;
    const before = own(b.everyone, permission) ? b.everyone[permission] : 'never';
    rows.push({ holder: 'opaque', permission, before, after: 'conditional', widening: true, code: 'AZV003', note: `the head policy reaches ${added.map((o) => `${o.kind} '${o.name}'`).join(', ')} here, which the analysis cannot see` });
  }
  return rows;
}

/** The row's holder reaching the permission on the head policy: its own unconditional path, else what `never` finds. */
async function reached(head: PolicyIR, row: PermissionDiffRow, options: BoundedOptions): Promise<Verdict> {
  const direct = bindingViews(head)
    .flatMap((v) => reachers(v, row.permission))
    .find((r) => !r.conditional && holderKey(r.holder) === row.holder);
  if (direct === undefined) return verifyAssertion(head, { kind: 'never', holder: row.holder, permission: row.permission }, options);
  return { result: 'violated', engine: 'exact', counterexample: await confirm(head, direct.witness, { [row.permission]: 'allow' }, direct.paths[0]), opaque: [] };
}

async function widened(base: PolicyIR, head: PolicyIR, row: PermissionDiffRow, options: BoundedOptions): Promise<PermissionDiffRow> {
  const v = await reached(head, row, options);
  const judged = { ...row, engine: v.engine, ...(v.bound === undefined ? {} : { bound: v.bound }) };
  if (v.result === 'violated' && v.counterexample !== undefined) {
    const baseOutcome = (await outcome(base, v.counterexample, [row.permission]))[row.permission];
    if (baseOutcome === 'allow') return { ...judged, code: 'AZV003', baseOutcome, note: 'the scenario found is allowed by the base policy too' };
    return { ...judged, code: 'AZV010', counterexample: v.counterexample, baseOutcome };
  }
  if (v.result === 'holds') return { ...judged, code: v.engine === 'exact' ? 'AZV002' : 'AZV007', note: v.engine === 'exact' ? 'no scenario' : `no scenario up to k=${v.bound ?? '?'}` };
  if (v.code === 'AZV090') return { ...judged, code: 'AZV090', note: 'solver unavailable' };
  return { ...judged, code: 'AZV003', note: v.message ?? 'not decided' };
}
