import { PlanTermCompiler } from '@spinajs/authz-orm/plan';
import type { PlanRow, RlsRow } from '@spinajs/authz-orm/plan';
import { rlsRow } from '@spinajs/authz-orm';
import { DI } from '@spinajs/di';
import { QueryContext, Wrapper } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import * as chai from 'chai';
import 'mocha';

import { AUTHZ_ASSIGNMENT_TABLE, RBAC_ASSIGNMENT_PLAN_OP, RbacAssignmentTerm, applyRbacAssignment, applyRbacAssignmentRls, parseRbacPlanArgs, rbacPlanArgs } from '../../src/index.js';
import type { RbacAssignmentPlanArgs } from '../../src/index.js';
import { bootDb, rawQuery } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const expect = chai.expect;

const TASK = 'rls_task';
const ANCESTOR = 'rls_ancestor';
const HOUR = 3_600_000;

type Relations = Partial<Record<string, { column: string; typeColumn?: string }>>;

const args = (over: Partial<RbacAssignmentPlanArgs> = {}): RbacAssignmentPlanArgs => rbacPlanArgs({ subjects: [], roles: [{ role: 'editor' }], global: false, ...over });

function assignment(id: string, subjectKey: string, role: string, scopeType: string, scopeId: string, extra: { tags?: string; expiresAt?: Date } = {}): Record<string, unknown> {
  const [type, rest] = subjectKey.split(':');
  const [subjectId, subjectRole] = rest.split('#');
  return { id, subject_type: type, subject_id: subjectId, subject_role: subjectRole ?? '', subject_key: subjectKey, role, scope_type: scopeType, scope_id: scopeId, tags: extra.tags ?? '', expires_at: extra.expiresAt ?? null, created_at: new Date() };
}

describe('rbac.assignment in a row level security policy: the SQL', () => {
  const policy = async (parents: RlsRow['parents']): Promise<string> => {
    const driver = await DI.child().resolve(PostgresOrmDriver, [{ Name: 'authz-rbac-rls-sql', Driver: 'orm-driver-postgres' }]);
    const row = rlsRow(driver, { type: 'task', table: TASK, idColumn: 'id', relations: () => undefined, ancestorTable: ANCESTOR, parents });
    return driver
      .schema()
      .createPolicy('p', TASK, (p) => new RbacAssignmentTerm().applyRls(args(), p, row))
      .toDB().expression as string;
  };

  it("reads each @Parent column of the row: the parent itself and the parent's ancestors", async () => {
    const column = `CAST("${TASK}"."project_id" AS TEXT)`;
    const sql = await policy([{ type: 'project', column: 'project_id' }]);
    expect(sql).to.contain(`"scope_type" = 'project' AND "authz_s"."scope_id" != '' AND "authz_s"."scope_id" = ${column}`);
    expect(sql).to.contain(`"resource_type" = 'project' AND "authz_a"."resource_id" = ${column}`);
    expect(await policy([])).to.not.contain('project');
  });
});

