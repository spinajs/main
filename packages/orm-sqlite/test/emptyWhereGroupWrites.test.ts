import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, OrmException, Primary, QueryContext, SoftDelete } from '@spinajs/orm';
import type { IWhereBuilder, OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows, UowOrder } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('ew_note')
class EwNote extends ModelBase<EwNote> {
  @Primary()
  public Id: number;

  public Text: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

/** A where callback whose conditions all depend on input that was not given. */
function nothing(this: IWhereBuilder<unknown>) {
  /* adds no condition */
}

function sqlite(): OrmDriver {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return connection;
}

const totals = async () => (await rows<{ Total: number }>('uow_order')).map((r) => r.Total).sort((a, b) => a - b);
const notesLeft = async () => (await rows<{ Id: number; DeletedAt: string | null }>('ew_note')).filter((r) => r.DeletedAt === null).map((r) => r.Id);

describe('a write whose where group adds no condition', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await (sqlite() as SqliteOrmDriver).executeOnDb('CREATE TABLE ew_note (Id INTEGER PRIMARY KEY, Text TEXT NULL, DeletedAt TEXT NULL)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await sqlite().del().from('uow_order').where(true);
    await sqlite().del().from('ew_note').where(true);
    await UowOrder.insert([new UowOrder({ Total: 1 }), new UowOrder({ Total: 2 }), new UowOrder({ Total: 3 })]);
    await EwNote.insert([{ Id: 1, Text: 'a' }, { Id: 2, Text: 'b' }]);
  });

  after(() => DI.clearCache());

  it('refuses a model delete with an empty where group and deletes no row', async () => {
    await expect(UowOrder.destroy().where(nothing)).to.be.rejectedWith(InvalidArgument, 'delete of uow_order: a where group added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses a delete without a model with an empty where group', async () => {
    await expect(sqlite().del().from('uow_order').where(nothing)).to.be.rejectedWith(InvalidArgument, 'delete of uow_order: a where group added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses an empty group nested in a group, and one beside a condition', async () => {
    await expect(
      UowOrder.destroy().where(function () {
        this.where(nothing);
      }),
    ).to.be.rejectedWith(InvalidArgument, 'a where group added no condition');
    await expect(UowOrder.destroy().where('Total', 1).where(nothing)).to.be.rejectedWith(InvalidArgument, 'a where group added no condition');
    await expect(
      UowOrder.destroy().where(function () {
        this.where('Total', 1).orWhere(nothing);
      }),
    ).to.be.rejectedWith(InvalidArgument, 'a where group added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses an update with an empty where group, with and without a model', async () => {
    await expect(UowOrder.update({ Total: 9 }).where(nothing)).to.be.rejectedWith(InvalidArgument, 'update of uow_order: a where group added no condition');
    await expect(sqlite().update().in('uow_order').update({ Total: 9 }).where(nothing)).to.be.rejectedWith(InvalidArgument, 'update of uow_order: a where group added no condition');
    await expect(UowOrder.update({ Total: 9 }).where('Total', 1).where(nothing)).to.be.rejectedWith(InvalidArgument, 'update of uow_order: a where group added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses the soft delete of a model with an empty where group', async () => {
    await expect(EwNote.destroy().where(nothing)).to.be.rejectedWith(InvalidArgument, 'update of ew_note: a where group added no condition');
    expect(await notesLeft()).to.deep.equal([1, 2]);
  });

  it('keeps the rules for a write written without where()', async () => {
    await expect(UowOrder.destroy()).to.be.rejectedWith(OrmException, 'Refusing an unbounded DELETE on uow_order');
    await expect(UowOrder.update({ Total: 9 })).to.be.rejectedWith(InvalidArgument, 'has no where clause');
    await sqlite().del().from('uow_order');
    expect(await totals()).to.deep.equal([]);
  });

  it('still writes the rows of a group that adds a condition', async () => {
    await UowOrder.destroy().where(function () {
      this.where('Total', 2).orWhere('Total', 3);
    });
    expect(await totals()).to.deep.equal([1]);
  });
});
