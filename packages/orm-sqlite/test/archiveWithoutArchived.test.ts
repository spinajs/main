import { DI } from '@spinajs/di';
import { Archived, BeforeUpdate, Connection, Model, ModelBase, OrmException, Primary, SoftDelete, UpdatedAt, Version } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const CALLS: string[] = [];

@Connection('sqlite')
@Model('ar_plain')
class ArPlain extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @UpdatedAt()
  public UpdatedAt: DateTime;

  @Version()
  public Ver: number;

  @BeforeUpdate()
  public touched(): void {
    CALLS.push('plain:beforeUpdate');
  }
}

@Connection('sqlite')
@Model('ar_soft')
class ArSoft extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('sqlite')
@Model('ar_soft_archived')
class ArSoftArchived extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;
}

@Connection('sqlite')
@Model('ar_stamped')
class ArStamped extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public Counter: number;

  @UpdatedAt()
  public UpdatedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;
}

function sqlite(): OrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return driver;
}

describe('sqlite: archive() of a model without @Archived() is refused', function () {
  this.timeout(20000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    CALLS.length = 0;
    await bootUow();
    await sqlite()
      .schema()
      .createTable('ar_plain', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
        t.dateTime('UpdatedAt');
        t.int('Ver');
      });
    await sqlite()
      .schema()
      .createTable('ar_soft', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
        t.dateTime('DeletedAt');
      });
    await sqlite()
      .schema()
      .createTable('ar_soft_archived', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
        t.dateTime('DeletedAt');
        t.dateTime('ArchivedAt');
      });
    await sqlite()
      .schema()
      .createTable('ar_stamped', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name');
        t.int('Counter');
        t.dateTime('UpdatedAt');
        t.dateTime('ArchivedAt');
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('refuses before any hook: nothing written, no version bump, nothing set on the instance', async () => {
    const plain = new ArPlain({ Name: 'a' });
    await plain.insert();
    const ver = plain.Ver;
    CALLS.length = 0;

    const capture = captureStatements();
    const refused = await plain.archive().then(
      () => undefined,
      (err: unknown) => err,
    );
    capture.restore();

    expect(refused).to.be.instanceOf(OrmException).with.property('message', 'archive() of ArPlain: the model declares no @Archived() column');
    expect(capture.statements).to.deep.eq([]);
    expect(CALLS).to.deep.eq([]);
    expect(plain.Ver).to.eq(ver);
    expect(Object.keys(plain)).to.not.include('');
    expect(await rows('ar_plain')).to.deep.eq([{ Id: 1, Name: 'a', UpdatedAt: null, Ver: 1 }]);
  });

  it('refuses on a soft-deleted instance, which wrote DeletedAt = NULL and restored the row', async () => {
    const soft = new ArSoft({ Name: 'a' });
    await soft.insert();
    await soft.destroy();

    await expect(soft.archive()).to.be.rejectedWith(OrmException, 'archive() of ArSoft: the model declares no @Archived() column');
    expect((await rows<{ DeletedAt: unknown }>('ar_soft'))[0].DeletedAt).to.not.eq(null);
  });

  it('archives a soft-deleted instance of an @Archived() model and leaves it deleted', async () => {
    const both = new ArSoftArchived({ Name: 'a' });
    await both.insert();
    await both.destroy();

    await both.archive();

    const [row] = await rows<{ DeletedAt: unknown; ArchivedAt: unknown }>('ar_soft_archived');
    expect({ deleted: row.DeletedAt !== null, archived: row.ArchivedAt !== null }).to.deep.eq({ deleted: true, archived: true });
  });

  it('keeps a column another write changed since the load: only @Archived is written', async () => {
    await new ArSoftArchived({ Name: 'a' }).insert();
    const loaded = (await ArSoftArchived.get(1))!;
    await (await ArSoftArchived.get(1))!.update({ Name: 'b' });

    const capture = captureStatements();
    await loaded.archive();
    capture.restore();

    expect(capture.statements.map((s) => s.expression)).to.deep.eq(['UPDATE `ar_soft_archived` SET `ArchivedAt` = ? WHERE `Id` = ?']);
    const [row] = await rows<{ Name: string; ArchivedAt: unknown }>('ar_soft_archived');
    expect({ Name: row.Name, archived: row.ArchivedAt !== null }).to.deep.eq({ Name: 'b', archived: true });
  });

  it('leaves a soft-deleted row deleted when archived through an instance without a snapshot, whose every column is pending', async () => {
    const stored = new ArSoftArchived({ Name: 'a' });
    await stored.insert();
    await stored.destroy();

    await new ArSoftArchived({ Id: stored.Id, Name: 'a' }).archive();

    const [row] = await rows<{ DeletedAt: unknown; ArchivedAt: unknown }>('ar_soft_archived');
    expect({ deleted: row.DeletedAt !== null, archived: row.ArchivedAt !== null }).to.deep.eq({ deleted: true, archived: true });
  });

  it('still writes a change the instance holds', async () => {
    const both = new ArSoftArchived({ Name: 'a' });
    await both.insert();
    both.Name = 'dirty';

    await both.archive();

    const [row] = await rows<{ Name: string; ArchivedAt: unknown }>('ar_soft_archived');
    expect({ Name: row.Name, archived: row.ArchivedAt !== null }).to.deep.eq({ Name: 'dirty', archived: true });
  });

  it("keeps another instance's update, its @UpdatedAt stamp and a static update made since the load", async () => {
    await new ArStamped({ Name: 'a', Counter: 1 }).insert();
    const loaded = (await ArStamped.get(1))!;
    await (await ArStamped.get(1))!.update({ Name: 'b' });
    await ArStamped.update({ Counter: 7 }).where('Id', 1);
    const [before] = await rows<{ UpdatedAt: unknown }>('ar_stamped');

    await loaded.archive();

    const [row] = await rows<{ Name: string; Counter: number; UpdatedAt: unknown; ArchivedAt: unknown }>('ar_stamped');
    expect(before.UpdatedAt).to.not.eq(null);
    expect({ Name: row.Name, Counter: row.Counter, UpdatedAt: row.UpdatedAt, archived: row.ArchivedAt !== null }).to.deep.eq({ Name: 'b', Counter: 7, UpdatedAt: before.UpdatedAt, archived: true });
  });
});
