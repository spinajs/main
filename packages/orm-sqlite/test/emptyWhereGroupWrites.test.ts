import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, DeleteQueryBuilder, Model, ModelBase, OrmException, Primary, QueryContext, SoftDelete } from '@spinajs/orm';
import type { IWhereBuilder, OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows, UowOrder } from './uowFixture.js';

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

  it('refuses a model delete whose where holds only an empty group and deletes no row', async () => {
    await expect(UowOrder.destroy().where(nothing)).to.be.rejectedWith(InvalidArgument, 'delete of uow_order: its where groups added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses a delete without a model whose where holds only an empty group', async () => {
    await expect(sqlite().del().from('uow_order').where(nothing)).to.be.rejectedWith(InvalidArgument, 'delete of uow_order: its where groups added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses a delete whose groups are all empty: nested, orWhere alone, where({}) and when(false) inside', async () => {
    const refused = 'delete of uow_order: its where groups added no condition';
    await expect(
      UowOrder.destroy().where(function () {
        this.where(nothing);
      }),
    ).to.be.rejectedWith(InvalidArgument, refused);
    await expect(UowOrder.destroy().orWhere(nothing)).to.be.rejectedWith(InvalidArgument, refused);
    await expect(UowOrder.destroy().whereNot(nothing)).to.be.rejectedWith(InvalidArgument, refused);
    await expect(
      UowOrder.destroy().where(function () {
        this.where({});
      }),
    ).to.be.rejectedWith(InvalidArgument, refused);
    await expect(
      UowOrder.destroy().where(function () {
        this.when(false, function () {
          this.where('Total', 1);
        });
      }),
    ).to.be.rejectedWith(InvalidArgument, refused);
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('runs a write with an empty group beside a condition and changes only the rows the condition names', async () => {
    const capture = captureStatements();
    await UowOrder.destroy().where('Total', 1).where(nothing);
    await UowOrder.destroy().where('Total', 2).orWhere(nothing);
    await UowOrder.update({ Total: 30 })
      .where(function () {
        this.where('Total', 3).orWhere(nothing);
      })
      .where(nothing);
    capture.restore();

    // an ANDed empty group leaves the rows of the other conditions, an ORed one adds none
    expect(capture.statements.map((s) => [s.expression, s.bindings])).to.deep.equal([
      ['DELETE FROM `uow_order` WHERE `Total` = ?', [1]],
      ['DELETE FROM `uow_order` WHERE `Total` = ?', [2]],
      ['UPDATE `uow_order` SET `Total` = ? WHERE ( `Total` = ? )', [30, 3]],
    ]);
    expect(await totals()).to.deep.equal([30]);
  });

  it('refuses an empty group ORed inside whereNot(), which would widen the write', async () => {
    // dropped, `NOT ( Total = 1 OR <nothing> )` would compile to `NOT ( Total = 1 )` and reach Total 2 and 3
    const refused = 'a where group inside whereNot() added no condition';
    await expect(
      UowOrder.destroy().whereNot(function () {
        this.where('Total', 1).orWhere(nothing);
      }),
    ).to.be.rejectedWith(InvalidArgument, `delete of uow_order: ${refused}`);
    await expect(
      UowOrder.update({ Total: 9 })
        .where('Total', '>', 0)
        .whereNot(function () {
          this.where(function () {
            this.where('Total', 1).orWhere(nothing);
          });
        }),
    ).to.be.rejectedWith(InvalidArgument, `update of uow_order: ${refused}`);
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses an update whose where holds only an empty group, with and without a model', async () => {
    await expect(UowOrder.update({ Total: 9 }).where(nothing)).to.be.rejectedWith(InvalidArgument, 'update of uow_order: its where groups added no condition');
    await expect(sqlite().update().in('uow_order').update({ Total: 9 }).where(nothing)).to.be.rejectedWith(InvalidArgument, 'update of uow_order: its where groups added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses the soft delete of a model whose where holds only an empty group', async () => {
    await expect(EwNote.destroy().where(nothing)).to.be.rejectedWith(InvalidArgument, 'update of ew_note: its where groups added no condition');
    expect(await notesLeft()).to.deep.equal([1, 2]);
  });

  it('keeps the rules for a write written without where()', async () => {
    await expect(UowOrder.destroy()).to.be.rejectedWith(OrmException, 'Refusing an unbounded DELETE on uow_order');
    await expect(UowOrder.update({ Total: 9 })).to.be.rejectedWith(InvalidArgument, 'has no where clause');
    await expect(sqlite().del().from('uow_order')).to.be.rejectedWith(InvalidArgument, 'delete of uow_order has no where clause; add .where(true) to delete every row, or call truncate()');
    await expect(sqlite().del().from('uow_order').take(1), 'a limit says how many rows, not which').to.be.rejectedWith(InvalidArgument, 'delete of uow_order has no where clause');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('empties a table with where(true) and with truncate()', async () => {
    await sqlite().del().from('uow_order').where(true);
    expect(await totals()).to.deep.equal([]);

    await sqlite().truncate('ew_note');
    expect(await notesLeft()).to.deep.equal([]);
  });

  it('runs a delete whose only condition comes from a query middleware', async () => {
    const scoped = sqlite().del().from('uow_order');
    scoped.attachMiddleware({
      beforeQueryExecution: (query) => {
        if (query instanceof DeleteQueryBuilder) query.where('Total', 2);
      },
    });
    await scoped;
    expect(await totals()).to.deep.equal([1, 3]);
  });

  it('still writes the rows of a group that adds a condition', async () => {
    await UowOrder.destroy().where(function () {
      this.where('Total', 2).orWhere('Total', 3);
    });
    expect(await totals()).to.deep.equal([1]);
  });
});
