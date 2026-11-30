import { DI } from '@spinajs/di';
import { Archived, BelongsTo, Connection, Model, ModelBase, OrmException, Primary, QueryContext, Version } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('urk_single')
class UrkSingle extends ModelBase<UrkSingle> {
  @Primary()
  public Id: number | null;

  public Name: string;
}

@Connection('sqlite')
@Model('urk_text')
class UrkText extends ModelBase<UrkText> {
  @Primary({ generated: 'assigned' })
  public Id: string;

  public Name: string;
}

@Connection('sqlite')
@Model('urk_pair')
class UrkPair extends ModelBase<UrkPair> {
  @Primary()
  public A: number;

  @Primary()
  public B: number | null;

  public Name: string;
}

@Connection('sqlite')
@Model('urk_arch')
class UrkArchived extends ModelBase<UrkArchived> {
  @Primary()
  public Id: number;

  public Name: string;

  @Archived()
  public ArchivedAt: DateTime;
}

@Connection('sqlite')
@Model('urk_ver')
class UrkVersioned extends ModelBase<UrkVersioned> {
  @Primary()
  public Id: number;

  public Name: string;

  @Version()
  public V: number;
}

@Connection('sqlite')
@Model('urk_owned')
class UrkOwned extends ModelBase<UrkOwned> {
  @Primary()
  public Id: number;

  public owner_id: number | null;

  @BelongsTo(UrkSingle, 'owner_id')
  public Owner: SingleRelation<UrkSingle>;
}

@Connection('sqlite')
@Model('urk_nopk')
class UrkNoKey extends ModelBase<UrkNoKey> {
  public Name: string;
}

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

/** The writes `fn` sends, and what it resolved with or rejected with. */
async function attempt(fn: () => PromiseLike<unknown>) {
  const capture = captureStatements();
  try {
    return { result: await fn(), error: undefined, writes: writes(capture.statements) };
  } catch (error) {
    return { result: undefined, error, writes: writes(capture.statements) };
  } finally {
    capture.restore();
  }
}

/** A model with a baseline but the given key, as a select without the key column leaves it. */
function withBaseline<T extends ModelBase>(model: T, change: (model: T) => void): T {
  model.takeSnapshot();
  change(model);
  return model;
}

