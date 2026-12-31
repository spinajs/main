import { DI } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DateTime } from 'luxon';
import sinon from 'sinon';
import { InvalidArgument, InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { Connection, DeleteQueryBuilder, InsertBehaviour, InsertQueryBuilder, Model, ModelBase, Primary, QueryContext, QueryMiddleware, SelectQueryBuilder, SoftDelete, SqlExpressions, UpdateQueryBuilder, Uuid, ValueConverter, WriteCaptureLimitExceeded, WriteObserver, createQuery, extractModelDescriptor, findColumn, insertedKeys } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, QueryBuilder, WriteStatement } from '@spinajs/orm';
import { Configuration } from '@spinajs/configuration';
import { SqliteCatalogReader } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows, UowClient, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// Module state, not instance state: the test does not depend on which instance DI hands the middleware.
const recorder = { writes: [] as CapturedWrite[], failWith: undefined as Error | undefined };
const everything: CapturedWrite[] = [];

class Recorder extends WriteObserver {
  interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === UowTag ? { columns: ['Name'], transactional: true } : undefined;
  }

  async observe(write: CapturedWrite): Promise<void> {
    if (recorder.failWith) throw recorder.failWith;
    recorder.writes.push(write);
  }
}

class Everything extends WriteObserver {
  interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === UowTag ? { columns: '*', transactional: true } : undefined;
  }

  async observe(write: CapturedWrite): Promise<void> {
    everything.push(write);
  }
}

@Connection('sqlite')
@Model('cap_member')
class CapMember extends ModelBase {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;
}

@Connection('sqlite')
@Model('cap_pair')
class CapPair extends ModelBase {
  @Primary()
  public A: number;

  @Primary()
  public B: number;

  public Name: string;
}

@Connection('sqlite')
@Model('cap_soft')
class CapSoft extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

/** Not idempotent on the database form: a key read raw must go through fromDB before a where converts it again. */
class ReversedDigits extends ValueConverter {
  public toDB(value: unknown): unknown {
    return Number(String(value).split('').reverse().join(''));
  }

  public fromDB(value: unknown): unknown {
    return Number(String(value).split('').reverse().join(''));
  }
}

@Connection('sqlite')
@Model('cap_keyed')
class CapKeyed extends ModelBase {
  @Primary()
  public Id: number;

  public Grp: string;

  public Name: string;
}

// A BLOB key holds bytes, which have no key text, and text, which has.
@Connection('sqlite')
@Model('cap_blob')
class CapBlob extends ModelBase {
  @Primary()
  public Id: Buffer | string;

  public Email: string;

  public Name: string;
}

// A text key the database fills: LastInsertId reports the rowid, which is not the key.
@Connection('sqlite')
@Model('cap_gen')
class CapGen extends ModelBase {
  @Primary()
  public Id: string;

  public Name: string;
}

// A CHECK constraint makes OR IGNORE skip a row that has no conflict value to find it by.
@Connection('sqlite')
@Model('cap_note')
class CapNote extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('cap_trig')
class CapTrig extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

// WITHOUT ROWID: the INTEGER PRIMARY KEY is no rowid alias, so LastInsertId is not its key.
@Connection('sqlite')
@Model('cap_wr')
class CapWr extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('cap_desc')
class CapDesc extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

// @Uuid() stores the key as 16 bytes, which have no key text of their own.
@Connection('sqlite')
@Model('cap_uuid')
class CapUuid extends ModelBase {
  @Primary()
  @Uuid()
  public Id: string;

  public Name: string;
}

// A BLOB key whose converter a test sets.
@Connection('sqlite')
@Model('cap_conv')
class CapConv extends ModelBase {
  @Primary()
  public Id: Buffer;

  public Name: string;
}

// node-sqlite3 reads an INTEGER above 2^53 as a rounded number.
@Connection('sqlite')
@Model('cap_big')
class CapBig extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

// The same table without an observer: its statements are not captured.
@Connection('sqlite')
@Model('cap_big')
class CapBigFree extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

/** Not injective: every value with the same first byte reads as one text. */
class FirstByte extends ValueConverter {
  public toDB(value: unknown): unknown {
    return Buffer.from(String(value), 'hex');
  }

  public fromDB(value: unknown): unknown {
    return Buffer.isBuffer(value) ? value.subarray(0, 1).toString('hex') : value;
  }
}

class Throwing extends ValueConverter {
  public toDB(value: unknown): unknown {
    return value;
  }

  public fromDB(): unknown {
    throw new Error('cannot read');
  }
}

const fixture = { writes: [] as CapturedWrite[], inTransaction: [] as boolean[], transactional: true, prepareFails: false, prepared: [] as WriteStatement[] };

class FixtureObserver extends WriteObserver {
  interest({ model }: WriteStatement): CaptureInterest | undefined {
    return [CapMember, CapPair, CapSoft, CapBlob, CapGen, CapNote, CapTrig, CapWr, CapDesc, CapKeyed, CapUuid, CapConv, CapBig].some((m) => model === m) ? { columns: '*', transactional: fixture.transactional } : undefined;
  }

  prepare(statement: WriteStatement): void {
    fixture.prepared.push(statement);
    if (fixture.prepareFails) throw new Error('prepare failed');
  }

  async observe(write: CapturedWrite): Promise<void> {
    fixture.writes.push(write);
    fixture.inTransaction.push(write.driver.Transactions.Current !== undefined);
  }
}

const relationWrites: CapturedWrite[] = [];

class RelationObserver extends WriteObserver {
  interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === UowOrderItem || model === UowOrderTag ? { columns: '*', transactional: true } : undefined;
  }

  async observe(write: CapturedWrite): Promise<void> {
    relationWrites.push(write);
  }
}

/** Rejects with `what` when `work` has not settled after `ms`, so a hang fails its own test instead of reaching mocha's timeout. */
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: still running after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

const selectsOn = (statements: { context: QueryContext; expression: string }[], table: string) => statements.filter((s) => s.context === QueryContext.Select && s.expression.includes(table)).length;

