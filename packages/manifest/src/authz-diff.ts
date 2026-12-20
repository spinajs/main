import { canonicalize } from './hash.js';
import type { Change, ManifestDiff } from './diff.js';
import type { AuthzSection, Manifest, PolicyRef } from './types.js';

export type AccessCell = 'never' | 'conditional' | 'always';
export interface PermissionChangeRow { holder: string; permission: string; before: AccessCell; after: AccessCell; widening: boolean; code?: string; engine?: 'exact' | 'bounded'; bound?: number; counterexample?: string }
/** Why the permission rows are not the whole answer: an IR is missing on one side, the verifier is not installed, or the policies differ where the matrix does not look. */
export type AuthzGap = 'head-ir-missing' | 'base-ir-missing' | 'verifier-missing' | 'outside-matrix';
/** Computed by the caller (`manifest:diff` through `@spinajs/authz-verify`); this package only carries and renders it. */
export interface AuthzPermissionInput { rows: PermissionChangeRow[]; note?: string; gap?: AuthzGap }
export interface DiffOptions { permissions?: AuthzPermissionInput }

export const FAIL_LEVELS = ['breaking', 'widening'] as const;
export type FailLevel = (typeof FAIL_LEVELS)[number];

type Entry = AuthzSection['entryPoints'][number];

const OPEN_DECLARATIONS = new Set(['Public', 'AllowAnonymous']);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const optionText = (o: unknown): string => (typeof o === 'string' ? o : canonicalize(o));

/** An `AccessPolicy` as its permissions ANDed, then its options object; any other ref as `Type(options)`. */
function refText(r: PolicyRef): string {
  const options = r.options ?? [];
  if (r.type !== 'AccessPolicy') return `${r.type}${options.length > 0 ? `(${options.map(optionText).join(',')})` : ''}`;
  const permissions = options.filter((o): o is string => typeof o === 'string').join(' AND ');
  return [permissions, ...options.filter((o) => typeof o !== 'string').map(optionText)].filter((s) => s !== '').join(' ');
}

const accessText = (groups: PolicyRef[][]): string => (groups.length === 0 ? 'none' : groups.map((g) => `(${g.map(refText).join(' AND ')})`).join(' OR '));

/** What the `permissions` section compares for a route: permissions and policies, without open declarations and the options object of an access policy. */
function requirementText(groups: PolicyRef[][]): string {
  const required = groups.map((g) => g.filter((r) => !OPEN_DECLARATIONS.has(r.type)).map((r) => (r.type === 'AccessPolicy' ? { type: r.type, options: (r.options ?? []).filter((o) => typeof o === 'string') } : r)));
  return accessText(required.filter((g) => g.length > 0));
}

/** The route builder drops empty groups before the gate sees them. */
const live = (groups: PolicyRef[][]): PolicyRef[][] => groups.filter((g) => g.length > 0);

/**
 * Whether entry access lets everyone in. Groups are alternatives, as `createPolicyGate` reads them: no group, or one group
 * of open declarations (`Public`, `AllowAnonymous`) alone, opens the entry; an empty group is dropped, as the route builder
 * drops it.
 */
export function isOpenAccess(groups: readonly (readonly PolicyRef[])[]): boolean {
  const required = groups.filter((g) => g.length > 0);
  return required.length === 0 || required.some((g) => g.every((r) => OPEN_DECLARATIONS.has(r.type)));
}

const guarded = (groups: PolicyRef[][]): boolean => !isOpenAccess(groups);
const allowsAnonymous = (groups: PolicyRef[][]): boolean => !guarded(groups) || groups.some((g) => g.some((r) => (r.options ?? []).some((o) => isRecord(o) && o.allowAnonymous === true)));

/** What one option of an access policy requires: a permission, or its options object without `allowAnonymous`, which is not a requirement. */
function requirementOf(option: unknown): string | undefined {
  if (!isRecord(option)) return optionText(option);
  const rest = Object.fromEntries(Object.entries(option).filter(([key]) => key !== 'allowAnonymous'));
  return Object.keys(rest).length > 0 ? canonicalize(rest) : undefined;
}

/** The requirements of one AND group; open declarations require nothing. */
function requirements(group: PolicyRef[]): Set<string> {
  const out = new Set<string>();
  for (const r of group) {
    if (OPEN_DECLARATIONS.has(r.type)) continue;
    if (r.type !== 'AccessPolicy') out.add(refText(r));
    else for (const option of r.options ?? []) out.add(requirementOf(option) ?? '');
  }
  out.delete('');
  return out;
}

/** Whoever passes `after` passed `before`: every group of `after` holds all requirements of some group of `before`. */
function strengthens(before: PolicyRef[][], after: PolicyRef[][]): boolean {
  if (!guarded(before)) return true;
  if (!guarded(after)) return false;
  const old = live(before).map(requirements);
  return live(after).map(requirements).every((g) => old.some((h) => [...h].every((requirement) => g.has(requirement))));
}

