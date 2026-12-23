import * as fc from 'fast-check';

import { AuthorizationModel, DecisionLog, PolicyHashSource, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { AuthzTx, DecisionRecord, Permission, PrincipalRef, ReplayReport, ResourceRef } from '@spinajs/authz';
import { DbPolicyStore } from '@spinajs/authz-abac';
import { DbAssignmentStore, DbRuleStore } from '@spinajs/authz-rbac';
import { AuthzRebacBinaryIds_2026_11_26_00_01_00, AuthzRebacCaveats_2026_11_06_00_00_00, AuthzRebacSubjectIndex_2026_11_26_00_00_00, AuthzRebac_2026_10_21_00_00_00, DbTupleStore, RebacModel } from '@spinajs/authz-rebac';
import type { NamespaceConfig, Tuple } from '@spinajs/authz-rebac';
import { AUDIT_CONNECTION, AuthzDecisionLogFacts_2026_11_06_00_00_00, AuthzDecisionLog_2026_11_04_00_00_00, DbDecisionLog } from '@spinajs/authz-orm/audit';
import { IRPolicyHashSource } from '@spinajs/authz-orm/changelog';
import { arb, fixtureDsl, testHost, userPrincipal } from '@spinajs/authz-testing';
import type { HarnessSession, HostSetup, OrmModelSpec, ReplayAgreementFixture, ReplayAgreementRun, SetupContext, World } from '@spinajs/authz-testing';
import { pruneAudit } from '@spinajs/audit-orm';
import { DI } from '@spinajs/di';
import { InsertQueryBuilder, createQuery } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { HistoryCoverage, OrmHistoryCoverage_2026_11_25_00_00_00 } from '@spinajs/orm-history';
import { REPLAY_DEFAULTS } from '@spinajs/replay';
import type { ChangeReader } from '@spinajs/replay';
import { HistoryChangeReader } from '@spinajs/replay-orm';

import { AUTHZ_STATE_TRAIL, AuthzChangeReaders, AuthzStateTrail_2026_11_25_01_00_00 } from '../../src/index.js';
import '../../src/rebac/index.js';
import '../../src/rbac/index.js';
import '../../src/abac/index.js';
import { ResourceStreams } from '../../src/resources/streams.js';
import { e2eHarness } from '../../../authz-testing/test/e2e/support/stack.js';
import type { E2eHarness } from '../../../authz-testing/test/e2e/support/stack.js';
import type { Dialect } from '../../../authz-testing/test/e2e/support/db.js';

const { combine, role } = fixtureDsl;

export const WINDOW = { clockSkewMs: 10, commitLagMs: 40 };
export type WindowConfig = typeof WINDOW;
// A pause longer than the backward side keeps every write outside the window whatever the load.
export const PAUSE_MS = 3 * (WINDOW.clockSkewMs + WINDOW.commitLagMs);
export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const ROOT: PrincipalRef = { type: 'user', id: 'root' };
/** The full-mode tables of the store subpaths (architecture plan section 23): a write that no observer takes fails. */
export const REQUIRED_TABLES = ['authz_rebac_tuple', 'authz_assignment', 'authz_rule', 'authz_policy', 'authz_scope_attribute'];

// The e2e host reads no package config: the trail entry of src/config/authz-replay.ts, repeated.
export const TRAIL = { table: 'authz_state_history', connection: 'authz', retentionDays: 400 };
const CASE: SetupContext = { id: 'B06', part: 'replay', case: 'replay-trail', title: 'replay over the authz-state trail', facets: ['engine', 'host', 'rbac', 'rules', 'abac', 'orm'] };

const USERS = ['u0', 'u1', 'u2', 'u3'];
const PROJECTS = ['p0', 'p1', 'p2'];
const TASKS = ['t0', 't1', 't2', 't3'];
const SCOPES: readonly ResourceRef[] = [...PROJECTS.map((id) => ({ type: 'project', id })), ...TASKS.map((id) => ({ type: 'task', id }))];
const SCOPE_TYPES = ['project', 'task'];
// The expressible RBAC fragment: plain grants and a deny role, no implies, `on`, ladders or rules. Until v4-z-26 the IR
// carries a deny role down the scope chain only when `$global` is among its scope types: drop `'$global'` from `blocked`
// once v4-z-26 is in the base, and P4 then guards that fix.
const ROLES = [
  role('viewer', ['task:read', 'project:read'], { scopeTypes: SCOPE_TYPES }),
  role('editor', ['task:read', 'task:update', 'project:read'], { scopeTypes: SCOPE_TYPES }),
  role('blocked', ['task:update'], { deny: true, scopeTypes: ['$global', ...SCOPE_TYPES] }),
];
const GRAPH = { folderDepth: 2, groupDepth: 1, width: 2, users: USERS };
const CHECKS: readonly (readonly [Permission, string])[] = [
  ['task:read', 'task'],
  ['task:update', 'task'],
  ['project:read', 'project'],
  ['doc:read', 'doc'],
  ['doc:edit', 'doc'],
  ['folder:read', 'folder'],
];

/** The kit's tuple-graph schema as RebacModel namespaces. */
const NAMESPACES: NamespaceConfig = Object.fromEntries(
  Object.entries(arb.TUPLE_GRAPH_SCHEMA).map(([type, ns]) => [
    type,
    {
      relations: Object.fromEntries(Object.entries(ns.relations ?? {}).map(([r, subjects]) => [r, subjects.split('|').map((s) => s.trim())])),
      permissions: Object.fromEntries(Object.entries(ns.permissions ?? {}).map(([p, expr]) => [p, { union: expr.split('|').map((t) => t.trim()) }])),
    },
  ]),
);

const project = fc.constantFrom(...PROJECTS);
const grant = fc.record({ user: fc.constantFrom(...USERS), role: fc.constantFrom(...ROLES.map((r) => r.name)), scope: fc.constantFrom(...SCOPES) });
/** Lane L's P4 scenario (authz-testing replay-agreement.test.ts), unchanged. */
const scenarios = fc.record({
  tuples: fc.tuple(arb.tupleGraph(GRAPH), arb.tupleGraph(GRAPH)),
  parents: fc.array(project, { minLength: TASKS.length, maxLength: TASKS.length }),
  moves: fc.array(fc.record({ task: fc.constantFrom(...TASKS), to: project }), { maxLength: 3 }),
  grants: fc.array(fc.record({ grant, revokedLater: fc.boolean() }), { maxLength: 4 }),
  laterGrants: fc.array(grant, { maxLength: 2 }),
  checks: fc.array(fc.record({ user: fc.constantFrom(...USERS), check: fc.constantFrom(...CHECKS), object: fc.nat(99) }), { minLength: 1, maxLength: 6 }),
});
type Scenario = typeof scenarios extends fc.Arbitrary<infer S> ? S : never;
export type Grant = Scenario['laterGrants'][number];
const grantKey = (g: Grant): string => `${g.user}|${g.role}|${g.scope.type}:${g.scope.id ?? ''}`;

const tupleKey = (t: Tuple): string => `${t.object.type}:${t.object.id}#${t.relation}@${JSON.stringify(t.subject)}`;
const minus = (a: readonly Tuple[], b: readonly Tuple[]): Tuple[] => {
  const keys = new Set(b.map(tupleKey));
  return [...new Map(a.filter((t) => !keys.has(tupleKey(t))).map((t) => [tupleKey(t), t])).values()];
};

/** P4's world for `parents` (a project per task); with `abac`, an ABAC model over a DbPolicyStore joins the combination. */
export function worldOf(parents: readonly (string | undefined)[], abac: boolean): World {
  const models: OrmModelSpec[] = [
    { name: 'Project', type: 'project', columns: [], rows: PROJECTS.map((id) => ({ id })) },
    { name: 'Task', type: 'task', parents: [{ column: 'project_id', type: 'project' }], columns: ['project_id'], rows: TASKS.map((id, i) => ({ id, project_id: parents.at(i) })) },
  ];
  return {
    now: new Date(),
    permissions: [...new Set(CHECKS.map(([p]) => p))],
    principals: Object.fromEntries(USERS.map((u) => [u, userPrincipal(u)])),
    combine: abac ? combine('deny-overrides', 'rbac', 'rebac', 'abac') : combine('deny-overrides', 'rbac', 'rebac'),
    rbac: { roles: ROLES, assignments: [] },
    ...(abac ? { abac: { policies: [] } } : {}),
    lane: { orm: { models } },
  };
}

/** DbDecisionLog that keeps what the tap handed it. */
class KeptDecisionLog extends DecisionLog {
  readonly records: DecisionRecord[] = [];
  readonly errors: unknown[] = [];
  private readonly db = new DbDecisionLog({ error: (e: unknown) => void this.errors.push(e) });

  async write(records: DecisionRecord[]): Promise<void> {
    this.records.push(...records);
    await this.db.write(records);
  }
}

/** What a second history (lane L's changelog, in the dual run) does beside the trail's. */
export interface StackHooks {
  /** After the stack emptied the tuples and the trail for a case. */
  clean?(stack: TrailStack): Promise<void>;
  window?(window: WindowConfig): void;
  prune?(now: Date): Promise<void>;
  dispose?(): void;
}

/**
 * authz-testing's e2e stack with the authz-state trail: every store subpath imported, the trail and coverage tables
 * migrated on the authz connection, the coverage recorded, the full-mode tables required.
 */
export class TrailStack implements ReplayAgreementFixture<Scenario> {
  readonly scenarios = scenarios;
  readonly harness: E2eHarness;
  readonly tuples = new DbTupleStore();
  readonly policies = new DbPolicyStore();
  assignments!: DbAssignmentStore;
  rules!: DbRuleStore;
  /** Replays that allowed, and history reads per kind: a property that saw none of one proves little about it. */
  seen = { allow: 0, assignment: 0, tuple: 0, column: 0 };
  private log = new KeptDecisionLog();
  private captureInputs = false;
  private started = false;

  constructor(
    readonly kind: Dialect,
    readonly replay: (decisionId: string) => Promise<ReplayReport | undefined>,
    private readonly hooks: StackHooks = {},
  ) {
    this.harness = e2eHarness(kind, { register: (host) => this.register(host) });
  }

  get driver(): OrmDriver {
    return this.harness.db().driver(this.kind);
  }

  async before(): Promise<void> {
    await this.harness.beforeAll?.();
    this.started = true;
    const db = this.harness.db();
    const config = testHost.config();
    // Before the migrations: the trail's migration reads its table from this entry.
    config.set(['audit', 'trails', AUTHZ_STATE_TRAIL], TRAIL);
    config.set(['replay'], { ...REPLAY_DEFAULTS, domains: { authz: WINDOW } });
    config.set(['db', 'WriteCapture', 'Required'], REQUIRED_TABLES);
    this.hooks.window?.(WINDOW);
    db.orm.Connections.set(AUDIT_CONNECTION, this.driver);
    // The tuple table as an application has it: the trail's image of a row without the caveat columns decodes as no tuple.
    const rebac = [new AuthzRebac_2026_10_21_00_00_00(), new AuthzRebacCaveats_2026_11_06_00_00_00(), new AuthzRebacSubjectIndex_2026_11_26_00_00_00(), new AuthzRebacBinaryIds_2026_11_26_00_01_00()];
    for (const m of [new AuthzDecisionLog_2026_11_04_00_00_00(), new AuthzDecisionLogFacts_2026_11_06_00_00_00(), ...rebac, new AuthzStateTrail_2026_11_25_01_00_00(), new OrmHistoryCoverage_2026_11_25_00_00_00()]) await m.up(this.driver);
    // migrate-up puts history_coverage on the default connection as well.
    if (this.kind !== 'sqlite') await new OrmHistoryCoverage_2026_11_25_00_00_00().up(db.driver('sqlite'));
    await db.orm.reloadTableInfo();
    await DI.resolve(HistoryCoverage).record();
    this.assignments = await DI.resolve(DbAssignmentStore);
    this.rules = await DI.resolve(DbRuleStore);
  }

  async after(): Promise<void> {
    if (!this.started) return;
    const config = testHost.config();
    for (const key of [['audit', 'trails', AUTHZ_STATE_TRAIL], ['replay'], ['db', 'WriteCapture', 'Required']]) config.unset(key);
    this.hooks.dispose?.();
    this.harness.db().orm.Connections.delete(AUDIT_CONNECTION);
    await this.harness.afterAll?.();
  }

  private async register(host: HostSetup): Promise<void> {
    const rebac = new RebacModel({ store: this.tuples, namespaces: NAMESPACES, permissions: arb.TUPLE_GRAPH_PERMISSIONS });
    host.container.register(testHost.named(rebac.name, testHost.instance(rebac))).as(AuthorizationModel);
    const models = ['authz', 'domains', host.domain, 'models'];
    host.setConfig(models, [...(testHost.config().get<string[] | undefined>(models) ?? []), rebac.name]);
    host.container.register(testHost.instance(this.log)).as(DecisionLog);
    host.setConfig(['authz', 'decisionLog'], { mode: 'all', captureInputs: this.captureInputs, batch: { size: 1, flushMs: 1000 } });
    host.setConfig(['authz', 'rbac', 'stores', 'rules'], ['DbRuleStore']);
  }

  /** A case of its own: the world booted, the tuples and the trail emptied, the case's new tables covered from now on. */
  async session(w: World, captureInputs = false): Promise<HarnessSession> {
    this.captureInputs = captureInputs;
    this.log = new KeptDecisionLog();
    // The resource streams keep every model they planned, and each session drops its models' tables and defines new
    // ones: the coverage of a type would span every earlier table, none of them in an earlier stack's database.
    DI.uncache(ResourceStreams);
    const session = await this.harness.setup(w, CASE);
    // Raw deletes run past the capture, like the stack's own: the trail goes with them, so no event outlives its row.
    for (const table of ['authz_rebac_tuple', TRAIL.table]) await this.harness.db().raw(`DELETE FROM ${table}`, [], this.kind);
    await this.hooks.clean?.(this);
    await DI.resolve(HistoryCoverage).record();
    return session;
  }

  inTx<R>(fn: (tx: AuthzTx) => Promise<R>): Promise<R> {
    return this.driver.transaction((driver: OrmDriver) => fn({ driver }));
  }

  assign(g: Grant): Promise<{ id: string }> {
    const store = this.assignments;
    return this.inTx((tx) => store.assign({ subject: { type: 'user', id: g.user }, role: g.role, scope: g.scope }, ROOT, tx));
  }

  /** One check of `user` in the session, logged; the session is disposed. */
  async decided(session: HarnessSession, user: string, permission: Permission, resource: ResourceRef): Promise<DecisionRecord> {
    await this.policyRecorded(session);
    await pause(PAUSE_MS);
    if (session.authz === undefined) throw new Error('trail stack: the session has no authz service');
    const started = Date.now();
    await session.authz.check({ principal: userPrincipal(user), permission, resource });
    const record = (await this.logged(() => session.dispose(), started)).at(0);
    if (record === undefined) throw new Error('trail stack: the decision was not logged');
    return record;
  }

  /** The table of each resource model of the running case, and its resource type. */
  tableTypes(): ReadonlyMap<string, string> {
    const db = this.harness.db();
    return new Map((['Project', 'Task'] as const).map((model) => [db.table(this.harness.model(model)), model.toLowerCase()] as const));
  }

  window(w: WindowConfig): void {
    testHost.config().set(['replay', 'domains', 'authz'], w);
    this.hooks.window?.(w);
  }

  async prune(now: Date): Promise<void> {
    await pruneAudit({ now, trail: AUTHZ_STATE_TRAIL });
    await this.hooks.prune?.(now);
  }

  /**
   * An insert whose rows the write capture cannot know, so each history marks the entity lost. A builder insert that
   * supplies its keys is keyed on every dialect; an ignore that may conflict on a key over several columns is not.
   */
  async insertUnreported(model: string, rows: readonly Readonly<Record<string, unknown>>[]): Promise<void> {
    const m = this.harness.model(model);
    const table = this.harness.db().table(m);
    const columns = Object.keys(rows.at(0) ?? {}).map((c) => `"${c}"`);
    await this.harness.db().raw(`CREATE UNIQUE INDEX "${table}_unreported" ON "${table}" (${columns.join(', ')})`, [], this.kind);
    const builder = createQuery(m, InsertQueryBuilder).query.values([...rows]).orIgnore();
    await runWithPrincipal(SYSTEM, async () => void (await builder));
  }

  async open(s: Scenario, options: { readonly captureInputs: boolean }): Promise<ReplayAgreementRun> {
    const session = await this.session(worldOf(s.parents, false), options.captureInputs);
    let open = true;
    const dispose = async (): Promise<void> => {
      if (open) await session.dispose();
      open = false;
    };
    try {
      const [before, after] = s.tuples;
      await this.tuples.write(minus(before.tuples, []), [], ROOT);
      // Granting what a subject holds already answers the held assignment.
      const revokedLater = new Set<string>();
      const held = new Map<string, string>();
      for (const g of s.grants) {
        const { id } = await this.assign(g.grant);
        held.set(grantKey(g.grant), id);
        if (g.revokedLater) revokedLater.add(id);
      }
      await this.policyRecorded(session);
      await pause(PAUSE_MS);
      const ids = (rows: readonly { id: string }[]): string[] => [...new Set(rows.map((r) => r.id))];
      const objects = new Map<string, readonly string[]>([
        ['task', TASKS],
        ['project', PROJECTS],
        ['doc', ids([...before.rows.doc, ...after.rows.doc])],
        ['folder', ids([...before.rows.folder, ...after.rows.folder])],
      ]);
      const { authz, lane } = session;
      if (authz === undefined || lane?.orm === undefined) throw new Error('trail stack: the e2e session has no authz or orm lane');
      const orm = lane.orm;

      return {
        decide: async () => {
          const started = Date.now();
          for (const c of s.checks) {
            const [permission, type] = c.check;
            const of = objects.get(type) ?? [];
            await authz.check({ principal: userPrincipal(c.user), permission, resource: { type, id: of.at(c.object % of.length) } });
          }
          // The domain's dispose flushes its decision log.
          return this.logged(dispose, started);
        },
        write: async () => {
          await pause(PAUSE_MS);
          for (const { task, to } of s.moves) await runWithPrincipal(SYSTEM, () => orm.run({ op: 'update', model: 'Task', values: { project_id: to }, where: { id: task } }));
          for (const id of revokedLater) await this.inTx((tx) => this.assignments.revoke(id, ROOT, tx));
          // A grant the subject still holds changes no column: lane L logs a put for it and row history nothing, so
          // the two stacks would name the read's origin differently by construction. Such a grant is left out.
          for (const g of s.laterGrants) {
            const id = held.get(grantKey(g));
            if (id === undefined || revokedLater.has(id)) held.set(grantKey(g), (await this.assign(g)).id);
          }
          await this.tuples.write(minus(after.tuples, before.tuples), minus(before.tuples, after.tuples), ROOT);
        },
        replay: async (id: string) => {
          const report = await this.replay(id);
          if (report?.outcome.replayed === 'allow') this.seen.allow++;
          for (const r of report?.reads ?? []) if (r.origin === 'history' && (r.kind === 'assignment' || r.kind === 'tuple' || r.kind === 'column')) this.seen[r.kind]++;
          return report;
        },
        dispose,
      };
    } catch (e) {
      await dispose();
      throw e;
    }
  }

  private async policyRecorded(session: HarnessSession): Promise<void> {
    const hashes = await DI.resolve(PolicyHashSource);
    if (session.domain === undefined) throw new Error('trail stack: the e2e session names no domain');
    if (hashes instanceof IRPolicyHashSource) await hashes.current(session.domain)?.recorded;
  }

  /** The records of the disposed session. Trail events take new Date(), so the decisions' clock must be the wall clock. */
  private async logged(dispose: () => Promise<void>, started: number): Promise<readonly DecisionRecord[]> {
    await dispose();
    if (this.log.errors.length > 0) throw new Error(`the decision log failed: ${String(this.log.errors[0])}`);
    const ended = Date.now();
    for (const r of this.log.records) {
      const at = Date.parse(r.loggedAt ?? r.at);
      if (at < started || at > ended) throw new Error(`decision ${r.id} was logged at ${r.loggedAt ?? r.at}, outside the wall-clock span of its checks: the domain clock is not Date`);
    }
    return [...this.log.records];
  }
}

/** One write the next replay makes between its scan and its first head read (P7). */
const trailRace: { write: (() => Promise<void>) | undefined } = { write: undefined };

class RacingReader implements ChangeReader {
  constructor(private readonly inner: ChangeReader) {}

  afterInstant(...args: Parameters<ChangeReader['afterInstant']>): ReturnType<ChangeReader['afterInstant']> {
    return this.inner.afterInstant(...args);
  }

  async latest(...args: Parameters<ChangeReader['latest']>): Promise<Awaited<ReturnType<ChangeReader['latest']>>> {
    const write = trailRace.write;
    trailRace.write = undefined;
    if (write !== undefined) await write();
    return this.inner.latest(...args);
  }

  coveredSince(...args: Parameters<ChangeReader['coveredSince']>): ReturnType<ChangeReader['coveredSince']> {
    return this.inner.coveredSince(...args);
  }
}

class RacingReaders extends AuthzChangeReaders {
  reader(): ChangeReader {
    return new RacingReader(new HistoryChangeReader());
  }
}

/** Replays `id` through the stack; with `race`, the trail's reader makes that write inside the replay. */
export async function replayRacing(stack: TrailStack, id: string, race?: () => Promise<void>): Promise<ReplayReport | undefined> {
  if (race === undefined) return stack.replay(id);
  trailRace.write = race;
  DI.register(RacingReaders).as(AuthzChangeReaders);
  DI.RootContainer.uncache(AuthzChangeReaders);
  try {
    return await stack.replay(id);
  } finally {
    trailRace.write = undefined;
    DI.RootContainer.Registry.unregister(RacingReaders);
    DI.RootContainer.uncache(AuthzChangeReaders);
  }
}
