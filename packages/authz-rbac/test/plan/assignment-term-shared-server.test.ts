import { AUTHZ_RESOURCE_ANCESTOR_TABLE, planRow } from '@spinajs/authz-orm';
import type { ResourceEntry } from '@spinajs/authz-orm';
import { ModelBase, QueryContext } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';

import { AUTHZ_ASSIGNMENT_TABLE, RbacAssignmentTerm, rbacPlanArgs } from '../../src/index.js';
import type { RbacAssignmentPlanArgs } from '../../src/index.js';
import { bootDb, rawQuery } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const expect = chai.expect;

const SUITE = 'plan_shared';
const TASK = 'shared_task';

// The entry an @AccessResource('task') model on TASK would have; no model is registered, so the boot checks no table.
const TASK_ENTRY: ResourceEntry = { registered: class SharedTask extends ModelBase {}, type: 'task', parents: [], idColumn: 'id', idColumns: ['id'], changelog: true };

const args = (over: Partial<RbacAssignmentPlanArgs> = {}): RbacAssignmentPlanArgs => rbacPlanArgs({ subjects: ['user:alice'], roles: [{ role: 'editor' }], global: false, ...over });

function assignment(id: string, role: string, scopeType: string, scopeId: string): Record<string, unknown> {
  return { id, subject_type: 'user', subject_id: 'alice', subject_role: '', subject_key: 'user:alice', role, scope_type: scopeType, scope_id: scopeId, tags: '', expires_at: null, created_at: new Date() };
}

// The query runs on the default connection; the authz tables live on the second, another database of the same server.
// The default connection's database holds a stale copy of authz_assignment, which no term may read.
describe('rbac.assignment through planRow on another connection of the authz server (mysql)', function () {
  this.timeout(60000);

  let db: TestDb<'mysql'>;
  const term = new RbacAssignmentTerm();

  before(async function () {
    db = await bootDb(this, 'mysql', SUITE, { second: true, authzOnSecond: true, sharedServer: true });
    const authz = db.second!;
    const authzDatabase = String(authz.Options.Database);
    await db.driver.schema().createTable(TASK, (table) => {
      table.string('id', 64).primaryKey();
    });
    await db.driver.insert().into(TASK).values([{ id: '1' }, { id: '2' }]);
    await authz
      .insert()
      .into(AUTHZ_RESOURCE_ANCESTOR_TABLE)
      .values([
        { resource_type: 'task', resource_id: '1', ancestor_type: 'project', ancestor_id: 'p1', depth: 1 },
        { resource_type: 'task', resource_id: '2', ancestor_type: 'project', ancestor_id: 'p2', depth: 1 },
      ]);
    await authz.insert().into(AUTHZ_ASSIGNMENT_TABLE).values([assignment('a1', 'editor', 'project', 'p1'), assignment('a2', 'blocked', 'project', 'p1')]);
    await rawQuery(db.driver, `CREATE TABLE ${AUTHZ_ASSIGNMENT_TABLE} LIKE \`${authzDatabase}\`.${AUTHZ_ASSIGNMENT_TABLE}`, [], QueryContext.Schema);
    await db.driver.insert().into(AUTHZ_ASSIGNMENT_TABLE).values([assignment('s1', 'editor', 'project', 'p2'), assignment('s2', 'blocked', 'project', 'p2')]);
  });

  after(async () => {
    await db?.dispose();
  });

  async function ids(over: Partial<RbacAssignmentPlanArgs>): Promise<string[]> {
    const row = planRow({ Driver: db.driver }, TASK_ENTRY);
    const rows = await db.driver
      .select()
      .select('id')
      .from(TASK)
      .where(function (this: IWhereBuilder<unknown>) {
        term.apply(args(over), this, row);
      })
      .asRaw<{ id: unknown }[]>();
    return rows.map((r) => String(r.id)).sort();
  }

  it('reads the assignments and the ancestors of the authz database, in the permit and the deny form', async () => {
    expect(await ids({})).to.deep.equal(['1']);
    expect(await ids({ roles: [{ role: 'blocked' }], global: true })).to.deep.equal(['1']);
  });
});