function keyed<T>(items: readonly T[], key: (t: T) => string): Map<string, T> {
  return new Map(items.map((t) => [key(t), t]));
}

function entryChange(id: string, before: Entry, after: Entry): Change | undefined {
  const [from, to] = [accessText(before.access), accessText(after.access)];
  if (from === to && before.system === after.system) return undefined;
  const widening = !strengthens(before.access, after.access) || (!allowsAnonymous(before.access) && allowsAnonymous(after.access));
  // The permissions section has the row of a route whose required permissions or policies changed.
  if (before.kind === 'route' && !widening && requirementText(before.access) !== requirementText(after.access)) return undefined;
  const breaking = (!guarded(before.access) && guarded(after.access)) || (allowsAnonymous(before.access) && !allowsAnonymous(after.access));
  const detail = from === to ? `system task ${before.system ?? 'none'} -> ${after.system ?? 'none'}` : `access ${from} -> ${to}`;
  return { section: 'authz', kind: 'changed', id, breaking, ...(widening ? { widening: true } : {}), detail };
}

/** Added and removed routes are rows of the routes section. */
function diffEntries(base: readonly Entry[], head: readonly Entry[]): Change[] {
  const key = (e: Entry): string => `${e.kind} ${e.id}`;
  const [b, h] = [keyed(base, key), keyed(head, key)];
  const out: Change[] = [];
  for (const [id, before] of b) {
    const after = h.get(id);
    const change = after === undefined ? undefined : entryChange(id, before, after);
    if (change !== undefined) out.push(change);
    if (after === undefined && before.kind !== 'route') out.push({ section: 'authz', kind: 'removed', id, breaking: false });
  }
  for (const [id, after] of h) if (!b.has(id) && after.kind !== 'route') out.push({ section: 'authz', kind: 'added', id, breaking: false, detail: `access ${accessText(after.access)}` });
  return out;
}

function diffSet(prefix: string, base: readonly string[], head: readonly string[], removalWidens = false): Change[] {
  const [b, h] = [new Set(base), new Set(head)];
  const removed = [...b].filter((k) => !h.has(k)).map((k): Change => ({ section: 'authz', kind: 'removed', id: `${prefix} ${k}`, breaking: false, ...(removalWidens ? { widening: true } : {}) }));
  return [...removed, ...[...h].filter((k) => !b.has(k)).map((k): Change => ({ section: 'authz', kind: 'added', id: `${prefix} ${k}`, breaking: false }))];
}

const ignoreKey = (i: AuthzSection['ignores'][number]): string => `${i.code} ${i.source.package}/${i.source.file}: ${i.reason}`;

/** What `diffAuthz` compares of one side; a manifest without an `authz` section has none of it. */
const compared = (a: AuthzSection | undefined) => ({ entryPoints: a?.entryPoints ?? [], resources: (a?.resources ?? []).map((r) => r.type), ignores: (a?.ignores ?? []).map(ignoreKey), policyHash: a?.policyHash });
const shortHash = (hash: string | undefined): string => hash?.slice(0, 12) ?? 'none';

/** Entry access, access resources, ignore comments and the policy hash; the permission matrix comes in as data. */
export function diffAuthz(base: Manifest, head: Manifest): Change[] {
  if (base.authz === undefined && head.authz === undefined) return [];
  const [b, h] = [compared(base.authz), compared(head.authz)];
  const out = [
    ...diffEntries(b.entryPoints, h.entryPoints),
    // A model that stops being an access resource stops being filtered.
    ...diffSet('resource', b.resources, h.resources, true),
    ...diffSet('ignore', b.ignores, h.ignores),
  ];
  if (b.policyHash !== h.policyHash) out.push({ section: 'authz', kind: 'changed', id: 'policyHash', breaking: false, detail: `${shortHash(b.policyHash)} -> ${shortHash(h.policyHash)}` });
  return out;
}

const UNVERIFIED: ReadonlySet<AuthzGap> = new Set(['head-ir-missing', 'verifier-missing', 'outside-matrix']);

/** The rows widen access, or a gap leaves a widening possibly unseen. */
export const widens = (input: AuthzPermissionInput | undefined): boolean => input !== undefined && (input.rows.some((r) => r.widening) || (input.gap !== undefined && UNVERIFIED.has(input.gap)));

/** `AZV010 exact`, `AZV090 bounded k=3`; empty for a narrowing. */
export function verdictText(r: PermissionChangeRow): string {
  const engine = r.engine === 'bounded' ? `bounded k=${r.bound ?? '?'}` : r.engine;
  return [r.code, engine].filter((s) => s !== undefined).join(' ');
}

/**
 * `breaking`: a breaking change, or a head that lost the policy IR its base had (no narrowing can be seen any more).
 * `widening`: that, and a widening or anything that leaves one unverified.
 */
export function failsOn(diff: ManifestDiff, level: FailLevel): boolean {
  return diff.breaking || diff.authz?.gap === 'head-ir-missing' || (level === 'widening' && diff.widening === true);
}
