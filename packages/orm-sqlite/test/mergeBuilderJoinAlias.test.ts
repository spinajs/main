import { DI } from '@spinajs/di';
// SingleRelation is a value import: the decorator reads it from the emitted property type.
import { BelongsTo, Connection, Model, ModelBase, Primary, QueryContext, SingleRelation, SoftDelete } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, UowClient, UowOrder } from './uowFixture.js';

@Connection('sqlite')
@Model('mbj_order')
class MbjOrder extends ModelBase {
  @Primary()
  public Id: number;

  public Total: number;

  public client_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;

  @BelongsTo(UowClient, 'client_id', 'Id')
  public Client: SingleRelation<UowClient>;
}

const ids = (rows: ReadonlyArray<{ Id: number }>) => rows.map((r) => Number(r.Id)).sort((a, b) => a - b);

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

async function correct(statement: string): Promise<number[]> {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) throw new Error('the sqlite connection is not registered');
  const rows = await driver.executeOnDb(statement, [], QueryContext.Select);
  if (!Array.isArray(rows)) throw new Error('executeOnDb returned no rows');
  return rows.map((r: { Id: unknown }) => Number(r.Id)).sort((a, b) => a - b);
}

const acme = function (this: IWhereBuilder<unknown>) {
  this.where('Name', 'acme');
};

const ACME_ORDERS_OVER_15 = "SELECT o.Id FROM uow_order o INNER JOIN uow_client c ON o.client_id = c.Id AND c.Name = 'acme' WHERE o.Total > 15";

// Orders 1-4 total 10, 20, 30, 40 (clients acme, globex, acme, globex).
describe('mergeBuilder() of a builder with a join', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'globex' });
    for (const [Total, client_id] of [[10, 1], [20, 2], [30, 1], [40, 2]]) {
      await UowOrder.insert({ Total, client_id });
    }
  });

  afterEach(() => DI.clearCache());

  it('joins from the FROM of the query it is merged into', async () => {
    const query = UowOrder.where('Total', '>', 15);
    query.mergeBuilder(UowOrder.query().innerJoin('Client', acme));

    expect(ids(await query))
      .to.deep.equal([3])
      .and.to.deep.equal(await correct(ACME_ORDERS_OVER_15));
    expect(sql(query)).to.eq(
      'SELECT `$uow_order$`.* FROM `uow_order` as `$uow_order$` INNER JOIN `uow_client` as `$UowClient$` ON `$uow_order$`.`client_id` = `$UowClient$`.`Id` AND ( `$UowClient$`.`Name` = ? ) WHERE `$uow_order$`.`Total` > ?',
    );
  });

  it('takes the alias the query already has', async () => {
    const query = UowOrder.query().setAlias('o').where('Total', '>', 15);
    query.mergeBuilder(UowOrder.query().innerJoin('Client', acme));

    // Compared with the same query written without a merge, which selects the same columns and hydrates the same rows.
    const direct = UowOrder.query().setAlias('o').where('Total', '>', 15).innerJoin('Client', acme);
    expect(ids(await query)).to.deep.equal(ids(await direct));
    expect(sql(query))
      .to.eq(sql(direct))
      .and.to.contain('FROM `uow_order` as `o` INNER JOIN `uow_client` as `$UowClient$` ON `o`.`client_id` = `$UowClient$`.`Id`');
  });

  it('follows a setAlias() made after the merge', async () => {
    const query = UowOrder.where('Total', '>', 15);
    query.mergeBuilder(UowOrder.query().innerJoin('Client', acme));
    query.setAlias('o');

    expect(ids(await query)).to.deep.equal(await correct(ACME_ORDERS_OVER_15));
    expect(sql(query)).to.contain('FROM `uow_order` as `o` INNER JOIN `uow_client` as `$UowClient$` ON `o`.`client_id` = `$UowClient$`.`Id`');
  });

  it('leaves a merge without joins unaliased', () => {
    const query = UowOrder.where('Total', '>', 15);
    query.mergeBuilder(UowOrder.where('client_id', 1));

    expect(sql(query)).to.not.contain(' as ');
  });

  it("keeps the merged builder's columns, the join's columns and an OR", async () => {
    const query = UowOrder.query();
    query.mergeBuilder(
      UowOrder.query()
        .select('Id')
        .select('Total')
        .where('Total', 10)
        .orWhere('Total', 30)
        .leftJoin<UowClient>(UowClient, acme, function () {
          this.select('Name', 'ClientName');
        }),
    );

    const rows = (await query.asRaw<Array<{ Id: number; Total: number; ClientName: string }>>()).map((r) => [Number(r.Id), Number(r.Total), r.ClientName]);
    expect(rows.sort()).to.deep.equal([
      [1, 10, 'acme'],
      [3, 30, 'acme'],
    ]);
  });

  it("qualifies the merged builder's selected columns with the alias the query already has", async () => {
    const query = UowOrder.query().setAlias('o');
    query.mergeBuilder(UowOrder.query().select('Id').select('Total').where('Total', '>', 15).innerJoin('Client', acme));

    expect(sql(query)).to.contain('SELECT `o`.`Id`,`o`.`Total` FROM `uow_order` as `o`');
    expect((await query.asRaw<Array<{ Id: number }>>()).map((r) => Number(r.Id))).to.deep.equal([3]);
  });

  it("qualifies the merged builder's own conditions with that alias", async () => {
    const query = UowOrder.query();
    query.mergeBuilder(UowOrder.where('Total', '>', 15).innerJoin('Client', acme));

    // `Id` is a column of both tables: unqualified, or qualified with an undeclared alias, it fails
    query.where('Id', '>', 0);
    expect(ids(await query)).to.deep.equal(await correct(ACME_ORDERS_OVER_15));

    const byId = UowOrder.query();
    byId.mergeBuilder(UowOrder.where('Id', 3).innerJoin('Client', acme));
    expect(ids(await byId)).to.deep.equal([3]);
  });
});

// Orders 1 (10, acme, live), 2 (20, acme, soft-deleted), 3 (30, globex, live).
describe('mergeBuilder() of a soft-delete builder with a join', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    const sqlite = db().Connections.get('sqlite')!;
    await sqlite.schema().createTable('mbj_order', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('Total');
      t.int('client_id');
      t.dateTime('DeletedAt');
    });
    await db().reloadTableInfo();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'globex' });
    await sqlite
      .insert()
      .into('mbj_order')
      .values([
        { Id: 1, Total: 10, client_id: 1, DeletedAt: null },
        { Id: 2, Total: 20, client_id: 1, DeletedAt: DateTime.utc().toISO() },
        { Id: 3, Total: 30, client_id: 2, DeletedAt: null },
      ]);
  });

  afterEach(() => DI.clearCache());

  // Row counts, not ids: without the fix of the model join select list the hydrated ids are the client's.
  it("keeps the merged builder's soft-delete filter out of a later OR", async () => {
    const ored = MbjOrder.query().withDeleted();
    ored.mergeBuilder(MbjOrder.query().innerJoin('Client', acme));
    ored.where('Total', 10).orWhere('Total', 20);
    expect(await ored).to.have.length(1);
  });

  it("removes the merged builder's soft-delete filter with withDeleted() after the merge", async () => {
    const all = MbjOrder.query();
    all.mergeBuilder(MbjOrder.query().innerJoin('Client', acme));
    all.withDeleted();
    expect(await all).to.have.length(2);
  });
});
