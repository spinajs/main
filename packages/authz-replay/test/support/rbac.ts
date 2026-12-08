import '@spinajs/log';
import '@spinajs/orm-sqlite';
import '@spinajs/orm-pglite';
import { DecisionLogTap, FALSE, PermissionRegistryImpl, TRUE } from '@spinajs/authz';
import type { AuthzTx, ChangeKind, DecisionLog, DecisionReadSet, DecisionRecord, PrincipalRef } from '@spinajs/authz';
import { GLOBAL_TYPE, canonicalize, mergeFragments, policyHash } from '@spinajs/authz-ir';
import type { PolicyIR, ReplayDeps, Rewrite } from '@spinajs/authz-ir';
import { AUTHZ_ASSIGNMENT_TABLE, AUTHZ_RULE_TABLE, AssignmentRecord, ROLE_RELATION_PREFIX, RuleRecord, compileGrants, compileRoles, rbacToIR } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';
import { modelDriver } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { HistoryCoverage } from '@spinajs/orm-history';
import sinon from 'sinon';
import type { SinonFakeTimers } from 'sinon';

import { TrailChangeReaders, trailReplay } from '../../src/index.js';
import type { KindLayout, RowSplicers } from '../../src/index.js';
import { AssignmentRowContributor } from '../../src/rbac/index.js';
import { TEST_CONFIG } from './db.js';

export type Dialect = 'sqlite' | 'pglite';

/** PGlite hands a datetime over as a Date, sqlite as text: the instants of the row images differ between them. */
export const DIALECTS: readonly Dialect[] = ['sqlite', 'pglite'];

/** The commit and skew margins of these tests: a write 400 ms before T is outside the window. */
export const WINDOW = 100;

export const LIMITS = { maxChanges: 1000, maxKeys: 1000, maxDepth: 8, maxCalls: 10_000, clockSkewMs: 50, commitLagMs: WINDOW, timeoutMs: 15_000 };

export const ASSIGNMENTS = { kind: 'tuples', store: AUTHZ_ASSIGNMENT_TABLE } as const;

export const REQUIRED = [AUTHZ_ASSIGNMENT_TABLE, AUTHZ_RULE_TABLE];

export const user = (id: string): PrincipalRef => ({ type: 'user', id });

/** The stores' tables must be observed: every write of these tests also proves that the subpath's history takes it. */
export function configOf(dialect: Dialect): Record<string, unknown> {
  const connection = { Driver: dialect === 'sqlite' ? 'orm-driver-sqlite' : 'orm-driver-pglite', Name: 'main', Filename: ':memory:' };
  return {
    ...TEST_CONFIG,
    db: { ...TEST_CONFIG.db, DefaultConnection: 'main', Connections: [connection], Aliases: { authz: 'main', 'authz-audit': 'main' }, WriteCapture: { Required: REQUIRED } },
    replay: { clockSkewMs: LIMITS.clockSkewMs, commitLagMs: LIMITS.commitLagMs },
  };
}

export const inTx = <R>(fn: (tx: AuthzTx) => Promise<R>): Promise<R> => modelDriver(AssignmentRecord).transaction((driver: OrmDriver) => fn({ driver }));

/** Coverage of both tables from now on; the boot pass of orm-history may have recorded it already. */
export const cover = (): Promise<void> => DI.resolve(HistoryCoverage).record([AssignmentRecord, RuleRecord]);

/**
 * Runs `fn` on a frozen Date a whole second ahead of the wall clock, after the coverage recorded at boot. Every instant
 * comes from it, so no expiry depends on how long the writes take.
 */
export async function frozen<R>(fn: (clock: SinonFakeTimers, start: number) => Promise<R>): Promise<R> {
  const start = Math.ceil(Date.now() / 1000) * 1000 + 1000;
  const clock = sinon.useFakeTimers({ now: start, toFake: ['Date'] });
  try {
    return await fn(clock, start);
  } finally {
    clock.restore();
  }
}

/** Role relations of the assignment store; `prefix: ''` gives the names of an IR from before the role prefix. */
export function rolesIR(permissions: Record<string, Rewrite> = {}, caveats: PolicyIR['caveats'] = {}, prefix: string = ROLE_RELATION_PREFIX): PolicyIR {
  return {
    version: 1,
    types: {
      [GLOBAL_TYPE]: { relations: { [`${prefix}admin`]: { allowed: ['user'], source: ASSIGNMENTS } }, permissions: {} },
      project: { relations: { [`${prefix}editor`]: { allowed: ['user', `group#${prefix}member`], source: ASSIGNMENTS } }, permissions },
      group: { relations: { [`${prefix}member`]: { allowed: ['user'], source: ASSIGNMENTS } }, permissions: {} },
    },
    permissions: Object.fromEntries(Object.keys(permissions).map((p) => [`project:${p}`, { type: 'project', relation: p, list: false, source: { origin: 'test' } }])),
    caveats,
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** The RBAC model's IR with a DB rule store, as `RbacModel.toIR` compiles it. */
export function rulesIR(): PolicyIR {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'project:edit' }, { name: 'project:view' }], 'test');
  registry.freeze();
  const graph = compileRoles([{ name: 'editor', extends: [], assignable: true, scopeTypes: ['project'], source: 'test', grants: [{ permission: 'project:edit' }, { permission: 'project:view' }] }]);
  return mergeFragments([rbacToIR(graph, compileGrants(graph, registry), registry, { storedRules: 'DbRuleStore' })]).ir;
}

export interface RecordOptions {
  readonly captureInputs?: boolean;
  readonly attributes?: DecisionReadSet['attributes'];
  readonly env?: Record<string, unknown>;
}

/** The record the decision tap writes for `user:<u>`'s check of `permission` on `project:<id>` under `ir`. */
export async function recordOf(ir: PolicyIR, u: string, permission: string, id: string, allowed: boolean, o: RecordOptions = {}): Promise<DecisionRecord> {
  const out: DecisionRecord[] = [];
  const sink: DecisionLog = { write: (r) => Promise.resolve(void out.push(...r)) };
  const env = o.env ?? {};
  const tap = new DecisionLogTap({ domain: 'default', sink, mode: 'all', allowSampleRate: 1, captureInputs: o.captureInputs ?? false, batch: { size: 1, flushMs: 1000 }, policy: { policyHash: () => policyHash(ir) }, log: { error: () => undefined } });
  const resource = { type: 'project', id };
  const decision = { allowed, permission, resource, principal: user(u), residual: allowed ? TRUE : FALSE, fields: { read: [], write: [] }, roles: {}, domain: 'default' };
  tap.onDecision({ principal: { ...user(u), authenticated: true, source: 'test', attributes: {} }, permission, resource, env }, decision, { env, attributes: o.attributes ?? [], relations: [], modelVersions: {} }, { cached: false, durationMs: 3 });
  await tap.flush();
  return out[0];
}

/** `replayDecision`'s dependencies over row history: the assignment part and the given splicers. */
export function trailDeps(ir: PolicyIR, splicers: readonly RowSplicers[] = []): ReplayDeps {
  const contributor = new AssignmentRowContributor();
  const layouts = new Map<ChangeKind, KindLayout>([[contributor.kind, contributor.layout], ...splicers.map((s): [ChangeKind, KindLayout] => [s.kind, s.layout])]);
  return {
    ...trailReplay(new TrailChangeReaders().reader(), layouts),
    loadPolicy: (h) => Promise.resolve(h === policyHash(ir) ? canonicalize(ir) : undefined),
    contributors: [contributor],
    splicers,
    limits: LIMITS,
  };
}
