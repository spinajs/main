import { readFileSync } from 'node:fs';

import type { ReplayReport } from '@spinajs/authz';
import type { ReplayDeps } from '@spinajs/authz-ir';

type Json = Readonly<Record<string, unknown>>;
type Read = ReplayReport['reads'][number];

const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const member = (v: unknown, key: string): unknown => (isJson(v) && Object.hasOwn(v, key) ? v[key] : undefined);
const text = (v: unknown): string => (typeof v === 'string' ? v : String(v));

// authz-ir leaves the kind out of a read that no registered part serves (ReplayRead of @spinajs/authz).
const unserved = (r: Read): boolean => r.origin === 'gap' && r.kind === undefined;

const WHERE = 'in the process; a spinajs command loads it from a file of system.dirs.cli';

/** The store subpaths of this package as an application imports them, from its own `exports`. */
export function storeSubpaths(manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))): string[] {
  const exports = member(manifest, 'exports');
  return Object.keys(isJson(exports) ? exports : {})
    .filter((key) => key !== '.' && key !== './package.json')
    .map((key) => `${text(member(manifest, 'name'))}/${key.slice(2)}`);
}

/** What the process lacks to read `source`, or undefined for a source no import serves. */
export function unservedReason(source: unknown, subpaths: readonly string[]): string | undefined {
  const kind = member(source, 'kind');
  if (kind === 'column') return `no part of this process replays the column ${text(member(source, 'model'))}.${text(member(source, 'column'))}: import the module of its @AccessResource model ${WHERE}`;
  let what: string | undefined;
  if (kind === 'tuples') what = `the store ${text(member(source, 'store'))}`;
  if (kind === 'ancestor') what = `the ancestry ${text(member(source, 'via'))}`;
  return what === undefined ? undefined : `no part of this process replays ${what}: import the @spinajs/authz-replay subpath of the package that keeps it (one of ${subpaths.join(', ')}) ${WHERE}`;
}

/** `type` and `relation` of a read label: `doc:1#editor`, or `doc#editor@user:u1` for a reverse read. */
function relationOf(label: string): readonly [string, string] | undefined {
  const [, type, relation] = /^([^:#@]+)#([^@]+)@/.exec(label) ?? /^([^:#@]+):.*#([^#@]+)$/.exec(label) ?? [];
  return type === undefined || relation === undefined ? undefined : [type, relation];
}

/**
 * Names in each gap that no registered part answered what the process lacks: otherwise a store subpath or a model module
 * the process never imported reads like any other gap. The policy is the decision's own, read again only for such a gap.
 */
export async function nameUnserved(report: ReplayReport, loadPolicy: ReplayDeps['loadPolicy'], subpaths: () => readonly string[] = storeSubpaths): Promise<ReplayReport> {
  if (!report.reads.some(unserved)) return report;
  const stored = await loadPolicy(report.decision.policyHash);
  let ir: unknown;
  try {
    ir = stored === undefined ? undefined : JSON.parse(stored);
  } catch {
    return report;
  }
  const names = subpaths();
  const reasons = new Map<string, string>();
  for (const read of report.reads.filter(unserved)) {
    const place = relationOf(read.key);
    const source = place === undefined ? undefined : member(member(member(member(member(ir, 'types'), place[0]), 'relations'), place[1]), 'source');
    const reason = unservedReason(source, names);
    if (reason !== undefined) reasons.set(read.key, reason);
  }
  if (reasons.size === 0) return report;
  return {
    ...report,
    reads: report.reads.map((r) => (unserved(r) ? { ...r, reason: reasons.get(r.key) ?? r.reason } : r)),
    missing: report.missing.map((m) => (m.input === 'relation' && m.key !== undefined ? { ...m, reason: reasons.get(m.key) ?? m.reason } : m)),
  };
}