describe('sqlite: update() refuses a model without its key value', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE urk_single (Id INTEGER PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE urk_text (Id TEXT PRIMARY KEY, Name TEXT NULL)');
    await run('CREATE TABLE urk_pair (A INTEGER, B INTEGER, Name TEXT NULL, PRIMARY KEY (A, B))');
    await run('CREATE TABLE urk_arch (Id INTEGER PRIMARY KEY, Name TEXT NULL, ArchivedAt TEXT NULL)');
    await run('CREATE TABLE urk_ver (Id INTEGER PRIMARY KEY, Name TEXT NULL, V INTEGER NOT NULL DEFAULT 1)');
    await run('CREATE TABLE urk_owned (Id INTEGER PRIMARY KEY, owner_id INTEGER NULL)');
    await run('CREATE TABLE urk_nopk (Name TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['urk_single', 'urk_text', 'urk_pair', 'urk_arch', 'urk_ver', 'urk_owned', 'urk_nopk']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO urk_single VALUES (0, 'zero'), (1, 'a')");
    await run("INSERT INTO urk_text VALUES ('', 'empty')");
    await run("INSERT INTO urk_pair VALUES (1, 2, 'a')");
    await run("INSERT INTO urk_arch VALUES (1, 'a', NULL)");
    await run("INSERT INTO urk_ver VALUES (1, 'a', 1)");
    await run('INSERT INTO urk_owned VALUES (1, 1)');
    await run("INSERT INTO urk_nopk VALUES ('a')");
  });

  after(() => {
    DI.clearCache();
  });

  describe('refused before any statement is built', () => {
    it('a row loaded without its key column', async () => {
      const single = await UrkSingle.query().select('Name').where('Id', 1).first();
      single!.Name = 'b';

      const out = await attempt(() => single!.update());

      expect(out.error).to.be.instanceOf(OrmException).with.property('message', 'update of UrkSingle needs its primary key value (Id)');
      expect(out.writes).to.deep.eq([]);
      expect(await rows('urk_single')).to.deep.eq([
        { Id: 0, Name: 'zero' },
        { Id: 1, Name: 'a' },
      ]);
    });

    it('a key that is undefined or null', async () => {
      for (const Id of [undefined, null]) {
        const out = await attempt(() => withBaseline(new UrkSingle({ Id, Name: 'a' }), (m) => (m.Name = 'b')).update());

        expect(out.error, String(Id)).to.be.instanceOf(OrmException).with.property('message', 'update of UrkSingle needs its primary key value (Id)');
        expect(out.writes).to.deep.eq([]);
      }
    });

    it('a composite key with one part missing names that part', async () => {
      const out = await attempt(() => withBaseline(new UrkPair({ A: 1, Name: 'a' }), (m) => (m.Name = 'b')).update());

      expect(out.error).to.be.instanceOf(OrmException).with.property('message', 'update of UrkPair needs its primary key value (B)');
      expect(out.writes).to.deep.eq([]);
    });

    it('an @Version model, which threw OptimisticLockError after sending the statement', async () => {
      const out = await attempt(() => withBaseline(new UrkVersioned({ Name: 'a', V: 1 }), (m) => (m.Name = 'b')).update());

      expect(out.error).to.be.instanceOf(OrmException).with.property('message', 'update of UrkVersioned needs its primary key value (Id)');
      expect(out.writes).to.deep.eq([]);
    });

    it('save() of a model with a baseline and no key', async () => {
      const out = await attempt(() => withBaseline(new UrkSingle({ Name: 'a' }), (m) => (m.Name = 'b')).save());

      expect(out.error).to.be.instanceOf(OrmException).with.property('message', 'update of UrkSingle needs its primary key value (Id)');
      expect(out.writes).to.deep.eq([]);
    });

    it('archive(), without stamping the model', async () => {
      const archived = withBaseline(new UrkArchived({ Name: 'a' }), () => undefined);

      const out = await attempt(() => archived.archive());

      expect(out.error).to.be.instanceOf(OrmException).with.property('message', 'update of UrkArchived needs its primary key value (Id)');
      expect(out.writes).to.deep.eq([]);
      expect(archived.ArchivedAt).to.eq(null);
    });

    it('Owner.set() on an owner without its key (it calls owner.update())', async () => {
      const owned = withBaseline(new UrkOwned({}), () => undefined);
      const owner = await UrkSingle.where('Id', 1).first();

      const out = await attempt(() => owned.Owner.set(owner!));

      expect(out.error).to.be.instanceOf(OrmException).with.property('message', 'update of UrkOwned needs its primary key value (Id)');
      expect(out.writes).to.deep.eq([]);
    });
  });

  describe('what stays as it is', () => {
    it('a keyed model updates as before', async () => {
      const single = await UrkSingle.where('Id', 1).first();
      single!.Name = 'b';

      expect((await attempt(() => single!.update())).writes).to.deep.eq([['UPDATE `urk_single` SET `Name` = ? WHERE `Id` = ?', ['b', 1]]]);
    });

    it('a key 0 and a key that is an empty text are keys', async () => {
      const zero = await attempt(() => withBaseline(new UrkSingle({ Id: 0, Name: 'zero' }), (m) => (m.Name = 'z')).update());
      const empty = await attempt(() => withBaseline(new UrkText({ Id: '', Name: 'empty' }), (m) => (m.Name = 'e')).update());

      expect(zero.writes).to.deep.eq([['UPDATE `urk_single` SET `Name` = ? WHERE `Id` = ?', ['z', 0]]]);
      expect(empty.writes).to.deep.eq([['UPDATE `urk_text` SET `Name` = ? WHERE `Id` = ?', ['e', '']]]);
    });

    it('a keyless model with nothing changed resolves without a statement', async () => {
      const out = await attempt(() => withBaseline(new UrkSingle({ Name: 'a' }), () => undefined).update());

      expect(out).to.deep.eq({ result: { RowsAffected: 0, LastInsertId: 0 }, error: undefined, writes: [] });
    });

    it('save() of a new model without a key inserts it', async () => {
      const out = await attempt(() => new UrkSingle({ Name: 'new' }).save());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `urk_single` (`Name`) VALUES (?)  RETURNING `Id`', ['new']]]);
    });

    it('destroy() of a keyless model resolves without a statement', async () => {
      const out = await attempt(() => withBaseline(new UrkSingle({ Name: 'a' }), () => undefined).destroy());

      expect(out).to.deep.eq({ result: undefined, error: undefined, writes: [] });
    });

    it('a model with no primary key at all keeps its own refusal', async () => {
      const out = await attempt(() => withBaseline(new UrkNoKey({ Name: 'a' }), (m) => (m.Name = 'b')).update());

      expect(out.error).to.be.instanceOf(OrmException).with.property('message', 'model UrkNoKey has no primary key');
    });
  });
});
