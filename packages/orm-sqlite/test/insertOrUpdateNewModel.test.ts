import { DI } from '@spinajs/di';
import { AfterInsert, AfterUpdate, BeforeInsert, BeforeUpdate, Connection, insertOrUpdateModel, Model, ModelBase, OptimisticLockError, Primary, QueryContext, UniqueViolation, UpdatedAt, Version, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const HOOKS: string[] = [];
const CAPTURED: CapturedWrite[] = [];

@Connection('sqlite')
@Model('ioun_assigned')
class NewAssigned extends ModelBase<NewAssigned> {
  @Primary({ generated: 'assigned' })
  public Id: string;

  public Name: string;

  @UpdatedAt()
  public ChangedAt: DateTime;

  @BeforeInsert() public beforeInsert(): void {
    HOOKS.push('beforeInsert');
  }

  @AfterInsert() public afterInsert(): void {
    HOOKS.push('afterInsert');
  }

  @BeforeUpdate() public beforeUpdate(): void {
    HOOKS.push('beforeUpdate');
  }

  @AfterUpdate() public afterUpdate(): void {
    HOOKS.push('afterUpdate');
  }
}

@Connection('sqlite')
@Model('ioun_uuid')
class NewUuid extends ModelBase<NewUuid> {
  @Primary({ generated: 'uuid' })
  public Id: string;

  public Name: string;
}

@Connection('sqlite')
@Model('ioun_auto')
class NewAuto extends ModelBase<NewAuto> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('ioun_link')
class NewLink extends ModelBase<NewLink> {
  @Primary({ generated: 'assigned' })
  public A: number;

  @Primary({ generated: 'assigned' })
  public B: number;
}

@Connection('sqlite')
@Model('ioun_versioned')
class NewVersioned extends ModelBase<NewVersioned> {
  @Primary({ generated: 'assigned' })
  public Id: string;

  public Name: string;

  @Version()
  public Revision: number;
}

class WriteRecorder extends WriteObserver {
  public interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === NewAuto ? { columns: '*', transactional: true } : undefined;
  }

  public observe(write: CapturedWrite): Promise<void> {
    CAPTURED.push(write);
    return Promise.resolve();
  }
}

const TABLES = ['ioun_assigned', 'ioun_uuid', 'ioun_auto', 'ioun_link', 'ioun_versioned'];

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

/** The verbs of the writes `fn` sends, in order. */
async function verbsOf(fn: () => Promise<unknown>): Promise<string[]> {
  const capture = captureStatements();
  try {
    await fn();
    return capture.statements.filter((s) => s.context !== QueryContext.Select).map((s) => s.expression.split(' ')[0]);
  } finally {
    capture.restore();
  }
}

describe('sqlite: insertOrUpdate() of a new model inserts the row its UPDATE did not reach', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    DI.register(WriteRecorder).as(WriteObserver);
    await bootUow();
    await run('CREATE TABLE ioun_assigned (Id TEXT PRIMARY KEY, Name TEXT NULL, ChangedAt TEXT NULL)');
    await run('CREATE TABLE ioun_uuid (Id TEXT PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE ioun_auto (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE ioun_link (A INTEGER, B INTEGER, PRIMARY KEY (A, B))');
    await run('CREATE TABLE ioun_versioned (Id TEXT PRIMARY KEY, Name TEXT NULL, Revision INTEGER NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of TABLES) {
      await run(`DELETE FROM ${table}`);
    }
    HOOKS.length = 0;
    CAPTURED.length = 0;
  });

  after(() => {
    DI.unregister(WriteRecorder);
    DI.clearCache();
  });

  it('an assigned key without a row: the same result, state and row as insert()', async () => {
    const reference = new NewAssigned({ Id: 'a', Name: 'x' });
    const inserted = await reference.insert();
    const model = new NewAssigned({ Id: 'b', Name: 'x' });

    const result = await model.insertOrUpdate();

    expect(result).to.deep.eq({ ...inserted, LastInsertId: result.LastInsertId });
    expect(result.RowsAffected).to.eq(1);
    expect([model.IsNew, model.IsDirty]).to.deep.eq([false, false]);
    expect(await rows('ioun_assigned')).to.deep.eq([
      { Id: 'a', Name: 'x', ChangedAt: null },
      { Id: 'b', Name: 'x', ChangedAt: null },
    ]);
  });

  it('a uuid key made by the constructor', async () => {
    const model = new NewUuid({ Name: 'x' });
    const key = model.Id;

    expect(await verbsOf(() => model.insertOrUpdate())).to.deep.eq(['UPDATE', 'INSERT']);

    expect(await rows('ioun_uuid')).to.deep.eq([{ Id: key, Name: 'x' }]);
  });

  it('an auto-increment key without a row, captured as an insert', async () => {
    await new NewAuto({ Id: 6, Name: 'x' }).insert();
    const reference = CAPTURED.splice(0).map((w) => [w.kind, w.rows.length]);

    await new NewAuto({ Id: 7, Name: 'x' }).insertOrUpdate();

    expect(CAPTURED.map((w) => [w.kind, w.rows.length]).filter(([, count]) => count !== 0)).to.deep.eq(reference);
    expect(await rows('ioun_auto')).to.deep.eq([
      { Id: 6, Name: 'x' },
      { Id: 7, Name: 'x' },
    ]);
  });

  it('runs the before-update hooks, then the insert hooks', async () => {
    await new NewAssigned({ Id: 'a', Name: 'x' }).insertOrUpdate();

    expect(HOOKS).to.deep.eq(['beforeUpdate', 'beforeInsert', 'afterInsert']);
  });

  it('through insertOrUpdateModel()', async () => {
    await insertOrUpdateModel(new NewUuid({ Id: 'k', Name: 'x' }));

    expect(await rows('ioun_uuid')).to.deep.eq([{ Id: 'k', Name: 'x' }]);
  });

  it('an existing row is updated, also when it already holds the same values', async () => {
    await new NewUuid({ Id: 'k', Name: 'x' }).insert();

    for (const Name of ['x', 'y']) {
      const model = new NewUuid({ Id: 'k', Name });
      expect(await verbsOf(() => model.insertOrUpdate())).to.deep.eq(['UPDATE']);
      expect(model.IsNew).to.eq(false);
      expect(await rows('ioun_uuid')).to.deep.eq([{ Id: 'k', Name }]);
    }
  });

  it('a loaded model whose row was deleted is not inserted again', async () => {
    await new NewUuid({ Id: 'k', Name: 'x' }).insert();
    const model = await NewUuid.getOrFail('k');
    await run('DELETE FROM ioun_uuid');
    model.Name = 'y';

    expect(await model.insertOrUpdate()).to.deep.include({ RowsAffected: 0 });

    expect(await rows('ioun_uuid')).to.deep.eq([]);
  });

  it('a model with only key columns has nothing to update: inserted, or UniqueViolation over an existing row', async () => {
    expect(await verbsOf(() => new NewLink({ A: 1, B: 2 }).insertOrUpdate())).to.deep.eq(['INSERT']);

    await expect(new NewLink({ A: 1, B: 2 }).insertOrUpdate()).to.be.rejectedWith(UniqueViolation);

    expect(await rows('ioun_link')).to.deep.eq([{ A: 1, B: 2 }]);
  });

  it('a @Version model is refused as by update(), and not inserted', async () => {
    await expect(new NewVersioned({ Id: 'k', Name: 'x' }).insertOrUpdate()).to.be.rejectedWith(OptimisticLockError);

    expect(await rows('ioun_versioned')).to.deep.eq([]);
  });
});
