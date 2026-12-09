import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, QueryContext, QueryMiddleware, SoftDelete, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime, Settings } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('sd_note')
class SdNote extends ModelBase<SdNote> {
  @Primary()
  public Id: number;

  public Text: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('sqlite')
@Model('hd_note')
class HdNote extends ModelBase<HdNote> {
  @Primary()
  public Id: number;

  public Text: string;
}

/** Refuses every update while `refusing` is set, as an authorization hook would. */
class RefuseUpdates extends QueryMiddleware {
  public static refusing = false;

  public afterQueryCreation(): void {
    /* nothing */
  }

  public beforeQueryExecution(query: QueryBuilder): void {
    if (RefuseUpdates.refusing && query instanceof UpdateQueryBuilder) {
      throw new Error('refused by the hook');
    }
  }
}

async function run(sql: string): Promise<void> {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  await connection.executeOnDb(sql, [], QueryContext.Schema);
}

describe('instance destroy() of a soft-delete model', function () {
  this.timeout(30000);
  const realNow = Settings.now;

  before(async () => {
    registerUowConnection();
    DI.register(RefuseUpdates).as(QueryMiddleware);
    await bootUow();
    await run('CREATE TABLE sd_note (Id INTEGER PRIMARY KEY, Text TEXT NULL, DeletedAt TEXT NULL)');
    await run('CREATE TABLE hd_note (Id INTEGER PRIMARY KEY, Text TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM sd_note');
    await run('DELETE FROM hd_note');
    RefuseUpdates.refusing = false;
  });

  afterEach(() => {
    Settings.now = realNow;
  });

  after(() => DI.clearCache());

  it('sets the deleted-at property to the instant the statement wrote', async () => {
    await SdNote.insert({ Id: 1, Text: 'a' });
    const note = await SdNote.where('Id', 1).first();

    // every read of the clock moves it by a second, so a second `now` would differ from the one written
    let tick = Date.UTC(2026, 0, 1);
    Settings.now = () => (tick += 1000);

    const capture = captureStatements();
    await note.destroy();
    capture.restore();

    const update = capture.statements.find((s) => s.context === QueryContext.Update);
    expect(update?.bindings[0]).to.equal('2026-01-01T00:00:01.000Z');
    expect(note.DeletedAt?.toISO()).to.equal('2026-01-01T00:00:01.000Z');
    expect((await rows<{ DeletedAt: string }>('sd_note'))[0].DeletedAt).to.equal('2026-01-01T00:00:01.000Z');
  });

  it('leaves the instance clean: the next update() writes nothing for the deleted-at column', async () => {
    await SdNote.insert({ Id: 1, Text: 'a' });
    const note = await SdNote.where('Id', 1).first();
    await note.destroy();

    expect(note.DeletedAt).to.be.instanceOf(DateTime);
    expect(note.changeSet()).to.deep.equal([]);
  });

  it('leaves the property unset when a hook refuses the destroy()', async () => {
    await SdNote.insert({ Id: 1, Text: 'a' });
    const note = await SdNote.where('Id', 1).first();
    RefuseUpdates.refusing = true;

    await expect(note.destroy()).to.be.rejectedWith('refused by the hook');
    expect(note.DeletedAt).to.equal(null);
    expect(note.changeSet()).to.deep.equal([]);
    expect((await rows<{ DeletedAt: string | null }>('sd_note'))[0].DeletedAt).to.equal(null);
  });

  it('deletes the row of a model without @SoftDelete as before', async () => {
    await HdNote.insert({ Id: 1, Text: 'a' });
    const note = await HdNote.where('Id', 1).first();

    const capture = captureStatements();
    await note.destroy();
    capture.restore();

    expect(capture.statements.map((s) => s.context)).to.deep.equal([QueryContext.Delete]);
    expect(await rows('hd_note')).to.deep.equal([]);
  });
});
