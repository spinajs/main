import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { DecisionAudit, runWithPrincipal } from '@spinajs/authz';
import type { AccessPlan, Principal } from '@spinajs/authz';
import { RecordingAudit, testHost } from '@spinajs/authz-testing';
import { DataException, InvalidCursor, SelectQueryBuilder } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource, PlanTermCompiler } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { FlagTerm } from '../support/flag-term.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const green: AccessPlan = { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'green' } }], deny: [] };

const select = (model: typeof ModelBase): SelectQueryBuilder<ModelBase[]> => {
  const query = model.query();
  if (!(query instanceof SelectQueryBuilder)) throw new Error('not a select builder');
  return query;
};

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

describe('the keyset probe of a marked page', function () {
  this.timeout(60000);
  let db: TestDb;
  let Task: typeof ModelBase;
  const undo: (() => void)[] = [];

  before(async () => {
    db = await TestDb.open({ postgres: false });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm), testHost.registerInRoot(DecisionAudit, testHost.instance(new RecordingAudit())));
    const service = await (await testHost.domains()).service('root');
    sinon.stub(service, 'accessPlan').resolves(green);
    await createAncestorTable(db, 'sqlite');
    Task = await db.define({
      name: 'Task',
      columns: { flag: 'TEXT' },
      rows: [
        { id: 't1', flag: 'green' },
        { id: 't2', flag: 'red' },
        { id: 't3', flag: 'green' },
      ],
      decorate: (c) => AccessResource('task')(c),
    });
  });

  afterEach(async () => {
    sinon.restore();
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  const as = <T>(fn: () => PromiseLike<T>) => runWithPrincipal(alice, async () => fn());

  it('carries the page query Context.authz and reads only the rows the plan lets it read', async () => {
    const { next } = await as(() =>
      select(Task)
        .accessible('task:read')
        .paginate({ orderBy: [['id', 'asc']], limit: 1 }),
    );
    if (next === null) throw new Error('the first page has a next cursor');
    const execute = sinon.stub(db.driver('sqlite'), 'execute').callThrough();
    execute.onFirstCall().rejects(new DataException('conversion failed'));

    const err = await rejectionOf(
      as(() =>
        select(Task)
          .accessible('task:read')
          .paginate({ orderBy: [['id', 'asc']], limit: 1, after: next }),
      ),
    );

    expect(err).to.be.instanceOf(DataException);
    expect(execute.callCount).to.equal(2);
    const probe = execute.secondCall.args[0];
    if (!(probe instanceof SelectQueryBuilder)) throw new Error('the probe is not a select builder');
    expect(probe.Context.authz).to.deep.equal({ accessible: 'task:read' });
    const compiled = probe.toDB();
    expect(compiled.bindings).to.include('green');
  });

  it("carries the list middleware the page's mark attached: it passes the guard, reads with the plan, and a refused cursor is InvalidCursor", async () => {
    const { next } = await as(() =>
      select(Task)
        .accessible('task:read')
        .paginate({ orderBy: [['id', 'asc']], limit: 1 }),
    );
    if (next === null) throw new Error('the first page has a next cursor');
    const driver = db.driver('sqlite');
    const read = driver.execute.bind(driver);
    let probed: unknown;
    const execute = sinon.stub(driver, 'execute');
    execute.onFirstCall().rejects(new DataException('conversion failed'));
    execute.onSecondCall().callsFake(async (probe) => {
      probed = await read(probe);
      throw new DataException('conversion failed');
    });

    const err = await rejectionOf(
      as(() =>
        select(Task)
          .accessible('task:read')
          .paginate({ orderBy: [['id', 'asc']], limit: 1, after: next }),
      ),
    );

    expect(err).to.be.instanceOf(InvalidCursor);
    expect(execute.callCount).to.equal(2);
    // t2, the red task after the cursor, is the row an unfiltered probe would have read
    expect((probed as { id: unknown }[]).map((r) => String(r.id))).to.deep.equal(['t3']);
  });
});
