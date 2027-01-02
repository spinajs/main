import { Connection, CreatedAt, HasMany, MetadataModel, MetadataRelation, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import type { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('ma_meta')
class MaMeta extends MetadataModel<MaMeta> {
  public owner_id: number;

  public Note: string | null;

  @CreatedAt()
  public CreatedAt: DateTime;
}

@Connection('sqlite')
@Model('ma_owner')
class MaOwner extends ModelBase<MaOwner> {
  @Primary()
  public Id: number;

  @HasMany(MaMeta, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Metadata: MetadataRelation<MaMeta, MaOwner>;
}

async function run(sql: string): Promise<void> {
  const driver = db().Connections.get('sqlite') as SqliteOrmDriver;
  await driver.executeOnDb(sql, [], QueryContext.Schema);
}

/** Every metadata row as the database holds it, without its creation date. */
async function stored(): Promise<string[]> {
  return (await rows<Record<string, unknown>>('ma_meta')).map((r) => [r.Id, r.Key, r.Type, r.Value, r.Note].join('|'));
}

describe('sqlite: a metadata key written through an unpopulated relation', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE ma_owner (Id INTEGER PRIMARY KEY)');
    await run("CREATE TABLE ma_meta (Id INTEGER PRIMARY KEY, Key TEXT NOT NULL CHECK (Key <> 'refused'), Type TEXT NOT NULL, Value TEXT NULL, Note TEXT NULL, CreatedAt TEXT NULL, owner_id INTEGER NOT NULL, UNIQUE (owner_id, Key))");
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM ma_meta');
    await run('DELETE FROM ma_owner');
    await run('INSERT INTO ma_owner (Id) VALUES (1)');
  });

  it('updates the stored row with one read and one UPDATE', async () => {
    await run("INSERT INTO ma_meta (Id, Key, Type, Value, Note, owner_id) VALUES (7, 'rate', 'number', '4', 'kept', 1)");
    const owner = await MaOwner.getOrFail(1);
    owner.Metadata['rate'] = 4.5;

    const capture = captureStatements();
    try {
      await owner.Metadata.update();
    } finally {
      capture.restore();
    }

    expect(capture.statements.map((s) => s.expression.split(' ')[0])).to.deep.eq(['SELECT', 'UPDATE']);
    expect(await stored()).to.deep.eq(['7|rate|float|4.5|kept']);
    expect(owner.Metadata['rate']).to.eq(4.5);
  });

  it('inserts a key the database does not hold', async () => {
    const owner = await MaOwner.getOrFail(1);
    owner.Metadata['fresh'] = 'x';
    await owner.Metadata.update();

    expect(await stored()).to.deep.eq(['1|fresh|string|x|']);
  });

  it('keeps the new value for a retry when update() is rolled back', async () => {
    await run("INSERT INTO ma_meta (Id, Key, Type, Value, owner_id) VALUES (7, 'color', 'string', 'red', 1)");
    const owner = await MaOwner.getOrFail(1);
    owner.Metadata['color'] = 'blue';

    owner.Metadata['refused'] = 'x';

    let refused: unknown;
    await owner.Metadata.update().catch((err: unknown) => (refused = err));
    expect(refused).to.be.instanceOf(Error);

    owner.Metadata['refused'] = null;
    await owner.Metadata.update();
    expect(await stored()).to.deep.eq(['7|color|string|blue|']);
  });

  it('writes the type of a stored json key that held no value', async () => {
    await run("INSERT INTO ma_meta (Id, Key, Type, Value, owner_id) VALUES (7, 'prefs', 'json', NULL, 1)");
    const owner = await MaOwner.getOrFail(1);
    owner.Metadata['prefs'] = 'dark';
    await owner.Metadata.update();

    expect(await stored()).to.deep.eq(['7|prefs|string|dark|']);
    const read = await MaOwner.getOrFail(1);
    await read.Metadata.populate();
    expect(read.Metadata['prefs']).to.eq('dark');
  });

  it('writes the columns the caller set and keeps the others, the creation date too', async () => {
    const created = '2026-01-02T03:04:05.000Z';
    await run(`INSERT INTO ma_meta (Id, Key, Type, Value, Note, CreatedAt, owner_id) VALUES (7, 'color', 'string', 'red', 'stored', '${created}', 1), (8, 'size', 'string', 'S', 'stored', '${created}', 1)`);
    const owner = await MaOwner.getOrFail(1);
    const color = new MaMeta();
    color.Key = 'color';
    color.Value = 'blue';
    color.Note = 'from the caller';
    owner.attach(color);
    owner.Metadata['size'] = 'L';
    await owner.Metadata.update();

    expect(await stored()).to.deep.eq(['7|color|string|blue|from the caller', '8|size|string|L|stored']);
    expect((await rows<Record<string, unknown>>('ma_meta')).map((r) => r.CreatedAt)).to.deep.eq([created, created]);
    expect(color.Id).to.eq(7);
  });
});