/** rbac.assignment built for row level security agrees with the list form on the same rows, with the subjects read from the session. */
describe('rbac.assignment in a row level security policy (postgres)', function () {
  this.timeout(60000);

  let db: TestDb;
  const term = new RbacAssignmentTerm();
  const relationsOf = (relations: Relations) => (name: string) => relations[name];

  before(async function () {
    db = await bootDb(this, 'postgres', 'rls-term');
    const d = db.driver;
    await d.schema().createTable(TASK, (table) => {
      table.int('id').primaryKey();
      table.string('owner_id', 64);
    });
    await d.schema().createTable(ANCESTOR, (table) => {
      table.string('resource_type', 64).notNull();
      table.string('resource_id', 64).notNull();
      table.string('ancestor_type', 64).notNull();
      table.string('ancestor_id', 64).notNull();
      table.int('depth').notNull();
    });
    await d
      .insert()
      .into(TASK)
      .values([1, 2, 3, 4, 5, 6].map((id) => ({ id, owner_id: id === 1 ? 'alice' : id === 5 ? 'bob' : null })));
    const up: [string, string, string][] = [
      ['1', 'project', 'p1'],
      ['1', 'org', 'o1'],
      ['2', 'project', 'p2'],
      ['2', 'org', 'o1'],
      ['3', 'project', 'p3'],
      ['5', 'project', 'p1'],
      ['5', 'org', 'o1'],
      ['6', 'project', 'p4'],
    ];
    await d
      .insert()
      .into(ANCESTOR)
      .values(up.map(([id, type, ancestor], i) => ({ resource_type: 'task', resource_id: id, ancestor_type: type, ancestor_id: ancestor, depth: i })));
    const now = Date.now();
    await d
      .insert()
      .into(AUTHZ_ASSIGNMENT_TABLE)
      .values([
        assignment('a1', 'user:alice', 'editor', 'project', 'p1'),
        assignment('a2', 'team:t1#member', 'editor', 'task', '3'),
        assignment('a3', 'user:alice', 'editor', 'task', '4', { expiresAt: new Date(now - HOUR) }),
        assignment('a4', 'user:alice', 'billing', 'project', 'p2', { tags: 'paid' }),
        assignment('a5', 'user:alice', 'blocked', 'org', 'o1'),
        assignment('a7', 'user:alice', 'member', 'project', 'p1'),
        assignment('a8', 'user:carol', 'viewer', '$global', ''),
        assignment('a9', 'user:dave', 'auditor', 'project', ''),
        assignment('a10', 'user:erin', 'billing', 'project', 'p4'),
        assignment('a11', 'user:erin', 'payer', '$global', '', { tags: 'paid' }),
        assignment('a12', 'user:fay', 'auditor', 'task', ''),
        assignment('a13', 'user:gus', 'billing', 'project', 'p1'),
        assignment('a14', 'user:gus', 'member', 'org', 'o1', { tags: 'paid' }),
        assignment('a15', 'user:hal', 'billing', 'project', 'p1'),
        assignment('a16', 'user:hal', 'blocked', '$global', '', { tags: 'paid' }),
        assignment('a17', 'user:ivy', 'billing', 'project', 'p1'),
        assignment('a18', 'user:ivy', 'pm', 'org', 'o1', { tags: 'paid' }),
      ]);
  });

  after(async () => {
    await db?.dispose();
  });

  async function rls(keys: string[], a: RbacAssignmentPlanArgs, relations: Relations = { owner: { column: 'owner_id' } }): Promise<number[]> {
    const row = rlsRow(db.driver, { type: 'task', table: TASK, idColumn: 'id', relations: relationsOf(relations), ancestorTable: ANCESTOR, parents: [] });
    const rows = (await db.driver.transaction(async () => {
      await rawQuery(db.driver, "SELECT set_config('spina.subject_keys', ?, true)", [JSON.stringify(keys)]);
      await rawQuery(db.driver, `SELECT set_config('spina.principal', ?, true)`, [JSON.stringify(keys.filter((k) => !k.includes('#')).map((k) => ({ type: k.split(':')[0], id: k.split(':')[1] })))]);
      return db.driver
        .select()
        .select('id')
        .from(TASK)
        .where(function (this: IWhereBuilder<unknown>) {
          term.applyRls(a, this, row);
        })
        .asRaw<{ id: unknown }[]>();
    })) as { id: unknown }[];
    return rows.map((r) => Number(r.id)).sort((x, y) => x - y);
  }

  async function builder(a: RbacAssignmentPlanArgs, relations: Relations = { owner: { column: 'owner_id' } }): Promise<number[]> {
    const row: PlanRow = { type: 'task', id: Wrapper.Text('id'), relation: relationsOf(relations), ancestorTable: ANCESTOR, now: () => db.driver.clock().now(), from: (table, alias) => db.driver.select<unknown>().from(table, alias), idIn: (where, column, ids) => void where.whereIn(Wrapper.Text(column), [...ids]) };
    const rows = await db.driver
      .select()
      .select('id')
      .from(TASK)
      .where(function (this: IWhereBuilder<unknown>) {
        term.apply(a, this, row);
      })
      .asRaw<{ id: unknown }[]>();
    return rows.map((r) => Number(r.id)).sort((x, y) => x - y);
  }

  it('agrees with the query-builder form, the subjects read from spina.subject_keys', async () => {
    const keys = ['team:t1#member', 'user:alice'];
    for (const a of [args(), args({ roles: [{ role: 'editor', descendantsOnly: true }] }), args({ roles: [{ role: 'editor', scopeTypes: ['task'] }] }), args({ roles: [{ role: 'blocked' }], global: true }), args({ roles: [{ role: 'member', relation: 'owner' }] })]) {
      expect(await rls(keys, a)).to.deep.equal(await builder(rbacPlanArgs({ ...a, subjects: keys })));
    }
    expect(await rls(keys, args())).to.deep.equal([1, 3, 5]);
  });

  it('gives a replacement term that delegates to the exported applyRbacAssignmentRls the policy of the built-in term', async () => {
    // The composing term described in docs/authz-rbac/01-list-filter-term.md.
    class ComposingTerm extends PlanTermCompiler {
      readonly op = RBAC_ASSIGNMENT_PLAN_OP;
      apply(a: unknown, where: IWhereBuilder<unknown>, row: PlanRow): void {
        applyRbacAssignment(parseRbacPlanArgs(a), where, row);
      }
      applyRls(a: unknown, where: IWhereBuilder<unknown>, row: RlsRow): void {
        applyRbacAssignmentRls(parseRbacPlanArgs(a), where, row);
      }
    }
    const composing = new ComposingTerm();
    const row = rlsRow(db.driver, { type: 'task', table: TASK, idColumn: 'id', relations: relationsOf({ owner: { column: 'owner_id' } }), ancestorTable: ANCESTOR, parents: [] });
    const policy = (t: RbacAssignmentTerm | ComposingTerm, a: RbacAssignmentPlanArgs) =>
      db.driver
        .schema()
        .createPolicy('spina_task_read', TASK, (p) => {
          p.for('SELECT').where(function (this: IWhereBuilder<unknown>) {
            t.applyRls(a, this, row);
          });
        })
        .toDB();
    const tagHolders = [{ roles: ['billing', 'member'] }];
    for (const a of [args(), args({ roles: [{ role: 'blocked' }], global: true, deny: true }), args({ roles: [{ role: 'billing', tag: 'paid' }], tagHolders }), args({ roles: [{ role: 'member', relation: 'owner' }] })]) {
      const built = policy(composing, a);
      expect(built.expression).to.contain('CREATE POLICY');
      expect(built).to.deep.equal(policy(term, a));
    }
  });

  it('matches nothing without session keys (fail closed)', async () => {
    expect(await rls([], args({ roles: [{ role: 'viewer' }], global: true }))).to.deep.equal([]);
    expect(await rls(['user:carol'], args({ roles: [{ role: 'viewer' }], global: true }))).to.deep.equal([1, 2, 3, 4, 5, 6]);
  });

  it("reads a type-only scope as checks and lists do: the rows of its own type, never an ancestor's type", async () => {
    const auditor = args({ roles: [{ role: 'auditor' }] });
    // dave holds auditor at { type: 'project' }: no task is a project.
    expect(await rls(['user:dave'], auditor)).to.deep.equal([]);
    expect(await rls(['user:dave'], auditor)).to.deep.equal(await builder(rbacPlanArgs({ ...auditor, subjects: ['user:dave'] })));
    expect(await rls(['user:dave'], args({ roles: [{ role: 'auditor' }], global: true }))).to.deep.equal([]);
    // fay holds it at { type: 'task' }: every task, with or without ancestors.
    expect(await rls(['user:fay'], auditor)).to.deep.equal([1, 2, 3, 4, 5, 6]);
  });

  it('drops a permit assignment whose expires_at is infinity and keeps such a deny in force, as the query-builder form', async () => {
    await db.driver.insert().into(AUTHZ_ASSIGNMENT_TABLE).values([assignment('u1', 'user:frank', 'editor', 'project', 'p1'), assignment('u2', 'user:frank', 'blocked', 'org', 'o1')]);
    await rawQuery(db.driver, `UPDATE ${AUTHZ_ASSIGNMENT_TABLE} SET expires_at = 'infinity' WHERE id IN ('u1', 'u2')`, [], QueryContext.Update);

    expect(await rls(['user:frank'], args())).to.deep.equal([]);
    expect(await rls(['user:frank'], args({ roles: [{ role: 'blocked' }], global: true, deny: true }))).to.deep.equal([1, 2, 5]);
    expect(await rls(['user:frank'], args({ roles: [{ role: 'blocked' }], global: true, deny: true }))).to.deep.equal(await builder(rbacPlanArgs({ ...args({ roles: [{ role: 'blocked' }], global: true, deny: true }), subjects: ['user:frank'] })));
  });

  it("reads a tag from the granting assignment or from a permit role's live assignment on the row's path, and from no other", async () => {
    const tagHolders = [{ roles: ['billing', 'member', 'payer'] }, { roles: ['pm'], scopeTypes: ['project'] }];
    const billing = args({ roles: [{ role: 'billing', tag: 'paid' }], tagHolders });
    expect(await rls(['user:alice'], billing)).to.deep.equal([2]);
    expect(await rls(['user:erin'], billing)).to.deep.equal([6]);
    // gus: billing at p1, the tag on member at o1, which is above tasks 1 and 5
    expect(await rls(['user:gus'], billing)).to.deep.equal([1, 5]);
    // hal: the tag sits on a deny role at $global; ivy: on pm at an org, where pm may not be held
    expect(await rls(['user:hal'], billing)).to.deep.equal([]);
    expect(await rls(['user:ivy'], billing)).to.deep.equal([]);
    const own = args({ roles: [{ role: 'billing', tag: 'paid' }] });
    expect(await rls(['user:alice'], own)).to.deep.equal([2]);
    expect(await rls(['user:erin'], own)).to.deep.equal([]);
  });
});