describe('write capture on sqlite', function () {
  // Each test boots the ORM again, which takes several seconds on a loaded machine.
  this.timeout(60000);

  before(() => {
    registerUowConnection();
    DI.register(Recorder).as(WriteObserver);
  });

  after(() => {
    DI.unregister(Recorder);
  });

  beforeEach(async () => {
    await bootUow();
    recorder.writes = [];
    recorder.failWith = undefined;
    everything.length = 0;
  });

  afterEach(() => DI.clearCache());

  it('hands an insert its new row', async () => {
    await UowTag.insert({ Name: 'red' });

    expect(recorder.writes).to.have.length(1);
    expect(recorder.writes[0].kind).to.eq('insert');
    expect(recorder.writes[0].unknownKeys).to.eq(false);
    expect(recorder.writes[0].rows).to.deep.eq([{ id: '1', before: undefined, after: { Id: 1, Name: 'red' } }]);
  });

  it('hands an update the before and after values of the rows it reached', async () => {
    await UowTag.insert({ Name: 'red' });
    await UowTag.insert({ Name: 'blue' });
    recorder.writes = [];

    await UowTag.update({ Name: 'green' }).where('Name', 'red');

    expect(recorder.writes[0].kind).to.eq('update');
    expect(recorder.writes[0].rows).to.deep.eq([{ id: '1', before: { Id: 1, Name: 'red' }, after: { Id: 1, Name: 'green' } }]);
  });

  it('hands a delete the rows that are gone', async () => {
    await UowTag.insert({ Name: 'red' });
    recorder.writes = [];

    await UowTag.destroy(1);

    expect(recorder.writes[0].rows).to.deep.eq([{ id: '1', before: { Id: 1, Name: 'red' }, after: undefined }]);
  });

  it('refuses a delete and an update without a where(), and changes no row', async () => {
    await UowTag.insert({ Name: 'red' });
    await UowTag.insert({ Name: 'blue' });
    recorder.writes = [];

    await expect(createQuery(UowTag, DeleteQueryBuilder).query).to.be.rejectedWith(InvalidArgument, 'delete of uow_tag has no where clause');
    await expect(UowTag.update({ Name: 'green' })).to.be.rejectedWith(InvalidArgument, 'update of uow_tag has no where clause');

    expect((await rows<{ Name: string }>('uow_tag')).map((r) => r.Name)).to.deep.eq(['red', 'blue']);
    expect(recorder.writes).to.deep.eq([]);
  });

  it('reads once before and once after for two observers', async () => {
    DI.register(Everything).as(WriteObserver);
    try {
      await UowTag.insert({ Name: 'red' });
      const { statements, restore } = captureStatements();
      try {
        await UowTag.update({ Name: 'green' }).where('Id', 1);
      } finally {
        restore();
      }

      // key select + before + after
      expect(selectsOn(statements, 'uow_tag')).to.eq(3);
      expect(everything.at(-1)!.rows[0].after).to.deep.eq({ Id: 1, Name: 'green' });
      expect(recorder.writes.at(-1)!.rows[0].after).to.deep.eq({ Id: 1, Name: 'green' });
    } finally {
      DI.unregister(Everything);
    }
  });

  it('treats a replaced row as an existing one', async () => {
    await UowTag.insert({ Name: 'red' });
    recorder.writes = [];

    await UowTag.insert({ Id: 1, Name: 'blue' }, InsertBehaviour.InsertOrReplace);

    expect(recorder.writes[0].rows).to.deep.eq([{ id: '1', before: { Id: 1, Name: 'red' }, after: { Id: 1, Name: 'blue' } }]);
  });

  it('reads the keys of a multi-row insert from RETURNING', async () => {
    await UowTag.insert([{ Name: 'a' }, { Name: 'b' }]);

    const write = recorder.writes[0];
    expect(write.unknownKeys).to.eq(false);
    expect(write.rows.map((r) => r.id)).to.deep.eq(['1', '2']);
    expect(write.rows.map((r) => r.after?.Name)).to.deep.eq(['a', 'b']);
  });

  it('reports a multi-row insert whose keys the driver does not report', async () => {
    // Built without ModelBase.insert, so no RETURNING is added; sqlite reports only the last rowid.
    const { query } = createQuery(UowTag, InsertQueryBuilder);
    await query.values([{ Name: 'a' }, { Name: 'b' }]);

    const write = recorder.writes[0];
    expect(write.unknownKeys).to.eq(true);
    expect(write.keylessRows).to.eq(0);
    expect(write.rows).to.deep.eq([]);
    expect(await rows('uow_tag')).to.have.length(2);
  });

  it('reports the keys of an insert split into several statements as unknown', () => {
    // The merged result of a split insert holds the last statement's insert id and the summed row count.
    const stub = sinon.stub(db().Connections.get('sqlite')!, 'MaxInsertRows').value(1);
    try {
      const { query } = createQuery(UowTag, InsertQueryBuilder);
      query.values([{ Name: 'a' }, { Name: 'b' }]);
      expect(insertedKeys(query, { LastInsertId: 2, RowsAffected: 2 }, 'Id')).to.eq(undefined);
    } finally {
      stub.restore();
    }
  });

  it('rolls the statement back when an observer throws', async () => {
    recorder.failWith = new Error('observer failed');

    await expect(UowTag.insert({ Name: 'red' })).to.be.rejectedWith('observer failed');

    expect(await rows('uow_tag')).to.have.length(0);
  });

  it('refuses a statement above db.WriteCapture.MaxRows', async () => {
    await UowTag.insert({ Name: 'a' });
    await UowTag.insert({ Name: 'b' });
    (await DI.resolve(Configuration)).set('db.WriteCapture.MaxRows', 1);
    try {
      await expect(UowTag.update({ Name: 'c' }).where('Id', '>', 0)).to.be.rejectedWith(WriteCaptureLimitExceeded, 'write capture: an update of UowTag reaches 2 rows, above db.WriteCapture.MaxRows (1); narrow the statement or raise the limit');
      expect((await rows<{ Name: string }>('uow_tag')).map((r) => r.Name)).to.deep.eq(['a', 'b']);
    } finally {
      (await DI.resolve(Configuration)).set('db.WriteCapture.MaxRows', 0);
    }
  });

  it('adds nothing to a write no observer wants', async () => {
    const { statements, restore } = captureStatements();
    try {
      await UowClient.insert({ Name: 'x' });
    } finally {
      restore();
    }
    expect(statements).to.have.length(1);
    expect(recorder.writes).to.have.length(0);
  });

  it('sends an update and a delete no observer wants as it compiled them', async () => {
    const { statements, restore } = captureStatements();
    try {
      await UowClient.update({ Name: 'y' }).where('Name', 'x').orWhere('Id', 5);
      await UowClient.destroy().where('Name', 'x').orWhere('Id', 5);
    } finally {
      restore();
    }

    // Recorded on v4 17f9458488, before the capture confined its writes.
    expect(statements.map((s) => [s.expression, s.bindings])).to.deep.eq([
      ['UPDATE `uow_client` SET `Name` = ? WHERE `Name` = ? OR `Id` = ?', ['y', 'x', 5]],
      ['DELETE FROM `uow_client` WHERE `Name` = ? OR `Id` = ?', ['x', 5]],
    ]);
  });

  it('confines a captured update and delete to the keys its key select read', async () => {
    for (const Name of ['red', 'blue', 'green']) await UowTag.insert({ Name });
    const { statements, restore } = captureStatements();
    try {
      await UowTag.update({ Name: 'x' }).where('Name', 'red').orWhere('Name', 'blue');
      await UowTag.destroy().where('Name', 'x').orWhere('Id', 3);
    } finally {
      restore();
    }

    expect(statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings])).to.deep.eq([
      ['UPDATE `uow_tag` SET `Name` = ? WHERE ( `Name` = ? OR `Name` = ? ) AND `Id` IN (?,?)', ['x', 'red', 'blue', 1, 2]],
      ['DELETE FROM `uow_tag` WHERE ( `Name` = ? OR `Id` = ? ) AND `Id` IN (?,?,?)', ['x', 3, 1, 2, 3]],
    ]);
    expect((await rows<{ Name: string }>('uow_tag')).map((r) => r.Name)).to.deep.eq([]);
  });

  it('sends a captured update whose key select read no row as one that matches none', async () => {
    await UowTag.insert({ Name: 'red' });
    const { statements, restore } = captureStatements();
    try {
      await UowTag.update({ Name: 'x' }).where('Name', 'blue');
    } finally {
      restore();
    }

    expect(statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings])).to.deep.eq([['UPDATE `uow_tag` SET `Name` = ? WHERE ( `Name` = ? ) AND 1 = 0', ['x', 'blue']]]);
  });

  it('confines a captured delete with a limit to the keys its key select read', async () => {
    await UowTag.insert({ Name: 'red' });
    const { statements, restore } = captureStatements();
    try {
      // The bundled sqlite has no DELETE ... LIMIT, so only the compiled statement is checked.
      await expect(UowTag.destroy().where('Name', 'red').take(1)).to.be.rejected;
    } finally {
      restore();
    }

    expect(statements.filter((s) => s.context !== QueryContext.Select).map((s) => s.expression)).to.deep.eq(['DELETE FROM `uow_tag` WHERE ( `Name` = ? ) AND `Id` IN (?) LIMIT ?']);
  });

  it('confines each captured statement to its own keys while another one runs between its key select and its write', async () => {
    for (const Name of ['red', 'blue']) await UowTag.insert({ Name });
    let held = false;
    class Between extends QueryMiddleware {
      public order = 92;
      afterQueryCreation(): void {}
      async beforeQueryExecution(query: QueryBuilder): Promise<void> {
        if (held || query.Model !== UowTag || !(query instanceof UpdateQueryBuilder)) return;
        held = true;
        await UowTag.update({ Name: 'b2' }).where('Name', 'blue');
      }
    }
    DI.register(Between).as(QueryMiddleware);
    DI.uncache(Array.ofType(QueryMiddleware));
    try {
      await UowTag.update({ Name: 'a2' }).where('Name', 'red');
    } finally {
      DI.unregister(Between);
      DI.uncache(Array.ofType(QueryMiddleware));
    }

    expect((await rows<{ Name: string }>('uow_tag')).map((r) => r.Name)).to.deep.eq(['a2', 'b2']);
    expect(recorder.writes.slice(-2).map((w) => w.rows.map((r) => [r.id, r.after?.Name]))).to.deep.eq([[['2', 'b2']], [['1', 'a2']]]);
  });

  describe('on models of its own', () => {
    before(() => DI.register(FixtureObserver).as(WriteObserver));

    after(() => DI.unregister(FixtureObserver));

    beforeEach(async () => {
      const schema = db().Connections.get('sqlite')!.schema();
      // Id is the primary key only, so the upsert of Model.insert conflicts on Email, its one unique column.
      await schema.createTable('cap_member', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Email').unique();
        t.string('Name');
      });
      await schema.createTable('cap_pair', (t) => {
        t.int('A').notNull().primaryKey();
        t.int('B').notNull().primaryKey();
        t.string('Name');
      });
      await schema.createTable('cap_soft', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
        t.dateTime('DeletedAt');
      });
      await db().reloadTableInfo();
      fixture.transactional = true;
      fixture.prepareFails = false;
      await CapMember.insert({ Email: 'a', Name: 'one' });
      await CapMember.insert({ Email: 'x', Name: 'two' });
      fixture.writes = [];
      fixture.inTransaction = [];
      fixture.prepared = [];
    });

    it('confines a write to the keys it read when the key column converts its values', async () => {
      await db().Connections.get('sqlite')!.schema().raw('CREATE TABLE cap_keyed (Id INTEGER PRIMARY KEY, Grp TEXT, Name TEXT)');
      await db().reloadTableInfo();
      extractModelDescriptor(CapKeyed)!.Converters.set('Id', { Class: ReversedDigits });
      await db().Connections.get('sqlite')!.schema().raw("INSERT INTO cap_keyed VALUES (12, 'a', 'one'), (34, 'a', 'two'), (21, 'b', 'three')");
      const { statements, restore } = captureStatements();
      try {
        await CapKeyed.update({ Name: 'mine' }).where('Grp', 'a');
      } finally {
        restore();
        extractModelDescriptor(CapKeyed)!.Converters.delete('Id');
      }

      expect(statements.filter((s) => s.context === QueryContext.Update).map((s): unknown[] => s.bindings)).to.deep.eq([['mine', 'a', 12, 34]]);
      expect((await rows<{ Id: number; Name: string }>('cap_keyed')).map((r) => [r.Id, r.Name])).to.deep.eq([
        [12, 'mine'],
        [21, 'three'],
        [34, 'mine'],
      ]);
    });

    it('hands every hook the kind of the write together with its own builder', async () => {
      await CapMember.insert({ Email: 'b', Name: 'three' });
      await CapMember.update({ Name: 'b' }).where('Id', 1);
      await CapMember.destroy(1);

      expect(fixture.prepared.map((s) => [s.kind, s.query instanceof InsertQueryBuilder, s.query instanceof UpdateQueryBuilder, s.query instanceof DeleteQueryBuilder, s.model])).to.deep.eq([
        ['insert', true, false, false, CapMember],
        ['update', false, true, false, CapMember],
        ['delete', false, false, true, CapMember],
      ]);
      const pairs = fixture.writes.map((w) => fixture.prepared.find((s) => s.query === w.query)?.kind === w.kind);
      expect(pairs).to.deep.eq([true, true, true]);
    });

    it('locks the rows of the key select, the before read and the after read inside a transaction, and not without one', async () => {
      const driver = db().Connections.get('sqlite')!;
      const locks: string[] = [];
      const execute = driver.execute.bind(driver);
      const stub = sinon.stub(driver, 'execute').callsFake((builder) => {
        if (builder instanceof SelectQueryBuilder) locks.push(`${builder.Model === CapMember ? 'keys' : 'rows'}:${builder.RowLock ?? 'none'}`);
        return execute(builder);
      });
      try {
        await CapMember.update({ Name: 'b' }).where('Id', 1);
        fixture.transactional = false;
        await CapMember.update({ Name: 'c' }).where('Id', 1);
      } finally {
        stub.restore();
      }

      // keys, before, after: twice
      expect(locks).to.deep.eq(['keys:update', 'rows:update', 'rows:update', 'keys:none', 'rows:none', 'rows:none']);
      expect(fixture.writes.map((w) => w.rows[0].after?.Name)).to.deep.eq(['b', 'c']);
      expect(fixture.inTransaction).to.deep.eq([true, false]);
    });

    it('takes no row lock where the dialect has none, and does not hide another failure of the lookup', async () => {
      const expressions = db().Connections.get('sqlite')!.Container.resolve(SqlExpressions);
      const unsupported = sinon.stub(expressions, 'rowLock').throws(new NotSupported('no row lock'));
      try {
        await CapMember.update({ Name: 'b' }).where('Id', 1);
      } finally {
        unsupported.restore();
      }
      const broken = sinon.stub(expressions, 'rowLock').throws(new Error('broken lookup'));
      try {
        await expect(CapMember.update({ Name: 'c' }).where('Id', 1)).to.be.rejectedWith('broken lookup');
      } finally {
        broken.restore();
      }

      expect(fixture.writes.map((w) => w.rows[0].after?.Name)).to.deep.eq(['b']);
    });

    it('refuses a model with a composite primary key', async () => {
      await expect(CapPair.insert({ A: 1, B: 2, Name: 'x' })).to.be.rejectedWith(InvalidOperation, 'write capture: CapPair needs a single-column primary key, it has 2');
      expect(await rows('cap_pair')).to.deep.eq([]);
    });

    it("leaves a model builder pointed at another table to that table's own rows, and hands no observer the model's", async () => {
      const schema = db().Connections.get('sqlite')!.schema();
      await schema.raw('CREATE TABLE cap_other (Id INTEGER PRIMARY KEY, Email TEXT, Name TEXT)');
      await schema.raw("INSERT INTO cap_other VALUES (7, 'z', 'one'), (8, 'y', 'two')");

      await CapMember.update({ Name: 'mine' }).in('cap_other').where('Name', 'one');
      await CapMember.destroy().from('cap_other').where('Name', 'two');
      await createQuery(CapMember, InsertQueryBuilder).query.into('cap_other').values({ Id: 9, Email: 'x', Name: 'new' });

      expect(fixture.writes.map((write) => write.kind)).to.deep.eq([]);
      expect((await rows<{ Id: number; Name: string }>('cap_other')).map((r) => [r.Id, r.Name])).to.deep.eq([[7, 'mine'], [9, 'new']]);
      expect((await rows<{ Id: number; Name: string }>('cap_member')).map((r) => [r.Id, r.Name])).to.deep.eq([
        [1, 'one'],
        [2, 'two'],
      ]);
    });

    it('hands a soft delete over as an update', async () => {
      await CapSoft.insert({ Name: 'a' });
      fixture.writes = [];

      await CapSoft.destroy(1);

      expect(fixture.writes[0].kind).to.eq('update');
      expect(fixture.writes[0].rows[0].before?.DeletedAt).to.eq(null);
      expect(fixture.writes[0].rows[0].after?.DeletedAt).to.be.a('string');
    });

    it('aborts the statement when prepare throws, before any capture read', async () => {
      fixture.prepareFails = true;
      const { statements, restore } = captureStatements();
      try {
        await expect(CapMember.update({ Name: 'b' }).where('Id', 1)).to.be.rejectedWith('prepare failed');
      } finally {
        restore();
      }

      expect(statements.filter((s) => s.expression.includes('cap_member'))).to.deep.eq([]);
      expect(fixture.writes).to.deep.eq([]);
    });

    it("observes an update inside the caller's transaction, which the caller then rolls back", async () => {
      const driver = db().Connections.get('sqlite')!;
      await expect(
        driver.transaction(async () => {
          await CapMember.update({ Name: 'b' }).where('Id', 1);
          throw new Error('roll back');
        }),
      ).to.be.rejectedWith('roll back');

      expect(fixture.inTransaction).to.deep.eq([true]);
      expect(fixture.writes[0].rows[0].after?.Name).to.eq('b');
      expect((await rows<{ Name: string }>('cap_member')).map((r) => r.Name)).to.deep.eq(['one', 'two']);
    });

    it('skips the after read of a delete that removed every row it reached', async () => {
      const { statements, restore } = captureStatements();
      try {
        await CapMember.destroy(1);
      } finally {
        restore();
      }

      // key select + before read
      expect(selectsOn(statements, 'cap_member')).to.eq(2);
      expect(fixture.writes[0].rows).to.deep.eq([{ id: '1', before: { Id: 1, Email: 'a', Name: 'one' }, after: undefined }]);
    });

    it('bounds the key select by db.WriteCapture.MaxRows and refuses an insert of more rows', async () => {
      const config = await DI.resolve(Configuration);
      config.set('db.WriteCapture.MaxRows', 1);
      const { statements, restore } = captureStatements();
      try {
        await expect(CapMember.update({ Name: 'c' }).where('Id', '>', 0)).to.be.rejectedWith(WriteCaptureLimitExceeded, 'write capture: an update of CapMember reaches 2 rows, above db.WriteCapture.MaxRows (1); narrow the statement or raise the limit');
        await expect(CapMember.insert([{ Email: 'p', Name: 'p' }, { Email: 'q', Name: 'q' }])).to.be.rejectedWith(WriteCaptureLimitExceeded, 'write capture: an insert of CapMember reaches 2 rows, above db.WriteCapture.MaxRows (1); narrow the statement or raise the limit');
      } finally {
        restore();
        config.set('db.WriteCapture.MaxRows', 0);
      }

      const selects = statements.filter((s) => s.context === QueryContext.Select).map((s) => s.expression);
      expect(selects).to.have.length(1);
      expect(selects[0]).to.match(/LIMIT/i);
      expect(await rows('cap_member')).to.have.length(2);
    });

    it('reports the row an upsert updates through a unique column as an update', async () => {
      await CapMember.insert({ Id: 5, Email: 'x', Name: 'new' }, InsertBehaviour.InsertOrUpdate);

      expect(fixture.writes[0].unknownKeys).to.eq(false);
      expect(fixture.writes[0].rows).to.deep.eq([{ id: '2', before: { Id: 2, Email: 'x', Name: 'two' }, after: { Id: 2, Email: 'x', Name: 'new' } }]);
    });

    it('reports the row an upsert without a key updates as an update with its before values', async () => {
      await CapMember.insert({ Email: 'x', Name: 'new' }, InsertBehaviour.InsertOrUpdate);

      expect(fixture.writes[0].rows).to.deep.eq([{ id: '2', before: { Id: 2, Email: 'x', Name: 'two' }, after: { Id: 2, Email: 'x', Name: 'new' } }]);
    });

    it('reports a row a replace deletes through a unique column as gone, and the new row as inserted', async () => {
      await CapMember.insert({ Id: 5, Email: 'x', Name: 'new' }, InsertBehaviour.InsertOrReplace);

      expect(fixture.writes[0].rows).to.deep.eq([
        { id: '2', before: { Id: 2, Email: 'x', Name: 'two' }, after: undefined },
        { id: '5', before: undefined, after: { Id: 5, Email: 'x', Name: 'new' } },
      ]);
    });

    it('reports an upsert that may conflict on a composite unique index as unknown, though its columns are marked unique', async () => {
      await db().Connections.get('sqlite')!.schema().raw('CREATE UNIQUE INDEX cap_member_pair ON cap_member (Name, Email)');
      // As PostgreSQL and MySQL report a member of a composite unique index.
      const name = extractModelDescriptor(CapMember)!.Columns.find((c) => c.Name === 'Name')!;
      name.Unique = true;
      const { statements, restore } = captureStatements();
      try {
        await CapMember.insert({ Email: 'z', Name: 'one' }, InsertBehaviour.InsertOrIgnore);
      } finally {
        restore();
        name.Unique = false;
      }

      expect(statements.filter((s) => s.context === QueryContext.Select)).to.deep.eq([]);
      expect(fixture.writes[0].unknownKeys).to.eq(true);
      expect(fixture.writes[0].rows).to.deep.eq([]);
    });

    it('reports an upsert that may conflict through an expression index as unknown', async () => {
      await db().Connections.get('sqlite')!.schema().raw('CREATE UNIQUE INDEX cap_member_lower ON cap_member (lower(Email))');

      await CapMember.insert({ Id: 5, Email: 'X', Name: 'new' }, InsertBehaviour.InsertOrReplace);

      expect(fixture.writes[0].unknownKeys).to.eq(true);
      expect(fixture.writes[0].rows).to.deep.eq([]);
      expect((await rows<{ Id: number }>('cap_member')).map((r) => r.Id)).to.deep.eq([1, 5]);
    });

    it('reads an upsert by its ON CONFLICT target alone, whatever other unique indexes the table has', async () => {
      await db().Connections.get('sqlite')!.schema().raw('CREATE UNIQUE INDEX cap_member_pair ON cap_member (Name, Email)');
      const { query } = createQuery(CapMember, InsertQueryBuilder);
      query.values({ Id: 5, Email: 'x', Name: 'new' }).onDuplicate('Email').update(['Name']);
      await query;

      expect(fixture.writes[0].unknownKeys).to.eq(false);
      expect(fixture.writes[0].rows).to.deep.eq([{ id: '2', before: { Id: 2, Email: 'x', Name: 'two' }, after: { Id: 2, Email: 'x', Name: 'new' } }]);
    });

    it('checks every unique index of an upsert on a driver that does not declare what its upsert conflicts on', async () => {
      const driver = db().Connections.get('sqlite')!;
      await driver.schema().raw('CREATE UNIQUE INDEX cap_member_pair ON cap_member (Name, Email)');
      const undeclared = { ...driver.supportedFeatures(), upsertConflict: undefined };
      const features = sinon.stub(driver, 'supportedFeatures').returns(undeclared);
      try {
        const { query } = createQuery(CapMember, InsertQueryBuilder);
        query.values({ Id: 5, Email: 'x', Name: 'new' }).onDuplicate('Email').update(['Name']);
        await query;
      } finally {
        features.restore();
      }

      expect(fixture.writes[0].unknownKeys).to.eq(true);
    });

    it('reads an upserted row again by its key when the statement changed its conflict value', async () => {
      await db().Connections.get('sqlite')!.schema().raw("CREATE TRIGGER cap_member_mark AFTER UPDATE OF Name ON cap_member BEGIN UPDATE cap_member SET Email = NEW.Email || '!' WHERE Id = NEW.Id; END");

      await CapMember.insert({ Id: 5, Email: 'x', Name: 'new' }, InsertBehaviour.InsertOrUpdate);

      expect(fixture.writes[0].rows).to.deep.eq([{ id: '2', before: { Id: 2, Email: 'x', Name: 'two' }, after: { Id: 2, Email: 'x!', Name: 'new' } }]);
    });

    it('reads the index list of a table once until the ORM reloads it', async () => {
      const spy = sinon.spy(SqliteCatalogReader.prototype, 'tableIndexes');
      try {
        await CapMember.insert({ Email: 'p', Name: 'p' }, InsertBehaviour.InsertOrIgnore);
        await CapMember.insert({ Email: 'q', Name: 'q' }, InsertBehaviour.InsertOrIgnore);
        await db().reloadTableInfo();
        await CapMember.insert({ Email: 'r', Name: 'r' }, InsertBehaviour.InsertOrIgnore);
      } finally {
        spy.restore();
      }

      expect(spy.callCount).to.eq(2);
    });

    it('captures an upsert beside a nested transaction that upserts the same model, with the index list read or not, however late the nested call starts', async function () {
      // 244 transactions; each round has a deadline of its own, so only a slow machine reaches this one.
      this.timeout(300000);
      const driver = db().Connections.get('sqlite')!;
      const upsert = (email: string) => CapMember.insert({ Email: email, Name: email }, InsertBehaviour.InsertOrIgnore);
      for (const cache of ['cold', 'warm']) {
        for (let ticks = 0; ticks <= 60; ticks++) {
          // A reload gives the model a new column list, so the next upsert reads the index list again.
          await db().reloadTableInfo();
          if (cache === 'warm') await upsert(`${cache}${ticks}w`);
          const nested = async (): Promise<void> => {
            for (let i = 0; i < ticks; i++) await Promise.resolve();
            await driver.transaction(async () => {
              await upsert(`${cache}${ticks}i`);
            });
          };
          await within(10000, `an upsert beside a nested upsert, ${cache} index list, ${ticks} microtasks later`, driver.transaction(() => Promise.all([upsert(`${cache}${ticks}o`), nested()])));
        }
      }
      expect((await CapMember.all()).filter((m) => m.Email.endsWith('i') || m.Email.endsWith('o'))).to.have.length(244);
    });

    it('bounds the rows an upsert reads by db.WriteCapture.MaxRows', async () => {
      const config = await DI.resolve(Configuration);
      config.set('db.WriteCapture.MaxRows', 1);
      try {
        await expect(CapMember.insert({ Id: 1, Email: 'x', Name: 'new' }, InsertBehaviour.InsertOrReplace)).to.be.rejectedWith(WriteCaptureLimitExceeded, 'write capture: an insert of CapMember reaches 2 rows, above db.WriteCapture.MaxRows (1); narrow the statement or raise the limit');
      } finally {
        config.set('db.WriteCapture.MaxRows', 0);
      }

      expect((await rows<{ Name: string }>('cap_member')).map((r) => r.Name)).to.deep.eq(['one', 'two']);
    });

    it('refuses an upsert after it ran when its conflict values then reach more rows than db.WriteCapture.MaxRows', async () => {
      const driver = db().Connections.get('sqlite')!;
      // Id 1 and Email 'x' reach the two existing rows before the statement; the row it inserts is the third after it.
      const upsert = (id: number) =>
        createQuery(CapMember, InsertQueryBuilder)
          .query.values([
            { Id: 1, Email: 'x', Name: 'new' },
            { Id: id, Email: `e${id}`, Name: 'new' },
          ])
          .orIgnore();
      const refusal = 'write capture: an insert of CapMember reaches 3 rows, above db.WriteCapture.MaxRows (2); narrow the statement or raise the limit';
      const ids = async () => (await rows<{ Id: number }>('cap_member')).map((r) => r.Id);
      const config = await DI.resolve(Configuration);
      config.set('db.WriteCapture.MaxRows', 2);
      try {
        await expect(upsert(3)).to.be.rejectedWith(WriteCaptureLimitExceeded, refusal);
        expect(await ids()).to.deep.eq([1, 2]);

        await driver.transaction(async () => {
          await expect(upsert(4)).to.be.rejectedWith(WriteCaptureLimitExceeded, refusal);
        });
        expect(await ids()).to.deep.eq([1, 2, 4]);

        fixture.transactional = false;
        await expect(upsert(5)).to.be.rejectedWith(WriteCaptureLimitExceeded, refusal);
        expect(await ids()).to.deep.eq([1, 2, 4, 5]);
      } finally {
        config.set('db.WriteCapture.MaxRows', 0);
      }

      expect(fixture.writes).to.deep.eq([]);
    });

    it('refuses a delete above db.WriteCapture.MaxRows', async () => {
      const config = await DI.resolve(Configuration);
      config.set('db.WriteCapture.MaxRows', 1);
      try {
        await expect(createQuery(CapMember, DeleteQueryBuilder).query.where('Id', '>', 0)).to.be.rejectedWith(WriteCaptureLimitExceeded, 'write capture: a delete of CapMember reaches 2 rows, above db.WriteCapture.MaxRows (1); narrow the statement or raise the limit');
      } finally {
        config.set('db.WriteCapture.MaxRows', 0);
      }

      expect(await rows('cap_member')).to.have.length(2);
    });

    it('reports an upsert whose unique value has no key text (a date) as unknown', async () => {
      const { query } = createQuery(CapMember, InsertQueryBuilder);
      await query.values({ Email: new Date(Date.UTC(2026, 0, 1)), Name: 'd' }).orIgnore();

      expect(fixture.writes[0].unknownKeys).to.eq(true);
      expect(fixture.writes[0].rows).to.deep.eq([]);
    });

    it('reports no keyless rows for the writes of a model with integer keys', async () => {
      await CapMember.insert({ Email: 'b', Name: 'three' });
      await CapMember.update({ Name: 'b' }).where('Id', 1);
      await CapMember.destroy(1);

      expect(fixture.writes.map((w) => [w.kind, w.rows.length, w.keylessRows])).to.deep.eq([
        ['insert', 1, 0],
        ['update', 1, 0],
        ['delete', 1, 0],
      ]);
    });

    describe('with a single-row insert that returns no keys', () => {
      const insert = (model: typeof ModelBase, values: Record<string, unknown>) => createQuery(model, InsertQueryBuilder).query.values(values);

      beforeEach(async () => {
        const schema = db().Connections.get('sqlite')!.schema();
        await schema.raw('CREATE TABLE cap_gen (Id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))), Name TEXT)');
        await schema.raw("CREATE TABLE cap_note (Id INTEGER PRIMARY KEY, Name TEXT CHECK (Name <> 'skip'))");
        await schema.raw('CREATE TABLE cap_trig (Id INTEGER PRIMARY KEY, Name TEXT)');
        await schema.raw("CREATE TRIGGER cap_trig_ai AFTER INSERT ON cap_trig BEGIN INSERT INTO cap_member (Email, Name) VALUES ('t' || NEW.Id, 'by trigger'); END");
        await schema.raw('CREATE TABLE cap_wr (Id INTEGER PRIMARY KEY DEFAULT (abs(random()) % 1000 + 5000), Name TEXT) WITHOUT ROWID');
        await schema.raw('CREATE TABLE cap_desc (Id INTEGER PRIMARY KEY DESC, Name TEXT)');
        await db().reloadTableInfo();
      });

      it('does not report the row of an earlier insert for an OR IGNORE insert that skipped its row', async () => {
        await insert(CapNote, { Name: 'kept' });
        await insert(CapNote, { Name: 'skip' }).orIgnore();

        expect(fixture.writes.map((w) => [w.unknownKeys, w.rows])).to.deep.eq([
          [false, [{ id: '1', before: undefined, after: { Id: 1, Name: 'kept' } }]],
          [true, []],
        ]);
        expect(await rows('cap_note')).to.have.length(1);
      });

      it("reports the statement's row, not the row its AFTER INSERT trigger inserted into another table", async () => {
        await insert(CapTrig, { Name: 'a' });

        expect(fixture.writes.map((w) => [w.model, w.unknownKeys, w.rows])).to.deep.eq([[CapTrig, false, [{ id: '1', before: undefined, after: { Id: 1, Name: 'a' } }]]]);
        expect((await rows<{ Id: number }>('cap_member')).map((r) => r.Id)).to.deep.eq([1, 2, 3]);
      });

      it('reports the keys as unknown for a WITHOUT ROWID key its column default fills', async () => {
        await insert(CapWr, { Name: 'filled' });

        expect(fixture.writes.map((w) => [w.unknownKeys, w.rows])).to.deep.eq([[true, []]]);
        expect(await rows('cap_wr')).to.have.length(1);
      });

      it('refuses an INTEGER PRIMARY KEY DESC key without a value, which SQLite would store as NULL, and captures nothing', async () => {
        await expect(insert(CapDesc, { Name: 'a' })).to.be.rejectedWith(InvalidArgument, /^model CapDesc, insert into cap_desc: primary key Id is generated: 'auto'/);

        expect(fixture.writes).to.deep.eq([]);
        expect(await rows('cap_desc')).to.deep.eq([]);
      });

      it('reports the keys as unknown when the database fills a key that is not an auto-increment integer', async () => {
        // The rowid of the second row is 2, the supplied key of the first.
        await insert(CapGen, { Id: '2', Name: 'supplied' });
        await insert(CapGen, { Name: 'filled' });

        expect(fixture.writes.map((w) => [w.unknownKeys, w.keylessRows, w.rows])).to.deep.eq([
          [false, 0, [{ id: '2', before: undefined, after: { Id: '2', Name: 'supplied' } }]],
          [true, 0, []],
        ]);
        expect(await rows('cap_gen')).to.have.length(2);
      });

      it('reports the row under LastInsertId for an INTEGER PRIMARY KEY AUTOINCREMENT key', async () => {
        await insert(CapMember, { Email: 'b', Name: 'three' });

        expect(fixture.writes.map((w) => [w.unknownKeys, w.keylessRows, w.rows])).to.deep.eq([[false, 0, [{ id: '3', before: undefined, after: { Id: 3, Email: 'b', Name: 'three' } }]]]);
      });
    });

    describe('with keys that have no key text', () => {
      const one = Buffer.from([1]);
      const two = Buffer.from([2]);

      beforeEach(async () => {
        await db().Connections.get('sqlite')!.schema().raw('CREATE TABLE cap_blob (Id BLOB PRIMARY KEY, Email TEXT UNIQUE, Name TEXT)');
        await db().reloadTableInfo();
      });

      const insertRows = async (values: Partial<CapBlob>[]) => {
        await createQuery(CapBlob, InsertQueryBuilder).query.values(values);
        fixture.writes = [];
      };

      it('counts the rows an update and a delete reach', async () => {
        await insertRows([
          { Id: one, Email: 'a', Name: 'one' },
          { Id: two, Email: 'b', Name: 'two' },
        ]);

        await CapBlob.update({ Name: 'x' }).whereIn('Email', ['a', 'b']);
        await createQuery(CapBlob, DeleteQueryBuilder).query.whereIn('Email', ['a', 'b']);

        expect(fixture.writes.map((w) => [w.kind, w.unknownKeys, w.keylessRows, w.rows])).to.deep.eq([
          ['update', false, 2, []],
          ['delete', false, 2, []],
        ]);
        expect(await rows('cap_blob')).to.deep.eq([]);
      });

      it('reports the row with key text of an update next to the count of the other', async () => {
        await insertRows([
          { Id: 'k', Email: 'a', Name: 'one' },
          { Id: two, Email: 'b', Name: 'two' },
        ]);

        await CapBlob.update({ Name: 'x' }).whereIn('Email', ['a', 'b']);

        expect(fixture.writes[0].keylessRows).to.eq(1);
        expect(fixture.writes[0].rows).to.deep.eq([{ id: 'k', before: { Id: 'k', Email: 'a', Name: 'one' }, after: { Id: 'k', Email: 'a', Name: 'x' } }]);
      });

      it('counts the keyless rows of an update towards db.WriteCapture.MaxRows', async () => {
        await insertRows([
          { Id: one, Email: 'a', Name: 'one' },
          { Id: two, Email: 'b', Name: 'two' },
          { Id: 'k', Email: 'c', Name: 'three' },
          { Id: 'm', Email: 'd', Name: 'four' },
        ]);
        const config = await DI.resolve(Configuration);
        config.set('db.WriteCapture.MaxRows', 2);
        try {
          await expect(CapBlob.update({ Name: 'x' }).whereIn('Email', ['a', 'b', 'c', 'd'])).to.be.rejectedWith(WriteCaptureLimitExceeded, 'write capture: an update of CapBlob reaches 3 rows, above db.WriteCapture.MaxRows (2); narrow the statement or raise the limit');
          await CapBlob.update({ Name: 'x' }).whereIn('Email', ['a', 'c']);
        } finally {
          config.set('db.WriteCapture.MaxRows', 0);
        }

        expect(fixture.writes.map((w) => [w.keylessRows, w.rows])).to.deep.eq([[1, [{ id: 'k', before: { Id: 'k', Email: 'c', Name: 'three' }, after: { Id: 'k', Email: 'c', Name: 'x' } }]]]);
        expect((await rows<{ Name: string }>('cap_blob')).map((r) => r.Name)).to.deep.eq(['x', 'two', 'x', 'four']);
      });

      it('counts the keyless rows an upsert reaches through a unique column towards db.WriteCapture.MaxRows', async () => {
        await insertRows([
          { Id: one, Email: 'a', Name: 'one' },
          { Id: two, Email: 'b', Name: 'two' },
          { Id: 'k', Email: 'c', Name: 'three' },
        ]);
        const upsert = (values: Partial<CapBlob>[]) => createQuery(CapBlob, InsertQueryBuilder).query.values(values).orIgnore();
        const config = await DI.resolve(Configuration);
        config.set('db.WriteCapture.MaxRows', 2);
        try {
          await expect(
            upsert([
              { Id: 'k', Email: 'a', Name: 'new' },
              { Id: 'y', Email: 'b', Name: 'new' },
            ]),
          ).to.be.rejectedWith(WriteCaptureLimitExceeded, 'write capture: an insert of CapBlob reaches 3 rows, above db.WriteCapture.MaxRows (2); narrow the statement or raise the limit');
          await upsert([{ Id: 'k', Email: 'a', Name: 'new' }]);
        } finally {
          config.set('db.WriteCapture.MaxRows', 0);
        }

        const k = { Id: 'k', Email: 'c', Name: 'three' };
        expect(fixture.writes.map((w) => [w.unknownKeys, w.keylessRows, w.rows])).to.deep.eq([[false, 1, [{ id: 'k', before: k, after: k }]]]);
        expect((await rows<{ Name: string }>('cap_blob')).map((r) => r.Name)).to.deep.eq(['one', 'two', 'three']);
      });

      it('counts the row a plain insert supplies', async () => {
        await createQuery(CapBlob, InsertQueryBuilder).query.values({ Id: one, Email: 'a', Name: 'one' });

        expect(fixture.writes.map((w) => [w.unknownKeys, w.keylessRows, w.rows])).to.deep.eq([[false, 1, []]]);
      });

      it('counts the row an upsert reaches through a unique column once, next to the row it inserts', async () => {
        await insertRows([{ Id: one, Email: 'a', Name: 'one' }]);

        const { query } = createQuery(CapBlob, InsertQueryBuilder);
        await query
          .values([
            { Id: 'k', Email: 'a', Name: 'new' },
            { Id: 'n', Email: 'z', Name: 'other' },
          ])
          .onDuplicate('Email')
          .update(['Name']);

        expect(fixture.writes[0].unknownKeys).to.eq(false);
        expect(fixture.writes[0].keylessRows).to.eq(1);
        expect(fixture.writes[0].rows).to.deep.eq([{ id: 'n', before: undefined, after: { Id: 'n', Email: 'z', Name: 'other' } }]);
        expect((await rows<{ Name: string }>('cap_blob')).map((r) => r.Name)).to.deep.eq(['new', 'other']);
      });

      it('reports an upsert that supplies a key with no key text as unknown, with no keyless rows', async () => {
        await createQuery(CapBlob, InsertQueryBuilder).query.values({ Id: one, Email: 'a', Name: 'one' }).orIgnore();

        expect(fixture.writes.map((w) => [w.unknownKeys, w.keylessRows, w.rows])).to.deep.eq([[true, 0, []]]);
      });
    });

    describe('with a key whose converter gives it a text', () => {
      // Differ in their last byte only.
      const U1 = '00000000-0000-4000-8000-0000000000a1';
      const U2 = '00000000-0000-4000-8000-0000000000a2';
      const bytes = (uuid: string) => Buffer.from(uuid.replace(/-/g, ''), 'hex');
      const names = async (table: string) => (await rows<{ Name: string }>(table)).map((r) => r.Name);
      const reported = () => fixture.writes.map((w) => [w.kind, w.unknownKeys, w.keylessRows, w.rows.map((r) => [r.id, r.before !== undefined, r.after !== undefined])]);

      beforeEach(async () => {
        const schema = db().Connections.get('sqlite')!.schema();
        await schema.raw('CREATE TABLE cap_uuid (Id BLOB PRIMARY KEY, Name TEXT UNIQUE)');
        await schema.raw('CREATE TABLE cap_conv (Id BLOB PRIMARY KEY, Name TEXT)');
        await db().reloadTableInfo();
        await CapUuid.insert([{ Id: U1, Name: 'one' }, { Id: U2, Name: 'two' }]);
        fixture.writes = [];
      });

      it('names a @Uuid() key by its dashed text in an update, and changes only that row', async () => {
        await CapUuid.update({ Name: 'x' }).where('Name', 'one');

        expect(reported()).to.deep.eq([['update', false, 0, [[U1, true, true]]]]);
        expect(await names('cap_uuid')).to.deep.eq(['x', 'two']);
      });

      it('names a @Uuid() key by its dashed text in a delete, and confines the delete to its bytes', async () => {
        const { statements, restore } = captureStatements();
        try {
          await createQuery(CapUuid, DeleteQueryBuilder).query.whereIn('Name', ['one']);
        } finally {
          restore();
        }

        expect(reported()).to.deep.eq([['delete', false, 0, [[U1, true, false]]]]);
        expect(statements.filter((s) => s.context === QueryContext.Delete).map((s): unknown[] => s.bindings)).to.deep.eq([['one', bytes(U1)]]);
        expect(await names('cap_uuid')).to.deep.eq(['two']);
      });

      it('names the row of a delete by its uuid', async () => {
        await CapUuid.destroy(U2);

        expect(reported()).to.deep.eq([['delete', false, 0, [[U2, true, false]]]]);
        expect(await names('cap_uuid')).to.deep.eq(['one']);
      });

      it('refuses a captured delete that would bind more uuid keys than the connection may', async () => {
        const stub = sinon.stub(db().Connections.get('sqlite')!, 'MaxBindings').value(1);
        try {
          await expect(createQuery(CapUuid, DeleteQueryBuilder).query.whereIn('Name', ['one', 'two'])).to.be.rejectedWith(WriteCaptureLimitExceeded, 'reaches 2 rows');
        } finally {
          stub.restore();
        }

        expect(await names('cap_uuid')).to.deep.eq(['one', 'two']);
      });

      it('reads the rows of a replace by the uuid it supplies', async () => {
        await CapUuid.insert({ Id: U2, Name: 'one' }, InsertBehaviour.InsertOrReplace);

        expect(fixture.writes.map((w) => [w.unknownKeys, w.keylessRows, [...w.rows].sort((a, b) => a.id.localeCompare(b.id)).map((r) => [r.id, r.before !== undefined, r.after !== undefined])])).to.deep.eq([
          [false, 0, [
            [U1, true, false],
            [U2, true, true],
          ]],
        ]);
        expect(await names('cap_uuid')).to.deep.eq(['one']);
      });

      describe('a converter whose text does not convert back to the same bytes', () => {
        const withConverter = async (converter: ValueConverter, write: () => PromiseLike<unknown>) => {
          const descriptor = extractModelDescriptor(CapConv)!;
          const column = findColumn(descriptor.Columns, 'Id')!;
          await db().Connections.get('sqlite')!.schema().raw("INSERT INTO cap_conv VALUES (x'aa01', 'one'), (x'aa02', 'two')");
          column.Converter = converter;
          try {
            await write();
          } finally {
            column.Converter = undefined;
          }
        };

        it('leaves a key whose converter is not injective without text', async () => {
          await withConverter(new FirstByte(), () => CapConv.update({ Name: 'x' }).whereIn('Name', ['one', 'two']));

          expect(reported()).to.deep.eq([['update', false, 2, []]]);
          expect(await names('cap_conv')).to.deep.eq(['x', 'x']);
        });

        it('leaves a key whose converter throws without text', async () => {
          await withConverter(new Throwing(), () => createQuery(CapConv, DeleteQueryBuilder).query.where('Name', 'one'));

          expect(reported()).to.deep.eq([['delete', false, 1, []]]);
          expect(await names('cap_conv')).to.deep.eq(['two']);
        });
      });
    });

    describe('with an integer key above the safe range', () => {
      const refused = (phrase: string) =>
        `write capture: ${phrase} of CapBig reaches a row whose primary key the connection returned as 9007199254740992, a number outside the safe integer range that may have been rounded, so the statement cannot be confined to the rows it reaches; return such keys as strings or bigints, or keep keys within the safe range`;
      const names = async () => (await rows<{ Name: string }>('cap_big')).map((r) => r.Name);
      const written = (statements: { context: QueryContext; expression: string; bindings: unknown[] }[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

      beforeEach(async () => {
        const schema = db().Connections.get('sqlite')!.schema();
        await schema.raw('CREATE TABLE cap_big (Id INTEGER PRIMARY KEY, Name TEXT)');
        await schema.raw("INSERT INTO cap_big (Id, Name) VALUES (9007199254740993, 'big'), (9007199254740992, 'near'), (5, 'small')");
        await db().reloadTableInfo();
        fixture.writes = [];
      });

      it('refuses a captured delete that reaches such a key before the delete is sent', async () => {
        const { statements, restore } = captureStatements();
        try {
          await expect(createQuery(CapBig, DeleteQueryBuilder).query.whereIn('Name', ['big', 'small'])).to.be.rejectedWith(InvalidOperation, refused('a delete'));
        } finally {
          restore();
        }

        expect(written(statements)).to.deep.eq([]);
        expect(await names()).to.deep.eq(['small', 'near', 'big']);
        expect(fixture.writes).to.deep.eq([]);
      });

      it('refuses a captured update that reaches such a key before the update is sent', async () => {
        const { statements, restore } = captureStatements();
        try {
          await expect(CapBig.update({ Name: 'x' }).whereIn('Name', ['big', 'small'])).to.be.rejectedWith(InvalidOperation, refused('an update'));
        } finally {
          restore();
        }

        expect(written(statements)).to.deep.eq([]);
        expect(await names()).to.deep.eq(['small', 'near', 'big']);
      });

      it('runs a captured delete of the same table whose keys are safe integers', async () => {
        await createQuery(CapBig, DeleteQueryBuilder).query.where('Name', 'small');

        expect(await names()).to.deep.eq(['near', 'big']);
        expect(fixture.writes.map((w) => [w.kind, w.keylessRows, w.rows])).to.deep.eq([['delete', 0, [{ id: '5', before: { Id: 5, Name: 'small' }, after: undefined }]]]);
      });

      it('sends a delete and an update of that table no observer wants as it compiled them', async () => {
        const { statements, restore } = captureStatements();
        try {
          await CapBigFree.update({ Name: 'x' }).where('Name', 'near');
          await CapBigFree.destroy().where('Name', 'big');
        } finally {
          restore();
        }

        expect(written(statements)).to.deep.eq([
          ['UPDATE `cap_big` SET `Name` = ? WHERE `Name` = ?', ['x', 'near']],
          ['DELETE FROM `cap_big` WHERE `Name` = ?', ['big']],
        ]);
        expect(await names()).to.deep.eq(['small', 'x']);
      });
    });
  });

  describe("on a relation's sync()", () => {
    before(() => DI.register(RelationObserver).as(WriteObserver));

    after(() => DI.unregister(RelationObserver));

    beforeEach(() => {
      relationWrites.length = 0;
    });

    const deletes = () => relationWrites.filter((w) => w.kind === 'delete');

    it('hands the orphan delete of a one-to-many sync the removed child', async () => {
      await UowOrder.insert({ Total: 10 });
      await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
      await UowOrderItem.insert({ Sku: 'B', Qty: 2, order_id: 1 });
      const order = await UowOrder.where({ Id: 1 }).populate('Items').first();
      relationWrites.length = 0;

      order.Items.remove((i) => i.Sku === 'B');
      await order.Items.sync();

      expect(deletes().map((w) => [w.model.name, w.rows])).to.deep.eq([['UowOrderItem', [{ id: '2', before: { Id: 2, Sku: 'B', Qty: 2, order_id: 1 }, after: undefined }]]]);
      expect((await rows<{ Sku: string }>('uow_order_item')).map((r) => r.Sku)).to.deep.eq(['A']);
    });

    it('hands the orphan delete of a many-to-many sync the removed junction rows', async () => {
      await UowOrder.insert({ Total: 10 });
      await UowTag.insert({ Name: 'red' });
      await UowTag.insert({ Name: 'blue' });
      await UowOrderTag.insert({ order_id: 1, tag_id: 1 });
      await UowOrderTag.insert({ order_id: 1, tag_id: 2 });
      const order = await UowOrder.where({ Id: 1 }).populate('Tags').first();
      relationWrites.length = 0;

      order.Tags.remove((t) => t.Name === 'blue');
      await order.Tags.sync();

      expect(deletes().map((w) => [w.model.name, w.rows])).to.deep.eq([['UowOrderTag', [{ id: '2', before: { Id: 2, order_id: 1, tag_id: 2, Note: null }, after: undefined }]]]);
      expect((await rows<{ tag_id: number }>('uow_order_tag')).map((r) => r.tag_id)).to.deep.eq([1]);
    });
  });
});
